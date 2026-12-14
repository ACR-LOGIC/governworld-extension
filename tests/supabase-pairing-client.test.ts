// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSupabaseSeatSession,
  getSupabasePairingStatus,
  isValidEightDigitPairingCode,
  loadSupabaseSeatSession,
  redeemSupabasePairingCode,
  requestSupabaseServerUnpair,
  STORAGE_KEY_SUPABASE_SEAT_SESSION,
  unpairSupabaseSeat,
} from "../src/api/supabasePairing.js";
import { SUPABASE_URL } from "../src/api/config.js";
import { PAIRING_STATE_KEY } from "../src/shared/settings.js";
import {
  canonicalizeManagedPolicyEnvelope,
  computeManagedPolicyContentHash,
  type ManagedPolicyEnvelope,
} from "../src/shared/managedPolicy.js";
import type { PolicyRule } from "../src/api/types.js";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

describe("Supabase 8-Digit Pairing Client", () => {
  let localStore: Record<string, unknown> = {};
  let fetchMock = vi.fn();

  beforeEach(() => {
    localStore = {
      gw_installation_id: "33333333-3333-4333-8333-333333333333",
    };
    fetchMock = vi.fn();

    Object.defineProperty(globalThis, "chrome", {
      value: {
        storage: {
          local: {
            get: vi.fn(async (keys: string | string[]) => {
              if (typeof keys === "string") return { [keys]: localStore[keys] };
              const res: Record<string, unknown> = {};
              for (const k of keys) res[k] = localStore[k];
              return res;
            }),
            set: vi.fn(async (items: Record<string, unknown>) => {
              Object.assign(localStore, items);
            }),
            remove: vi.fn(async (keys: string | string[]) => {
              for (const k of Array.isArray(keys) ? keys : [keys]) delete localStore[k];
            }),
          },
          managed: {
            get: vi.fn(async () => ({})),
          },
        },
      },
      configurable: true,
      writable: true,
    });

    Object.defineProperty(globalThis, "fetch", {
      value: fetchMock,
      configurable: true,
      writable: true,
    });
  });

  it("enforces strictly 8-digit pairing codes", () => {
    expect(isValidEightDigitPairingCode("12345678")).toBe(true);
    expect(isValidEightDigitPairingCode(" 00421988 ")).toBe(true);
    for (const bad of ["123456", "1234567", "123456789", "ABCD1234", "1234-5678", ""]) {
      expect(isValidEightDigitPairingCode(bad)).toBe(false);
    }
  });

  it("fails closed when trusted policy signing key is unconfigured", async () => {
    const res = await redeemSupabasePairingCode({
      code: "12345678",
      trustedKey: { kty: "OKP", crv: "Ed25519", x: "", key_ops: ["verify"] },
    });
    expect(res.ok).toBe(false);
    expect(res.pairingState).toBe("local_only");
    expect(res.error).toContain("Managed mode isn't set up yet");
    expect(res.error).toContain("Ask your administrator");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redeems an 8-digit code, verifies Ed25519 envelope, persists session/enrollment, and handles admin lock", async () => {
    const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const orgId = "11111111-1111-4111-8111-111111111111";
    const seatId = "22222222-2222-4222-8222-222222222222";
    const rules: PolicyRule[] = [];
    const settings = {
      protectionMode: "always-on" as const,
      userCanDisable: false,
      enforcedCategories: ["ssn" as const],
    };
    const policyHash = await computeManagedPolicyContentHash(rules, settings);
    const unsigned: Omit<ManagedPolicyEnvelope, "policy_signature" | "signature_algorithm"> = {
      policy_id: "pol-supabase-1",
      organization_id: orgId,
      organization_name: "Acme Health",
      target: {
        organization_id: orgId,
        employee_id: seatId,
        device_id: "33333333-3333-4333-8333-333333333333",
      },
      policy_version: 3,
      schema_version: "2026-11",
      effective_at: "2026-01-01T00:00:00Z",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      created_at: "2026-01-01T00:00:00Z",
      nonce: "nonce-supa-1",
      policy_hash: policyHash,
      rules,
      settings,
    };
    const sigBuf = await crypto.subtle.sign(
      { name: "Ed25519" },
      keyPair.privateKey,
      new TextEncoder().encode(canonicalizeManagedPolicyEnvelope(unsigned)),
    );
    const envelope: ManagedPolicyEnvelope = {
      ...unsigned,
      policy_signature: bytesToBase64(new Uint8Array(sigBuf)),
      signature_algorithm: "Ed25519",
    };

    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        headers: { get: () => "application/json" },
        json: async () => ({
          ok: false,
          code: "DUPLICATE_BROWSER_CONFLICT",
          browser_family: "chrome",
          error: "This account is already associated with an active Chrome extension. Do you want to unpair and reset the previous instance to default, or cancel?",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({
          ok: true,
          organisation_id: orgId,
          organisation_name: "Acme Health",
          seat_id: seatId,
          browser_family: "chrome",
          unlocked: false,
          unlocked_features: [],
          seat_session_token: "gws_test_session_token_123",
          session_expires_at: "2027-01-01T00:00:00Z",
          policy_envelope: envelope,
          policy_version: 3,
        }),
      });

    // First attempt returns 409 conflict without persisting
    const conflictRes = await redeemSupabasePairingCode({
      code: "12345678",
      email: "alice@acme.test",
      trustedKey: keyPair.publicKey,
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.conflict).toBe(true);
    expect(await loadSupabaseSeatSession()).toBeNull();

    // Confirm replacement succeeds and persists session + pairing state
    const okRes = await redeemSupabasePairingCode({
      code: "12345678",
      email: "alice@acme.test",
      confirmReplace: true,
      trustedKey: keyPair.publicKey,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.pairingState).toBe("paired");
    expect(okRes.organisationId).toBe(orgId);
    expect(okRes.seatId).toBe(seatId);
    expect(okRes.policyVersion).toBe(3);

    const [calledUrl, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(calledUrl).toBe(`${SUPABASE_URL}/functions/v1/pairing-code-redeem`);
    const sentBody = JSON.parse(init.body as string);
    expect(sentBody.confirm_replace).toBe(true);
    expect(sentBody.code).toBe("12345678");

    expect(localStore[STORAGE_KEY_SUPABASE_SEAT_SESSION]).toBeDefined();
    expect((localStore[PAIRING_STATE_KEY] as { owning_backend: string }).owning_backend).toBe("supabase");

    const status = await getSupabasePairingStatus();
    expect(status.pairingState).toBe("paired");
    expect(status.owningBackend).toBe("supabase");
    expect(status.policyVersion).toBe(3);

    // Local unpair is blocked while managed (non-reversible admin lock)
    const blockedUnpair = await unpairSupabaseSeat();
    expect(blockedUnpair.error).toContain("Only your administrator can unpair");

    // Server unpair endpoint uses seat-unpair
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true }) });
    const serverUnpair = await requestSupabaseServerUnpair("33333333-3333-4333-8333-333333333333", "gws_test_session_token_123");
    expect(serverUnpair.ok).toBe(true);
    expect(fetchMock.mock.calls[2][0]).toBe(`${SUPABASE_URL}/functions/v1/seat-unpair`);

    await clearSupabaseSeatSession();
    expect(await loadSupabaseSeatSession()).toBeNull();
  });
});
