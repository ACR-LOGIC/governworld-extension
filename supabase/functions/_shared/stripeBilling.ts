import Stripe from "npm:stripe@18";
import {
  resolveSafeBillingReturnUrl,
  type PaidPlanId,
} from "./stripeBillingPure.ts";

export * from "./stripeBillingPure.ts";

export const STRIPE_API_VERSION = "2025-03-31.basil";

export const STRIPE_CRYPTO_PROVIDER = Stripe.createSubtleCryptoProvider();

export function createStripeClient(): Stripe | null {
  const key = Deno.env.get("STRIPE_SECRET_KEY")?.trim();
  if (!key) return null;
  return new Stripe(key, {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion,
    httpClient: Stripe.createFetchHttpClient(),
  });
}

export function getStripePriceOverrides(): Partial<Record<PaidPlanId, string>> {
  return {
    starter: Deno.env.get("STRIPE_PRICE_STARTER")?.trim() || undefined,
    growth: Deno.env.get("STRIPE_PRICE_GROWTH")?.trim() || undefined,
    enterprise: Deno.env.get("STRIPE_PRICE_ENTERPRISE")?.trim() || undefined,
  };
}

export function buildCheckoutReturnUrls(requestedSuccess: unknown, requestedCancel: unknown): {
  successUrl: string;
  cancelUrl: string;
} {
  const rawSuccess = resolveSafeBillingReturnUrl(
    requestedSuccess,
    "/browser-extension-manager/dashboard/billing/success",
  );
  const successUrlObj = new URL(rawSuccess);
  if (!successUrlObj.searchParams.has("session_id")) {
    successUrlObj.searchParams.set("session_id", "CHECKOUT_SESSION_ID_PLACEHOLDER");
  }
  const successUrl = successUrlObj
    .toString()
    .replace("CHECKOUT_SESSION_ID_PLACEHOLDER", "{CHECKOUT_SESSION_ID}");
  const cancelUrl = resolveSafeBillingReturnUrl(
    requestedCancel,
    "/browser-extension-manager/dashboard/billing/canceled",
  );
  return { successUrl, cancelUrl };
}
