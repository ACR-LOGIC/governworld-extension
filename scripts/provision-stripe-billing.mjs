// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Idempotent Stripe Billing Provisioner for GovernWorld.
 *
 * Configures on the Stripe account matching `STRIPE_SECRET_KEY`:
 * 1. Verifies Starter (7 seats), Growth (20 seats), and Enterprise (50 seats) products & prices
 *    from `STRIPE_PRODUCT_*` and `STRIPE_PRICE_*` environment variables.
 * 2. Creates or updates (with `--update`) the default Stripe Customer Portal configuration
 *    enabling customer update, invoice history, payment method updates, cancellation at period end,
 *    and plan switching with proration / period-end downgrade scheduling.
 * 3. Creates the Webhook Endpoint targeting:
 *    `https://lkgcehdwasewwoieyoip.supabase.co/functions/v1/stripe-webhook`
 *    subscribed to all 13 lifecycle events used by `stripe-webhook`.
 *
 * Safety & Security:
 * - Reads `STRIPE_SECRET_KEY` strictly from environment (`process.env.STRIPE_SECRET_KEY`).
 * - Never embeds, logs, or echoes secret keys.
 * - Supports `--dry-run` (safe preview without requiring live credentials).
 */

import { pathToFileURL } from "node:url";

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const STRIPE_API_VERSION = "2025-03-31.basil";
const WEBHOOK_ENDPOINT_URL = "https://lkgcehdwasewwoieyoip.supabase.co/functions/v1/stripe-webhook";
const DEFAULT_RETURN_URL = "https://acrlogic.com/browser-extension-manager/dashboard/billing";

export const CATALOG_TIERS = Object.freeze([
  Object.freeze({
    tier: "starter",
    seats: 7,
    monthlyUsd: 29,
    productEnv: "STRIPE_PRODUCT_STARTER",
    priceEnv: "STRIPE_PRICE_STARTER",
  }),
  Object.freeze({
    tier: "growth",
    seats: 20,
    monthlyUsd: 69,
    productEnv: "STRIPE_PRODUCT_GROWTH",
    priceEnv: "STRIPE_PRICE_GROWTH",
  }),
  Object.freeze({
    tier: "enterprise",
    seats: 50,
    monthlyUsd: 249,
    productEnv: "STRIPE_PRODUCT_ENTERPRISE",
    priceEnv: "STRIPE_PRICE_ENTERPRISE",
  }),
]);

export function resolveProvisionCatalog(env = process.env, { allowPlaceholders = false } = {}) {
  const rawByTier = new Map([
    [
      "starter",
      {
        productId: env.STRIPE_PRODUCT_STARTER?.trim() ?? "",
        priceId: env.STRIPE_PRICE_STARTER?.trim() ?? "",
      },
    ],
    [
      "growth",
      {
        productId: env.STRIPE_PRODUCT_GROWTH?.trim() ?? "",
        priceId: env.STRIPE_PRICE_GROWTH?.trim() ?? "",
      },
    ],
    [
      "enterprise",
      {
        productId: env.STRIPE_PRODUCT_ENTERPRISE?.trim() ?? "",
        priceId: env.STRIPE_PRICE_ENTERPRISE?.trim() ?? "",
      },
    ],
  ]);

  const errors = [];
  const catalog = CATALOG_TIERS.map((spec) => {
    const raw = rawByTier.get(spec.tier) ?? { productId: "", priceId: "" };
    let productId = raw.productId;
    let priceId = raw.priceId;

    if (allowPlaceholders) {
      if (!productId) productId = `<${spec.productEnv}>`;
      if (!priceId) priceId = `<${spec.priceEnv}>`;
    } else {
      if (!productId || !productId.startsWith("prod_")) {
        errors.push(`${spec.productEnv} (must start with "prod_")`);
      }
      if (!priceId || !priceId.startsWith("price_")) {
        errors.push(`${spec.priceEnv} (must start with "price_")`);
      }
    }

    return Object.freeze({
      tier: spec.tier,
      productId,
      priceId,
      seats: spec.seats,
      monthlyUsd: spec.monthlyUsd,
    });
  });

  if (errors.length > 0) {
    throw new Error(`Missing or invalid Stripe catalog environment variable(s): ${errors.join(", ")}`);
  }

  return Object.freeze(catalog);
}

export const STRIPE_WEBHOOK_EVENTS = Object.freeze([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_succeeded",
  "invoice.payment_failed",
  "invoice.payment_action_required",
]);

function appendFormParams(params, prefix, value) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      appendFormParams(params, `${prefix}[${index}]`, item);
    });
    return;
  }
  if (typeof value === "object") {
    for (const [childKey, childValue] of Object.entries(value)) {
      appendFormParams(params, `${prefix}[${childKey}]`, childValue);
    }
    return;
  }
  params.append(prefix, String(value));
}

export function encodeStripeFormBody(payload) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    appendFormParams(params, key, value);
  }
  return params.toString();
}

export function buildPortalConfigurationPayload(
  catalog = resolveProvisionCatalog(process.env, { allowPlaceholders: true }),
  returnUrl = process.env.STRIPE_PORTAL_RETURN_URL?.trim() || DEFAULT_RETURN_URL,
) {
  return {
    business_profile: {
      headline: "GovernWorld Enterprise Billing",
    },
    default_return_url: returnUrl,
    features: {
      customer_update: {
        enabled: true,
        allowed_updates: ["email", "address", "tax_id"],
      },
      invoice_history: {
        enabled: true,
      },
      payment_method_update: {
        enabled: true,
      },
      subscription_cancel: {
        enabled: true,
        mode: "at_period_end",
        cancellation_reason: {
          enabled: true,
          options: [
            "too_expensive",
            "missing_features",
            "switched_service",
            "unused",
            "other",
          ],
        },
      },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "create_prorations",
        trial_update_behavior: "continue_trial",
        schedule_at_period_end: {
          conditions: [{ type: "decreasing_item_amount" }],
        },
        products: catalog.map((item) => ({
          product: item.productId,
          prices: [item.priceId],
        })),
      },
    },
  };
}

export function buildWebhookEndpointPayload(
  webhookUrl = process.env.STRIPE_WEBHOOK_URL?.trim() || WEBHOOK_ENDPOINT_URL,
) {
  return {
    url: webhookUrl,
    enabled_events: [...STRIPE_WEBHOOK_EVENTS],
    api_version: STRIPE_API_VERSION,
    description: "GovernWorld Supabase Edge Function stripe-webhook lifecycle sync",
  };
}

async function stripeRequest(apiKey, method, path, bodyPayload) {
  const headers = new Headers({
    Authorization: `Bearer ${apiKey}`,
    "Stripe-Version": STRIPE_API_VERSION,
  });
  let body;
  if (bodyPayload !== undefined) {
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    body = encodeStripeFormBody(bodyPayload);
  }
  const response = await fetch(`${STRIPE_API_BASE}${path}`, {
    method,
    headers,
    body,
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Stripe ${method} ${path} returned non-JSON (${response.status})`);
  }
  if (!response.ok) {
    const errMsg = parsed?.error?.message || `HTTP ${response.status}`;
    throw new Error(`Stripe ${method} ${path} failed: ${errMsg}`);
  }
  return parsed;
}

function parseCliFlags(argv) {
  const args = new Set(argv);
  return {
    dryRun: args.has("--dry-run"),
    update: args.has("--update"),
    printWebhookSecret: args.has("--print-webhook-secret"),
    help: args.has("--help") || args.has("-h"),
  };
}

function printUsage() {
  console.log(`Usage: node scripts/provision-stripe-billing.mjs [options]

Options:
  --dry-run                Preview planned Stripe catalog, Portal, and Webhook actions without network calls
  --update                 Update the default Customer Portal configuration if one already exists
  --print-webhook-secret   Output newly created webhook signing secret (whsec_...) to stdout
  --help, -h               Show this help message

Environment:
  STRIPE_SECRET_KEY          Live/Test Stripe secret key (required unless --dry-run is passed)
  STRIPE_PRODUCT_STARTER     Stripe Product ID (prod_...) for Starter tier
  STRIPE_PRICE_STARTER       Stripe Price ID (price_...) for Starter tier
  STRIPE_PRODUCT_GROWTH      Stripe Product ID (prod_...) for Growth tier
  STRIPE_PRICE_GROWTH        Stripe Price ID (price_...) for Growth tier
  STRIPE_PRODUCT_ENTERPRISE  Stripe Product ID (prod_...) for Enterprise tier
  STRIPE_PRICE_ENTERPRISE    Stripe Price ID (price_...) for Enterprise tier
  STRIPE_WEBHOOK_URL         Optional override for webhook endpoint URL
  STRIPE_PORTAL_RETURN_URL   Optional override for Customer Portal return URL
`);
}

async function run() {
  const flags = parseCliFlags(process.argv.slice(2));
  if (flags.help) {
    printUsage();
    return;
  }

  if (flags.dryRun) {
    const dryCatalog = resolveProvisionCatalog(process.env, { allowPlaceholders: true });
    const portalPayload = buildPortalConfigurationPayload(dryCatalog);
    const webhookPayload = buildWebhookEndpointPayload();
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          stripeApiVersion: STRIPE_API_VERSION,
          webhookUrl: webhookPayload.url,
          defaultReturnUrl: portalPayload.default_return_url,
          catalog: dryCatalog,
          portalUpdateRequested: flags.update,
          portalFeatures: Object.keys(portalPayload.features),
          webhookEvents: STRIPE_WEBHOOK_EVENTS,
          nextCommand:
            "supabase secrets set STRIPE_SECRET_KEY=<sk_...> STRIPE_WEBHOOK_SECRET=<whsec_...> --project-ref lkgcehdwasewwoieyoip",
        },
        null,
        2,
      ),
    );
    return;
  }

  const apiKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (!apiKey || (!apiKey.startsWith("sk_live_") && !apiKey.startsWith("sk_test_") && !apiKey.startsWith("rk_"))) {
    console.error("ERROR: STRIPE_SECRET_KEY environment variable is missing or invalid.");
    process.exitCode = 1;
    return;
  }

  let catalog;
  try {
    catalog = resolveProvisionCatalog(process.env, { allowPlaceholders: false });
  } catch (err) {
    console.error("ERROR:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }

  const portalPayload = buildPortalConfigurationPayload(catalog);
  const webhookPayload = buildWebhookEndpointPayload();

  // 1. Verify catalog products and prices
  for (const item of catalog) {
    const product = await stripeRequest(apiKey, "GET", `/products/${encodeURIComponent(item.productId)}`);
    const price = await stripeRequest(apiKey, "GET", `/prices/${encodeURIComponent(item.priceId)}`);
    if (!product?.active || !price?.active || price?.product !== item.productId) {
      throw new Error(
        `Catalog mismatch for tier '${item.tier}' (${item.productId} / ${item.priceId}).`,
      );
    }
    console.log(`[catalog] Verified ${item.tier}: ${item.productId} / ${item.priceId} (${item.seats} seats)`);
  }

  // 2. Idempotently ensure Customer Portal configuration
  const existingPortals = await stripeRequest(apiKey, "GET", "/billing_portal/configurations?limit=20");
  const existingDefaultPortal = Array.isArray(existingPortals?.data)
    ? existingPortals.data.find((cfg) => cfg?.is_default && cfg?.active)
    : undefined;

  if (existingDefaultPortal && !flags.update) {
    console.log(`[portal] Default Billing Portal configuration already active: ${existingDefaultPortal.id}`);
  } else if (existingDefaultPortal && flags.update) {
    const updated = await stripeRequest(
      apiKey,
      "POST",
      `/billing_portal/configurations/${encodeURIComponent(existingDefaultPortal.id)}`,
      portalPayload,
    );
    console.log(`[portal] Updated Billing Portal configuration: ${updated.id}`);
  } else {
    const created = await stripeRequest(apiKey, "POST", "/billing_portal/configurations", portalPayload);
    console.log(`[portal] Created Billing Portal configuration: ${created.id}`);
  }

  // 3. Idempotently ensure Webhook Endpoint
  const existingWebhooks = await stripeRequest(apiKey, "GET", "/webhook_endpoints?limit=50");
  const matchingWebhook = Array.isArray(existingWebhooks?.data)
    ? existingWebhooks.data.find(
        (wh) => wh?.url === webhookPayload.url && wh?.status !== "disabled",
      )
    : undefined;

  if (matchingWebhook) {
    console.log(
      `[webhook] Active endpoint already registered: ${matchingWebhook.id} -> ${webhookPayload.url}`,
    );
  } else {
    const createdWebhook = await stripeRequest(apiKey, "POST", "/webhook_endpoints", webhookPayload);
    console.log(`[webhook] Created endpoint: ${createdWebhook.id} -> ${webhookPayload.url}`);
    if (createdWebhook?.secret) {
      if (flags.printWebhookSecret) {
        console.log(`[webhook] Signing secret: ${createdWebhook.secret}`);
      } else {
        console.log(
          "[webhook] Signing secret generated (whsec_... redacted; re-run or copy from Stripe Dashboard -> Webhooks).",
        );
      }
    }
  }

  console.log(
    "\nNext: Set Supabase secrets:\n  supabase secrets set STRIPE_SECRET_KEY=<your-key> STRIPE_WEBHOOK_SECRET=<whsec_...> --project-ref lkgcehdwasewwoieyoip",
  );
}

const isCliEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCliEntrypoint) {
  run().catch((err) => {
    console.error("Provisioning error:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
