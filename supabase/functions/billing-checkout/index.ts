import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { handleCorsPreflight, jsonResponse, methodNotAllowed } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { requireAdminContext, requireApiKey } from "../_shared/auth.ts";
import {
  buildCheckoutReturnUrls,
  createStripeClient,
  getStripePriceOverrides,
  resolvePlanByInput,
} from "../_shared/stripeBilling.ts";

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return methodNotAllowed();

  const apiKeyErr = requireApiKey(req);
  if (apiKeyErr) return apiKeyErr;

  const supabaseAdmin = createSupabaseAdmin();
  const authRes = await requireAdminContext(req, supabaseAdmin, { requirePrimary: true });
  if (!authRes.ok) return authRes.response;
  const admin = authRes.admin;

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse(400, { ok: false, error: "Invalid request payload" });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { ok: false, error: "Invalid JSON payload" });
  }

  const plan = resolvePlanByInput({
    planId: body.planId ?? body.plan_id,
    priceId: body.priceId ?? body.price_id,
    priceOverrides: getStripePriceOverrides(),
  });
  if (!plan) {
    return jsonResponse(400, { ok: false, error: "Unknown or unallowlisted subscription plan" });
  }

  const quantity =
    body.quantity === undefined
      ? 1
      : typeof body.quantity === "number" && Number.isInteger(body.quantity) && body.quantity >= 1 && body.quantity <= 100
        ? body.quantity
        : null;
  if (quantity === null) {
    return jsonResponse(400, { ok: false, error: "quantity must be an integer between 1 and 100" });
  }

  const trialDays =
    body.trialDays === undefined || body.trialDays === 0
      ? undefined
      : body.trialDays === 14
        ? 14
        : null;
  if (trialDays === null) {
    return jsonResponse(400, { ok: false, error: "trialDays must be 0 or 14" });
  }

  const stripe = createStripeClient();
  if (!stripe) {
    return jsonResponse(503, { ok: false, error: "Stripe secret key is not configured" });
  }

  const { data: billingCtx, error: ctxErr } = await supabaseAdmin.rpc("rpc_get_org_billing_context", {
    p_admin_id: admin.id,
  });
  if (ctxErr || !billingCtx || !billingCtx.ok) {
    return jsonResponse(Number(billingCtx?.http_status) || 500, {
      ok: false,
      error: billingCtx?.error ?? "Failed to load organisation billing context",
    });
  }

  const existingStatus = String(billingCtx.subscription_status ?? "");
  if (
    billingCtx.stripe_subscription_id &&
    (existingStatus === "active" || existingStatus === "trialing")
  ) {
    return jsonResponse(409, {
      ok: false,
      code: "ALREADY_SUBSCRIBED",
      error: "Organisation already has an active subscription. Use Customer Portal to switch plans or manage billing.",
    });
  }

  let customerId =
    typeof billingCtx.stripe_customer_id === "string" && billingCtx.stripe_customer_id.startsWith("cus_")
      ? billingCtx.stripe_customer_id
      : null;

  if (!customerId) {
    const customer = await stripe.customers.create(
      {
        email: admin.email,
        name: admin.organisation_name || undefined,
        metadata: {
          organisation_id: admin.organisation_id,
          created_by_admin_id: admin.id,
        },
      },
      {
        idempotencyKey: `cust_${admin.organisation_id}`,
      },
    );

    const { data: bindRes, error: bindErr } = await supabaseAdmin.rpc("rpc_bind_org_stripe_customer", {
      p_admin_id: admin.id,
      p_stripe_customer_id: customer.id,
    });
    if (bindErr || !bindRes?.ok) {
      return jsonResponse(500, { ok: false, error: "Failed to persist Stripe customer binding" });
    }
    customerId = String(bindRes.stripe_customer_id ?? customer.id);
  }

  const { successUrl, cancelUrl } = buildCheckoutReturnUrls(body.successUrl, body.cancelUrl);
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const totalSeats = plan.seats * quantity;

  const session = await stripe.checkout.sessions.create(
    {
      customer: customerId,
      mode: "subscription",
      line_items: [{ price: plan.priceId, quantity }],
      allow_promotion_codes: true,
      client_reference_id: admin.organisation_id,
      metadata: {
        organisation_id: admin.organisation_id,
        organizationId: admin.organisation_id,
        planId: plan.id,
        tier: plan.tier,
        seats: String(totalSeats),
        seatLimit: String(totalSeats),
      },
      subscription_data: {
        metadata: {
          organisation_id: admin.organisation_id,
          organizationId: admin.organisation_id,
          planId: plan.id,
          tier: plan.tier,
          seats: String(totalSeats),
          seatLimit: String(totalSeats),
        },
        ...(trialDays ? { trial_period_days: trialDays } : {}),
      },
      success_url: successUrl,
      cancel_url: cancelUrl,
    },
    {
      idempotencyKey: `checkout_${admin.organisation_id}_${plan.priceId}_${quantity}_${minuteBucket}`,
    },
  );

  return jsonResponse(200, {
    ok: true,
    url: session.url,
    session_id: session.id,
    plan: {
      id: plan.id,
      name: plan.name,
      tier: plan.tier,
      seats: totalSeats,
      priceId: plan.priceId,
    },
  });
});
