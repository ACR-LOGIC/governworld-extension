import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type Stripe from "npm:stripe@18";
import { handleCorsPreflight, jsonResponse, methodNotAllowed } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { requireAdminContext, requireApiKey } from "../_shared/auth.ts";
import {
  createStripeClient,
  resolveSafeBillingReturnUrl,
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

  let body: Record<string, unknown> = {};
  try {
    const rawText = await req.text();
    if (rawText.trim()) {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse(400, { ok: false, error: "Invalid request payload" });
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return jsonResponse(400, { ok: false, error: "Invalid JSON payload" });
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

  const customerId =
    typeof billingCtx.stripe_customer_id === "string" && billingCtx.stripe_customer_id.startsWith("cus_")
      ? billingCtx.stripe_customer_id
      : null;

  if (!customerId) {
    return jsonResponse(400, {
      ok: false,
      code: "NO_STRIPE_CUSTOMER",
      error: "No Stripe billing customer is linked to this organisation yet. Complete a plan checkout first.",
    });
  }

  const returnUrl = resolveSafeBillingReturnUrl(
    body.returnUrl ?? body.return_url,
    "/browser-extension-manager/dashboard/billing",
  );
  const requestedFlow = typeof body.flow === "string" ? body.flow.trim() : "";
  const subscriptionId =
    typeof billingCtx.stripe_subscription_id === "string" &&
    billingCtx.stripe_subscription_id.startsWith("sub_")
      ? billingCtx.stripe_subscription_id
      : null;

  let flowData: Stripe.BillingPortal.SessionCreateParams.FlowData | undefined;
  if (requestedFlow === "payment_method_update") {
    flowData = { type: "payment_method_update" };
  } else if (requestedFlow === "subscription_cancel" && subscriptionId) {
    flowData = {
      type: "subscription_cancel",
      subscription_cancel: { subscription: subscriptionId },
    };
  } else if (requestedFlow === "subscription_update" && subscriptionId) {
    flowData = {
      type: "subscription_update",
      subscription_update: { subscription: subscriptionId },
    };
  }

  const portalSession = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
    ...(flowData ? { flow_data: flowData } : {}),
  });

  return jsonResponse(200, {
    ok: true,
    url: portalSession.url,
  });
});
