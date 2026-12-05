import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type Stripe from "npm:stripe@18";
import { jsonResponse, methodNotAllowed } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { isNonZeroUuid } from "../_shared/crypto.ts";
import {
  createStripeClient,
  extractCancelAtPeriodEnd,
  extractCurrentPeriodEndIso,
  extractSubscriptionIdFromInvoice,
  getStripePriceOverrides,
  mapStripeSubscriptionStatus,
  resolvePlanFromPriceId,
  sanitizeHostedInvoiceUrl,
  STRIPE_CRYPTO_PROVIDER,
  unixSecondsToIso,
} from "../_shared/stripeBilling.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractCustomerId(value: unknown): string | null {
  if (typeof value === "string" && value.startsWith("cus_")) return value;
  const obj = asRecord(value);
  if (obj && typeof obj.id === "string" && obj.id.startsWith("cus_")) return obj.id;
  return null;
}

function extractOrgUuid(metadata: Record<string, unknown> | null, clientRef?: unknown): string | null {
  if (metadata && isNonZeroUuid(metadata.organisation_id)) return metadata.organisation_id;
  if (metadata && isNonZeroUuid(metadata.organization_id)) return metadata.organization_id;
  if (metadata && isNonZeroUuid(metadata.organizationId)) return metadata.organizationId;
  if (isNonZeroUuid(clientRef)) return clientRef;
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return methodNotAllowed();

  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET")?.trim();
  if (!webhookSecret) {
    return jsonResponse(503, { ok: false, error: "Stripe webhook secret is not configured" });
  }

  const signature = req.headers.get("stripe-signature")?.trim();
  if (!signature) {
    return jsonResponse(400, { ok: false, error: "Missing Stripe-Signature header" });
  }

  const stripe = createStripeClient();
  if (!stripe) {
    return jsonResponse(503, { ok: false, error: "Stripe secret key is not configured" });
  }

  const rawBody = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      rawBody,
      signature,
      webhookSecret,
      undefined,
      STRIPE_CRYPTO_PROVIDER,
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Signature verification failed";
    return jsonResponse(400, { ok: false, error: `Webhook Error: ${message}` });
  }

  const priceOverrides = getStripePriceOverrides();
  const dataObj = asRecord(event.data?.object);
  const metadata = asRecord(dataObj?.metadata);

  let organisationId: string | null = extractOrgUuid(metadata, dataObj?.client_reference_id);
  let stripeCustomerId: string | null = extractCustomerId(dataObj?.customer);
  let stripeSubscriptionId: string | null = null;
  let stripePriceId: string | null = null;
  let billingTier: string | null = null;
  let paidSeatCount: number | null = null;
  let subscriptionStatus: string | null = null;
  let currentPeriodEnd: string | null = null;
  let cancelAtPeriodEnd: boolean | null = null;
  let trialEndsAt: string | null = null;
  let hostedInvoiceUrl: string | null = null;
  let authoritative = false;

  const hydrateFromSubscription = (sub: Stripe.Subscription) => {
    const subRecord = sub as unknown as Record<string, unknown>;
    const subMeta = asRecord(sub.metadata);
    organisationId = organisationId ?? extractOrgUuid(subMeta);
    stripeCustomerId = stripeCustomerId ?? extractCustomerId(sub.customer);
    stripeSubscriptionId = sub.id;
    const firstItem = sub.items?.data?.[0];
    stripePriceId = firstItem?.price?.id ?? null;
    const qty = firstItem?.quantity ?? 1;
    const resolved = resolvePlanFromPriceId(stripePriceId, subMeta ?? metadata, qty, priceOverrides);
    billingTier = resolved.tier;
    paidSeatCount = resolved.seats;
    subscriptionStatus = mapStripeSubscriptionStatus(sub.status);
    currentPeriodEnd = extractCurrentPeriodEndIso(subRecord);
    cancelAtPeriodEnd = extractCancelAtPeriodEnd(subRecord);
    trialEndsAt = unixSecondsToIso(sub.trial_end);
  };

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded" ||
    event.type === "checkout.session.async_payment_failed"
  ) {
    const session = event.data.object as Stripe.Checkout.Session;
    const subId = typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id ?? null;
    stripeSubscriptionId = subId;

    if (event.type === "checkout.session.completed" && session.payment_status === "unpaid") {
      // Delayed payment method (ACH/SEPA): await async_payment_succeeded or invoice.paid before activating.
      subscriptionStatus = "incomplete";
    }

    if (subId && event.type !== "checkout.session.async_payment_failed") {
      try {
        const freshSub = await stripe.subscriptions.retrieve(subId);
        hydrateFromSubscription(freshSub);
        authoritative = true;
      } catch {
        // Fallback to Checkout session line_items / metadata if retrieve fails transiently
      }
    }

    if (!authoritative && event.type !== "checkout.session.async_payment_failed") {
      try {
        const expanded = await stripe.checkout.sessions.retrieve(session.id, {
          expand: ["line_items"],
        });
        const firstLine = expanded.line_items?.data?.[0];
        if (firstLine?.price?.id) {
          stripePriceId = firstLine.price.id;
          const resolved = resolvePlanFromPriceId(
            stripePriceId,
            metadata,
            firstLine.quantity ?? 1,
            priceOverrides,
          );
          billingTier = resolved.tier;
          paidSeatCount = resolved.seats;
        }
      } catch {
        const resolved = resolvePlanFromPriceId(null, metadata, 1, priceOverrides);
        if (resolved.tier !== "free") {
          billingTier = resolved.tier;
          paidSeatCount = resolved.seats;
        }
      }
      if (!subscriptionStatus) {
        subscriptionStatus = session.payment_status === "unpaid" ? "incomplete" : "active";
      }
    }
  } else if (event.type.startsWith("customer.subscription.")) {
    const eventSub = event.data.object as Stripe.Subscription;
    stripeSubscriptionId = eventSub.id;
    try {
      const freshSub = await stripe.subscriptions.retrieve(eventSub.id);
      hydrateFromSubscription(freshSub);
      authoritative = true;
    } catch {
      hydrateFromSubscription(eventSub);
    }
  } else if (event.type.startsWith("invoice.")) {
    const invoice = event.data.object as Stripe.Invoice;
    hostedInvoiceUrl = sanitizeHostedInvoiceUrl(invoice.hosted_invoice_url);
    stripeSubscriptionId = extractSubscriptionIdFromInvoice(
      invoice as unknown as Record<string, unknown>,
    );
    if (stripeSubscriptionId) {
      try {
        const freshSub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
        hydrateFromSubscription(freshSub);
        authoritative = true;
      } catch {
        // Proceed with invoice payload fields
      }
    }
    if (!currentPeriodEnd) {
      const linePeriodEnd = invoice.lines?.data?.[0]?.period?.end;
      currentPeriodEnd = unixSecondsToIso(linePeriodEnd);
    }
  }

  const supabaseAdmin = createSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc("rpc_process_stripe_billing_event", {
    p_event_id: event.id,
    p_event_type: event.type,
    p_stripe_created: event.created,
    p_organisation_id: organisationId,
    p_stripe_customer_id: stripeCustomerId,
    p_stripe_subscription_id: stripeSubscriptionId,
    p_stripe_price_id: stripePriceId,
    p_billing_tier: billingTier,
    p_paid_seat_count: paidSeatCount,
    p_subscription_status: subscriptionStatus,
    p_current_period_end: currentPeriodEnd,
    p_cancel_at_period_end: cancelAtPeriodEnd,
    p_trial_ends_at: trialEndsAt,
    p_hosted_invoice_url: hostedInvoiceUrl,
    p_grace_days: 7,
    p_authoritative: authoritative,
  });

  if (error) {
    console.error("rpc_process_stripe_billing_event error:", error.message);
    return jsonResponse(500, { ok: false, error: "Billing event persistence failed" });
  }

  if (data && data.unmatched === true) {
    // Unmatched events (e.g. non-GovernWorld Stripe activity) should not fail webhook delivery endlessly.
    return jsonResponse(200, { received: true, unmatched: true, event_id: event.id });
  }

  return jsonResponse(200, { received: true, ...(asRecord(data) ?? {}) });
});
