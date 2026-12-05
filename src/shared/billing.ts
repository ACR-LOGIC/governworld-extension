// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Stripe Billing URL Validation, Plan Catalog, and Return URL Helpers.
 *
 * Security invariants:
 * - Only strict `https:` Stripe hosted URLs (`checkout.stripe.com`, `billing.stripe.com`)
 *   without custom ports or embedded credentials are permitted to open in browser tabs.
 * - Checkout / Portal return URLs always target validated HTTPS endpoints on
 *   `acrlogic.com` (`/browser-extension-manager/dashboard/billing...`, never
 *   `chrome-extension://`, which Stripe rejects).
 */

export type BillingPlanTierId = "starter" | "growth" | "enterprise";

export interface BillingTierOption {
  id: BillingPlanTierId;
  name: string;
  seats: number;
  monthlyPriceUsd: number;
}

export const GOVERNWORLD_BILLING_TIERS: readonly BillingTierOption[] = [
  { id: "starter", name: "Starter (7 seats — $29/mo)", seats: 7, monthlyPriceUsd: 29 },
  { id: "growth", name: "Growth (20 seats — $69/mo)", seats: 20, monthlyPriceUsd: 69 },
  { id: "enterprise", name: "Enterprise (50 seats — $249/mo)", seats: 50, monthlyPriceUsd: 249 },
] as const;

export const DEFAULT_BILLING_RETURN_ORIGIN = "https://acrlogic.com";
export const WEB_APP_MANAGER_URL = "https://acrlogic.com/browser-extension-manager";
export const WEB_APP_DASHBOARD_URL = "https://acrlogic.com/browser-extension-manager/dashboard";
export const WEB_APP_BILLING_URL = "https://acrlogic.com/browser-extension-manager/dashboard/billing";
export const WEB_APP_PRICING_URL = "https://acrlogic.com/browser-extension-manager/pricing";

export function isAllowedCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.toLowerCase() === "checkout.stripe.com" &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function isAllowedBillingPortalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.toLowerCase() === "billing.stripe.com" &&
      !url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function buildBillingReturnUrls(origin = DEFAULT_BILLING_RETURN_ORIGIN): {
  successUrl: string;
  cancelUrl: string;
  portalReturnUrl: string;
} {
  const base = origin.replace(/\/+$/, "");
  return {
    successUrl: `${base}/browser-extension-manager/dashboard/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${base}/browser-extension-manager/dashboard/billing/canceled`,
    portalReturnUrl: `${base}/browser-extension-manager/dashboard/billing`,
  };
}
