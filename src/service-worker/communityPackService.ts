// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Community rule pack distribution, verification, atomic staging, and update scheduler.
//
// Security invariants:
// - Opt-in per pack source: nothing is fetched unless the user adds/enables a source
//   with a locally pinned verification public key (never trust a key sent by the server).
// - Verify-before-parse: manifest signature is verified over exact bytes before JSON.parse.
// - Wire-level byte cap: aborts stream if manifest > 256 KiB or pack > 512 KiB.
// - Hash binding + whole-pack rejection: pack bytes must match manifest SHA-256 & size,
//   and every rule must pass isValidCommunityRule + isSafeRegex.
// - Monotonic seq/version + expiry + revocation: prevents rollback, replay, freeze, and
//   revoked-pack installation.
// - Staged atomic activation: last-good installed pack stays active until the new pack
//   fully verifies; on any failure, old pack is preserved and a non-blocking error is returned.
// - Offline stop condition: an installed pack whose expiresAt is in the past is flagged as
//   stale-expired (never silently served as fresh).

import {
  MAX_MANIFEST_BYTES,
  MAX_PACK_BYTES,
  fetchBoundedBytes,
  readAcceptedPackRecord,
  readRevokedPackIds,
  recordAcceptedPack,
  recordRevokedPackIds,
  verifyCommunityManifest,
  verifyPackAgainstManifest,
  type CommunityPack,
  type CommunityPackManifest,
  type PackRejection,
} from "../shared/communityPack.js";
import type { CommunityRule } from "../shared/customPatterns.js";

export const ALARM_NAME_COMMUNITY_PACKS = "governworld-community-pack-sync";
export const COMMUNITY_PACK_SYNC_PERIOD_MINUTES = 24 * 60; // daily

export const COMMUNITY_SOURCES_KEY = "communityPackSources";
export const INSTALLED_PACKS_KEY = "communityInstalledPacks";

export interface CommunityPackSource {
  id: string;
  name: string;
  manifestUrl: string;
  /** Locally pinned Ed25519 or ECDSA P-256 verification public key. Never fetched from the server. */
  pinnedPublicKeyJwk: JsonWebKey;
  keyId: string;
  enabled: boolean;
  /** Optional successor key previously authenticated by the pinned root key. */
  rotatedPublicKeyJwk?: JsonWebKey;
  rotatedKeyId?: string;
  rotatedNotBefore?: string;
  lastCheckedAt?: string;
  lastError?: string;
  missingOriginPermission?: string;
}

export function toHttpsOriginPattern(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

async function checkHostPermissionGranted(originPattern: string): Promise<boolean> {
  try {
    if (typeof chrome !== "undefined" && typeof chrome.permissions?.contains === "function") {
      return await chrome.permissions.contains({ origins: [originPattern] });
    }
  } catch {
    return false;
  }
  // Environments without chrome.permissions (e.g. standalone Node unit tests with mock fetch)
  return true;
}

export interface InstalledCommunityPack {
  sourceId: string;
  packId: string;
  version: string;
  seq: number;
  publishedAt: string;
  expiresAt: string;
  sha256: string;
  keyId: string;
  installedAt: string;
  rules: CommunityRule[];
  staleExpired?: boolean;
}

export interface CommunityPackUpdateResult {
  sourceId: string;
  ok: boolean;
  updated: boolean;
  pack?: InstalledCommunityPack;
  reason?: PackRejection;
  error?: string;
  missingOriginPermission?: string;
  warning?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function loadCommunityPackSources(): Promise<CommunityPackSource[]> {
  try {
    const raw = await chrome.storage.local.get(COMMUNITY_SOURCES_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const arr = raw[COMMUNITY_SOURCES_KEY];
    if (!Array.isArray(arr)) return [];
    return arr.filter((item): item is CommunityPackSource => {
      if (!isRecord(item)) return false;
      return (
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.manifestUrl === "string" &&
        item.manifestUrl.startsWith("https://") &&
        isRecord(item.pinnedPublicKeyJwk) &&
        typeof item.keyId === "string" &&
        typeof item.enabled === "boolean"
      );
    });
  } catch {
    return [];
  }
}

export async function saveCommunityPackSource(source: CommunityPackSource): Promise<CommunityPackSource[]> {
  if (!source.manifestUrl.startsWith("https://")) {
    throw new Error("Community pack feed URL must use HTTPS.");
  }
  const sources = await loadCommunityPackSources();
  const idx = sources.findIndex((s) => s.id === source.id);
  if (idx >= 0) {
    // eslint-disable-next-line security/detect-object-injection
    sources[idx] = source;
  } else {
    sources.push(source);
  }
  await chrome.storage.local.set({ [COMMUNITY_SOURCES_KEY]: sources });
  return sources;
}

export async function removeCommunityPackSource(sourceId: string): Promise<void> {
  const sources = (await loadCommunityPackSources()).filter((s) => s.id !== sourceId);
  await chrome.storage.local.set({ [COMMUNITY_SOURCES_KEY]: sources });
}

export async function loadInstalledCommunityPacks(now: Date = new Date()): Promise<InstalledCommunityPack[]> {
  try {
    const raw = await chrome.storage.local.get(INSTALLED_PACKS_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const store = raw[INSTALLED_PACKS_KEY];
    if (!isRecord(store)) return [];
    const revoked = await readRevokedPackIds();
    const out: InstalledCommunityPack[] = [];
    for (const val of Object.values(store)) {
      if (!isRecord(val) || typeof val.packId !== "string" || !Array.isArray(val.rules)) continue;
      // Revoked packs are never served, even if previously installed.
      if (revoked.has(val.packId)) continue;
      const pack = val as unknown as InstalledCommunityPack;
      const expired = Number.isNaN(Date.parse(pack.expiresAt)) || Date.parse(pack.expiresAt) <= now.getTime();
      out.push({ ...pack, staleExpired: expired });
    }
    return out;
  } catch {
    return [];
  }
}

async function saveInstalledCommunityPack(installed: InstalledCommunityPack): Promise<void> {
  const raw = await chrome.storage.local.get(INSTALLED_PACKS_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const current = isRecord(raw[INSTALLED_PACKS_KEY]) ? { ...raw[INSTALLED_PACKS_KEY] } : {};
  current[installed.packId] = installed;
  await chrome.storage.local.set({ [INSTALLED_PACKS_KEY]: current });
}

async function purgeRevokedInstalledPacks(revokedIds: readonly string[]): Promise<void> {
  if (revokedIds.length === 0) return;
  try {
    const raw = await chrome.storage.local.get(INSTALLED_PACKS_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const current = isRecord(raw[INSTALLED_PACKS_KEY]) ? { ...raw[INSTALLED_PACKS_KEY] } : null;
    if (!current) return;
    let changed = false;
    for (const id of revokedIds) {
      if (Object.prototype.hasOwnProperty.call(current, id)) {
        // eslint-disable-next-line security/detect-object-injection
        delete current[id];
        changed = true;
      }
    }
    if (changed) {
      await chrome.storage.local.set({ [INSTALLED_PACKS_KEY]: current });
    }
  } catch {
    // Best-effort cleanup; loadInstalledCommunityPacks also filters against readRevokedPackIds()
  }
}

/**
 * Load all active (non-revoked, non-expired) community rules for local page scanning.
 */
export async function loadActiveCommunityRules(now: Date = new Date()): Promise<CommunityRule[]> {
  const installed = await loadInstalledCommunityPacks(now);
  const rules: CommunityRule[] = [];
  for (const pack of installed) {
    if (!pack.staleExpired) {
      rules.push(...pack.rules);
    }
  }
  return rules;
}

/**
 * Resolve which pinned key is active for a source.
 * A rotated successor key is only used once its `notBefore` timestamp has passed,
 * and it could only have been stored after being authenticated by the original pinned root key.
 */
function activeVerificationKey(
  source: CommunityPackSource,
  now: Date
): { key: JsonWebKey; keyId: string; isRootKey: boolean } {
  if (
    source.rotatedPublicKeyJwk &&
    source.rotatedKeyId &&
    source.rotatedNotBefore &&
    Date.parse(source.rotatedNotBefore) <= now.getTime()
  ) {
    return { key: source.rotatedPublicKeyJwk, keyId: source.rotatedKeyId, isRootKey: false };
  }
  return { key: source.pinnedPublicKeyJwk, keyId: source.keyId, isRootKey: true };
}

/**
 * Fetch, verify, stage, and atomically activate a signed community pack from a single opt-in source.
 */
export async function syncCommunityPackSource(
  source: CommunityPackSource,
  options?: {
    fetchImpl?: typeof fetch;
    now?: Date;
    clientVersion?: string;
  }
): Promise<CommunityPackUpdateResult> {
  const now = options?.now ?? new Date();
  const clientVersion: string =
    options?.clientVersion ??
    (typeof chrome !== "undefined" ? chrome.runtime?.getManifest?.()?.version : undefined) ??
    "0.5.1";

  const manifestOrigin = toHttpsOriginPattern(source.manifestUrl);
  if (!manifestOrigin) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: "insecure-url",
      error: "Community pack feed URL must use HTTPS.",
    };
  }
  if (!(await checkHostPermissionGranted(manifestOrigin))) {
    const errMsg = `Site access needed for ${manifestOrigin} — click Grant Access & Sync.`;
    await saveCommunityPackSource({
      ...source,
      lastCheckedAt: now.toISOString(),
      lastError: errMsg,
      missingOriginPermission: manifestOrigin,
    }).catch(() => undefined);
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      missingOriginPermission: manifestOrigin,
      error: errMsg,
    };
  }

  const manifestRes = await fetchBoundedBytes(source.manifestUrl, MAX_MANIFEST_BYTES, {
    fetchImpl: options?.fetchImpl,
  });
  if (!manifestRes.ok) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: manifestRes.reason,
      error: manifestRes.detail,
    };
  }

  const signatureBase64 =
    manifestRes.headers.get("x-governworld-signature") ??
    manifestRes.headers.get("x-pack-signature") ??
    "";
  if (!signatureBase64) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: "bad-signature",
      error: "Missing detached signature header on community pack manifest.",
    };
  }

  const revokedSet = await readRevokedPackIds();
  const { key: pinnedKey, isRootKey } = activeVerificationKey(source, now);

  // First pass without lastAccepted so we can read packId after signature verification
  // (verifyCommunityManifest verifies signature BEFORE parsing JSON).
  const initialVerify = await verifyCommunityManifest({
    manifestBytes: manifestRes.bytes,
    signatureBase64,
    publicKeyJwk: pinnedKey,
    now,
    clientVersion,
    revokedPackIds: revokedSet,
  });
  if (!initialVerify.ok) {
    // If a validly signed manifest revoked one or more packs (including itself),
    // persist the revocation immediately and purge already-installed revoked packs.
    if (initialVerify.reason === "revoked" && initialVerify.revokedPackIds && initialVerify.revokedPackIds.length > 0) {
      await recordRevokedPackIds(initialVerify.revokedPackIds);
      await purgeRevokedInstalledPacks(initialVerify.revokedPackIds);
    }
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: initialVerify.reason,
      error: initialVerify.detail ?? `Manifest rejected: ${initialVerify.reason}`,
    };
  }

  const manifest: CommunityPackManifest = initialVerify.manifest;

  // Persist any signed revocation list entries immediately and purge revoked installed packs.
  if (manifest.revokedPackIds && manifest.revokedPackIds.length > 0) {
    await recordRevokedPackIds(manifest.revokedPackIds);
    await purgeRevokedInstalledPacks(manifest.revokedPackIds);
  }

  // Enforce monotonic seq / version / publishedAt against last accepted record for this packId.
  const lastAccepted = await readAcceptedPackRecord(manifest.packId);
  const monotonicVerify = await verifyCommunityManifest({
    manifestBytes: manifestRes.bytes,
    signatureBase64,
    publicKeyJwk: pinnedKey,
    now,
    clientVersion,
    lastAccepted,
    revokedPackIds: await readRevokedPackIds(),
  });
  if (!monotonicVerify.ok) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: monotonicVerify.reason,
      error: monotonicVerify.detail ?? `Manifest rejected: ${monotonicVerify.reason}`,
    };
  }

  // Check host permission for packUrl origin if it differs from manifestUrl origin
  const packOrigin = toHttpsOriginPattern(manifest.packUrl);
  if (packOrigin && packOrigin !== manifestOrigin && !(await checkHostPermissionGranted(packOrigin))) {
    const errMsg = `Site access needed for pack host ${packOrigin} — click Grant Access & Sync.`;
    await saveCommunityPackSource({
      ...source,
      lastCheckedAt: now.toISOString(),
      lastError: errMsg,
      missingOriginPermission: packOrigin,
    }).catch(() => undefined);
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      missingOriginPermission: packOrigin,
      error: errMsg,
    };
  }

  // Fetch pack bytes with wire-level 512 KB cap.
  const packRes = await fetchBoundedBytes(manifest.packUrl, MAX_PACK_BYTES, {
    fetchImpl: options?.fetchImpl,
  });
  if (!packRes.ok) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: packRes.reason,
      error: packRes.detail,
    };
  }

  // Verify hash, exact size, metadata match, expiry, and every rule structurally.
  const packVerify = await verifyPackAgainstManifest(packRes.bytes, manifest, now, clientVersion);
  if (!packVerify.ok) {
    return {
      sourceId: source.id,
      ok: false,
      updated: false,
      reason: packVerify.reason,
      error: packVerify.detail ?? `Pack rejected: ${packVerify.reason}`,
    };
  }

  const verifiedPack: CommunityPack = packVerify.pack;

  // Stage and activate atomically: only write after every check has passed.
  const installed: InstalledCommunityPack = {
    sourceId: source.id,
    packId: verifiedPack.packId,
    version: manifest.version,
    seq: verifiedPack.seq,
    publishedAt: manifest.publishedAt,
    expiresAt: manifest.expiresAt,
    sha256: manifest.sha256,
    keyId: manifest.keyId,
    installedAt: now.toISOString(),
    rules: verifiedPack.rules,
    staleExpired: false,
  };
  await saveInstalledCommunityPack(installed);
  await recordAcceptedPack(verifiedPack, {
    version: manifest.version,
    publishedAt: manifest.publishedAt,
    keyId: manifest.keyId,
    sha256: manifest.sha256,
  });

  // Only accept key rotation when the manifest was verified directly by the pinned
  // root key — never allow a rotated/delegated (potentially compromised) key to self-rotate.
  if (manifest.successorKey && isRootKey) {
    await saveCommunityPackSource({
      ...source,
      rotatedPublicKeyJwk: manifest.successorKey.publicKeyJwk,
      rotatedKeyId: manifest.successorKey.keyId,
      rotatedNotBefore: manifest.successorKey.notBefore,
      lastCheckedAt: now.toISOString(),
      lastError: undefined,
      missingOriginPermission: undefined,
    });
  } else {
    await saveCommunityPackSource({
      ...source,
      lastCheckedAt: now.toISOString(),
      lastError: undefined,
      missingOriginPermission: undefined,
    });
  }

  return {
    sourceId: source.id,
    ok: true,
    updated: true,
    pack: installed,
  };
}

/**
 * Sync all enabled opt-in community pack sources.
 * Never fails silently: returns per-source results and flags any expired installed packs.
 */
export async function syncAllCommunityPackSources(options?: {
  fetchImpl?: typeof fetch;
  now?: Date;
  clientVersion?: string;
}): Promise<{
  results: CommunityPackUpdateResult[];
  activeRules: CommunityRule[];
  staleWarnings: string[];
}> {
  const now = options?.now ?? new Date();
  const sources = (await loadCommunityPackSources()).filter((s) => s.enabled);
  const results: CommunityPackUpdateResult[] = [];
  for (const source of sources) {
    const res = await syncCommunityPackSource(source, options);
    results.push(res);
  }
  const installed = await loadInstalledCommunityPacks(now);
  const staleWarnings: string[] = [];
  const activeRules: CommunityRule[] = [];
  for (const pack of installed) {
    if (pack.staleExpired) {
      staleWarnings.push(
        `Community pack "${pack.packId}" (v${pack.version}, signer ${pack.keyId}) expired on ${pack.expiresAt} — auto-updates paused until a fresh signed manifest is verified.`
      );
    } else {
      activeRules.push(...pack.rules);
    }
  }
  return { results, activeRules, staleWarnings };
}

export function scheduleCommunityPackAlarm(): void {
  try {
    if (typeof chrome !== "undefined" && chrome.alarms?.create) {
      chrome.alarms.create(ALARM_NAME_COMMUNITY_PACKS, {
        periodInMinutes: COMMUNITY_PACK_SYNC_PERIOD_MINUTES,
      });
    }
  } catch {
    // Best-effort alarm registration
  }
}
