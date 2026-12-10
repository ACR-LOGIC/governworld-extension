// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  GOVERNWORLD_BILLING_TIERS,
  DEFAULT_BILLING_RETURN_ORIGIN,
  WEB_APP_MANAGER_URL,
  WEB_APP_DASHBOARD_URL,
  WEB_APP_BILLING_URL,
  WEB_APP_PRICING_URL,
  isAllowedCheckoutUrl,
  isAllowedBillingPortalUrl,
  buildBillingReturnUrls,
} from "../src/shared/billing.js";
import { validateMessage } from "../src/shared/messages.js";
import {
  GOVERNWORLD_PLANS,
  resolvePlanCatalog,
  resolvePlanByInput,
  resolvePlanFromPriceId,
  extractCurrentPeriodEndIso,
  extractCancelAtPeriodEnd,
  extractSubscriptionIdFromInvoice,
  mapStripeSubscriptionStatus,
  resolveSafeBillingReturnUrl,
  sanitizeHostedInvoiceUrl,
} from "../supabase/functions/_shared/stripeBillingPure.js";
// @ts-expect-error untyped ESM script imported purely for payload contract verification
import { buildPortalConfigurationPayload, buildWebhookEndpointPayload, CATALOG_TIERS, encodeStripeFormBody, resolveProvisionCatalog, STRIPE_WEBHOOK_EVENTS } from "../scripts/provision-stripe-billing.mjs";

const ROOT = process.cwd();

describe("Extension Billing URL & Plan Helpers (src/shared/billing.ts)", () => {
  it("defines Starter (7), Growth (20), and Enterprise (50) tiers matching Stripe live catalog", () => {
    expect(GOVERNWORLD_BILLING_TIERS.map((t) => [t.id, t.seats, t.monthlyPriceUsd])).toEqual([
      ["starter", 7, 29],
      ["growth", 20, 69],
      ["enterprise", 50, 249],
    ]);
  });

  it("enforces strict HTTPS hosts for Checkout and Billing Portal URLs", () => {
    expect(isAllowedCheckoutUrl("https://checkout.stripe.com/c/pay/cs_live_abc123")).toBe(true);
    expect(isAllowedCheckoutUrl("http://checkout.stripe.com/c/pay/cs_live_abc123")).toBe(false);
    expect(isAllowedCheckoutUrl("https://checkout.stripe.com:8443/c/pay/cs_live_abc123")).toBe(false);
    expect(isAllowedCheckoutUrl("https://user:pass@checkout.stripe.com/c/pay/cs_live_abc123")).toBe(false);
    expect(isAllowedCheckoutUrl("https://checkout.stripe.com.evil.example/c/pay/cs_live_abc123")).toBe(false);
    expect(isAllowedCheckoutUrl("chrome-extension://abcdef/sidepanel.html")).toBe(false);

    expect(isAllowedBillingPortalUrl("https://billing.stripe.com/p/session/live_xyz")).toBe(true);
    expect(isAllowedBillingPortalUrl("https://BILLING.STRIPE.COM/p/session/live_xyz")).toBe(true);
    expect(isAllowedBillingPortalUrl("http://billing.stripe.com/p/session/live_xyz")).toBe(false);
    expect(isAllowedBillingPortalUrl("https://billing.stripe.com:444/p/session/live_xyz")).toBe(false);
    expect(isAllowedBillingPortalUrl("https://u@billing.stripe.com/p/session/live_xyz")).toBe(false);
    expect(isAllowedBillingPortalUrl("https://billing.stripe.com.attacker.test/session")).toBe(false);
    expect(isAllowedBillingPortalUrl("not-a-url")).toBe(false);
  });

  it("builds valid HTTPS Stripe return URLs linked to acrlogic.com Extension Manager billing and never emits chrome-extension:// URLs", () => {
    const urls = buildBillingReturnUrls();
    expect(DEFAULT_BILLING_RETURN_ORIGIN).toBe("https://acrlogic.com");
    expect(WEB_APP_MANAGER_URL).toBe("https://acrlogic.com/browser-extension-manager");
    expect(WEB_APP_DASHBOARD_URL).toBe("https://acrlogic.com/browser-extension-manager/dashboard");
    expect(WEB_APP_BILLING_URL).toBe("https://acrlogic.com/browser-extension-manager/dashboard/billing");
    expect(WEB_APP_PRICING_URL).toBe("https://acrlogic.com/browser-extension-manager/pricing");
    expect(urls.successUrl).toBe(
      "https://acrlogic.com/browser-extension-manager/dashboard/billing/success?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(urls.cancelUrl).toBe("https://acrlogic.com/browser-extension-manager/dashboard/billing/canceled");
    expect(urls.portalReturnUrl).toBe("https://acrlogic.com/browser-extension-manager/dashboard/billing");
    expect(urls.successUrl.startsWith("https://")).toBe(true);
    expect(urls.cancelUrl.startsWith("https://")).toBe(true);
    expect(urls.portalReturnUrl.startsWith("https://")).toBe(true);
    expect(urls.successUrl).not.toContain("chrome-extension://");
    expect(urls.cancelUrl).not.toContain("chrome-extension://");

    for (const file of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(ROOT, file), "utf8");
      expect(html).toContain('id="office-console-link"');
      expect(html).toContain('href="https://acrlogic.com/browser-extension-manager/dashboard"');
      expect(html).toContain('id="office-billing-link"');
      expect(html).toContain('href="https://acrlogic.com/browser-extension-manager/dashboard/billing"');
    }
  });
});

describe("Billing & Recovery Message Contract Validation", () => {
  it("validates POPUP_ACCOUNT_PORTAL, POPUP_ACCOUNT_PORTAL_URL, and POPUP_MANAGEMENT_CHECK_RECOVERY", () => {
    expect(validateMessage({ type: "POPUP_ACCOUNT_PORTAL", requestId: "r-portal" })).toEqual({
      ok: true,
      message: { type: "POPUP_ACCOUNT_PORTAL", requestId: "r-portal" },
    });

    expect(
      validateMessage({
        type: "POPUP_ACCOUNT_PORTAL_URL",
        requestId: "r-portal-url",
        url: "https://billing.stripe.com/p/session/bps_123",
      }),
    ).toEqual({
      ok: true,
      message: {
        type: "POPUP_ACCOUNT_PORTAL_URL",
        requestId: "r-portal-url",
        url: "https://billing.stripe.com/p/session/bps_123",
      },
    });
    expect(validateMessage({ type: "POPUP_ACCOUNT_PORTAL_URL", requestId: "r-portal-url", url: "" }).ok).toBe(false);

    expect(validateMessage({ type: "POPUP_MANAGEMENT_CHECK_RECOVERY", requestId: "r-rec" })).toEqual({
      ok: true,
      message: { type: "POPUP_MANAGEMENT_CHECK_RECOVERY", requestId: "r-rec" },
    });
  });
});

describe("Supabase Shared Stripe Pure Helpers (_shared/stripeBillingPure.ts)", () => {
  it("resolves live product/price IDs for starter, growth, enterprise, and legacy alias", () => {
    expect(GOVERNWORLD_PLANS).toHaveLength(3);
    expect(resolvePlanCatalog()).toHaveLength(3);

    expect(resolvePlanByInput({ planId: "starter" })).toMatchObject({
      tier: "starter",
      seats: 7,
      productId: "prod_VkNyTAgY0zv8dz",
      priceId: "price_1UitCKLJFNTuOPZEyMUgU3hU",
    });
    expect(resolvePlanByInput({ planId: "growth" })).toMatchObject({
      tier: "growth",
      seats: 20,
      productId: "prod_VkNy7XqlG2sZGw",
      priceId: "price_1UitCPLJFNTuOPZEDcKWXRrG",
    });
    expect(resolvePlanByInput({ planId: "enterprise" })).toMatchObject({
      tier: "enterprise",
      seats: 50,
      productId: "prod_VkNyFPFB2LbE3a",
      priceId: "price_1UitCRLJFNTuOPZEIR4KSRCU",
    });
    expect(resolvePlanByInput({ planId: "redaction-extension-addon" })).toMatchObject({
      tier: "starter",
      seats: 7,
    });
    expect(resolvePlanByInput({ priceId: "price_1UitCPLJFNTuOPZEDcKWXRrG" })?.tier).toBe("growth");
    expect(resolvePlanByInput({ planId: "unknown-plan" })).toBeNull();
  });

  it("maps price IDs and quantities into authoritative seat counts", () => {
    expect(resolvePlanFromPriceId("price_1UitCKLJFNTuOPZEyMUgU3hU", null, 1)).toEqual({ tier: "starter", seats: 7 });
    expect(resolvePlanFromPriceId("price_1UitCPLJFNTuOPZEDcKWXRrG", null, 2)).toEqual({ tier: "growth", seats: 40 });
    expect(resolvePlanFromPriceId("price_1UitCRLJFNTuOPZEIR4KSRCU", null, 1)).toEqual({ tier: "enterprise", seats: 50 });
    expect(resolvePlanFromPriceId("price_custom_override", { tier: "growth", seats: "25" }, 1)).toEqual({
      tier: "growth",
      seats: 25,
    });
    expect(resolvePlanFromPriceId("price_custom_override", { planId: "enterprise", seatLimit: "50" }, 1)).toEqual({
      tier: "enterprise",
      seats: 50,
    });
    expect(resolvePlanFromPriceId("price_unknown", null, 1)).toEqual({ tier: "free", seats: 0 });
  });

  it("handles Stripe API 2025-03-31.basil+ item-level current_period_end and invoice.parent fields cleanly", () => {
    const basilSub = {
      status: "active",
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: 1800000000 }] },
    };
    expect(extractCurrentPeriodEndIso(basilSub)).toBe(new Date(1800000000 * 1000).toISOString());

    const legacySub = {
      status: "active",
      current_period_end: 1790000000,
    };
    expect(extractCurrentPeriodEndIso(legacySub)).toBe(new Date(1790000000 * 1000).toISOString());

    expect(
      extractCancelAtPeriodEnd({ status: "active", cancel_at_period_end: false, cancel_at: 1800000000 }),
    ).toBe(true);
    expect(
      extractCancelAtPeriodEnd({ status: "canceled", cancel_at_period_end: false, cancel_at: 1800000000 }),
    ).toBe(false);

    expect(
      extractSubscriptionIdFromInvoice({
        parent: { type: "subscription_details", subscription_details: { subscription: "sub_basil_123" } },
      }),
    ).toBe("sub_basil_123");
    expect(extractSubscriptionIdFromInvoice({ subscription: "sub_legacy_456" })).toBe("sub_legacy_456");
    expect(extractSubscriptionIdFromInvoice({})).toBeNull();
  });

  it("maps Stripe subscription statuses and sanitizes return / invoice URLs fail-closed", () => {
    expect(mapStripeSubscriptionStatus("trialing")).toBe("trialing");
    expect(mapStripeSubscriptionStatus("active")).toBe("active");
    expect(mapStripeSubscriptionStatus("past_due")).toBe("past_due");
    expect(mapStripeSubscriptionStatus("paused")).toBe("lapsed");
    expect(mapStripeSubscriptionStatus("unpaid")).toBe("unpaid");
    expect(mapStripeSubscriptionStatus("canceled")).toBe("canceled");
    expect(mapStripeSubscriptionStatus("incomplete_expired")).toBe("canceled");
    expect(mapStripeSubscriptionStatus("incomplete")).toBe("incomplete");

    expect(
      resolveSafeBillingReturnUrl(
        "https://acrlogic.com/browser-extension-manager/dashboard/billing/success?session_id={CHECKOUT_SESSION_ID}",
      ),
    ).toBe(
      "https://acrlogic.com/browser-extension-manager/dashboard/billing/success?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(
      resolveSafeBillingReturnUrl("https://www.acrlogic.com/browser-extension-manager/dashboard/billing"),
    ).toBe("https://www.acrlogic.com/browser-extension-manager/dashboard/billing");
    expect(
      resolveSafeBillingReturnUrl(
        "chrome-extension://id/sidepanel.html",
        "/browser-extension-manager/dashboard/billing/canceled",
      ),
    ).toBe("https://acrlogic.com/browser-extension-manager/dashboard/billing/canceled");
    expect(resolveSafeBillingReturnUrl("https://evil.example/phish", "/browser-extension-manager/dashboard/billing")).toBe(
      "https://acrlogic.com/browser-extension-manager/dashboard/billing",
    );

    expect(sanitizeHostedInvoiceUrl("https://invoice.stripe.com/i/acct_123/live_inv")).toBe(
      "https://invoice.stripe.com/i/acct_123/live_inv",
    );
    expect(sanitizeHostedInvoiceUrl("https://evil.example/invoice")).toBeNull();
  });
});

describe("Stripe Live Provisioning Script & Migration 5 SQL Contracts", () => {
  it("resolves catalog from env vars, fails closed when missing, and builds valid Portal & Webhook payloads", () => {
    expect(
      CATALOG_TIERS.map((c: { tier: string; seats: number }) => [c.tier, c.seats]),
    ).toEqual([
      ["starter", 7],
      ["growth", 20],
      ["enterprise", 50],
    ]);

    expect(() => resolveProvisionCatalog({}, { allowPlaceholders: false })).toThrow(
      /Missing or invalid Stripe catalog environment variable/,
    );

    const catalog = resolveProvisionCatalog(
      {
        STRIPE_PRODUCT_STARTER: "prod_fixture_starter",
        STRIPE_PRICE_STARTER: "price_fixture_starter",
        STRIPE_PRODUCT_GROWTH: "prod_fixture_growth",
        STRIPE_PRICE_GROWTH: "price_fixture_growth",
        STRIPE_PRODUCT_ENTERPRISE: "prod_fixture_enterprise",
        STRIPE_PRICE_ENTERPRISE: "price_fixture_enterprise",
      },
      { allowPlaceholders: false },
    );

    expect(catalog.map((c: { priceId: string }) => c.priceId)).toEqual([
      "price_fixture_starter",
      "price_fixture_growth",
      "price_fixture_enterprise",
    ]);
    expect(STRIPE_WEBHOOK_EVENTS).toContain("invoice.payment_failed");
    expect(STRIPE_WEBHOOK_EVENTS).toContain("customer.subscription.deleted");

    const portalPayload = buildPortalConfigurationPayload(catalog);
    const encoded = encodeStripeFormBody(portalPayload);
    expect(encoded).toContain(
      "default_return_url=https%3A%2F%2Facrlogic.com%2Fbrowser-extension-manager%2Fdashboard%2Fbilling",
    );
    expect(encoded).toContain("prod_fixture_starter");
    expect(encoded).toContain("price_fixture_enterprise");

    const webhookPayload = buildWebhookEndpointPayload();
    expect(webhookPayload.url).toBe("https://lkgcehdwasewwoieyoip.supabase.co/functions/v1/stripe-webhook");
    expect(webhookPayload.api_version).toBe("2025-03-31.basil");
  });

  it("contains zero hardcoded Stripe IDs, secret keys, or Supabase service keys in provisioning/seeding scripts", () => {
    for (const rel of ["scripts/provision-stripe-billing.mjs", "scripts/seed-extension-profile.mjs"]) {
      const source = readFileSync(join(ROOT, rel), "utf8");
      expect(source).not.toMatch(/\b(?:price|prod|cus|acct)_[A-Za-z0-9]{6,}\b/);
      expect(source).not.toMatch(/\b(?:sk_live|sk_test|rk_live|rk_test|whsec)_[A-Za-z0-9]{6,}\b/);
      expect(source).not.toMatch(/service_role|sb_secret_[A-Za-z0-9]+|eyJhbGci/i);
    }
  });

  it("enforces RLS, search_path hardening, idempotency, and 402/410 parity in Migration 5 SQL", () => {
    const sql = readFileSync(
      join(ROOT, "supabase/migrations/20261204000100_stripe_billing_subscriptions_and_idempotency.sql"),
      "utf8",
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS internal\.stripe_webhook_events/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/ON CONFLICT \(event_id\) DO NOTHING/i);
    expect(sql).toMatch(/internal\.is_org_subscription_lapsed/i);
    expect(sql).toMatch(/SET search_path = ''/i);
    expect(sql).toMatch(/paid_seat_count = v_next_seats/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION internal\.deliver_policy_for_seat/i);
    expect(sql).toMatch(/'http_status',\s*402/);
    expect(sql).toMatch(/'http_status',\s*410/);
  });
});

describe("Service Worker Checkout Return URLs & Billing Portal Flow", () => {
  let localStore: Record<string, unknown>;
  let sessionStore: Record<string, unknown>;
  let runtimeSent: unknown[];
  let openedTabs: Array<{ url?: string }>;
  let messageListeners: Array<
    (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void
  >;
  let fetchRequests: Array<{ url: string; method: string; body?: string; auth?: string }>;
  let fetchResponder: (url: string) => { ok: boolean; status: number; json: () => Promise<unknown> };

  function makeStorageArea(getStore: () => Record<string, unknown>) {
    return {
      get: async (keys?: string | string[] | null) => {
        const s = getStore();
        if (keys == null) return { ...s };
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (k in s) out[k] = s[k];
        }
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(getStore(), items);
      },
      remove: async (keys: string | string[]) => {
        const s = getStore();
        const list = typeof keys === "string" ? [keys] : keys;
        for (const k of list) delete s[k];
      },
      clear: async () => {
        const s = getStore();
        for (const k of Object.keys(s)) delete s[k];
      },
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    localStore = {
      account: { gatewayOrigin: "https://api.governworld.acrlogic.com", linked: true },
      settings: {
        language: "en",
        protectionMode: "this-tab",
        pasteGuardEnabled: true,
        gatewayOrigin: "https://api.governworld.acrlogic.com",
      },
    };
    sessionStore = {
      accountApiKey: "gw_live_PortalTestKey1234",
    };
    runtimeSent = [];
    openedTabs = [];
    messageListeners = [];
    fetchRequests = [];
    fetchResponder = (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/v1/billing/plans") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            plans: [{ id: "starter", name: "GovernWorld Starter", priceId: "price_1UitCKLJFNTuOPZEyMUgU3hU" }],
          }),
        };
      }
      if (path === "/v1/billing/checkout") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ url: "https://checkout.stripe.com/c/pay/cs_test_https" }),
        };
      }
      if (path === "/v1/billing/portal") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ url: "https://billing.stripe.com/p/session/bps_live_test" }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
    };

    const chromeMock = {
      runtime: {
        id: "test-ext-id",
        getURL: (p: string) => `chrome-extension://test-ext-id/${p}`,
        onMessage: { addListener: (fn: (typeof messageListeners)[number]) => messageListeners.push(fn) },
        onConnect: { addListener: () => {} },
        connect: () => ({
          onMessage: { addListener: () => {} },
          onDisconnect: { addListener: () => {} },
          postMessage: () => {},
        }),
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onSuspend: { addListener: () => {} },
        sendMessage: async (msg: unknown) => {
          runtimeSent.push(msg);
        },
        setUninstallURL: async () => {},
      },
      storage: {
        local: makeStorageArea(() => localStore),
        session: makeStorageArea(() => sessionStore),
        onChanged: { addListener: () => {} },
      },
      tabs: {
        create: async (opts: { url?: string }) => {
          openedTabs.push(opts);
          return { id: openedTabs.length };
        },
        get: async () => ({ id: 42, url: "https://example.com" }),
        query: async () => [],
        sendMessage: async () => {},
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
      },
      scripting: { executeScript: async () => {} },
      commands: { onCommand: { addListener: () => {} } },
      contextMenus: {
        create: () => {},
        removeAll: (cb?: () => void) => cb?.(),
        onClicked: { addListener: () => {} },
      },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      alarms: {
        create: async () => {},
        clear: async () => true,
        get: async () => undefined,
        onAlarm: { addListener: () => {} },
      },
      permissions: {
        contains: async () => false,
        request: async () => false,
        remove: async () => false,
      },
      offscreen: { closeDocument: async () => {}, createDocument: async () => {} },
      downloads: { download: async () => {} },
    };

    (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
    (globalThis as unknown as { fetch: unknown }).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      fetchRequests.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
        auth: headers.Authorization,
      });
      return fetchResponder(url);
    };

    await import("../src/service-worker/index.js");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function invokeWorker(raw: unknown): Promise<void> {
    const listener = messageListeners[0];
    expect(listener).toBeDefined();
    await new Promise<void>((resolve) => {
      const isAsync = listener(
        raw,
        { id: "test-ext-id", url: "chrome-extension://test-ext-id/sidepanel.html" },
        () => resolve(),
      );
      if (isAsync !== true) resolve();
    });
  }

  it("sends HTTPS return URLs (never chrome-extension://) to /v1/billing/checkout", async () => {
    await invokeWorker({ type: "POPUP_ACCOUNT_PURCHASE", requestId: "req-co", planId: "starter" });

    const checkoutReq = fetchRequests.find((r) => r.url.endsWith("/v1/billing/checkout"));
    expect(checkoutReq).toBeDefined();
    const payload = JSON.parse(checkoutReq!.body!) as {
      priceId: string;
      successUrl: string;
      cancelUrl: string;
    };
    expect(payload.priceId).toBe("price_1UitCKLJFNTuOPZEyMUgU3hU");
    expect(payload.successUrl).toBe(
      "https://acrlogic.com/browser-extension-manager/dashboard/billing/success?session_id={CHECKOUT_SESSION_ID}",
    );
    expect(payload.cancelUrl).toBe(
      "https://acrlogic.com/browser-extension-manager/dashboard/billing/canceled",
    );
    expect(openedTabs.some((t) => t.url === "https://checkout.stripe.com/c/pay/cs_test_https")).toBe(true);
  });

  it("opens validated https://billing.stripe.com portal URLs and emits POPUP_ACCOUNT_PORTAL_URL", async () => {
    await invokeWorker({ type: "POPUP_ACCOUNT_PORTAL", requestId: "req-po" });

    const portalReq = fetchRequests.find((r) => r.url.endsWith("/v1/billing/portal"));
    expect(portalReq).toBeDefined();
    expect(portalReq?.auth).toBe("Bearer gw_live_PortalTestKey1234");
    expect(JSON.parse(portalReq!.body!)).toEqual({
      returnUrl: "https://acrlogic.com/browser-extension-manager/dashboard/billing",
    });
    expect(openedTabs.some((t) => t.url === "https://billing.stripe.com/p/session/bps_live_test")).toBe(true);
    expect(
      runtimeSent.some(
        (m) =>
          (m as { type?: unknown; url?: unknown }).type === "POPUP_ACCOUNT_PORTAL_URL" &&
          (m as { url?: unknown }).url === "https://billing.stripe.com/p/session/bps_live_test",
      ),
    ).toBe(true);
  });

  it("rejects non-Stripe portal URLs and fails closed when session credential is absent", async () => {
    fetchResponder = () => ({
      ok: true,
      status: 200,
      json: async () => ({ url: "https://billing.stripe.com.evil.example/phish" }),
    });
    await invokeWorker({ type: "POPUP_ACCOUNT_PORTAL", requestId: "req-bad-portal" });
    expect(openedTabs).toHaveLength(0);
    expect(
      runtimeSent.some(
        (m) => (m as { error?: { code?: unknown } }).error?.code === "PORTAL_FAILED",
      ),
    ).toBe(true);

    runtimeSent = [];
    delete sessionStore.accountApiKey;
    await invokeWorker({ type: "POPUP_ACCOUNT_PORTAL", requestId: "req-no-key" });
    expect(openedTabs).toHaveLength(0);
    expect(
      runtimeSent.some(
        (m) => (m as { error?: { code?: unknown } }).error?.code === "ACCOUNT_CREDENTIAL_REQUIRED",
      ),
    ).toBe(true);
  });
});

describe("Explicit Lapsed-Subscription Recovery (checkSubscriptionRecovery)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("preserves zero background network egress while lapsed and clears lapsed flag only after verified recovery", async () => {
    vi.resetModules();
    const localStore: Record<string, unknown> = {
      gw_management_enrollment: {
        organization_id: "11111111-1111-4111-8111-111111111111",
        organization_name: "Acme Health",
        employee_id: "44444444-4444-4444-8444-444444444444",
        seat_id: "44444444-4444-4444-8444-444444444444",
        device_id: "33333333-3333-4333-8333-333333333333",
        enrolled_at: "2026-11-28T09:00:00Z",
        management_mode: "MANAGE",
        subscription_lapsed: true,
        lapsed_at: "2026-12-01T00:00:00Z",
      },
      gw_applied_managed_policy: {
        policy_id: "pol-1",
        organization_id: "11111111-1111-4111-8111-111111111111",
        organization_name: "Acme Health",
        policy_version: 5,
        issued_at: "2026-11-28T09:00:00Z",
        expires_at: "2026-12-28T09:00:00Z",
        nonce: "nonce-5",
        signature_alg: "Ed25519",
        signature: "sig-5",
        policy: { protectionMode: "always-on" },
      },
    };
    const createdAlarms: string[] = [];

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        id: "ext-rec",
        sendMessage: async () => {},
        setUninstallURL: async () => {},
      },
      storage: {
        local: {
          get: async (keys?: string | string[] | null) => {
            if (keys == null) return { ...localStore };
            const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
            const out: Record<string, unknown> = {};
            for (const k of list) if (k in localStore) out[k] = localStore[k];
            return out;
          },
          set: async (items: Record<string, unknown>) => {
            Object.assign(localStore, items);
          },
          remove: async (keys: string | string[]) => {
            const list = typeof keys === "string" ? [keys] : keys;
            for (const k of list) delete localStore[k];
          },
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      },
      alarms: {
        create: async (name: string) => {
          createdAlarms.push(name);
        },
        clear: async () => true,
        get: async () => undefined,
      },
    };

    const fetchMock = vi.fn();
    vi.doMock("../src/api/supabasePairing.js", () => ({
      fetchSupabaseManagedPolicy: fetchMock,
    }));
    const verifyMock = vi.fn();
    vi.doMock("../src/shared/managedPolicy.js", async (importOriginal) => {
      const actual = (await importOriginal()) as Record<string, unknown>;
      return {
        ...actual,
        verifyAndValidateManagedPolicy: verifyMock,
      };
    });
    vi.doMock("../src/service-worker/siteProtection.js", () => ({ syncSiteProtection: async () => {} }));
    vi.doMock("../src/service-worker/auditService.js", () => ({ recordAudit: async () => {} }));
    vi.doMock("../src/service-worker/index.js", () => ({ dispatchExtensionNotification: async () => {} }));

    const { syncManagedPolicy, checkSubscriptionRecovery } = await import(
      "../src/service-worker/policySyncService.js"
    );

    // 1. Background sync remains strictly zero-egress while lapsed
    const bg = await syncManagedPolicy(true);
    expect(bg.status).toBe("offline_continuity");
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Explicit recovery stays fail-closed on HTTP 402
    fetchMock.mockResolvedValueOnce({
      ok: false,
      lapsed: true,
      error: "Subscription lapsed (402)",
    });
    const stillLapsed = await checkSubscriptionRecovery();
    expect(stillLapsed.status).toBe("offline_continuity");
    expect(
      (localStore.gw_management_enrollment as { subscription_lapsed?: boolean }).subscription_lapsed,
    ).toBe(true);

    // 3. Explicit recovery exits lapsed continuity and applies verified v6 policy once billing recovers
    const v6Envelope = {
      policy_id: "pol-1",
      organization_id: "11111111-1111-4111-8111-111111111111",
      organization_name: "Acme Health",
      policy_version: 6,
      issued_at: "2026-12-04T12:00:00Z",
      expires_at: "2027-01-04T12:00:00Z",
      nonce: "nonce-6",
      signature_alg: "Ed25519" as const,
      signature: "sig-6",
      policy: { protectionMode: "always-on" },
    };
    fetchMock.mockResolvedValueOnce({ ok: true, envelope: v6Envelope });
    verifyMock.mockResolvedValueOnce({ valid: true, policy: v6Envelope });

    const recovered = await checkSubscriptionRecovery();
    expect(recovered.status).toBe("applied");
    expect(recovered.policyVersion).toBe(6);
    expect(
      (localStore.gw_management_enrollment as { subscription_lapsed?: boolean }).subscription_lapsed,
    ).toBeUndefined();
    expect(
      (localStore.gw_applied_managed_policy as { policy_version?: number }).policy_version,
    ).toBe(6);
    expect(createdAlarms).toContain("gw_management_heartbeat");
  });
});
