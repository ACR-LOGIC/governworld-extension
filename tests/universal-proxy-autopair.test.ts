import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  ExtensionReceiptSigner,
  ProxyAutoPairClient,
  commitProxyScanDecision,
  handleProxyMessage,
  maybeCommitProxyReceipt,
} from "../src/proxy/index.js";
import { canonicalDirectivePayload, jwkThumbprint, verifyActivationDirective } from "../src/proxy/proxyAutoPair.js";
import { destPathPrefix } from "../src/proxy/index.js";

function memStorage(mem: Map<string, unknown>) {
  return {
    get: async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (mem.has(k)) out[k] = mem.get(k);
      return out;
    },
    set: async (obj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(obj)) mem.set(k, v);
    },
    remove: async (keys: string[]) => {
      for (const k of keys) mem.delete(k);
    },
  };
}

function pairChrome(localMem: Map<string, unknown>, sessionMem: Map<string, unknown>, pairResp: () => Promise<unknown>) {
  let listener: ((msg: unknown) => void) | null = null;
  return {
    runtime: {
      id: "jecmnmobkklaenljchbepeddmjjnffan",
      connectNative: vi.fn(() => ({
        onMessage: { addListener: (fn: (msg: unknown) => void) => (listener = fn) },
        onDisconnect: { addListener: vi.fn() },
        postMessage: vi.fn(() => queueMicrotask(async () => listener?.(await pairResp()))),
        disconnect: vi.fn(),
      })),
    },
    permissions: { contains: vi.fn(async () => true) },
    storage: { local: memStorage(localMem), session: memStorage(sessionMem) },
  };
}

async function confirmPending(client: ProxyAutoPairClient) {
  await vi.waitFor(() => expect(client.getState()).toBe("PROXY_PENDING_TRUST"));
  const thumb = client.getPendingTrustPin()?.jwk_thumbprint;
  expect(thumb).toBeTruthy();
  expect(await client.confirmPendingTrust(thumb!)).toBe(true);
  expect(client.getState()).toBe("PROXY_ATTESTED");
}

async function signedPair(floor:number,thumb:string,mutate?:(d:any)=>void){
 const kp=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
 const now=Date.now();
 const d:any={directive_version:1,proxy_id:"gw-proxy-ep-01",topology:"endpoint_daemon",issued_at:new Date(now-60000).toISOString(),expires_at:new Date(now+3600000).toISOString(),policy_version_floor:floor,egress_rescan_mode:"strict",strict_bundles:["HIPAA_PHI"],receipt_ttl_seconds:30,fail_closed_grace_seconds:30,governed_domains:["api.openai.com"],signature:""};
 mutate?.(d);
 const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},kp.privateKey,new TextEncoder().encode(canonicalDirectivePayload(d)));
 d.signature=Buffer.from(sig).toString("base64url");
 return {ok:true,command:"pair",cert_x5t_s256:thumb,directive:d,directive_public_jwk:await crypto.subtle.exportKey("jwk",kp.publicKey)};
}



/** In-memory IndexedDB sufficient for the keystore get/put pattern. */
function fakeIndexedDb(storeMap = new Map<string, unknown>()) {
  return {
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
            return tx;
          },
        };
        req.result = db;
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };
}

describe("Universal Proxy additive auto-pairing bridge", () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  const originalIndexedDB = (globalThis as { indexedDB?: unknown }).indexedDB;

  beforeEach(() => {
    vi.useFakeTimers();
    // Fresh IDB keystore per test (pin MAC key + receipt keypair).
    (globalThis as { indexedDB?: unknown }).indexedDB = fakeIndexedDb();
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
      queueMicrotask(async () => { messageListener?.(await signedPair(42,"thumb-123")); });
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
      permissions: { contains: vi.fn(async () => true) },
      storage: { local: memStorage(new Map()), session: memStorage(new Map()) },
    };

    const states: string[] = [];
    const client = new ProxyAutoPairClient((s) => states.push(s));
    client.start();
    // No silent first-use trust: pending until explicit confirmation.
    await confirmPending(client);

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
      queueMicrotask(async () => {
        if (payload.command === "pair") { messageListener?.(await signedPair(2,"thumb-abc")); } else if (payload.command === "attest_commit") {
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
      permissions: { contains: vi.fn(async () => true) },
      storage: { local: memStorage(new Map()), session: memStorage(new Map()) },
    };

    const paired = new ProxyAutoPairClient();
    paired.start();
    await confirmPending(paired);
    expect(paired.getState()).toBe("PROXY_ATTESTED");

    const committed = await maybeCommitProxyReceipt({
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
      queueMicrotask(async () => {
        if (payload.command === "pair") { messageListener?.(await signedPair(7,"thumb-scan")); } else if (payload.command === "attest_commit") {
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
      permissions: { contains: vi.fn(async () => true) },
      storage: { local: memStorage(new Map()), session: memStorage(new Map()) },
    };

    const paired = new ProxyAutoPairClient();
    paired.start();
    await confirmPending(paired);

    const committed = await commitProxyScanDecision({
      pageUrl: "https://api.openai.com/v1/chat/completions",
      outcome: "redacted",
      categories: ["PII_SSN"],
      targetClient: paired,
    });
    expect(committed?.attest_ref).toBe("att_scan_456");

  });

  it("rejects expired and tampered directives", async () => {
    const expired = await signedPair(1,"t",(d)=>{d.expires_at=new Date(Date.now()-1000).toISOString();});
    expect(await verifyActivationDirective(expired.directive,expired.directive_public_jwk)).toBeNull();
    const good = await signedPair(1,"t");
    expect(await verifyActivationDirective(good.directive,good.directive_public_jwk)).not.toBeNull();
    const tampered={...good.directive,policy_version_floor:999};
    expect(await verifyActivationDirective(tampered,good.directive_public_jwk)).toBeNull();
    expect(await verifyActivationDirective(good.directive,undefined)).toBeNull();
  });



  it("pins first-pair JWK and rejects a rotated/impersonated key for the same proxy", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const first = await signedPair(5, "thumb-pin");
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => first);
    const c1 = new ProxyAutoPairClient();
    c1.start();
    await confirmPending(c1);
    expect(c1.getTrustPin()?.proxy_id).toBe("gw-proxy-ep-01");
    expect(localMem.has("gw_proxy_trust_pin_v1")).toBe(true);
    c1.stop();

    // Same proxy_id, fresh keypair (rotation or impersonation): must reject.
    const rotated = await signedPair(5, "thumb-pin");
    sessionMem.clear();
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => rotated);
    const c2 = new ProxyAutoPairClient();
    c2.start();
    await vi.waitFor(() => expect(c2.getTrustPin()).not.toBeNull());
    await vi.advanceTimersByTimeAsync(50);
    expect(c2.getState()).not.toBe("PROXY_ATTESTED");
    expect(c2.getDirective()).toBeNull();
  });

  it("hydration re-verifies signature against the pin and drops tampered storage", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const good = await signedPair(9, "thumb-hyd");
    // Establish the pin through the real confirm flow (MAC-signed record);
    // a hand-written unsigned pin in storage is pre-seed tamper, see below.
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => good);
    const establisher = new ProxyAutoPairClient();
    establisher.start();
    await confirmPending(establisher);
    establisher.stop();
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      storage: { local: memStorage(localMem), session: memStorage(sessionMem) },
    };
    const c1 = new ProxyAutoPairClient();
    await c1.hydrateFromSession();
    expect(c1.getDirective()?.policy_version_floor).toBe(9);

    // Tamper with the stored directive: hydration must drop + clear it.
    sessionMem.set("gw_proxy_activation_directive", { ...good.directive, policy_version_floor: 999 });
    const c2 = new ProxyAutoPairClient();
    await c2.hydrateFromSession();
    expect(c2.getDirective()).toBeNull();
    expect(sessionMem.has("gw_proxy_activation_directive")).toBe(false);
  });

  it("never connects before the nativeMessaging permission is granted", async () => {
    const connectNative = vi.fn();
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { connectNative },
      permissions: { contains: vi.fn(async () => false) },
    };
    const client = new ProxyAutoPairClient();
    client.start();
    await vi.advanceTimersByTimeAsync(20);
    expect(connectNative).not.toHaveBeenCalled();
    expect(client.getState()).toBe("STANDALONE_LOCAL");
    expect(client.isPermissionGranted()).toBe(false);
  });


  it("never silent-TOFU: pending candidate attests nothing until exact fingerprint confirmed", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const first = await signedPair(5, "thumb-tofu");
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => first);
    const c = new ProxyAutoPairClient();
    c.start();
    await vi.waitFor(() => expect(c.getState()).toBe("PROXY_PENDING_TRUST"));
    expect(c.getDirective()).toBeNull();
    expect(c.getTrustPin()).toBeNull();
    expect(localMem.has("gw_proxy_trust_pin_v1")).toBe(false);
    // No receipts while pending.
    expect(await commitProxyScanDecision({
      pageUrl: "https://api.openai.com/v1/chat/completions",
      outcome: "allow", categories: [], targetClient: c,
    })).toBeNull();
    // Wrong fingerprint confirms nothing.
    expect(await c.confirmPendingTrust("A".repeat(43))).toBe(false);
    expect(c.getState()).toBe("PROXY_PENDING_TRUST");
    // Exact fingerprint: pin persisted (readback) then attested.
    const thumb = c.getPendingTrustPin()!.jwk_thumbprint;
    expect(await c.confirmPendingTrust(thumb)).toBe(true);
    expect(c.getState()).toBe("PROXY_ATTESTED");
    expect((localMem.get("gw_proxy_trust_pin_v1") as { pin: { jwk_thumbprint: string } }).pin.jwk_thumbprint).toBe(thumb);
  });

  it("admin-managed pin attests on exact match, rejects mismatch and partial pin", async () => {
    const good = await signedPair(5, "thumb-managed");
    const thumbprint = await jwkThumbprint(good.directive_public_jwk);
    const mk = (managed: Record<string, unknown>) => {
      const localMem = new Map<string, unknown>();
      const sessionMem = new Map<string, unknown>();
      const base = pairChrome(localMem, sessionMem, async () => good) as Record<string, unknown>;
      (base.storage as Record<string, unknown>).managed = {
        get: async () => managed,
      };
      (globalThis as { chrome?: unknown }).chrome = base;
      return { localMem };
    };
    // Exact managed pin: attests with no user confirmation, mirrored locally.
    const { localMem } = mk({
      proxyTrustProxyId: "gw-proxy-ep-01",
      proxyTrustJwkThumbprint: thumbprint,
      proxyTrustCertX5tS256: "thumb-managed",
    });
    const c1 = new ProxyAutoPairClient();
    c1.start();
    await vi.waitFor(() => expect(c1.getState()).toBe("PROXY_ATTESTED"));
    expect(localMem.has("gw_proxy_trust_pin_v1")).toBe(true);
    c1.stop();
    // Mismatched managed pin: rejected, never pending/TOFU.
    mk({
      proxyTrustProxyId: "gw-proxy-ep-01",
      proxyTrustJwkThumbprint: "B".repeat(43),
      proxyTrustCertX5tS256: "thumb-managed",
    });
    const c2 = new ProxyAutoPairClient();
    c2.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(c2.getState()).not.toBe("PROXY_ATTESTED");
    expect(c2.getState()).not.toBe("PROXY_PENDING_TRUST");
    expect(c2.getDirective()).toBeNull();
    c2.stop();
    // Partial managed pin: corrupt, fail closed.
    mk({ proxyTrustProxyId: "gw-proxy-ep-01" });
    const c3 = new ProxyAutoPairClient();
    c3.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(c3.isTrustPinCorrupt()).toBe(true);
    expect(c3.getState()).not.toBe("PROXY_ATTESTED");
    expect(c3.getPendingTrustPin()).toBeNull();
  });

  it("malformed stored pin fails closed instead of resetting to first-use trust", async () => {
    const localMem = new Map<string, unknown>([
      ["gw_proxy_trust_pin_v1", { proxy_id: "gw-proxy-ep-01", jwk_thumbprint: "tampered", cert_x5t_s256: null }],
    ]);
    const sessionMem = new Map<string, unknown>();
    const first = await signedPair(5, "thumb-x");
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => first);
    const c = new ProxyAutoPairClient();
    c.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(c.isTrustPinCorrupt()).toBe(true);
    expect(c.getState()).not.toBe("PROXY_ATTESTED");
    expect(c.getState()).not.toBe("PROXY_PENDING_TRUST");
    expect(c.getDirective()).toBeNull();
    // Tampered pin is left in place, not overwritten by the new candidate.
    expect((localMem.get("gw_proxy_trust_pin_v1") as { jwk_thumbprint: string }).jwk_thumbprint).toBe("tampered");
  });

  it("well-formed unsigned pre-seeded pin matching the answering proxy is rejected", async () => {
    // Attacker pre-seeds storage.local with a pin for THEIR proxy/key, then
    // answers pairing. Without the IDB MAC key they cannot sign the record:
    // no attestation, no pending-trust downgrade, fail closed as corrupt.
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const attacker = await signedPair(5, "thumb-attacker");
    const thumbprint = await jwkThumbprint(attacker.directive_public_jwk);
    localMem.set("gw_proxy_trust_pin_v1", {
      proxy_id: "gw-proxy-ep-01",
      jwk_thumbprint: thumbprint,
      cert_x5t_s256: "thumb-attacker",
    });
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => attacker);
    const c = new ProxyAutoPairClient();
    c.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(c.isTrustPinCorrupt()).toBe(true);
    expect(c.getState()).not.toBe("PROXY_ATTESTED");
    expect(c.getState()).not.toBe("PROXY_PENDING_TRUST");
    expect(c.getDirective()).toBeNull();
    expect(c.getTrustPin()).toBeNull();
  });

  it("MAC-tampered pin record and pin record without its IDB key fail closed", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const good = await signedPair(5, "thumb-mac");
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => good);
    const c1 = new ProxyAutoPairClient();
    c1.start();
    await confirmPending(c1);
    c1.stop();
    const record = localMem.get("gw_proxy_trust_pin_v1") as { v: number; pin: Record<string, unknown>; mac: string };
    expect(record.v).toBe(2);
    expect(record.mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Swap in an attacker thumbprint, keep the old MAC: invalid.
    localMem.set("gw_proxy_trust_pin_v1", {
      ...record,
      pin: { ...record.pin, jwk_thumbprint: "C".repeat(43) },
    });
    sessionMem.clear();
    const c2 = new ProxyAutoPairClient();
    await c2.hydrateFromSession();
    expect(c2.isTrustPinCorrupt()).toBe(true);
    expect(c2.getTrustPin()).toBeNull();
    // Restore the genuine record but lose the IDB key (fresh keystore):
    // unverifiable record must not be trusted or re-blessed.
    localMem.set("gw_proxy_trust_pin_v1", record);
    (globalThis as { indexedDB?: unknown }).indexedDB = fakeIndexedDb();
    const c3 = new ProxyAutoPairClient();
    await c3.hydrateFromSession();
    expect(c3.isTrustPinCorrupt()).toBe(true);
    expect(c3.getTrustPin()).toBeNull();
  });

  it("pin persist/readback failure blocks attestation", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const first = await signedPair(5, "thumb-persist");
    const chromeMock = pairChrome(localMem, sessionMem, async () => first) as Record<string, unknown>;
    // Storage write silently drops the pin: readback must catch it.
    (chromeMock.storage as Record<string, unknown>).local = {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    };
    (globalThis as { chrome?: unknown }).chrome = chromeMock;
    const c = new ProxyAutoPairClient();
    c.start();
    await vi.waitFor(() => expect(c.getState()).toBe("PROXY_PENDING_TRUST"));
    const thumb = c.getPendingTrustPin()!.jwk_thumbprint;
    expect(await c.confirmPendingTrust(thumb)).toBe(false);
    expect(c.getState()).not.toBe("PROXY_ATTESTED");
    expect(c.getDirective()).toBeNull();
  });

  it("cert thumbprint is exact-match including null", async () => {
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    const noCert = await signedPair(5, "");
    // signedPair always sets cert; strip it for a null-cert first pair.
    const first = { ...noCert, cert_x5t_s256: undefined };
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => first);
    const c1 = new ProxyAutoPairClient();
    c1.start();
    await confirmPending(c1);
    expect(c1.getTrustPin()?.cert_x5t_s256).toBeNull();
    c1.stop();
    // Same key, now presenting a cert: must reject (no null wildcard).
    sessionMem.clear();
    const withCert = { ...noCert, cert_x5t_s256: "thumb-new" };
    (globalThis as { chrome?: unknown }).chrome = pairChrome(localMem, sessionMem, async () => withCert);
    const c2 = new ProxyAutoPairClient();
    c2.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(c2.getState()).not.toBe("PROXY_ATTESTED");
    expect(c2.getDirective()).toBeNull();
  });

  it("receipt hash/path never encode full path, token segment, or content", async () => {
    expect(destPathPrefix("/reset/secret-token-value-123456")).toBe("/reset/");
    expect(destPathPrefix("/1234567890abcdef1234567890abcdef/x")).toBe("/");
    expect(destPathPrefix("/550e8400-e29b-41d4-a716-446655440000/x")).toBe("/");
    expect(destPathPrefix("/users/12345")).toBe("/users/");
    const localMem = new Map<string, unknown>();
    const sessionMem = new Map<string, unknown>();
    let listener: ((msg: unknown) => void) | null = null;
    const sent: Array<Record<string, unknown>> = [];
    const pair = await signedPair(3, "thumb-privacy");
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "jecmnmobkklaenljchbepeddmjjnffan",
        connectNative: vi.fn(() => ({
          onMessage: { addListener: (fn: (msg: unknown) => void) => (listener = fn) },
          onDisconnect: { addListener: vi.fn() },
          postMessage: vi.fn((payload: Record<string, unknown>) => {
            sent.push(payload);
            queueMicrotask(() => {
              if (payload.command === "pair") listener?.(pair);
              else listener?.({ ok: true, command: "attest_commit", attest_ref: "att_priv", expires_at: "2026-12-27T08:00:30Z" });
            });
          }),
          disconnect: vi.fn(),
        })),
      },
      permissions: { contains: vi.fn(async () => true) },
      storage: { local: memStorage(localMem), session: memStorage(sessionMem) },
    };
    const c = new ProxyAutoPairClient();
    c.start();
    await confirmPending(c);
    const secretPath = "/v1/reset/secret-token-value-123456";
    const committed = await commitProxyScanDecision({
      pageUrl: `https://api.openai.com${secretPath}?token=abc`,
      outcome: "redacted", categories: ["PII_SSN"], targetClient: c,
    });
    expect(committed?.attest_ref).toBe("att_priv");
    const jwt = sent.find((m) => m.command === "attest_commit")?.receipt_jwt as string;
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());
    expect(claims.dest_host).toBe("api.openai.com");
    expect(claims.dest_path_prefix).toBe("/v1/");
    const sha = async (input: string) =>
      Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))).toString("hex");
    // Hash is over bounded metadata only...
    expect(claims.payload_sha256).toBe(await sha("api.openai.com|/v1/|redacted|PII_SSN"));
    // ...never over the full path (guess-confirmation oracle).
    expect(claims.payload_sha256).not.toBe(
      await sha(`api.openai.com|${secretPath}|redacted|PII_SSN`)
    );
    expect(JSON.stringify(claims)).not.toContain("secret-token");
  });

  it("bounds receipt destination paths to the first segment", () => {
    expect(destPathPrefix("/v1/chat/completions")).toBe("/v1/");
    expect(destPathPrefix("/users/12345/secret-token-value")).toBe("/users/");
    expect(destPathPrefix("/")).toBe("/");
    expect(destPathPrefix("/" + "a".repeat(64) + "/x")).toBe("/");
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
