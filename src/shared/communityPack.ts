// Community rule packs: format and verification.
//
// STEP 1 OF THE ROLLOUT IN docs/community-trust-model.md. The network path is
// still stubbed off in the service worker, and nothing here fetches anything.
// This module is the verification half, written and tested before it is
// connected to anything, so that the hard part is proven before it is wired up.
//
// WHY A SIGNATURE AND NOT JUST HTTPS
// TLS protects the bytes in transit between two endpoints. It does not bind the
// content to a publisher's decision, gives no offline verifiability, offers no
// revocation, and offers nothing at all if the origin is compromised - which is
// the case that matters, because the origin is what we are trying to
// distinguish from an impostor. A signature lets the extension verify a claim
// about the bytes independently of who delivered them.
//
// WHY THE SIGNATURE COVERS THE EXACT RECEIVED BYTES
// Signing a re-serialisation of the parsed object reintroduces a
// canonicalisation problem: key ordering, number formatting, and Unicode
// normalisation can all differ between the server's encoder and the client's,
// so the two can disagree about what was signed while each believes it is
// verifying the same document. Signing the raw body removes that entire class
// of bug. The server must sign exactly what it serves, and the client verifies
// exactly what it received.
//
// WHY EVERY FAILURE IS FATAL TO THE PACK
// A pack is a coherent policy unit. Dropping one bad rule from a validly signed
// pack would leave the user believing they have a protection they do not have,
// which is the same failure mode as a pack that never matches. So an invalid
// rule rejects the whole pack. A signature proves provenance, not quality, so a
// bad rule inside a signed pack is a publisher bug worth failing loudly on.

import { isValidCommunityRule, type CommunityRule } from "./customPatterns.js";

/** Hard ceiling on pack size, so a hostile or broken origin cannot exhaust memory. */
export const MAX_PACK_BYTES = 512 * 1024;
/** Hard ceiling on signed manifest size (256 KiB). */
export const MAX_MANIFEST_BYTES = 256 * 1024;
/** Community rule confidence is clamped strictly below local built-in rules. */
export const MAX_COMMUNITY_RULE_CONFIDENCE = 0.85;

export interface CommunityPack {
  packId: string;
  issuedAt: string;
  expiresAt: string;
  seq: number;
  minClientVersion: string;
  rules: CommunityRule[];
}

export interface SuccessorKeyDescriptor {
  keyId: string;
  publicKeyJwk: JsonWebKey;
  notBefore: string;
}

export interface CommunityPackManifest {
  packId: string;
  version: string;
  seq: number;
  publishedAt: string;
  expiresAt: string;
  sha256: string;
  size: number;
  minAppVersion: string;
  packUrl: string;
  keyId: string;
  revoked: boolean;
  revokedPackIds?: string[];
  successorKey?: SuccessorKeyDescriptor;
}

export type PackRejection =
  | "not-configured"
  | "too-large"
  | "malformed"
  | "expired"
  | "not-yet-valid"
  | "client-too-old"
  | "bad-signature"
  | "stale-sequence"
  | "stale-version"
  | "revoked"
  | "hash-mismatch"
  | "size-mismatch"
  | "insecure-url"
  | "fetch-failed"
  | "invalid-rules";

export type PackVerification =
  | { ok: true; pack: CommunityPack }
  | { ok: false; reason: PackRejection; detail?: string };

export interface VerifyOptions {
  /** The exact response body the publisher signed. Never a re-serialisation. */
  bodyBytes: Uint8Array;
  /** Detached signature, base64. Transported in a header, not in the body. */
  signatureBase64: string;
  /** Publisher public key pinned at build time. Null until a key is provisioned. */
  publicKeyJwk: JsonWebKey | null;
  now: Date;
  /** This extension's version, for the minClientVersion gate. */
  clientVersion: string;
  /** Highest seq already accepted for this packId, or null on first install. */
  highestAcceptedSeq: number | null;
  /** Maximum tolerated clock skew, so a wrong device clock cannot fail-open. */
  maxSkewMs?: number;
}

const DEFAULT_SKEW_MS = 24 * 60 * 60 * 1000;
const PACK_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_RULES_PER_PACK = 500;

/**
 * The publisher public key, pinned in source.
 *
 * Deliberately null. Until a key is actually provisioned and reviewed, there is
 * nothing to verify against, and the correct behaviour for a missing trust
 * anchor is to refuse everything rather than to fall back to an unverified
 * pack. Setting this to a real JWK is the step that makes step 3 possible, and
 * it is a visible diff that goes through review and a store release.
 */
export const PINNED_COMMUNITY_PACK_PUBLIC_KEY: JsonWebKey | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Compare dotted numeric versions. Returns a negative number when `a < b`.
 */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string): number[] | null => {
    const trimmed = v.trim().replace(/^v/i, "");
    // eslint-disable-next-line security/detect-unsafe-regex
    if (!/^\d+(\.\d+)*$/.test(trimmed)) return null;
    return trimmed.split(".").map(Number);
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    // eslint-disable-next-line security/detect-object-injection
    const da = pa[i] ?? 0;
    // eslint-disable-next-line security/detect-object-injection
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/** Structural check on the envelope. Does not authenticate anything. */
export function parseCommunityPack(bodyBytes: Uint8Array): PackVerification {
  if (bodyBytes.byteLength === 0) return { ok: false, reason: "malformed" };
  if (bodyBytes.byteLength > MAX_PACK_BYTES) return { ok: false, reason: "too-large" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!isRecord(parsed)) return { ok: false, reason: "malformed" };

  const { packId, issuedAt, expiresAt, seq, minClientVersion, rules } = parsed;
  if (typeof packId !== "string" || !PACK_ID_RE.test(packId)) return { ok: false, reason: "malformed" };
  if (typeof issuedAt !== "string" || Number.isNaN(Date.parse(issuedAt))) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof minClientVersion !== "string") return { ok: false, reason: "malformed" };
  if (compareVersions(minClientVersion, "0.0.0") === null) return { ok: false, reason: "malformed" };
  if (!Array.isArray(rules) || rules.length > MAX_RULES_PER_PACK) {
    return { ok: false, reason: "malformed" };
  }
  const invalid = rules.findIndex((r) => !isValidCommunityRule(r));
  if (invalid !== -1) {
    return { ok: false, reason: "invalid-rules", detail: `rule at index ${invalid}` };
  }

  return {
    ok: true,
    pack: {
      packId,
      issuedAt,
      expiresAt,
      seq,
      minClientVersion,
      rules: rules as CommunityRule[],
    },
  };
}

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    // eslint-disable-next-line security/detect-object-injection
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function verifySignature(
  bodyBytes: Uint8Array,
  signatureBase64: string,
  publicKeyJwk: JsonWebKey
): Promise<boolean> {
  const signature = base64ToBytes(signatureBase64);
  if (!signature) return false;
  const isEd25519 = publicKeyJwk.kty === "OKP" && publicKeyJwk.crv === "Ed25519";
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "jwk",
      publicKeyJwk,
      isEd25519 ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
  } catch {
    return false;
  }
  try {
    return await crypto.subtle.verify(
      isEd25519 ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" },
      key,
      signature as unknown as BufferSource,
      bodyBytes as unknown as BufferSource
    );
  } catch {
    return false;
  }
}

/**
 * Verify a pack end to end. Every rejection is fail-closed and typed, so a
 * caller can tell the user why community rules are unavailable instead of
 * failing silently or, worse, installing the pack anyway.
 */
export async function verifyCommunityPack(options: VerifyOptions): Promise<PackVerification> {
  const { bodyBytes, signatureBase64, publicKeyJwk, now, clientVersion, highestAcceptedSeq } = options;
  const skew = options.maxSkewMs ?? DEFAULT_SKEW_MS;

  // No trust anchor means no pack. Never "accept unverified" as a fallback.
  if (!publicKeyJwk) return { ok: false, reason: "not-configured" };

  const parsed = parseCommunityPack(bodyBytes);
  if (!parsed.ok) return parsed;
  const { pack } = parsed;

  const expires = Date.parse(pack.expiresAt);
  if (!(expires > now.getTime())) return { ok: false, reason: "expired" };
  if (Date.parse(pack.issuedAt) - skew > now.getTime()) return { ok: false, reason: "not-yet-valid" };

  const versionCmp = compareVersions(clientVersion, pack.minClientVersion);
  if (versionCmp === null) return { ok: false, reason: "client-too-old" };
  if (versionCmp < 0) return { ok: false, reason: "client-too-old" };

  if (!(await verifySignature(bodyBytes, signatureBase64, publicKeyJwk))) {
    return { ok: false, reason: "bad-signature" };
  }

  if (highestAcceptedSeq !== null && pack.seq <= highestAcceptedSeq) {
    return { ok: false, reason: "stale-sequence" };
  }

  return { ok: true, pack };
}

const ACCEPTED_PACK_KEY = "communityPackAccepted";
const REVOKED_PACKS_KEY = "communityPackRevoked";

export interface AcceptedPackRecord {
  seq: number;
  version?: string;
  publishedAt?: string;
  expiresAt: string;
  keyId?: string;
  sha256?: string;
}

/** Deterministic canonical JSON serialization (sorted keys, compact UTF-8, no trailing newline). */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  const serialize = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map((item) => serialize(item)).join(",")}]`;
    const record = v as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const k of keys) {
      // eslint-disable-next-line security/detect-object-injection
      const val = record[k];
      if (val === undefined) continue;
      entries.push(`${JSON.stringify(k)}:${serialize(val)}`);
    }
    return `{${entries.join(",")}}`;
  };
  return new TextEncoder().encode(serialize(value));
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const KEY_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export interface VerifyManifestOptions {
  manifestBytes: Uint8Array;
  signatureBase64: string;
  /** Pinned root verification key (or rotated successor key authenticated by root). */
  publicKeyJwk: JsonWebKey | null;
  now: Date;
  clientVersion: string;
  lastAccepted?: AcceptedPackRecord | null;
  revokedPackIds?: ReadonlySet<string>;
  maxSkewMs?: number;
}

export type ManifestVerification =
  | { ok: true; manifest: CommunityPackManifest }
  | { ok: false; reason: PackRejection; detail?: string; revokedPackIds?: string[] };

/**
 * Verify a signed community pack manifest.
 *
 * Security invariant (verify-before-parse): the cryptographic signature over
 * exact bytes is verified BEFORE JSON.parse() runs, preventing malformed
 * payloads from reaching the parser unauthenticated.
 */
export async function verifyCommunityManifest(
  options: VerifyManifestOptions
): Promise<ManifestVerification> {
  const { manifestBytes, signatureBase64, publicKeyJwk, now, clientVersion, lastAccepted, revokedPackIds } = options;
  const skew = options.maxSkewMs ?? DEFAULT_SKEW_MS;

  if (!publicKeyJwk) return { ok: false, reason: "not-configured" };
  if (manifestBytes.byteLength === 0) return { ok: false, reason: "malformed" };
  if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) return { ok: false, reason: "too-large" };

  // VERIFY BEFORE PARSE: check signature over exact received bytes first.
  const sigValid = await verifySignature(manifestBytes, signatureBase64, publicKeyJwk);
  if (!sigValid) return { ok: false, reason: "bad-signature" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!isRecord(parsed)) return { ok: false, reason: "malformed" };

  const {
    packId,
    version,
    seq,
    publishedAt,
    expiresAt,
    sha256,
    size,
    minAppVersion,
    packUrl,
    keyId,
    revoked,
    revokedPackIds: manifestRevoked,
    successorKey,
  } = parsed;

  if (typeof packId !== "string" || !PACK_ID_RE.test(packId)) return { ok: false, reason: "malformed" };
  if (typeof version !== "string" || compareVersions(version, "0.0.0") === null) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) return { ok: false, reason: "malformed" };
  if (typeof publishedAt !== "string" || Number.isNaN(Date.parse(publishedAt))) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof sha256 !== "string" || !SHA256_HEX_RE.test(sha256)) return { ok: false, reason: "malformed" };
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return { ok: false, reason: "malformed" };
  if (size > MAX_PACK_BYTES) return { ok: false, reason: "too-large" };
  if (typeof minAppVersion !== "string" || compareVersions(minAppVersion, "0.0.0") === null) {
    return { ok: false, reason: "malformed" };
  }
  if (typeof packUrl !== "string" || !packUrl.startsWith("https://")) {
    return { ok: false, reason: "insecure-url" };
  }
  if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) return { ok: false, reason: "malformed" };
  if (revoked !== undefined && typeof revoked !== "boolean") return { ok: false, reason: "malformed" };

  let validatedRevokedIds: string[] | undefined;
  if (manifestRevoked !== undefined) {
    if (!Array.isArray(manifestRevoked) || manifestRevoked.length > 1000) {
      return { ok: false, reason: "malformed" };
    }
    if (!manifestRevoked.every((id) => typeof id === "string" && PACK_ID_RE.test(id))) {
      return { ok: false, reason: "malformed" };
    }
    validatedRevokedIds = manifestRevoked as string[];
  }

  let validatedSuccessor: SuccessorKeyDescriptor | undefined;
  if (successorKey !== undefined) {
    if (
      !isRecord(successorKey) ||
      typeof successorKey.keyId !== "string" ||
      !KEY_ID_RE.test(successorKey.keyId) ||
      !isRecord(successorKey.publicKeyJwk) ||
      typeof successorKey.notBefore !== "string" ||
      Number.isNaN(Date.parse(successorKey.notBefore))
    ) {
      return { ok: false, reason: "malformed" };
    }
    validatedSuccessor = {
      keyId: successorKey.keyId,
      publicKeyJwk: successorKey.publicKeyJwk as JsonWebKey,
      notBefore: successorKey.notBefore,
    };
  }

  // Revocation check (either this manifest flags revoked=true, or packId is in revocation list).
  // Because the cryptographic signature was already verified above, return any signed
  // revokedPackIds so the caller can immediately persist them and disable already-installed packs.
  if (revoked === true || revokedPackIds?.has(packId) || validatedRevokedIds?.includes(packId)) {
    const signedRevocations = new Set<string>(validatedRevokedIds ?? []);
    if (revoked === true) signedRevocations.add(packId);
    return {
      ok: false,
      reason: "revoked",
      detail: `Pack "${packId}" has been revoked.`,
      ...(signedRevocations.size > 0 ? { revokedPackIds: [...signedRevocations] } : {}),
    };
  }

  // Expiry & clock skew (anti-freeze defence)
  if (!(Date.parse(expiresAt) > now.getTime())) return { ok: false, reason: "expired" };
  if (Date.parse(publishedAt) - skew > now.getTime()) return { ok: false, reason: "not-yet-valid" };

  // Client minimum version gate
  const clientCmp = compareVersions(clientVersion, minAppVersion);
  if (clientCmp === null || clientCmp < 0) return { ok: false, reason: "client-too-old" };

  // Monotonic sequence, version, and publishedAt (anti-rollback / anti-replay)
  if (lastAccepted) {
    if (seq <= lastAccepted.seq) return { ok: false, reason: "stale-sequence" };
    if (lastAccepted.version) {
      const verCmp = compareVersions(version, lastAccepted.version);
      if (verCmp === null || verCmp <= 0) return { ok: false, reason: "stale-version" };
    }
    if (lastAccepted.publishedAt && Date.parse(publishedAt) < Date.parse(lastAccepted.publishedAt)) {
      return { ok: false, reason: "stale-version", detail: "Manifest publishedAt moved backwards." };
    }
  }

  return {
    ok: true,
    manifest: {
      packId,
      version,
      seq,
      publishedAt,
      expiresAt,
      sha256: sha256.toLowerCase(),
      size,
      minAppVersion,
      packUrl,
      keyId,
      revoked: false,
      ...(validatedRevokedIds ? { revokedPackIds: validatedRevokedIds } : {}),
      ...(validatedSuccessor ? { successorKey: validatedSuccessor } : {}),
    },
  };
}

/**
 * Verify pack bytes bound by an already-verified signed manifest.
 * Checks exact byte length and SHA-256 hash BEFORE parsing JSON, then validates
 * every rule structurally (whole-pack rejection on any invalid rule).
 */
export async function verifyPackAgainstManifest(
  packBytes: Uint8Array,
  manifest: CommunityPackManifest,
  now: Date,
  clientVersion: string
): Promise<PackVerification> {
  if (packBytes.byteLength > MAX_PACK_BYTES) return { ok: false, reason: "too-large" };
  if (packBytes.byteLength !== manifest.size) {
    return {
      ok: false,
      reason: "size-mismatch",
      detail: `Expected ${manifest.size} bytes, got ${packBytes.byteLength}`,
    };
  }
  const actualHash = await sha256HexBytes(packBytes);
  if (actualHash !== manifest.sha256.toLowerCase()) {
    return { ok: false, reason: "hash-mismatch" };
  }

  const parsed = parseCommunityPack(packBytes);
  if (!parsed.ok) return parsed;
  const { pack } = parsed;

  if (pack.packId !== manifest.packId || pack.seq !== manifest.seq) {
    return { ok: false, reason: "malformed", detail: "Pack metadata does not match signed manifest." };
  }
  if (!(Date.parse(pack.expiresAt) > now.getTime())) return { ok: false, reason: "expired" };
  const clientCmp = compareVersions(clientVersion, pack.minClientVersion);
  if (clientCmp === null || clientCmp < 0) return { ok: false, reason: "client-too-old" };

  // Clamp community rule confidence strictly below built-in local rules
  const clampedRules: CommunityRule[] = pack.rules.map((r) => ({
    ...r,
    confidence: Math.min(r.confidence, MAX_COMMUNITY_RULE_CONFIDENCE),
  }));

  return { ok: true, pack: { ...pack, rules: clampedRules } };
}

/**
 * Fetch a remote HTTPS resource with a hard wire-level byte cap.
 * Aborts the stream immediately if bytes exceed `maxBytes` — never buffers first.
 */
export async function fetchBoundedBytes(
  url: string,
  maxBytes: number,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<{ ok: true; bytes: Uint8Array; headers: Headers } | { ok: false; reason: PackRejection; detail: string }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, reason: "insecure-url", detail: "Invalid URL." };
  }
  if (parsedUrl.protocol !== "https:") {
    return { ok: false, reason: "insecure-url", detail: "Community packs require HTTPS." };
  }

  const doFetch = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15_000);

  try {
    const res = await doFetch(parsedUrl.toString(), {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, reason: "fetch-failed", detail: `HTTP ${res.status}` };
    }
    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        controller.abort();
        return { ok: false, reason: "too-large", detail: `Content-Length ${declared} exceeds ${maxBytes} bytes.` };
      }
    }

    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        return { ok: false, reason: "too-large", detail: `Payload exceeds ${maxBytes} bytes.` };
      }
      return { ok: true, bytes: buf, headers: res.headers };
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too-large", detail: `Stream exceeded ${maxBytes} bytes ceiling.` };
      }
      chunks.push(value);
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes: merged, headers: res.headers };
  } catch (err) {
    return {
      ok: false,
      reason: "fetch-failed",
      detail: err instanceof Error ? err.message : "Network fetch failed",
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Highest sequence already accepted for a pack, or null on first install. */
export async function readAcceptedSeq(packId: string): Promise<number | null> {
  const rec = await readAcceptedPackRecord(packId);
  return rec ? rec.seq : null;
}

export async function readAcceptedPackRecord(packId: string): Promise<AcceptedPackRecord | null> {
  const raw = await chrome.storage.local.get(ACCEPTED_PACK_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const store = raw[ACCEPTED_PACK_KEY];
  if (!isRecord(store)) return null;
  // eslint-disable-next-line security/detect-object-injection
  const entry = store[packId];
  if (!isRecord(entry) || typeof entry.seq !== "number" || !Number.isInteger(entry.seq)) return null;
  return {
    seq: entry.seq,
    version: typeof entry.version === "string" ? entry.version : undefined,
    publishedAt: typeof entry.publishedAt === "string" ? entry.publishedAt : undefined,
    expiresAt: typeof entry.expiresAt === "string" ? entry.expiresAt : "",
    keyId: typeof entry.keyId === "string" ? entry.keyId : undefined,
    sha256: typeof entry.sha256 === "string" ? entry.sha256 : undefined,
  };
}

/**
 * Record an accepted pack so a later, older pack cannot be rolled back in.
 * Only ever called after `verifyCommunityPack` or `verifyPackAgainstManifest` returned ok.
 */
export async function recordAcceptedPack(
  pack: CommunityPack,
  meta?: { version?: string; publishedAt?: string; keyId?: string; sha256?: string }
): Promise<void> {
  const raw = await chrome.storage.local.get(ACCEPTED_PACK_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const current = isRecord(raw[ACCEPTED_PACK_KEY]) ? { ...raw[ACCEPTED_PACK_KEY] } : {};
  current[pack.packId] = {
    seq: pack.seq,
    expiresAt: pack.expiresAt,
    ...(meta?.version ? { version: meta.version } : {}),
    ...(meta?.publishedAt ? { publishedAt: meta.publishedAt } : {}),
    ...(meta?.keyId ? { keyId: meta.keyId } : {}),
    ...(meta?.sha256 ? { sha256: meta.sha256 } : {}),
  };
  await chrome.storage.local.set({ [ACCEPTED_PACK_KEY]: current });
}

export async function readRevokedPackIds(): Promise<Set<string>> {
  const raw = await chrome.storage.local.get(REVOKED_PACKS_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const arr = raw[REVOKED_PACKS_KEY];
  if (!Array.isArray(arr)) return new Set();
  return new Set(arr.filter((id): id is string => typeof id === "string" && PACK_ID_RE.test(id)));
}

export async function recordRevokedPackIds(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const existing = await readRevokedPackIds();
  for (const id of ids) {
    if (PACK_ID_RE.test(id)) existing.add(id);
  }
  await chrome.storage.local.set({ [REVOKED_PACKS_KEY]: [...existing] });
}
