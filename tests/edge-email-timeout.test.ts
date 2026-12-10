// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  sendAdminGrantEmail,
  sendPairingTokenEmail,
} from "../supabase/functions/_shared/email.js";

declare global {
  // Minimal ambient for the Deno edge runtime, so the edge module under test
  // typechecks under the repo tsconfig (which carries no Deno types).
  // eslint-disable-next-line no-var
  var Deno: { env: { get(key: string): string | undefined } };
}

const RESEND_API_KEY = "re_test_key";
const FROM = "governworld@example.com";

function installDenoEnv() {
  vi.stubGlobal("Deno", {
    env: {
      get: (key: string) =>
        key === "RESEND_API_KEY"
          ? RESEND_API_KEY
          : key === "GW_GRANT_EMAIL_FROM"
            ? FROM
            : undefined,
    },
  });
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
  });

  it("sendAdminGrantEmail passes an AbortSignal and fails after ~10s instead of hanging", async () => {
    const fetchMock = vi.fn(hangingFetch);
    vi.stubGlobal("fetch", fetchMock);

    const startedAt = Date.now();
    const result = await sendAdminGrantEmail({
      to: "new-admin@example.com",
      organisationName: "Example Org",
      username: "new.admin",
      tempPassword: "TempPass123!",
      expiresAt: "2026-12-31T00:00:00Z",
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
    expect(elapsedMs).toBeGreaterThanOrEqual(9_000);
    expect(elapsedMs).toBeLessThan(19_000);
  }, 19_000);

  it("sendPairingTokenEmail passes an AbortSignal and fails after ~10s instead of hanging", async () => {
    const fetchMock = vi.fn(hangingFetch);
    vi.stubGlobal("fetch", fetchMock);

    const startedAt = Date.now();
    const result = await sendPairingTokenEmail({
      to: "user@example.com",
      organisationName: "Example Org",
      code: "123456",
      expiresAt: "2026-12-31T00:00:00Z",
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
    expect(elapsedMs).toBeGreaterThanOrEqual(9_000);
    expect(elapsedMs).toBeLessThan(19_000);
  }, 19_000);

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
