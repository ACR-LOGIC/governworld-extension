// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Stripe billing plan catalog and parsing helpers.
 * Moved from supabase/functions/_shared/stripeBillingPure.ts so the extension
 * test suite can import it without the supabase/ folder being tracked in the public repo.
 * Pure functions: no Deno, no network, no secrets.
 */

export type BillingTier = "free" | "starter" | "growth" | "enterprise";
export type PaidPlanId = "starter" | "growth" | "enterprise";
export type OrgSubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "lapsed"
  | "unpaid"
  | "canceled"
  | "incomplete";

export interface GovernWorldPlanSpec {
  id: PaidPlanId;
  name: string;
  tier: PaidPlanId;
  seats: number;
  monthlyPriceUsd: number;
  defaultPriceId: string;
  productId: string;
}

export const GOVERNWORLD_PLANS: readonly GovernWorldPlanSpec[] = [
  {
    id: "starter",
    name: "GovernWorld Starter",
    tier: "starter",
    seats: 7,
    monthlyPriceUsd: 29,
    defaultPriceId: "price_1UitCKLJFNTuOPZEyMUgU3hU",
    productId: "prod_VkNyTAgY0zv8dz",
  },
  {
    id: "growth",
    name: "GovernWorld Growth",
    tier: "growth",
    seats: 20,
    monthlyPriceUsd: 69,
    defaultPriceId: "price_1UitCPLJFNTuOPZEDcKWXRrG",
    productId: "prod_VkNy7XqlG2sZGw",
  },
  {
    id: "enterprise",
    name: "GovernWorld Enterprise",
    tier: "enterprise",
    seats: 50,
    monthlyPriceUsd: 249,
    defaultPriceId: "price_1UitCRLJFNTuOPZEIR4KSRCU",
    productId: "prod_VkNyFPFB2LbE3a",
  },
] as const;

export const ALLOWED_BILLING_RETURN_HOSTS = new Set([
  "acrlogic.com",
  "www.acrlogic.com",
  "governworld.acrlogic.com",
]);

export const ALLOWED_HOSTED_INVOICE_HOSTS = new Set([
  "invoice.stripe.com",
  "pay.stripe.com",
]);

export function resolvePlanCatalog(
  priceOverrides?: Partial<Record<PaidPlanId, string>>,
): Array<GovernWorldPlanSpec & { priceId: string }> {
  return GOVERNWORLD_PLANS.map((plan) => {
    const override = priceOverrides?.[plan.id]?.trim();
    return {
      ...plan,
      priceId: override && override.startsWith("price_") ? override : plan.defaultPriceId,
    };
  });
}

export function resolvePlanByInput(params: {
  planId?: unknown;
  priceId?: unknown;
  priceOverrides?: Partial<Record<PaidPlanId, string>>;
}): (GovernWorldPlanSpec & { priceId: string }) | null {
  const catalog = resolvePlanCatalog(params.priceOverrides);
  const rawPlanId = typeof params.planId === "string" ? params.planId.trim().toLowerCase() : "";
  const rawPriceId = typeof params.priceId === "string" ? params.priceId.trim() : "";

  if (rawPlanId) {
    const normalizedPlanId = rawPlanId === "redaction-extension-addon" ? "starter" : rawPlanId;
    const found = catalog.find((p) => p.id === normalizedPlanId);
    if (found) return found;
  }

  if (rawPriceId) {
    const found = catalog.find((p) => p.priceId === rawPriceId || p.defaultPriceId === rawPriceId);
    if (found) return found;
  }

  return null;
}

export function resolvePlanFromPriceId(
  priceId: string | null | undefined,
  metadata?: Record<string, unknown> | null,
  quantity?: number | null,
  priceOverrides?: Partial<Record<PaidPlanId, string>>,
): { tier: BillingTier; seats: number } {
  const qty = typeof quantity === "number" && Number.isFinite(quantity) && quantity >= 1
    ? Math.floor(quantity)
    : 1;

  if (typeof priceId === "string" && priceId.trim()) {
    const catalog = resolvePlanCatalog(priceOverrides);
    const match = catalog.find(
      (p) => p.priceId === priceId.trim() || p.defaultPriceId === priceId.trim(),
    );
    if (match) {
      return { tier: match.tier, seats: match.seats * qty };
    }
  }

  const metaTierRaw =
    typeof metadata?.tier === "string"
      ? metadata.tier.trim().toLowerCase()
      : typeof metadata?.planId === "string"
        ? metadata.planId.trim().toLowerCase()
        : "";
  const metaSeatsRaw =
    typeof metadata?.seats === "number"
      ? metadata.seats
      : typeof metadata?.seats === "string"
        ? Number.parseInt(metadata.seats, 10)
        : typeof metadata?.seatLimit === "number"
          ? metadata.seatLimit
          : typeof metadata?.seatLimit === "string"
            ? Number.parseInt(metadata.seatLimit, 10)
            : Number.NaN;

  if (metaTierRaw === "starter" || metaTierRaw === "growth" || metaTierRaw === "enterprise") {
    const fallbackSeats = GOVERNWORLD_PLANS.find((p) => p.tier === metaTierRaw)?.seats ?? 0;
    const baseSeats = Number.isInteger(metaSeatsRaw) && metaSeatsRaw > 0 ? metaSeatsRaw : fallbackSeats;
    return { tier: metaTierRaw, seats: baseSeats * qty };
  }

  return { tier: "free", seats: 0 };
}

export function unixSecondsToIso(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(value * 1000).toISOString();
}

export function extractCurrentPeriodEndIso(sub: Record<string, unknown> | null | undefined): string | null {
  if (!sub || typeof sub !== "object") return null;
  const items = sub.items as { data?: Array<{ current_period_end?: unknown }> } | undefined;
  const itemPeriodEnd = Array.isArray(items?.data) ? items.data[0]?.current_period_end : undefined;
  return unixSecondsToIso(itemPeriodEnd) ?? unixSecondsToIso(sub.current_period_end);
}

export function extractCancelAtPeriodEnd(sub: Record<string, unknown> | null | undefined): boolean {
  if (!sub || typeof sub !== "object") return false;
  if (sub.cancel_at_period_end === true) return true;
  const status = typeof sub.status === "string" ? sub.status : "";
  return typeof sub.cancel_at === "number" && sub.cancel_at > 0 && status !== "canceled";
}

export function extractSubscriptionIdFromInvoice(invoice: Record<string, unknown> | null | undefined): string | null {
  if (!invoice || typeof invoice !== "object") return null;
  const parent = invoice.parent as
    | { type?: unknown; subscription_details?: { subscription?: unknown } }
    | undefined;
  if (parent?.subscription_details?.subscription) {
    const subRef = parent.subscription_details.subscription;
    if (typeof subRef === "string" && subRef.startsWith("sub_")) return subRef;
    if (subRef && typeof subRef === "object" && typeof (subRef as { id?: unknown }).id === "string") {
      return (subRef as { id: string }).id;
    }
  }
  const legacySub = invoice.subscription;
  if (typeof legacySub === "string" && legacySub.startsWith("sub_")) return legacySub;
  if (legacySub && typeof legacySub === "object" && typeof (legacySub as { id?: unknown }).id === "string") {
    return (legacySub as { id: string }).id;
  }
  return null;
}

export function mapStripeSubscriptionStatus(status: unknown): OrgSubscriptionStatus {
  switch (status) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
      return "past_due";
    case "unpaid":
      return "unpaid";
    case "paused":
      return "lapsed";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    case "incomplete":
    default:
      return "incomplete";
  }
}

export function resolveSafeBillingReturnUrl(
  requested: unknown,
  fallbackPath = "/browser-extension-manager/dashboard/billing",
): string {
  const safePath = fallbackPath.startsWith("/") ? fallbackPath : `/${fallbackPath}`;
  const fallback = `https://acrlogic.com${safePath}`;
  if (typeof requested !== "string" || !requested.trim()) {
    return fallback;
  }
  try {
    const parsed = new URL(requested.trim());
    if (
      parsed.protocol !== "https:" ||
      parsed.port !== "" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      !ALLOWED_BILLING_RETURN_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export function sanitizeHostedInvoiceUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol !== "https:" ||
      parsed.port !== "" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      !ALLOWED_HOSTED_INVOICE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
