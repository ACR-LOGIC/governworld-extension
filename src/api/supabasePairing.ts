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
} from "../shared/multiBrowserLicensing.js";
import {
  clearPairingState,
  loadPairingState,
  PAIRING_STATE_KEY,
  savePairingState,
} from "../shared/settings.js";
import { loadEnterprisePolicy } from "../shared/enterprisePolicy.js";
import {
  loadLastAppliedManagedPolicy,
  loadManagementEnrollment,
  saveAppliedManagedPolicy,
  saveManagementEnrollment,
  STORAGE_KEY_ENROLLMENT,
  STORAGE_KEY_MANAGED_POLICY,
  verifyAndValidateManagedPolicy,
  type ManagedPolicyEnvelope,
  type ManagementEnrollment,
} from "../shared/managedPolicy.js";

export const STORAGE_KEY_SUPABASE_SEAT_SESSION = "gw_supabase_seat_session";
export const EIGHT_DIGIT_PAIRING_CODE_RE = /^\d{8}$/;

export interface SupabaseSeatSession {
  token: string;
  /** Mandatory, bounded expiry: a seat credential is never immortal. */
  expiresAt: string;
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

/**
 * Seat-session storage (H3 decision): the seat token is a device credential
 * kept in `chrome.storage.local` — extension-private storage, never synced,
 * never sent anywhere except the pinned Supabase origin (or the admin-
 * configured local proxy, which is a trusted component: it receives the
 * `x-seat-session` header exactly as the direct request would carry it; see
 * docs/guide/operating-modes.md). It is not encrypted at rest beyond the
 * browser profile's own storage protections; anyone with full profile
 * access can read it, which is why it is short-lived, rotatable, and bound
 * server-side to this installation. An expired token is never sent and
 * never unlinks the seat: the last signed policy stays enforced and the
 * administrator re-pairs or revokes through a signed policy.
 */
export type SupabaseSeatSessionState =
  | { state: "none"; session: null }
  | { state: "active"; session: SupabaseSeatSession }
  | { state: "expired"; session: null; expiresAt?: string };

/** Rotate when this much (or less) of the session lifetime remains. */
export const SEAT_SESSION_ROTATE_BEFORE_MS = 60 * 60 * 1000;

/**
 * Hard ceiling on seat-session lifetime (server issues ~4h; policy
 * envelopes are 7d). Missing, unparseable, past, or farther-out expiry is
 * not a usable credential — otherwise a legacy/unsigned record or a
 * far-future server claim would make the token effectively immortal and
 * rotation would never fire.
 */
export const SEAT_SESSION_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SEAT_SESSION_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Returns expiry epoch ms iff present, parseable, future, and bounded. */
export function boundedSeatSessionExpiryMs(value: unknown, nowMs = Date.now()): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms <= nowMs) return null;
  if (ms > nowMs + SEAT_SESSION_MAX_TTL_MS + SEAT_SESSION_CLOCK_SKEW_MS) return null;
  return ms;
}

async function loadRawSeatSessionEntry(): Promise<Partial<SupabaseSeatSession> | undefined> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return undefined;
  try {
    const raw = await chrome.storage.local.get(STORAGE_KEY_SUPABASE_SEAT_SESSION);
    // eslint-disable-next-line security/detect-object-injection
    const entry = raw[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Partial<SupabaseSeatSession> | undefined;
    return entry && typeof entry === "object" ? entry : undefined;
  } catch {
    return undefined;
  }
}

export async function loadSupabaseSeatSessionState(
  nowMs = Date.now(),
): Promise<SupabaseSeatSessionState> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return { state: "none", session: null };
  }
  const entry = await loadRawSeatSessionEntry();
  if (!entry || typeof entry.token !== "string" || !entry.token.trim()) {
    return { state: "none", session: null };
  }
  // Missing/unparseable/past/far-future expiry fails closed as expired:
  // the token is never sent for heartbeat/policy use. (Rotation may still
  // rescue an unbounded-but-not-past legacy record; see rotateSeatSession.)
  if (boundedSeatSessionExpiryMs(entry.expiresAt, nowMs) === null) {
    return {
      state: "expired",
      session: null,
      ...(typeof entry.expiresAt === "string" ? { expiresAt: entry.expiresAt } : {}),
    };
  }
  return { state: "active", session: { token: entry.token.trim(), expiresAt: entry.expiresAt as string } };
}

export async function loadSupabaseSeatSession(): Promise<SupabaseSeatSession | null> {
  const loaded = await loadSupabaseSeatSessionState();
  return loaded.state === "active" ? loaded.session : null;
}

/**
 * Persists the seat session. Throws when storage is unavailable or the
 * write fails — callers must fail closed rather than believe a credential
 * was stored when it was not (H3).
 */
export async function saveSupabaseSeatSession(session: SupabaseSeatSession): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    throw new Error("Extension storage is unavailable; the seat session was not saved.");
  }
  if (!session.token.trim()) {
    throw new Error("Refusing to save an empty seat session token.");
  }
  if (boundedSeatSessionExpiryMs(session.expiresAt) === null) {
    throw new Error("Refusing to save a seat session without a bounded future expiry.");
  }
  await chrome.storage.local.set({
    [STORAGE_KEY_SUPABASE_SEAT_SESSION]: {
      token: session.token.trim(),
      expiresAt: session.expiresAt,
    },
  });
}

export async function clearSupabaseSeatSession(): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.remove(STORAGE_KEY_SUPABASE_SEAT_SESSION);
  }
}

export type RotateSeatSessionResult =
  | { ok: true; rotated: boolean; session: SupabaseSeatSession }
  | { ok: false; reason: "none" | "expired" | "http" | "invalid-response" | "persist-failed" | "unavailable"; status?: number; error: string };

let rotateInFlight: Promise<RotateSeatSessionResult> | null = null;

/**
 * Rotates the seat session before expiry via `/functions/v1/session-rotate`
 * (H3). Single-flight: concurrent heartbeat/policy callers share one
 * request and are only released after the new token is persisted. Any
 * failure keeps the old stored token and never unlinks the seat or drops
 * the last signed policy.
 */
export function rotateSeatSession(options?: {
  nowMs?: number;
  force?: boolean;
}): Promise<RotateSeatSessionResult> {
  if (rotateInFlight) return rotateInFlight;
  const run = (async (): Promise<RotateSeatSessionResult> => {
    const nowMs = options?.nowMs ?? Date.now();
    const loaded = await loadSupabaseSeatSessionState(nowMs);
    if (loaded.state === "none") {
      return { ok: false, reason: "none", error: "This device isn't paired yet." };
    }
    // Unbounded legacy record (missing/unparseable/far-future expiry): not
    // usable for heartbeat/policy, but rotation is the rescue — present it
    // once to the rotate endpoint only and replace it with a bounded
    // credential. A finite past expiry is truly expired: never sent.
    let session: SupabaseSeatSession;
    let unboundedLegacy = false;
    if (loaded.state === "expired") {
      const raw = await loadRawSeatSessionEntry();
      const rawExpiryMs = typeof raw?.expiresAt === "string" ? Date.parse(raw.expiresAt) : Number.NaN;
      if (!raw || typeof raw.token !== "string" || !raw.token.trim() || (Number.isFinite(rawExpiryMs) && rawExpiryMs <= nowMs)) {
        return {
          ok: false,
          reason: "expired",
          error: "This device's seat session has expired. Your current settings stay in place; ask your administrator to re-pair this device.",
        };
      }
      unboundedLegacy = true;
      session = { token: raw.token.trim(), expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : "" };
    } else {
      session = loaded.session;
    }
    const expiresMs = Date.parse(session.expiresAt);
    if (!unboundedLegacy && !options?.force && expiresMs - nowMs > SEAT_SESSION_ROTATE_BEFORE_MS) {
      return { ok: true, rotated: false, session };
    }
    const supabaseOrigin = getValidatedSupabaseOrigin();
    if (!supabaseOrigin) {
      return { ok: false, reason: "unavailable", error: "Seat session rotation isn't available right now." };
    }
    const client = new GovernWorldApiClient(supabaseOrigin);
    const installationId = await getInstallationId();
    const res = await client.post(
      "/functions/v1/session-rotate",
      { installation_id: installationId },
      { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "x-seat-session": session.token }, timeoutMs: 8000 },
    );
    if (!res.ok) {
      // Keep the old token; never unlink on an unsigned failure (H5).
      return {
        ok: false,
        reason: "http",
        status: res.error.status_code,
        error: res.error.user_message || `HTTP ${res.error.status_code}`,
      };
    }
    const data = (res.data ?? {}) as {
      ok?: boolean;
      seat_session_token?: string;
      session_expires_at?: string;
    } | null;
    const nextToken = typeof data?.seat_session_token === "string" ? data.seat_session_token.trim() : "";
    const nextExpiresAt = typeof data?.session_expires_at === "string" ? data.session_expires_at : "";
    if (!data?.ok || !nextToken || boundedSeatSessionExpiryMs(nextExpiresAt, nowMs) === null) {
      return { ok: false, reason: "invalid-response", error: "Seat session rotation returned an incomplete response; the previous session was kept." };
    }
    const nextSession: SupabaseSeatSession = { token: nextToken, expiresAt: nextExpiresAt };
    const priorRaw = await loadRawSeatSessionEntry();
    try {
      // Persist before releasing single-flight waiters: no caller may use
      // (or believe in) a rotated token that is not durably stored.
      await saveSupabaseSeatSession(nextSession);
      const stored = await loadRawSeatSessionEntry();
      if (stored?.token !== nextSession.token || stored?.expiresAt !== nextSession.expiresAt) {
        throw new Error("The rotated seat session could not be verified in storage.");
      }
    } catch (err: unknown) {
      // Partial-persist rollback: a write that applied then threw (or a
      // readback mismatch) must not leave the new token half-believed;
      // restore the exact prior record (or its absence).
      let rollbackFailed = false;
      try {
        if (priorRaw) {
          await chrome.storage.local.set({ [STORAGE_KEY_SUPABASE_SEAT_SESSION]: priorRaw });
        } else {
          await chrome.storage.local.remove(STORAGE_KEY_SUPABASE_SEAT_SESSION);
        }
      } catch {
        rollbackFailed = true;
      }
      return {
        ok: false,
        reason: "persist-failed",
        error: `${err instanceof Error ? err.message : "The rotated seat session could not be saved; the previous session was kept."}${rollbackFailed ? " Restoring the previous session also failed; ask your administrator to re-pair this device." : ""}`,
      };
    }
    return { ok: true, rotated: true, session: nextSession };
  })();
  rotateInFlight = run;
  void run.finally(() => {
    if (rotateInFlight === run) rotateInFlight = null;
  }).catch(() => undefined);
  return run;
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
    const seatExpiresAt = typeof data.session_expires_at === "string" ? data.session_expires_at : "";
    if (!orgId || !seatId || !seatToken || boundedSeatSessionExpiryMs(seatExpiresAt) === null) {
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

    // H1: unsigned `unlocked` / `unlocked_features` in the redeem response
    // are ignored. Unlock authority lives only in the signed envelope's
    // settings.seatUnlocked / settings.unlockedFeatures.
    const enrollment: ManagementEnrollment = {
      organization_id: orgId,
      organization_name: orgName,
      employee_id: seatId,
      seat_id: seatId,
      ...(emailVal ? { employee_email: emailVal } : {}),
      ...(orgEmailHash ? { user_email_hash: orgEmailHash } : {}),
      browser_family: detected.family,
      ...(orgActivationHash ? { device_activation_hash: orgActivationHash } : {}),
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

    // Partial-persist rollback: snapshot every key redeem writes BEFORE
    // writing, verify by readback (some save helpers no-op silently when
    // storage is unavailable), and on any failure restore the exact prior
    // state — including a previous pairing being replaced — instead of
    // leaving policy/enrollment/pairing half-persisted.
    const persistKeys = [
      STORAGE_KEY_SUPABASE_SEAT_SESSION,
      STORAGE_KEY_MANAGED_POLICY,
      STORAGE_KEY_ENROLLMENT,
      PAIRING_STATE_KEY,
    ];
    let snapshot: Record<string, unknown>;
    try {
      if (typeof chrome === "undefined" || !chrome.storage?.local) {
        throw new Error("Extension storage is unavailable; the pairing was not saved.");
      }
      snapshot = await chrome.storage.local.get(persistKeys);
    } catch (err: unknown) {
      return {
        ok: false,
        pairingState: "local_only",
        error: err instanceof Error ? err.message : "Pairing didn't finish — this device could not save the pairing. Try again, or ask your administrator for help.",
      };
    }
    try {
      await saveSupabaseSeatSession({ token: seatToken, expiresAt: seatExpiresAt });
      await saveAppliedManagedPolicy(verification.policy);
      await saveManagementEnrollment(enrollment);
      await savePairingState({
        status: "paired",
        seat_id: seatId,
        organisation_id: orgId,
        organisation_name: orgName,
        // H1: never persist the unsigned unlock flag.
        unlocked: false,
        session_ref: seatId,
        owning_backend: "supabase",
        conflict_state: null,
      });
      const stored = await chrome.storage.local.get(persistKeys);
      // eslint-disable-next-line security/detect-object-injection
      const storedSession = stored[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Partial<SupabaseSeatSession> | undefined;
      // eslint-disable-next-line security/detect-object-injection
      const storedPolicy = stored[STORAGE_KEY_MANAGED_POLICY] as ManagedPolicyEnvelope | undefined;
      // eslint-disable-next-line security/detect-object-injection
      const storedEnrollment = stored[STORAGE_KEY_ENROLLMENT] as ManagementEnrollment | undefined;
      // eslint-disable-next-line security/detect-object-injection
      const storedPairing = stored[PAIRING_STATE_KEY] as { status?: unknown; seat_id?: unknown; organisation_id?: unknown } | undefined;
      if (
        storedSession?.token !== seatToken ||
        storedSession?.expiresAt !== seatExpiresAt ||
        storedPolicy?.policy_id !== verification.policy.policy_id ||
        storedPolicy?.policy_version !== verification.policy.policy_version ||
        storedPolicy?.policy_hash !== verification.policy.policy_hash ||
        storedEnrollment?.organization_id !== orgId ||
        storedEnrollment?.seat_id !== seatId ||
        storedPairing?.status !== "paired" ||
        storedPairing?.seat_id !== seatId ||
        storedPairing?.organisation_id !== orgId
      ) {
        throw new Error("Pairing didn't finish — this device could not verify the saved pairing. Try again, or ask your administrator for help.");
      }
    } catch (err: unknown) {
      let rollbackFailed = false;
      const restore: Record<string, unknown> = {};
      const remove: string[] = [];
      for (const key of persistKeys) {
        // eslint-disable-next-line security/detect-object-injection
        if (snapshot[key] === undefined) remove.push(key);
        // eslint-disable-next-line security/detect-object-injection
        else restore[key] = snapshot[key];
      }
      if (Object.keys(restore).length > 0) {
        try { await chrome.storage.local.set(restore); } catch { rollbackFailed = true; }
      }
      if (remove.length > 0) {
        try { await chrome.storage.local.remove(remove); } catch { rollbackFailed = true; }
      }
      return {
        ok: false,
        pairingState: "local_only",
        error: `${err instanceof Error ? err.message : "Pairing didn't finish — this device could not save the pairing. Try again, or ask your administrator for help."}${rollbackFailed ? " Restoring the previous pairing state also failed; ask your administrator for help." : ""}`,
      };
    }

    return {
      ok: true,
      pairingState: "paired",
      organisationId: orgId,
      organisationName: orgName,
      seatId,
      unlocked: verification.policy.settings.seatUnlocked === true,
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
  | { ok: false; lapsed?: boolean; unsignedSignal?: boolean; expired?: boolean; error: string }
> {
  const supabaseOrigin = getValidatedSupabaseOrigin();
  if (!supabaseOrigin) {
    return { ok: false, error: "Your organization's settings can't be reached right now. Check your connection; if it keeps happening, ask your administrator for help." };
  }
  // H3: rotate before expiry on the policy path; an expired session is
  // never sent and never unlinks the seat.
  const rotation = await rotateSeatSession();
  if (!rotation.ok && rotation.reason === "expired") {
    return { ok: false, expired: true, error: rotation.error };
  }
  const session = rotation.ok ? rotation.session : await loadSupabaseSeatSession();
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
      // H5: an unsigned HTTP signal never unlinks or drops the last signed
      // policy. There is no signed revocation/tombstone mechanism yet, so
      // fail closed, keep enforcing, and surface it for the administrator.
      return {
        ok: false,
        unsignedSignal: true,
        error: "Your organization's server reported this pairing as removed or expired, but that signal couldn't be verified as genuine, so your current settings stay in place. Ask your administrator to check the pairing.",
      };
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
    unlocked: enterprisePolicy.seatUnlocked === true,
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
