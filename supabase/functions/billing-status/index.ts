import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { handleCorsPreflight, jsonResponse, methodNotAllowed } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { requireAdminContext, requireApiKey } from "../_shared/auth.ts";
import {
  getStripePriceOverrides,
  resolvePlanCatalog,
} from "../_shared/stripeBilling.ts";

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return methodNotAllowed();

  const apiKeyErr = requireApiKey(req);
  if (apiKeyErr) return apiKeyErr;

  const supabaseAdmin = createSupabaseAdmin();
  const authRes = await requireAdminContext(req, supabaseAdmin);
  if (!authRes.ok) return authRes.response;

  const { data: billingCtx, error: ctxErr } = await supabaseAdmin.rpc("rpc_get_org_billing_context", {
    p_admin_id: authRes.admin.id,
  });
  if (ctxErr || !billingCtx || !billingCtx.ok) {
    return jsonResponse(Number(billingCtx?.http_status) || 500, {
      ok: false,
      error: billingCtx?.error ?? "Failed to load billing status",
    });
  }

  return jsonResponse(200, {
    ok: true,
    billing: billingCtx,
    plans: resolvePlanCatalog(getStripePriceOverrides()),
  });
});
