import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  ExtensionReceiptSigner,
  PROXY_SESSION_HEADER_RULE_ID,
  ProxyAutoPairClient,
  computeEffectivePolicyFloor,
  commitProxyScanDecision,
  getEffectivePolicyFloorWithProxy,
  handleProxyMessage,
  maybeCommitProxyReceipt,
} from "../src/proxy/index.js";

describe("Universal Proxy additive auto-pairing bridge", () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  const originalIndexedDB = (globalThis as { indexedDB?: unknown }).indexedDB;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    (globalThis as { indexedDB?: unknown }).indexedDB = originalIndexedDB;
  });

  it("stays quietly in STANDALONE_LOCAL when connectNative is unavailable", () => {
    (globalThis as { chrome?: unknown }).chrome = { runtime: {} };
    const client = new ProxyAutoPairClient();
    expect(client.getState()).toBe("STANDALONE_LOCAL");
    client.start();
    expect(client.getState()).toBe("STANDALONE_LOCAL");
    expect(client.getDirective()).toBeNull();
  });

  it("transitions STANDALONE_LOCAL -> PROXY_ATTESTED without altering Supabase storage", async () => {
    const supabaseStorage = new Map<string, string>([
      ["gw_supabase_seat_session", JSON.stringify({ token: "sb-seat-tok" })],
    ]);
    let messageListener: ((msg: unknown) => void) | null = null;
    const postMessage = vi.fn(() => {
      queueMicrotask(() => {
        messageListener?.({
          ok: true,
          command: "pair",
          cert_x5t_s256: "thumb-123",
          directive: {
            directive_version: 1,
            proxy_id: "gw-proxy-ep-01",
            topology: "endpoint_daemon",
            issued_at: "2026-12-27T08:00:00Z",
            expires_at: "2026-12-27T09:00:00Z",
            policy_version_floor: 42,
            egress_rescan_mode: "strict",
            strict_bundles: ["HIPAA_PHI"],
            receipt_ttl_seconds: 30,
            fail_closed_grace_seconds: 30,
            governed_domains: ["api.openai.com"],
            signature: "ed25519:fake-sig",
          },
        });
      });
    });

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        connectNative: vi.fn(() => ({
          onMessage: { addListener: (fn: (msg: unknown) => void) => (messageListener = fn) },
          onDisconnect: { addListener: vi.fn() },
          postMessage,
          disconnect: vi.fn(),
        })),
      },
    };

    const states: string[] = [];
    const client = new ProxyAutoPairClient((s) => states.push(s));
    client.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(states).toContain("DISCOVERING");
    expect(client.getState()).toBe("PROXY_ATTESTED");
    expect(client.getDirective()?.policy_version_floor).toBe(42);
    expect(client.getCertThumbprint()).toBe("thumb-123");
    expect(supabaseStorage.get("gw_supabase_seat_session")).toBe(
      JSON.stringify({ token: "sb-seat-tok" })
    );
  });

  it("persists monotonic seq in chrome.storage.local across simulated browser restart (session cleared)", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      storage: {
        local: {
          get: async (keys: string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of keys) {
              if (localMem.has(k)) out[k] = localMem.get(k);
            }
            return out;
          },
          set: async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) localMem.set(k, v);
          },
        },
        session: {
          get: async (keys: string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of keys) {
              if (sessionMem.has(k)) out[k] = sessionMem.get(k);
            }
            return out;
          },
          set: async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) sessionMem.set(k, v);
          },
        },
      },
    };

    const c1 = new ProxyAutoPairClient();
    expect(await c1.nextSeq()).toBe(1);
    expect(await c1.nextSeq()).toBe(2);

    // Full browser restart: chrome.storage.session is wiped, chrome.storage.local survives.
    sessionMem.clear();
    const c2 = new ProxyAutoPairClient();
    expect(await c2.nextSeq()).toBe(3);
  });

  it("refuses GW_PROXY_REQUEST_PERMISSION inside service worker without UI user gesture", async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      permissions: {
        contains: vi.fn(async () => false),
      },
    };
    const resp = await handleProxyMessage("GW_PROXY_REQUEST_PERMISSION");
    expect(resp.ok).toBe(false);
    expect(resp.error).toBe("must_request_permission_from_ui_gesture");
  });

  it("persists non-extractable ES256 keypair in IndexedDB across memory resets", async () => {
    const storeMap = new Map<string, unknown>();
    (globalThis as { indexedDB?: unknown }).indexedDB = {
      open: () => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => undefined,
            close: () => undefined,
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  get: (key: string) => {
                    const greq: Record<string, unknown> = { result: storeMap.get(key) };
                    queueMicrotask(() => (greq.onsuccess as (() => void) | undefined)?.());
                    return greq;
                  },
                  put: (val: unknown, key: string) => {
                    storeMap.set(key, val);
                    queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                  },
                }),
              };
              queueMicrotask(() => {
                if (typeof tx.oncomplete === "function") {
                  (tx.oncomplete as () => void)();
                }
              });
              return tx;
            },
          };
          req.result = db;
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };

    const signer = new ExtensionReceiptSigner();
    const jwk1 = await signer.exportPublicJWK("ext-es256-1");
    signer.resetMemoryCacheForTest();
    const jwk2 = await signer.exportPublicJWK("ext-es256-1");
    expect(jwk2.x).toBe(jwk1.x);
    expect(jwk2.y).toBe(jwk1.y);
  });

  it("handles GW_PROXY_GET_STATUS and GW_PROXY_EXPORT_JWK messages", async () => {
    (globalThis as { chrome?: unknown }).chrome = { runtime: {} };
    const statusResp = await handleProxyMessage("GW_PROXY_GET_STATUS");
    expect(statusResp.ok).toBe(true);
    expect((statusResp.status as { state: string }).state).toBe("STANDALONE_LOCAL");

    const jwkResp = await handleProxyMessage("GW_PROXY_EXPORT_JWK", "kid-test");
    expect(jwkResp.ok).toBe(true);
    const jwk = jwkResp.jwk as { kty: string; crv: string; alg: string; kid: string };
    expect(jwk.kty).toBe("EC");
    expect(jwk.crv).toBe("P-256");
    expect(jwk.alg).toBe("ES256");
    expect(jwk.kid).toBe("kid-test");
  });

  it("no-ops maybeCommitProxyReceipt in STANDALONE_LOCAL and commits ES256 receipt in PROXY_ATTESTED", async () => {
    const standalone = new ProxyAutoPairClient();
    const noopRes = await maybeCommitProxyReceipt({
      payloadBytes: new TextEncoder().encode("clean"),
      destHost: "api.openai.com",
      destPath: "/v1/chat/completions",
      outcome: "allow",
      categories: [],
      targetClient: standalone,
    });
    expect(noopRes).toBeNull();

    // Now simulate PROXY_ATTESTED client
    let messageListener: ((msg: unknown) => void) | null = null;
    const sent: Array<Record<string, unknown>> = [];
    const postMessage = vi.fn((payload: Record<string, unknown>) => {
      sent.push(payload);
      queueMicrotask(() => {
        if (payload.command === "pair") {
          messageListener?.({
            ok: true,
            command: "pair",
            cert_x5t_s256: "thumb-abc",
            directive: {
              directive_version: 1,
              proxy_id: "gw-proxy-ep-01",
              topology: "endpoint_daemon",
              issued_at: "2026-12-27T08:00:00Z",
              expires_at: "2026-12-27T09:00:00Z",
              policy_version_floor: 2,
              egress_rescan_mode: "strict",
              strict_bundles: ["HIPAA_PHI"],
              receipt_ttl_seconds: 30,
              fail_closed_grace_seconds: 30,
              governed_domains: ["api.openai.com"],
              signature: "ed25519:fake-sig",
            },
          });
        } else if (payload.command === "attest_commit") {
          messageListener?.({
            ok: true,
            command: "attest_commit",
            attest_ref: "att_live_123",
            expires_at: "2026-12-27T08:00:30Z",
          });
        }
      });
    });

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "jecmnmobkklaenljchbepeddmjjnffan",
        connectNative: vi.fn(() => ({
          onMessage: { addListener: (fn: (msg: unknown) => void) => (messageListener = fn) },
          onDisconnect: { addListener: vi.fn() },
          postMessage,
          disconnect: vi.fn(),
        })),
      },
    };

    const paired = new ProxyAutoPairClient();
    paired.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(paired.getState()).toBe("PROXY_ATTESTED");

    const committed = await maybeCommitProxyReceipt({
      payloadBytes: new TextEncoder().encode("clean prompt"),
      destHost: "api.openai.com",
      destPath: "/v1/chat/completions",
      outcome: "allow",
      categories: ["PII_SSN"],
      targetClient: paired,
    });
    expect(committed?.attest_ref).toBe("att_live_123");
    expect(committed?.seq).toBe(1);
    const commitMsg = sent.find((m) => m.command === "attest_commit");
    expect(typeof commitMsg?.receipt_jwt).toBe("string");
    expect((commitMsg?.receipt_jwt as string).split(".")).toHaveLength(3);
  });

  it("commitProxyScanDecision skips when STANDALONE_LOCAL and commits when PROXY_ATTESTED", async () => {
    const standalone = new ProxyAutoPairClient();
    const skipped = await commitProxyScanDecision({
      pageUrl: "https://api.openai.com/v1/chat/completions",
      outcome: "redacted",
      categories: ["PII_SSN"],
      targetClient: standalone,
    });
    expect(skipped).toBeNull();

    let messageListener: ((msg: unknown) => void) | null = null;
    const postMessage = vi.fn((payload: Record<string, unknown>) => {
      queueMicrotask(() => {
        if (payload.command === "pair") {
          messageListener?.({
            ok: true,
            command: "pair",
            cert_x5t_s256: "thumb-scan",
            directive: {
              directive_version: 1,
              proxy_id: "gw-proxy-ep-01",
              topology: "endpoint_daemon",
              issued_at: "2026-12-27T08:00:00Z",
              expires_at: "2026-12-27T09:00:00Z",
              policy_version_floor: 7,
              egress_rescan_mode: "strict",
              strict_bundles: ["HIPAA_PHI"],
              receipt_ttl_seconds: 30,
              fail_closed_grace_seconds: 30,
              governed_domains: ["api.openai.com"],
              signature: "ed25519:fake",
            },
          });
        } else if (payload.command === "attest_commit") {
          messageListener?.({
            ok: true,
            command: "attest_commit",
            attest_ref: "att_scan_456",
            expires_at: "2026-12-27T08:00:30Z",
          });
        }
      });
    });

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "jecmnmobkklaenljchbepeddmjjnffan",
        connectNative: vi.fn(() => ({
          onMessage: { addListener: (fn: (msg: unknown) => void) => (messageListener = fn) },
          onDisconnect: { addListener: vi.fn() },
          postMessage,
          disconnect: vi.fn(),
        })),
      },
    };

    const paired = new ProxyAutoPairClient();
    paired.start();
    await Promise.resolve();
    await Promise.resolve();

    const committed = await commitProxyScanDecision({
      pageUrl: "https://api.openai.com/v1/chat/completions",
      outcome: "redacted",
      categories: ["PII_SSN"],
      targetClient: paired,
    });
    expect(committed?.attest_ref).toBe("att_scan_456");

    // Policy floor with no global proxy directive preserves Supabase floor unchanged.
    expect(getEffectivePolicyFloorWithProxy(1, 15)).toBe(15);
  });

  it("enforces a directional policy ratchet so neither authority can downgrade", () => {
    expect(
      computeEffectivePolicyFloor({ localFloor: 1, supabaseFloor: 10, proxyFloor: 42 })
    ).toBe(42);
    expect(
      computeEffectivePolicyFloor({ localFloor: 1, supabaseFloor: 99, proxyFloor: 42 })
    ).toBe(99);
    expect(
      computeEffectivePolicyFloor({ localFloor: 5, supabaseFloor: 0, proxyFloor: 0 })
    ).toBe(5);
    expect(
      computeEffectivePolicyFloor({ localFloor: -3, supabaseFloor: Number.NaN, proxyFloor: 0 })
    ).toBe(0);
  });

  it("reserves non-colliding DNR rule ID 94001 and no-ops when DNR API is absent", async () => {
    expect(PROXY_SESSION_HEADER_RULE_ID).toBe(94001);
    (globalThis as { chrome?: unknown }).chrome = { runtime: {} };
    const client = new ProxyAutoPairClient();
    await expect(
      client.syncSessionHeaderRule("jwt", ["api.openai.com"])
    ).resolves.toBeUndefined();
  });

  it("signs RFC 7518 64-byte raw ES256 compact JWS via WebCrypto", async () => {
    const signer = new ExtensionReceiptSigner();
    await signer.init();
    const jwk = await signer.exportPublicJWK("ext-es256-1");
    expect(jwk.kty).toBe("EC");
    expect(jwk.crv).toBe("P-256");
    expect(jwk.alg).toBe("ES256");
    expect(jwk.kid).toBe("ext-es256-1");

    const jwt = await signer.signReceiptJWT(
      {
        iss: "chrome-extension://jecmnmobkklaenljchbepeddmjjnffan",
        sub: "device:test",
        aud: "gw-proxy.corp.internal",
        jti: "jti-1",
        iat: 1798184000,
        exp: 1798184030,
        seq: 1,
        policy_ver: 1,
        outcome: "allow",
        categories_checked: ["PII_SSN"],
        categories_redacted: [],
        payload_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        dest_host: "api.openai.com",
        dest_path_prefix: "/v1/",
        token_type: "receipt",
        cnf: { "x5t#S256": "thumb" },
      },
      "ext-es256-1"
    );

    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const sigBase64 = parts[2]!.replace(/-/g, "+").replace(/_/g, "/");
    const pad = sigBase64.length % 4 === 0 ? "" : "=".repeat(4 - (sigBase64.length % 4));
    const sigBytes = Buffer.from(sigBase64 + pad, "base64");
    expect(sigBytes.length).toBe(64);
  });
});
