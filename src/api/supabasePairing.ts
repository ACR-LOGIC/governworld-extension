// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Supabase 8-digit organizational pairing & seat lifecycle client.
 * Grounded directly in the Supabase Edge Function contracts:
 * - /functions/v1/pairing-code-redeem
 * - /functions/v1/policy-deliver
 * - /functions/v1/seat-unpair
 */

import {
  getInstallationId,
  isTrustedPolicyPublicKeyConfigured,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
  validateSupabaseUrl,
} from "./config.js";
import { GovernWorldApiClient } from "./client.js";
import { detectBrowserFamily } from "../shared/browserFamily.js";
import {
  enterLapsedSubscriptionContinuity,
  buildDuplicateBrowserConflictMessage,
  computeDeviceActivationHash,
  computeUserEmailHash,
  STORAGE_KEY_LIFECYCLE_STATE,
  unlinkAndResetToDefaults,
} from "../shared/multiBrowserLicensing.js";
import {
  clearPairingState,
  loadPairingState,
  savePairingState,
} from "../shared/settings.js";
import { loadEnterprisePolicy } from "../shared/enterprisePolicy.js";
import {
  loadLastAppliedManagedPolicy,
  loadManagementEnrollment,
  saveAppliedManagedPolicy,
  saveManagementEnrollment,
  verifyAndValidateManagedPolicy,
  type ManagedPolicyEnvelope,
  type ManagementEnrollment,
} from "../shared/managedPolicy.js";

export const STORAGE_KEY_SUPABASE_SEAT_SESSION = "gw_supabase_seat_session";
export const EIGHT_DIGIT_PAIRING_CODE_RE = /^\d{8}$/;

export interface SupabaseSeatSession {
  token: string;
  expiresAt?: string;
}

export interface SupabasePairingRedeemResult {
  ok: boolean;
  pairingState: "local_only" | "redeeming" | "paired" | "paired_offline";
  organisationId?: string;
  organisationName?: string;
  seatId?: string;
  unlocked?: boolean;
  policyVersion?: number;
  conflict?: boolean;
  browserFamily?: string;
  error?: string;
}

export interface SupabasePairingStatusSnapshot {
  pairingState: "local_only" | "redeeming" | "paired" | "paired_offline";
  owningBackend: "supabase" | "azure" | null;
  organisationId?: string;
  organisationName?: string;
  seatId?: string;
  unlocked?: boolean;
  policyId?: string;
  policyVersion?: number;
  policyEnforced?: boolean;
  lastHeartbeatAt?: string;
  error?: string;
}

export function isValidEightDigitPairingCode(raw: string): boolean {
  return EIGHT_DIGIT_PAIRING_CODE_RE.test(raw.trim());
}

export async function loadSupabaseSeatSession(): Promise<SupabaseSeatSession | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY_SUPABASE_SEAT_SESSION);
    // eslint-disable-next-line security/detect-object-injection
    const entry = raw[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Partial<SupabaseSeatSession> | undefined;
    if (!entry || typeof entry !== "object" || typeof entry.token !== "string" || !entry.token.trim()) {
      return null;
    }
    return {
      token: entry.token.trim(),
      ...(typeof entry.expiresAt === "string" ? { expiresAt: entry.expiresAt } : {}),
    };
  } catch {
    return null;
  }
}

export async function saveSupabaseSeatSession(session: SupabaseSeatSession): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local && session.token.trim()) {
    await chrome.storage.local.set({
      [STORAGE_KEY_SUPABASE_SEAT_SESSION]: {
        token: session.token.trim(),
        ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
      },
    });
  }
}

export async function clearSupabaseSeatSession(): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.remove(STORAGE_KEY_SUPABASE_SEAT_SESSION);
  }
}

function getValidatedSupabaseOrigin(): string | null {
  const check = validateSupabaseUrl(SUPABASE_URL);
  return check.valid && check.normalizedUrl ? check.normalizedUrl : null;
}

/**
 * Redeems an 8-digit pairing code against `/functions/v1/pairing-code-redeem`,
 * cryptographically verifies the signed policy envelope before persisting any
 * management state, and binds the host browser instance to the seat.
 */
export async function redeemSupabasePairingCode(params: {
  code: string;
  email?: string;
  confirmReplace?: boolean;
  trustedKey?: JsonWebKey | CryptoKey;
}): Promise<SupabasePairingRedeemResult> {
  if (!isTrustedPolicyPublicKeyConfigured(params.trustedKey)) {
    return {
      ok: false,
      pairingState: "local_only",
      error: "Managed mode isn't set up yet, so pairing can't start. Ask your administrator to finish setting it up, then try again. Your protection keeps working on this device in the meantime.",
    };
  }

  const code = params.code.trim();
  if (!isValidEightDigitPairingCode(code)) {
    return {
      ok: false,
      pairingState: "local_only",
      error: "Enter the 8-digit pairing code from your administrator.",
    };
  }

  const supabaseOrigin = getValidatedSupabaseOrigin();
  if (!supabaseOrigin) {
    return {
      ok: false,
      pairingState: "local_only",
      error: "Pairing isn't available right now. Check your connection and try again, or ask your administrator for help.",
    };
  }

  try {
    const installationId = await getInstallationId();
    const detected = detectBrowserFamily();
    const emailVal = params.email?.trim().toLowerCase() ?? "";
    const userEmailHash = emailVal ? await computeUserEmailHash(supabaseOrigin, emailVal) : undefined;
    const deviceActivationHash = userEmailHash
      ? await computeDeviceActivationHash(userEmailHash, detected.family, installationId)
      : undefined;

    const requestBody = {
      code,
      installation_id: installationId,
      browser_family: detected.family,
      ...(userEmailHash ? { user_email_hash: userEmailHash } : {}),
      ...(deviceActivationHash ? { device_activation_hash: deviceActivationHash } : {}),
      ...(params.confirmReplace ? { confirm_replace: true } : {}),
    };

    const client = new GovernWorldApiClient(supabaseOrigin);
    const res = await client.post(
      "/functions/v1/pairing-code-redeem",
      requestBody,
      { headers: { apikey: SUPABASE_PUBLISHABLE_KEY }, timeoutMs: 10_000 }
    );

    if (!res.ok) {
      const statusCode = res.error.status_code;
      if (statusCode === 409) {
        const bf = detected.family;
        return {
          ok: false,
          conflict: true,
          browserFamily: bf,
          pairingState: "local_only",
          error: res.error.user_message || buildDuplicateBrowserConflictMessage(detected.family),
        };
      }
      return {
        ok: false,
        pairingState: "local_only",
        error: res.error.user_message || "That code could not be accepted",
      };
    }

    const data = (res.data ?? {}) as {
      ok?: boolean;
      code?: string;
      browser_family?: string;
      error?: string;
      organisation_id?: string;
      organisation_name?: string;
      seat_id?: string;
      unlocked?: boolean;
      unlocked_features?: string[];
      seat_session_token?: string;
      session_expires_at?: string;
      policy_envelope?: ManagedPolicyEnvelope | null;
      policy_version?: number;
    } | null;

    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        pairingState: "local_only",
        error: data?.error || "That code could not be accepted",
      };
    }

    const orgId = typeof data.organisation_id === "string" ? data.organisation_id.trim() : "";
    const seatId = typeof data.seat_id === "string" ? data.seat_id.trim() : "";
    const seatToken = typeof data.seat_session_token === "string" ? data.seat_session_token.trim() : "";
    if (!orgId || !seatId || !seatToken) {
      return {
        ok: false,
        pairingState: "local_only",
        error: "Pairing didn't finish — the response was incomplete. Try again, or ask your administrator for a new code.",
      };
    }

    const orgName = typeof data.organisation_name === "string" && data.organisation_name.trim()
      ? data.organisation_name.trim()
      : "Organization";
    const orgEmailHash = emailVal ? await computeUserEmailHash(orgId, emailVal) : userEmailHash;
    const orgActivationHash = orgEmailHash
      ? await computeDeviceActivationHash(orgEmailHash, detected.family, installationId)
      : undefined;

    const unlockedFeatures = Array.isArray(data.unlocked_features)
      ? data.unlocked_features.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      : [];

    const enrollment: ManagementEnrollment = {
      organization_id: orgId,
      organization_name: orgName,
      employee_id: seatId,
      seat_id: seatId,
      ...(emailVal ? { employee_email: emailVal } : {}),
      ...(orgEmailHash ? { user_email_hash: orgEmailHash } : {}),
      browser_family: detected.family,
      ...(orgActivationHash ? { device_activation_hash: orgActivationHash } : {}),
      ...(unlockedFeatures.length > 0 ? { unlocked_features: unlockedFeatures } : {}),
      device_id: installationId,
      enrolled_at: new Date().toISOString(),
      management_mode: "MANAGE",
    };

    if (!data.policy_envelope) {
      return {
        ok: false,
        pairingState: "local_only",
        error: "Pairing didn't finish — your organization's settings weren't included. Ask your administrator to check the setup, then try again.",
      };
    }

    const verification = await verifyAndValidateManagedPolicy(
      data.policy_envelope,
      enrollment,
      null,
      Date.now(),
      params.trustedKey,
    );
    if (!verification.valid || !verification.policy) {
      return {
        ok: false,
        pairingState: "local_only",
        error: verification.reason || "Pairing didn't finish — your organization's settings couldn't be verified as genuine. Ask your administrator to check the setup, then try again.",
      };
    }

    await saveSupabaseSeatSession({
      token: seatToken,
      ...(typeof data.session_expires_at === "string" ? { expiresAt: data.session_expires_at } : {}),
    });
    await saveAppliedManagedPolicy(verification.policy);
    await saveManagementEnrollment(enrollment);
    await savePairingState({
      status: "paired",
      seat_id: seatId,
      organisation_id: orgId,
      organisation_name: orgName,
      unlocked: Boolean(data.unlocked),
      session_ref: seatId,
      owning_backend: "supabase",
      conflict_state: null,
    });

    return {
      ok: true,
      pairingState: "paired",
      organisationId: orgId,
      organisationName: orgName,
      seatId,
      unlocked: Boolean(data.unlocked),
      policyVersion: verification.policy.policy_version,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      pairingState: "local_only",
      error: err instanceof Error ? err.message : "Pairing didn't finish. Check your connection and try again, or ask your administrator for help.",
    };
  }
}

/**
 * Fetches the active signed policy envelope via `/functions/v1/policy-deliver`.
 */
export async function fetchSupabaseManagedPolicy(): Promise<
  | { ok: true; envelope: ManagedPolicyEnvelope }
  | { ok: false; lapsed?: boolean; revoked?: boolean; error: string }
> {
  const supabaseOrigin = getValidatedSupabaseOrigin();
  if (!supabaseOrigin) {
    return { ok: false, error: "Your organization's settings can't be reached right now. Check your connection; if it keeps happening, ask your administrator for help." };
  }
  const session = await loadSupabaseSeatSession();
  if (!session?.token) {
    return { ok: false, error: "This device isn't paired yet. Ask your administrator for a pairing code to get started." };
  }
  const client = new GovernWorldApiClient(supabaseOrigin);
  const installationId = await getInstallationId();
  const res = await client.post(
    "/functions/v1/policy-deliver",
    { installation_id: installationId },
    { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "x-seat-session": session.token }, timeoutMs: 8000 }
  );

  if (!res.ok) {
    const statusCode = res.error.status_code;
    if (statusCode === 402) {
      await enterLapsedSubscriptionContinuity();
      return { ok: false, lapsed: true, error: res.error.user_message || "Your organization's subscription has lapsed. Ask your administrator to renew it; your current settings stay in place meanwhile." };
    }
    if (statusCode === 410 || statusCode === 401) {
      await unlinkAndResetToDefaults();
      return { ok: false, revoked: true, error: res.error.user_message || "This device's pairing was removed or replaced by your administrator. Ask your administrator if you need to pair again." };
    }
    return { ok: false, error: res.error.user_message || `HTTP ${statusCode}` };
  }

  const body = (res.data ?? {}) as {
    ok?: boolean;
    policy_envelope?: ManagedPolicyEnvelope | null;
    error?: string;
  } | null;

  if (!body?.ok || !body.policy_envelope) {
    return { ok: false, error: body?.error || "Policy delivery failed." };
  }
  return { ok: true, envelope: body.policy_envelope };
}

/**
 * Computes current Supabase pairing status from persisted fail-closed state.
 */
export async function getSupabasePairingStatus(): Promise<SupabasePairingStatusSnapshot> {
  const pairing = await loadPairingState();
  const enrollment = await loadManagementEnrollment();
  const lastApplied = await loadLastAppliedManagedPolicy();
  const enterprisePolicy = await loadEnterprisePolicy();

  let lastHeartbeatAt: string | undefined;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const raw = await chrome.storage.local.get(STORAGE_KEY_LIFECYCLE_STATE);
      // eslint-disable-next-line security/detect-object-injection
      const lifecycle = raw[STORAGE_KEY_LIFECYCLE_STATE] as { last_heartbeat_at?: unknown } | undefined;
      if (lifecycle && typeof lifecycle.last_heartbeat_at === "string") {
        lastHeartbeatAt = lifecycle.last_heartbeat_at;
      }
    } catch {
      // Ignore lifecycle read error
    }
  }

  const isPaired =
    pairing.status === "paired" ||
    pairing.status === "paired_offline" ||
    Boolean(enrollment && enrollment.management_mode === "MANAGE");

  if (!isPaired) {
    return {
      pairingState: "local_only",
      owningBackend: null,
      policyEnforced: false,
    };
  }

  return {
    pairingState: pairing.status === "local_only" ? "paired" : pairing.status,
    owningBackend: pairing.owning_backend ?? "supabase",
    ...(pairing.organisation_id || enrollment?.organization_id
      ? { organisationId: pairing.organisation_id ?? enrollment?.organization_id }
      : {}),
    ...(pairing.organisation_name || enrollment?.organization_name
      ? { organisationName: pairing.organisation_name ?? enrollment?.organization_name }
      : {}),
    ...(pairing.seat_id || enrollment?.seat_id ? { seatId: pairing.seat_id ?? enrollment?.seat_id } : {}),
    unlocked: pairing.unlocked,
    ...(lastApplied?.policy_id ? { policyId: lastApplied.policy_id } : {}),
    ...(lastApplied?.policy_version ? { policyVersion: lastApplied.policy_version } : {}),
    policyEnforced: enterprisePolicy.managed && enterprisePolicy.valid,
    ...(lastHeartbeatAt ? { lastHeartbeatAt } : {}),
  };
}

/**
 * Enforces non-reversible local admin lock on SUPABASE_PAIR_UNPAIR requests.
 * Unpairing while managed requires administrator-side revocation.
 */
export async function unpairSupabaseSeat(): Promise<SupabasePairingStatusSnapshot> {
  const pairing = await loadPairingState();
  const enrollment = await loadManagementEnrollment();
  const enterprisePolicy = await loadEnterprisePolicy();
  const isManaged =
    pairing.status === "paired" ||
    pairing.status === "paired_offline" ||
    enrollment?.management_mode === "MANAGE" ||
    Boolean(enrollment?.organization_id) ||
    enterprisePolicy.managed;

  if (isManaged) {
    const status = await getSupabasePairingStatus();
    return {
      ...status,
      error: "Only your administrator can unpair this device. Ask your administrator to remove it if it should no longer be managed.",
    };
  }

  await clearSupabaseSeatSession();
  await clearPairingState();
  return await getSupabasePairingStatus();
}

/**
 * Notifies `/functions/v1/seat-unpair` when tearing down a Supabase seat session.
 */
export async function requestSupabaseServerUnpair(
  installationId: string,
  sessionToken: string,
): Promise<{ ok: boolean; error?: string }> {
  const supabaseOrigin = getValidatedSupabaseOrigin();
  if (!supabaseOrigin) {
    return { ok: false, error: "Supabase endpoint is unavailable." };
  }
  const client = new GovernWorldApiClient(supabaseOrigin);
  const res = await client.post(
    "/functions/v1/seat-unpair",
    { installation_id: installationId },
    { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "x-seat-session": sessionToken }, timeoutMs: 8000 }
  );
  if (!res.ok) {
    return { ok: false, error: res.error.user_message || `HTTP ${res.error.status_code}` };
  }
  return { ok: true };
}
