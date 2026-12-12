// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMAIL_FETCH_TIMEOUT_MS,
  sendAdminGrantEmail,
  sendPairingTokenEmail,
} from "../src/shared/supabaseEmail.js";

const RESEND_API_KEY = "re_test_key";
const FROM = "governworld@example.com";

function installDenoEnv() {
  process.env.RESEND_API_KEY = RESEND_API_KEY;
  process.env.GW_GRANT_EMAIL_FROM = FROM;
}

/**
 * Stand-in for fetch that never answers on its own but honours the abort
 * signal, exactly like a real fetch does: when the signal fires, the pending
 * request rejects with the signal's reason. Without a signal the promise
 * never settles, which reproduces the pre-fix hang.
 */
function hangingFetch(
  _url: unknown,
  init?: { signal?: AbortSignal },
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    signal.addEventListener(
      "abort",
      () => reject(signal.reason as Error),
      { once: true },
    );
  });
}

describe("supabase/functions/_shared/email.ts Resend timeout", () => {
  beforeEach(() => {
    installDenoEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.RESEND_API_KEY;
    delete process.env.GW_GRANT_EMAIL_FROM;
  });

  it("sendAdminGrantEmail passes an AbortSignal and fails after the injected timeout instead of hanging", async () => {
    const fetchMock = vi.fn(hangingFetch);
    vi.stubGlobal("fetch", fetchMock);

    const startedAt = Date.now();
    const result = await sendAdminGrantEmail({
      to: "new-admin@example.com",
      organisationName: "Example Org",
      username: "new.admin",
      tempPassword: "TempPass123!",
      expiresAt: "2026-12-31T00:00:00Z",
      // Injectable timeout: same abort path as production, shortened so
      // the suite does not burn a real 10 s per case (and cannot flake
      // against a 9-19 s wall-clock window under CPU load).
      timeoutMs: 60,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // The send fails (so the caller rolls the grant back) instead of hanging
    // until Supabase kills the request.
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/timeout/i);
    }
    expect(elapsedMs).toBeGreaterThanOrEqual(50);
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("sendPairingTokenEmail passes an AbortSignal and fails after the injected timeout instead of hanging", async () => {
    const fetchMock = vi.fn(hangingFetch);
    vi.stubGlobal("fetch", fetchMock);

    const startedAt = Date.now();
    const result = await sendPairingTokenEmail({
      to: "user@example.com",
      organisationName: "Example Org",
      code: "123456",
      expiresAt: "2026-12-31T00:00:00Z",
      timeoutMs: 60,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/timeout/i);
    }
    expect(elapsedMs).toBeGreaterThanOrEqual(50);
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it("production default timeout stays 10s when timeoutMs is omitted", () => {
    expect(EMAIL_FETCH_TIMEOUT_MS).toBe(10_000);
  });

  it("sendAdminGrantEmail still succeeds when Resend answers promptly", async () => {
    const fetchMock = vi.fn(async () => {
      return { ok: true, json: async () => ({ id: "msg_123" }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendAdminGrantEmail({
      to: "new-admin@example.com",
      organisationName: "Example Org",
      username: "new.admin",
      tempPassword: "TempPass123!",
      expiresAt: "2026-12-31T00:00:00Z",
    });

    expect(result).toEqual({ ok: true, messageId: "msg_123" });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
