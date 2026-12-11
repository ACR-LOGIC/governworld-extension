// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_COMMUNITY_RULE_CONFIDENCE,
  MAX_MANIFEST_BYTES,
  MAX_PACK_BYTES,
  canonicalJsonBytes,
  fetchBoundedBytes,
  verifyCommunityManifest,
  verifyPackAgainstManifest,
} from "../src/shared/communityPack.js";
import {
  loadInstalledCommunityPacks,
  saveCommunityPackSource,
  syncAllCommunityPackSources,
  syncCommunityPackSource,
  type CommunityPackSource,
} from "../src/service-worker/communityPackService.js";

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signEc(bytes: Uint8Array, privateKey: CryptoKey): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    bytes as unknown as BufferSource
  );
  return toBase64(sig);
}

const VALID_RULE = {
  ruleId: "rule_comm_01",
  name: "Case Number",
  category: "custom",
  pattern: "CASE-\\d{6}",
  flags: "gi",
  confidence: 0.99, // intentionally above cap to verify clamping
  totalVotes: 25,
  upvotes: 24,
  downvotes: 1,
  verificationStatus: "approved",
  createdByHandle: "reviewer1",
  createdAt: "2026-10-01T00:00:00.000Z",
};

describe("Item 8: Signed community rule packs distribution, revocation & anti-rollback", () => {
  let localStore: Record<string, unknown>;
  let rootPrivate: CryptoKey;
  let rootPublicJwk: JsonWebKey;
  let attackerPrivate: CryptoKey;
  let successorPrivate: CryptoKey;
  let successorPublicJwk: JsonWebKey;

  const NOW = new Date("2026-11-01T12:00:00.000Z");

  beforeEach(async () => {
    localStore = {};
    vi.stubGlobal("chrome", {
      runtime: { getManifest: () => ({ version: "0.6.0" }) },
      storage: {
        local: {
          get: vi.fn(async (key?: string | string[]) => {
            if (typeof key === "string") return { [key]: localStore[key] };
            return { ...localStore };
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
          remove: vi.fn(async (key: string) => {
            delete localStore[key];
          }),
        },
      },
    });

    const root = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    rootPrivate = root.privateKey;
    rootPublicJwk = await crypto.subtle.exportKey("jwk", root.publicKey);

    const attacker = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    attackerPrivate = attacker.privateKey;

    const succ = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    successorPrivate = succ.privateKey;
    successorPublicJwk = await crypto.subtle.exportKey("jwk", succ.publicKey);
  });

  async function buildSignedRelease(opts: {
    packId?: string;
    version?: string;
    seq?: number;
    publishedAt?: string;
    expiresAt?: string;
    rules?: unknown[];
    revoked?: boolean;
    revokedPackIds?: string[];
    signingKey?: CryptoKey;
    keyId?: string;
    successorKey?: { keyId: string; publicKeyJwk: JsonWebKey; notBefore: string };
    tamperPackBytes?: boolean;
  } = {}) {
    const packObj = {
      packId: opts.packId ?? "core-healthcare",
      issuedAt: opts.publishedAt ?? "2026-11-01T00:00:00.000Z",
      expiresAt: opts.expiresAt ?? "2026-11-15T00:00:00.000Z",
      seq: opts.seq ?? 1,
      minClientVersion: "0.5.0",
      rules: opts.rules ?? [VALID_RULE],
    };
    const packBytes = canonicalJsonBytes(packObj);
    const hash = await sha256Hex(packBytes);
    const manifestObj: Record<string, unknown> = {
      packId: packObj.packId,
      version: opts.version ?? "1.0.0",
      seq: packObj.seq,
      publishedAt: packObj.issuedAt,
      expiresAt: packObj.expiresAt,
      sha256: hash,
      size: packBytes.byteLength,
      minAppVersion: "0.5.0",
      packUrl: "https://rules.governworld.example/packs/core-healthcare.json",
      keyId: opts.keyId ?? "root-2026",
      revoked: opts.revoked ?? false,
    };
    if (opts.revokedPackIds) manifestObj.revokedPackIds = opts.revokedPackIds;
    if (opts.successorKey) manifestObj.successorKey = opts.successorKey;

    const manifestBytes = canonicalJsonBytes(manifestObj);
    const sig = await signEc(manifestBytes, opts.signingKey ?? rootPrivate);
    const servedPackBytes = opts.tamperPackBytes
      ? new Uint8Array([...packBytes.slice(0, -1), packBytes[packBytes.length - 1] ^ 0x01])
      : packBytes;

    return { manifestBytes, sig, packBytes: servedPackBytes };
  }

  function makeMockFetch(manifestUrl: string, manifestBytes: Uint8Array, sig: string, packUrl: string, packBytes: Uint8Array) {
    return vi.fn(async (url: string) => {
      if (url === manifestUrl) {
        return new Response(manifestBytes.slice().buffer, {
          status: 200,
          headers: { "x-governworld-signature": sig },
        });
      }
      if (url === packUrl) {
        return new Response(packBytes.slice().buffer, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
  }

  it("verifies manifest signature BEFORE parsing malformed JSON", async () => {
    const junk = new TextEncoder().encode("{{{ not json at all");
    const badSig = await signEc(junk, attackerPrivate);
    const res = await verifyCommunityManifest({
      manifestBytes: junk,
      signatureBase64: badSig,
      publicKeyJwk: rootPublicJwk,
      now: NOW,
      clientVersion: "0.6.0",
    });
    expect(res).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("enforces wire-level byte cap by aborting streams above ceiling", async () => {
    const bigChunk = new Uint8Array(MAX_PACK_BYTES + 1024);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bigChunk);
        controller.close();
      },
    });
    const mockFetch = vi.fn(async () => new Response(stream, { status: 200 })) as unknown as typeof fetch;
    const res = await fetchBoundedBytes("https://rules.governworld.example/huge.json", MAX_PACK_BYTES, {
      fetchImpl: mockFetch,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("too-large");
  });

  it("rejects non-HTTPS URLs", async () => {
    const res = await fetchBoundedBytes("http://insecure.example/manifest.json", MAX_MANIFEST_BYTES);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("insecure-url");
  });

  it("fetches, verifies hash & schema, clamps confidence, stages & activates, and rejects rollback", async () => {
    const source: CommunityPackSource = {
      id: "src-healthcare",
      name: "Healthcare Community",
      manifestUrl: "https://rules.governworld.example/manifest.json",
      pinnedPublicKeyJwk: rootPublicJwk,
      keyId: "root-2026",
      enabled: true,
    };
    await saveCommunityPackSource(source);

    const rel1 = await buildSignedRelease({ seq: 2, version: "1.1.0" });
    const fetch1 = makeMockFetch(
      source.manifestUrl,
      rel1.manifestBytes,
      rel1.sig,
      "https://rules.governworld.example/packs/core-healthcare.json",
      rel1.packBytes
    );

    const r1 = await syncCommunityPackSource(source, { fetchImpl: fetch1, now: NOW, clientVersion: "0.6.0" });
    expect(r1.ok).toBe(true);
    expect(r1.updated).toBe(true);
    expect(r1.pack?.rules[0].confidence).toBe(MAX_COMMUNITY_RULE_CONFIDENCE);

    // Attempt rollback to seq 1 / version 1.0.0 — MUST be rejected and preserve v1.1.0
    const relOld = await buildSignedRelease({ seq: 1, version: "1.0.0" });
    const fetchOld = makeMockFetch(
      source.manifestUrl,
      relOld.manifestBytes,
      relOld.sig,
      "https://rules.governworld.example/packs/core-healthcare.json",
      relOld.packBytes
    );
    const rOld = await syncCommunityPackSource(source, { fetchImpl: fetchOld, now: NOW, clientVersion: "0.6.0" });
    expect(rOld.ok).toBe(false);
    expect(rOld.reason).toBe("stale-sequence");

    const installed = await loadInstalledCommunityPacks(NOW);
    expect(installed).toHaveLength(1);
    expect(installed[0].version).toBe("1.1.0");
  });

  it("rejects tampered pack bytes (SHA-256 mismatch) and keeps last-good pack intact", async () => {
    const source: CommunityPackSource = {
      id: "src-hc",
      name: "HC",
      manifestUrl: "https://rules.governworld.example/manifest.json",
      pinnedPublicKeyJwk: rootPublicJwk,
      keyId: "root-2026",
      enabled: true,
    };
    await saveCommunityPackSource(source);

    const good = await buildSignedRelease({ seq: 1, version: "1.0.0" });
    await syncCommunityPackSource(source, {
      fetchImpl: makeMockFetch(source.manifestUrl, good.manifestBytes, good.sig, "https://rules.governworld.example/packs/core-healthcare.json", good.packBytes),
      now: NOW,
    });

    const tampered = await buildSignedRelease({ seq: 2, version: "1.1.0", tamperPackBytes: true });
    const res = await syncCommunityPackSource(source, {
      fetchImpl: makeMockFetch(source.manifestUrl, tampered.manifestBytes, tampered.sig, "https://rules.governworld.example/packs/core-healthcare.json", tampered.packBytes),
      now: NOW,
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("hash-mismatch");

    const installed = await loadInstalledCommunityPacks(NOW);
    expect(installed[0].version).toBe("1.0.0");
  });

  it("enforces signed revocation list and offline expiry stop condition", async () => {
    const source: CommunityPackSource = {
      id: "src-rev",
      name: "Rev",
      manifestUrl: "https://rules.governworld.example/manifest.json",
      pinnedPublicKeyJwk: rootPublicJwk,
      keyId: "root-2026",
      enabled: true,
    };
    await saveCommunityPackSource(source);

    const good = await buildSignedRelease({ seq: 1, version: "1.0.0", expiresAt: "2026-11-10T00:00:00.000Z" });
    await syncCommunityPackSource(source, {
      fetchImpl: makeMockFetch(source.manifestUrl, good.manifestBytes, good.sig, "https://rules.governworld.example/packs/core-healthcare.json", good.packBytes),
      now: NOW,
    });

    // After expiresAt, offline stop condition flags stale warning and stops serving expired rules
    const future = new Date("2026-11-20T00:00:00.000Z");
    const failFetch = vi.fn(async () => new Response("offline", { status: 503 })) as unknown as typeof fetch;
    const synced = await syncAllCommunityPackSources({ fetchImpl: failFetch, now: future });
    expect(synced.activeRules).toHaveLength(0);
    expect(synced.staleWarnings[0]).toMatch(/expired/i);

    // Revoked manifest refuses even with a valid signature
    const revokedRel = await buildSignedRelease({ seq: 2, version: "1.1.0", revoked: true });
    const revRes = await syncCommunityPackSource(source, {
      fetchImpl: makeMockFetch(source.manifestUrl, revokedRel.manifestBytes, revokedRel.sig, "https://rules.governworld.example/packs/core-healthcare.json", revokedRel.packBytes),
      now: NOW,
    });
    expect(revRes.ok).toBe(false);
    expect(revRes.reason).toBe("revoked");
  });

  it("supports root-authenticated key rotation to a successor key", async () => {
    const source: CommunityPackSource = {
      id: "src-rot",
      name: "Rot",
      manifestUrl: "https://rules.governworld.example/manifest.json",
      pinnedPublicKeyJwk: rootPublicJwk,
      keyId: "root-2026",
      enabled: true,
    };
    await saveCommunityPackSource(source);

    // Release 1 signed by root announces successorKey effective 2026-11-05
    const r1 = await buildSignedRelease({
      seq: 1,
      version: "1.0.0",
      successorKey: {
        keyId: "rot-2026-q4",
        publicKeyJwk: successorPublicJwk,
        notBefore: "2026-11-05T00:00:00.000Z",
      },
    });
    const res1 = await syncCommunityPackSource(source, {
      fetchImpl: makeMockFetch(source.manifestUrl, r1.manifestBytes, r1.sig, "https://rules.governworld.example/packs/core-healthcare.json", r1.packBytes),
      now: NOW,
    });
    expect(res1.ok).toBe(true);

    // After notBefore, release 2 signed by successor key verifies cleanly!
    const afterRotation = new Date("2026-11-06T00:00:00.000Z");
    const r2 = await buildSignedRelease({
      seq: 2,
      version: "1.1.0",
      publishedAt: "2026-11-05T12:00:00.000Z",
      expiresAt: "2026-11-25T00:00:00.000Z",
      signingKey: successorPrivate,
      keyId: "rot-2026-q4",
    });
    const synced = await syncAllCommunityPackSources({
      fetchImpl: makeMockFetch(source.manifestUrl, r2.manifestBytes, r2.sig, "https://rules.governworld.example/packs/core-healthcare.json", r2.packBytes),
      now: afterRotation,
    });
    expect(synced.results[0].ok).toBe(true);
    expect(synced.results[0].pack?.keyId).toBe("rot-2026-q4");
  });

  it("rejects whole pack if a single rule fails schema/ReDoS validation", async () => {
    const badPack = await buildSignedRelease({
      seq: 3,
      version: "1.2.0",
      rules: [VALID_RULE, { ...VALID_RULE, ruleId: "bad_redos", pattern: "(a+)+$" }],
    });
    const mRes = await verifyCommunityManifest({
      manifestBytes: badPack.manifestBytes,
      signatureBase64: badPack.sig,
      publicKeyJwk: rootPublicJwk,
      now: NOW,
      clientVersion: "0.6.0",
    });
    expect(mRes.ok).toBe(true);
    if (!mRes.ok) return;
    const pRes = await verifyPackAgainstManifest(badPack.packBytes, mRes.manifest, NOW, "0.6.0");
    expect(pRes.ok).toBe(false);
    if (!pRes.ok) expect(pRes.reason).toBe("invalid-rules");
  });
});
