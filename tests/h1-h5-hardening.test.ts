// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * H1–H5 hardening (Dec 28, 2026):
 * H1 unsigned unlock, H2 API host allowlist, H3 seat-token rotation,
 * H5 unsigned revocation/reset, H4 sandbox tri-state fail-closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PROD_API_URL, SUPABASE_URL, getApiUrl, validateApiUrl } from "../src/api/config.js";
import {
  fetchSupabaseManagedPolicy,
  loadSupabaseSeatSessionState,
  redeemSupabasePairingCode,
  rotateSeatSession,
  saveSupabaseSeatSession,
  STORAGE_KEY_SUPABASE_SEAT_SESSION,
} from "../src/api/supabasePairing.js";
import {
  canonicalizeManagedPolicyEnvelope,
  computeManagedPolicyContentHash,
  verifyAndValidateManagedPolicy,
  type ManagedPolicyEnvelope,
  type ManagedPolicySettings,
  type ManagementEnrollment,
} from "../src/shared/managedPolicy.js";
import { loadEnterprisePolicy } from "../src/shared/enterprisePolicy.js";
import { normalizeAndValidatePolicyBody } from "../src/shared/supabasePolicySigner.js";
import { validateMessage } from "../src/shared/messages.js";
import {
  DEFAULT_SETTINGS,
  PAIRING_STATE_KEY,
  resetSettings,
  saveSettings,
} from "../src/shared/settings.js";
import {
  DocSandbox,
  DOC_SANDBOX_STORAGE_KEY,
  resolveStagedCrypto,
  type DocSandboxStorage,
} from "../src/shared/docSandbox.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const SEAT = "22222222-2222-4222-8222-222222222222";
const DEVICE = "33333333-3333-4333-8333-333333333333";

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

let localStore: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;
let setImpl: ((items: Record<string, unknown>) => Promise<void>) | null;

function installChrome(): void {
  Object.defineProperty(globalThis, "chrome", {
    value: {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[] | null) => {
            if (keys === null) return { ...localStore };
            if (typeof keys === "string") return { [keys]: localStore[keys] };
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            if (setImpl) return setImpl(items);
            Object.assign(localStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) delete localStore[k];
          }),
        },
        managed: { get: vi.fn(async () => ({})) },
      },
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "fetch", { value: fetchMock, configurable: true, writable: true });
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function signEnvelope(
  privateKey: CryptoKey,
  settings: ManagedPolicySettings,
  version = 1,
): Promise<ManagedPolicyEnvelope> {
  const hash = await computeManagedPolicyContentHash([], settings);
  const unsigned: Omit<ManagedPolicyEnvelope, "policy_signature" | "signature_algorithm"> = {
    policy_id: `pol-${version}`,
    organization_id: ORG,
    organization_name: "Acme",
    target: { organization_id: ORG, employee_id: SEAT, device_id: DEVICE },
    policy_version: version,
    schema_version: "2026-11",
    effective_at: "2026-01-01T00:00:00Z",
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    created_at: "2026-01-01T00:00:00Z",
    nonce: `nonce-h1-${version}-1234`,
    policy_hash: hash,
    rules: [],
    settings,
  };
  const sig = await crypto.subtle.sign(
    { name: "Ed25519" },
    privateKey,
    new TextEncoder().encode(canonicalizeManagedPolicyEnvelope(unsigned)),
  );
  return { ...unsigned, policy_signature: b64(new Uint8Array(sig)), signature_algorithm: "Ed25519" };
}

const enrollment: ManagementEnrollment = {
  organization_id: ORG,
  employee_id: SEAT,
  seat_id: SEAT,
  device_id: DEVICE,
  enrolled_at: "2026-01-01T00:00:00Z",
  management_mode: "MANAGE",
};

function seedPaired(envelope: ManagedPolicyEnvelope, extra: Record<string, unknown> = {}): void {
  localStore = {
    gw_installation_id: DEVICE,
    gw_management_enrollment: { ...enrollment, unlocked_features: ["protectionMode"] },
    gw_applied_managed_policy: envelope,
    [PAIRING_STATE_KEY]: {
      status: "paired",
      seat_id: SEAT,
      organisation_id: ORG,
      organisation_name: "Acme",
      unlocked: true,
      session_ref: SEAT,
      owning_backend: "supabase",
      conflict_state: null,
    },
    ...extra,
  };
  installChrome();
}

beforeEach(() => {
  localStore = { gw_installation_id: DEVICE };
  fetchMock = vi.fn();
  setImpl = null;
  installChrome();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("H1: unsigned unlock never unlocks; signed seatUnlocked does, tamper/re-lock hold", () => {
  it("signer validation accepts boolean seatUnlocked and rejects non-boolean", () => {
    expect(normalizeAndValidatePolicyBody({ settings: { seatUnlocked: true } }).settings.seatUnlocked).toBe(true);
    expect(() => normalizeAndValidatePolicyBody({ settings: { seatUnlocked: "yes" } })).toThrow();
  });

  it("signed seatUnlocked=true unlocks despite pairing unlocked=false; unsigned fields ignored", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on",
      userCanDisable: false,
      enforcedCategories: ["ssn"],
      seatUnlocked: true,
    });
    seedPaired(env);
    (localStore[PAIRING_STATE_KEY] as Record<string, unknown>).unlocked = false;
    const policy = await loadEnterprisePolicy({ trustedKey: pair.publicKey });
    expect(policy.valid).toBe(true);
    expect(policy.seatUnlocked).toBe(true);
    // enrollment.unlocked_features must not merge in
    expect(policy.unlockedFeatures).toBeUndefined();
  });

  it("tampering stored seatUnlocked fails closed; signed re-lock (v2 false) re-locks", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const locked = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on",
      userCanDisable: false,
      enforcedCategories: ["ssn"],
      seatUnlocked: false,
    }, 1);
    seedPaired(locked);
    // Unsigned pairing/enrollment claim unlock; signed says locked.
    let policy = await loadEnterprisePolicy({ trustedKey: pair.publicKey });
    expect(policy.seatUnlocked).toBe(false);
    expect(policy.unlockedFeatures).toBeUndefined();

    // Tamper the stored envelope to claim unlock without re-signing.
    const tampered = structuredClone(locked);
    tampered.settings.seatUnlocked = true;
    localStore.gw_applied_managed_policy = tampered;
    policy = await loadEnterprisePolicy({ trustedKey: pair.publicKey });
    expect(policy.valid).toBe(false);
    expect(policy.seatUnlocked).not.toBe(true);

    // Signed unlock v2, then signed re-lock v3.
    const unlocked = await signEnvelope(pair.privateKey, { ...locked.settings, seatUnlocked: true }, 2);
    localStore.gw_applied_managed_policy = unlocked;
    expect((await loadEnterprisePolicy({ trustedKey: pair.publicKey })).seatUnlocked).toBe(true);
    const relocked = await signEnvelope(pair.privateKey, { ...locked.settings, seatUnlocked: false }, 3);
    const check = await verifyAndValidateManagedPolicy(relocked, enrollment, unlocked, Date.now(), pair.publicKey);
    expect(check.valid).toBe(true);
    localStore.gw_applied_managed_policy = relocked;
    expect((await loadEnterprisePolicy({ trustedKey: pair.publicKey })).seatUnlocked).toBe(false);
  });

  it("redeem does not persist unsigned unlocked/unlocked_features", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on",
      userCanDisable: false,
      enforcedCategories: ["ssn"],
      seatUnlocked: false,
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      ok: true,
      organisation_id: ORG,
      organisation_name: "Acme",
      seat_id: SEAT,
      unlocked: true,
      unlocked_features: ["protectionMode"],
      seat_session_token: "tok-redeem",
      session_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      policy_envelope: env,
      policy_version: 1,
    }));
    const res = await redeemSupabasePairingCode({ code: "12345678", trustedKey: pair.publicKey });
    expect(res.ok).toBe(true);
    expect(res.unlocked).toBe(false);
    expect((localStore[PAIRING_STATE_KEY] as Record<string, unknown>).unlocked).toBe(false);
    expect((localStore.gw_management_enrollment as Record<string, unknown>).unlocked_features).toBeUndefined();
  });
});

describe("H2: API host allowlist", () => {
  it("accepts only the two bare HTTPS origins", () => {
    expect(validateApiUrl("https://api.governworld.acrlogic.com").normalizedUrl).toBe("https://api.governworld.acrlogic.com");
    expect(validateApiUrl("https://api.governworld.acrlogic.com/").valid).toBe(true);
    expect(validateApiUrl(SUPABASE_URL).valid).toBe(true);
    for (const bad of [
      "https://api.governworld.com",
      "https://evil.example.com",
      "https://api.governworld.acrlogic.com.evil.com",
      "https://api.governworld.acrlogic.com./",
      "https://api.governworld.acrlogic.com:8443",
      "https://api.governworld.acrlogic.com/functions/v1",
      "https://api.governworld.acrlogic.com/?x=1",
      "https://api.governworld.acrlogic.com/#x",
      "https://user:pass@api.governworld.acrlogic.com",
      "http://api.governworld.acrlogic.com",
      " https://api.governworld.acrlogic.com ",
    ]) {
      expect(validateApiUrl(bad).valid, bad).toBe(false);
    }
  });

  it("getApiUrl removes an invalid stored URL and returns the pinned default", async () => {
    localStore.gw_api_url = "https://evil.example.com";
    expect(await getApiUrl()).toBe(DEFAULT_PROD_API_URL);
    expect(localStore.gw_api_url).toBeUndefined();
    localStore.gw_api_url = "https://lkgcehdwasewwoieyoip.supabase.co/";
    expect(await getApiUrl()).toBe(SUPABASE_URL);
  });

  it("POPUP_API_CONNECT rejects non-allowlisted apiUrl at message validation", () => {
    expect(validateMessage({ type: "POPUP_API_CONNECT", requestId: "r1", apiUrl: "https://evil.example.com" }).ok).toBe(false);
    expect(validateMessage({ type: "POPUP_API_CONNECT", requestId: "r2", apiUrl: "https://api.governworld.acrlogic.com:8443" }).ok).toBe(false);
    expect(validateMessage({ type: "POPUP_API_CONNECT", requestId: "r3", apiUrl: "https://api.governworld.acrlogic.com" }).ok).toBe(true);
    expect(validateMessage({ type: "POPUP_API_CONNECT", requestId: "r4" }).ok).toBe(true);
  });
});

describe("H3: seat token rotation, expiry, persist failure", () => {
  const soon = () => new Date(Date.now() + 10 * 60_000).toISOString();
  const later = () => new Date(Date.now() + 4 * 3_600_000).toISOString();

  it("rotates before expiry single-flight and persists before release", async () => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = { token: "old-token", expiresAt: soon() };
    let releaseFetch!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { releaseFetch = r; }));
    const a = rotateSeatSession();
    const b = rotateSeatSession();
    expect(a).toBe(b);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe(`${SUPABASE_URL}/functions/v1/session-rotate`);
    releaseFetch(jsonResponse(200, { ok: true, seat_session_token: "new-token", session_expires_at: later() }));
    const res = await a;
    expect(res).toMatchObject({ ok: true, rotated: true });
    expect((localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Record<string, unknown>).token).toBe("new-token");
    // Fresh token: no further rotation needed.
    const again = await rotateSeatSession();
    expect(again).toMatchObject({ ok: true, rotated: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rotation failure keeps the old token and never unlinks", async () => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = { token: "old-token", expiresAt: soon() };
    localStore.gw_management_enrollment = { ...enrollment };
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { ok: false, error: "nope" }));
    const res = await rotateSeatSession();
    expect(res.ok).toBe(false);
    expect((localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Record<string, unknown>).token).toBe("old-token");
    expect(localStore.gw_management_enrollment).toBeDefined();
  });

  it("persist failure during rotation keeps old stored token, reports failure", async () => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = { token: "old-token", expiresAt: soon() };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, seat_session_token: "new-token", session_expires_at: later() }));
    setImpl = async () => { throw new Error("quota"); };
    const res = await rotateSeatSession();
    expect(res).toMatchObject({ ok: false, reason: "persist-failed" });
    expect((localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Record<string, unknown>).token).toBe("old-token");
  });

  it("expired session: state is expired, no token sent, no unlink on policy path", async () => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = {
      token: "expired-token",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    };
    localStore.gw_management_enrollment = { ...enrollment };
    const state = await loadSupabaseSeatSessionState();
    expect(state.state).toBe("expired");
    expect(state.session).toBeNull();
    const res = await fetchSupabaseManagedPolicy();
    expect(res).toMatchObject({ ok: false, expired: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStore.gw_management_enrollment).toBeDefined();
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toBeDefined();
  });

  it("save session failure makes redeem fail closed with nothing paired persisted", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on", userCanDisable: false, enforcedCategories: ["ssn"], seatUnlocked: false,
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      ok: true, organisation_id: ORG, organisation_name: "Acme", seat_id: SEAT,
      seat_session_token: "tok", session_expires_at: later(), policy_envelope: env, policy_version: 1,
    }));
    setImpl = async (items) => {
      if (STORAGE_KEY_SUPABASE_SEAT_SESSION in items) throw new Error("quota");
      Object.assign(localStore, items);
    };
    const res = await redeemSupabasePairingCode({ code: "12345678", trustedKey: pair.publicKey });
    expect(res.ok).toBe(false);
    expect(localStore[PAIRING_STATE_KEY]).toBeUndefined();
    expect(localStore.gw_management_enrollment).toBeUndefined();
    await expect(saveSupabaseSeatSession({ token: "  ", expiresAt: later() })).rejects.toThrow();
  });

  it("immortal expiry rejected: missing/invalid/far-future stored, redeem, rotate, save", async () => {
    const far = new Date(Date.now() + 365 * 86_400_000).toISOString();
    for (const entry of [
      { token: "legacy" },
      { token: "legacy", expiresAt: "not-a-date" },
      { token: "legacy", expiresAt: far },
      { token: "legacy", expiresAt: 9999999999999 },
    ]) {
      localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = entry;
      const state = await loadSupabaseSeatSessionState();
      expect(state.state).toBe("expired");
      expect(state.session).toBeNull();
    }
    await expect(saveSupabaseSeatSession({ token: "t", expiresAt: far })).rejects.toThrow();
    await expect(saveSupabaseSeatSession({ token: "t", expiresAt: "" })).rejects.toThrow();

    // Rotate response claiming far-future expiry is invalid; old kept.
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = { token: "old-token", expiresAt: soon() };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, seat_session_token: "new-token", session_expires_at: far }));
    expect(await rotateSeatSession()).toMatchObject({ ok: false, reason: "invalid-response" });
    expect((localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Record<string, unknown>).token).toBe("old-token");

    // Redeem without bounded expiry persists nothing.
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on", userCanDisable: false, enforcedCategories: ["ssn"], seatUnlocked: false,
    });
    delete localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION];
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      ok: true, organisation_id: ORG, organisation_name: "Acme", seat_id: SEAT,
      seat_session_token: "tok", policy_envelope: env, policy_version: 1,
    }));
    const res = await redeemSupabasePairingCode({ code: "12345678", trustedKey: pair.publicKey });
    expect(res.ok).toBe(false);
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toBeUndefined();
    expect(localStore.gw_management_enrollment).toBeUndefined();
    expect(localStore[PAIRING_STATE_KEY]).toBeUndefined();
  });

  it("legacy unbounded token is rescued only via rotation, never used directly", async () => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = { token: "legacy-token" };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, seat_session_token: "new-token", session_expires_at: later() }));
    const res = await rotateSeatSession();
    expect(res).toMatchObject({ ok: true, rotated: true });
    expect(fetchMock.mock.calls[0][0]).toBe(`${SUPABASE_URL}/functions/v1/session-rotate`);
    expect((localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] as Record<string, unknown>).token).toBe("new-token");
    expect((await loadSupabaseSeatSessionState()).state).toBe("active");
  });

  it("partial persist during redeem rolls back all keys, restoring prior pairing", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on", userCanDisable: false, enforcedCategories: ["ssn"], seatUnlocked: false,
    });
    const priorSession = { token: "prior-token", expiresAt: later() };
    const priorPolicy = { policy_id: "pol-prior", policy_version: 9, policy_hash: "prior-hash" };
    const priorEnrollment = { ...enrollment, organization_name: "Prior Org" };
    const priorPairing = {
      status: "paired", seat_id: SEAT, organisation_id: ORG, organisation_name: "Prior Org",
      unlocked: false, session_ref: SEAT, owning_backend: "supabase", conflict_state: null,
    };
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = priorSession;
    localStore.gw_applied_managed_policy = priorPolicy;
    localStore.gw_management_enrollment = priorEnrollment;
    localStore[PAIRING_STATE_KEY] = priorPairing;
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      ok: true, organisation_id: ORG, organisation_name: "Acme", seat_id: SEAT,
      seat_session_token: "tok", session_expires_at: later(), policy_envelope: env, policy_version: 1,
    }));
    // Fail on the LAST write (pairing state): session/policy/enrollment
    // have already been overwritten and must be rolled back. Rollback
    // restore (multi-key set) succeeds.
    setImpl = async (items) => {
      if (PAIRING_STATE_KEY in items && Object.keys(items).length === 1) throw new Error("quota");
      Object.assign(localStore, items);
    };
    const res = await redeemSupabasePairingCode({ code: "12345678", trustedKey: pair.publicKey });
    expect(res.ok).toBe(false);
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toEqual(priorSession);
    expect(localStore.gw_applied_managed_policy).toEqual(priorPolicy);
    expect(localStore.gw_management_enrollment).toEqual(priorEnrollment);
    expect(localStore[PAIRING_STATE_KEY]).toEqual(priorPairing);
  });

  it("partial persist during redeem with no prior state leaves nothing behind", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const env = await signEnvelope(pair.privateKey, {
      protectionMode: "always-on", userCanDisable: false, enforcedCategories: ["ssn"], seatUnlocked: false,
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {
      ok: true, organisation_id: ORG, organisation_name: "Acme", seat_id: SEAT,
      seat_session_token: "tok", session_expires_at: later(), policy_envelope: env, policy_version: 1,
    }));
    setImpl = async (items) => {
      if ("gw_management_enrollment" in items && Object.keys(items).length === 1) {
        // Simulate a write that partially applied then threw.
        Object.assign(localStore, items);
        throw new Error("quota");
      }
      Object.assign(localStore, items);
    };
    const res = await redeemSupabasePairingCode({ code: "12345678", trustedKey: pair.publicKey });
    expect(res.ok).toBe(false);
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toBeUndefined();
    expect(localStore.gw_applied_managed_policy).toBeUndefined();
    expect(localStore.gw_management_enrollment).toBeUndefined();
    expect(localStore[PAIRING_STATE_KEY]).toBeUndefined();
  });

  it("rotation write that applies then throws rolls back to the old token", async () => {
    const prior = { token: "old-token", expiresAt: soon() };
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = prior;
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, seat_session_token: "new-token", session_expires_at: later() }));
    let first = true;
    setImpl = async (items) => {
      Object.assign(localStore, items);
      if (first) { first = false; throw new Error("quota"); }
    };
    const res = await rotateSeatSession();
    expect(res).toMatchObject({ ok: false, reason: "persist-failed" });
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toEqual(prior);
  });
});

describe("H5: unsigned 401/410 fail closed; reset returns effective persisted", () => {
  it.each([401, 410])("policy-deliver %s keeps enrollment/policy/session, surfaces unsignedSignal", async (status) => {
    localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION] = {
      token: "tok", expiresAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
    };
    localStore.gw_management_enrollment = { ...enrollment };
    localStore.gw_applied_managed_policy = { policy_id: "pol-1", policy_version: 1 };
    fetchMock.mockResolvedValueOnce(jsonResponse(status, { ok: false, error: "gone" }));
    const res = await fetchSupabaseManagedPolicy();
    expect(res).toMatchObject({ ok: false, unsignedSignal: true });
    expect(localStore.gw_management_enrollment).toBeDefined();
    expect(localStore.gw_applied_managed_policy).toBeDefined();
    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toBeDefined();
  });

  it("saveSettings under a fail-closed managed policy refuses weakening; reset returns effective", async () => {
    localStore[PAIRING_STATE_KEY] = {
      status: "paired", seat_id: SEAT, organisation_id: ORG, organisation_name: "Acme",
      unlocked: true, session_ref: SEAT, owning_backend: "supabase", conflict_state: null,
    };
    const weak = { ...DEFAULT_SETTINGS, protectionMode: "off" as const, pasteGuardEnabled: false, sendGateEnabled: false, enabledCategories: ["email" as const] };
    const saved = await saveSettings(weak);
    expect(saved.protectionMode).toBe("always-on");
    expect(saved.sendGateEnabled).toBe(true);
    expect(saved.enabledCategories).toContain("ssn");
    expect(localStore.settings).toEqual(saved);
    const reset = await resetSettings();
    expect(reset.protectionMode).toBe("always-on");
    expect(localStore.settings).toEqual(reset);
  });

  it("unmanaged reset still returns defaults", async () => {
    const reset = await resetSettings();
    expect(reset).toEqual(DEFAULT_SETTINGS);
    expect(localStore.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe("H4: sandbox tri-state fail-closed", () => {
  function memory(backing = new Map<string, unknown>()): DocSandboxStorage {
    return {
      async get(k) { return backing.get(k); },
      async set(k, v) { backing.set(k, v); },
      async remove(k) { backing.delete(k); },
    };
  }
  const throwing: DocSandboxStorage = {
    async get() { throw new Error("storage down"); },
    async set() { throw new Error("storage down"); },
    async remove() { throw new Error("storage down"); },
  };

  it("proven absent resolves unconfigured; corrupt/throwing/no-storage resolve locked", async () => {
    const absent = new DocSandbox({ local: memory(), session: memory() });
    expect((await absent.getState()).configState).toBe("absent");
    expect((await resolveStagedCrypto(absent)).mode).toBe("unconfigured");

    const corruptBacking = new Map<string, unknown>([[DOC_SANDBOX_STORAGE_KEY, { version: 1, bogus: true }]]);
    const corrupt = new DocSandbox({ local: memory(corruptBacking), session: memory() });
    const corruptState = await corrupt.getState();
    expect(corruptState.configState).toBe("corrupt");
    expect(corruptState.unlocked).toBe(false);
    expect(corruptState.resetRequired).toBe(true);
    expect((await resolveStagedCrypto(corrupt)).mode).toBe("locked");

    const throwingSandbox = new DocSandbox({ local: throwing, session: memory() });
    expect((await throwingSandbox.getState()).configState).toBe("corrupt");
    expect((await resolveStagedCrypto(throwingSandbox)).mode).toBe("locked");

    const noStorage = new DocSandbox({ local: null, session: memory() });
    expect((await noStorage.getState()).configState).toBe("corrupt");
    expect((await resolveStagedCrypto(noStorage)).mode).toBe("locked");
  });

  it("setup and skip refuse to overwrite corrupt config; tryPasscode reports corrupt", async () => {
    const backing = new Map<string, unknown>([[DOC_SANDBOX_STORAGE_KEY, "garbage"]]);
    const sandbox = new DocSandbox({ local: memory(backing), session: memory() });
    await expect(sandbox.setup({
      passcode: "pw", question1: "Q1?", answer1: "a", question2: "Q2?", answer2: "b",
    })).rejects.toThrow(/damaged/);
    expect(backing.get(DOC_SANDBOX_STORAGE_KEY)).toBe("garbage");
    await expect(sandbox.setSkipPreference("keep-unprotected", false)).rejects.toThrow(/damaged/);
    const attempt = await sandbox.tryPasscode("pw");
    expect(attempt).toMatchObject({ ok: false, reason: "corrupt" });
  });

  it("strengthened validation rejects truncated wraps and bad counters as corrupt", async () => {
    const backing = new Map<string, unknown>();
    const sandbox = new DocSandbox({ local: memory(backing), session: memory() });
    await sandbox.setup({
      passcode: "pw-123", question1: "Q1?", answer1: "alpha", question2: "Q2?", answer2: "beta",
    });
    const good = structuredClone(backing.get(DOC_SANDBOX_STORAGE_KEY)) as Record<string, unknown>;
    expect((await sandbox.getState()).configState).toBe("present");

    const truncated = structuredClone(good) as { passcodeWrap: { ciphertextB64: string } };
    truncated.passcodeWrap.ciphertextB64 = btoa("short");
    backing.set(DOC_SANDBOX_STORAGE_KEY, truncated);
    expect((await sandbox.getState()).configState).toBe("corrupt");

    const badCounter = structuredClone(good) as Record<string, unknown>;
    badCounter.failedPasscodeAttempts = 99;
    backing.set(DOC_SANDBOX_STORAGE_KEY, badCounter);
    expect((await sandbox.getState()).configState).toBe("corrupt");

    const badStage = structuredClone(good) as Record<string, unknown>;
    badStage.stage = "open-sesame";
    backing.set(DOC_SANDBOX_STORAGE_KEY, badStage);
    expect((await resolveStagedCrypto(sandbox)).mode).toBe("locked");
  }, 30_000);
});
