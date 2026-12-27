// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { DocumentPage, CountInput } from "../document-pipeline/adapter.js";
import { BrowserDocumentPipeline } from "../document-pipeline/browser.js";
import { DocumentCancelledError, MAX_DOC_PAGES } from "../document-pipeline/contract.js";
import type { RedactionVerification } from "../document-pipeline/verify.js";
import type { RedactedDocRef } from "../shared/docStore.js";
import { MAX_DOC_BYTES, resolvePageWindow, windowedOutputName } from "../shared/docLimits.js";
import { isMedicalEntityType, type DocKind, type FindingCategory, type Rect, type RedactionOptions } from "../shared/types.js";
import { loadSettings, meetsThreshold } from "../shared/settings.js";
import {
  DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE,
  isDocumentPipelineSupported,
} from "../shared/platform.js";
import { loadCustomPatterns } from "../shared/customPatterns.js";
import {
  evaluateProfilesForScan,
  loadCustomNameProfiles,
  loadProfileRunTimestamps,
  recordProfileRunTimestamps,
} from "../shared/nameProfiles.js";
import {
  docStoreFile,
  docReadFile,
  docDeleteByPrefix,
  docClearFiles,
  docListKeys,
  docGetStagedStats,
  docListStaleMetaRoots,
  docDeleteMetaByPrefix,
  markDocumentStaged,
  docDeleteFile,
  isDocumentStaged,
  getStagedFileKey,
  clearStagedMarker,
} from "../shared/docDb.js";
import {
  loadPendingRedactedDownloads,
} from "./redactedDownloads.js";
import type { PurgeStagedDataResult, StagedStorageAudit } from "../shared/types.js";
import { DocSandboxLockedError, docSandbox, resolveStagedCrypto } from "../shared/docSandbox.js";

/**
 * Document session management for the service worker. File bytes are held in
 * IndexedDB (shared with the popup) so they survive popup reloads; the
 * in-memory session only holds metadata + preview pages. Raw page text is
 * never stored — only masked previews and rectangles.
 */

const LAST_DOC_KEY = "lastDocId";
/**
 * Descriptor for the in-flight/last document session, minus the file bytes.
 *
 * MV3 tears the service worker down after ~30s idle and the `sessions` map dies
 * with it, while `lastDocId` in storage.session survives. That combination made
 * the Document Studio vanish on reopen even though the bytes were still in
 * IndexedDB, so a user who looked away during the 6-20s preview lost the whole
 * job. Persisting the descriptor lets the worker rebuild the session from the
 * stored file instead of asking the user to pick the document again.
 */
const LAST_SESSION_KEY = "lastDocSession";

export interface DocSession {
  docId: string;
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
  bytes: ArrayBuffer;
  /**
   * SHA-256 of `bytes` at preview time. Redaction requires the bytes to still
   * match: if the file was swapped after the preview, the boxes could be
   * measuring something else and the pixel verification would still pass
   * (it verifies the output against the boxes, not against the original).
   */
  digest: string;
  pages: DocumentPage[];
  categories: FindingCategory[];
  /**
   * 0-based index of the first page this session scanned, and the document's
   * true length.
   *
   * The window is part of the session, not of the request, because redaction
   * re-renders from the original bytes: if the preview scanned pages 21-40 and
   * the redact rendered pages 1-20, the boxes would land on the wrong pages and
   * the pixel verification would still pass. Total pages ride along so the UI
   * can say "pages 21-40 of 45" instead of implying 20 is the whole document.
   */
  pageOffset: number;
  totalPages: number;
  /** Page budget used for this pass (20/40/60/80 or the full count). */
  pageLimit: number;
  /**
   * True when a Word document exceeded the character cap and was cut short.
   * Persisted like the page window, so a restored session still discloses that
   * part of the document was never read.
   */
  truncated: boolean;
  /** Findings excepted by the user's Never block rules in the last pass. */
  exceptedCount?: number;
}

const sessions = new Map<string, DocSession>();
/**
 * Sandbox lock (partial #8): a session rebuilt after the worker was recycled
 * (its idle timeout), or left idle past the limit, is locked until the user
 * explicitly resumes it from the resume/delete/export popup. Locking never
 * deletes anything; it only refuses redaction/export work while locked.
 */
export const STAGED_SANDBOX_IDLE_LOCK_MS = 30 * 60 * 1000;
const lockedDocIds = new Set<string>();
export function isSessionLocked(docId: string): boolean {
  return lockedDocIds.has(docId);
}
export function lockSession(docId: string): void {
  if (sessions.has(docId)) lockedDocIds.add(docId);
}
export function lockAllSessions(): void {
  for (const docId of sessions.keys()) lockedDocIds.add(docId);
}
export function unlockSession(docId: string): boolean {
  return lockedDocIds.delete(docId);
}
/**
 * Sandbox passcode lock gate for worker-side document work. Staged bytes are
 * encrypted at rest (docSandbox.ts); while locked the worker must not read,
 * scan or redact them — including from an in-memory session that predates
 * the lock. Deletion/purge paths never call this: they need no key.
 */
export async function assertDocSandboxUnlocked(): Promise<void> {
  const cryptoMode = await resolveStagedCrypto();
  if (cryptoMode.mode === "locked") {
    lockAllSessions();
    throw new DocSandboxLockedError();
  }
}

export async function isDocSandboxLocked(): Promise<boolean> {
  return (await resolveStagedCrypto()).mode === "locked";
}

const inFlightFileKeys = new Set<string>();
const cancelledFileKeys = new Set<string>();
let lastDocId: string | null = null;

/**
 * Mark a document as staged, so the lifecycle purge leaves it alone.
 *
 * The purge clears the entire store, so it would otherwise delete a document the
 * popup staged moments earlier. The marker lives in `chrome.storage.session`
 * because the write happens in the popup and the decision in this worker; see
 * `markDocumentStaged` in shared/docDb.ts.
 */
export async function storeFile(fileKey: string, bytes: ArrayBuffer): Promise<void> {
  await markDocumentStaged(fileKey);
  await docStoreFile(fileKey, bytes);
}

/** SHA-256 of the given bytes, lowercase hex (64 chars). */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", view.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hasStagedDocument(): Promise<boolean> {
  return isDocumentStaged();
}

export async function readFile(fileKey: string): Promise<ArrayBuffer | null> {
  return docReadFile(fileKey);
}

export async function deleteFile(fileKey: string): Promise<void> {
  await docDeleteByPrefix(fileKey);
}

/**
 * Empty the staged-document store.
 *
 * This is destructive by definition: it drops every staged file, preview and
 * print page. `purgeStagedFilesOnLifecycle` checks `hasStagedDocument()` first
 * and skips in that case, so housekeeping cannot take a document the user is
 * working on. Callers that mean "discard this now" (an explicit cancel, a new
 * file replacing the old one) call it directly.
 */
async function preservePendingRoots(): Promise<boolean> {
  const pending = await loadPendingRedactedDownloads().catch(() => []);
  const pendingRoots = new Set(pending.map((d) => d.fileKey).filter(Boolean));
  if (pendingRoots.size === 0) return false;
  const keys = await docListKeys().catch(() => [] as string[]);
  for (const root of new Set(keys.map((k) => k.split("::")[0] || k))) {
    if (!pendingRoots.has(root)) await docDeleteByPrefix(root).catch(() => 0);
  }
  return true;
}

export async function clearAllFiles(): Promise<void> {
  // Waiting redacted copies outrank lifecycle housekeeping (A5).
  if (!(await preservePendingRoots())) await docClearFiles({ confirmClearFiles: true });
  await chrome.storage.session.remove(LAST_DOC_KEY);
  await clearStagedMarker();
  forgetPersistedSession();
  sessions.clear();
  lockedDocIds.clear();
  lastDocId = null;
}

export async function loadLastDocId(): Promise<string | null> {
  const raw = await chrome.storage.session.get(LAST_DOC_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const value = raw[LAST_DOC_KEY];
  return typeof value === "string" && value ? value : null;
}

function setLastDocId(docId: string | null): void {
  lastDocId = docId;
  void chrome.storage.session.set({ [LAST_DOC_KEY]: docId }).catch(() => undefined);
}

interface PersistedSession {
  docId: string;
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
  /** Present in records written after digest binding was introduced. */
  digest?: string;
  pages: DocumentPage[];
  categories: FindingCategory[];
  /** Absent in a record written before windowed passes existed. */
  pageOffset?: number;
  totalPages?: number;
  pageLimit?: number;
  /** Absent in a record from a build before the character cap was disclosed. */
  truncated?: boolean;
  exceptedCount?: number;
  /** Last activity, for the sandbox idle lock. Absent in older records. */
  lastActivityAt?: number;
}

/**
 * Durable descriptor record key inside the staged store. storage.session
 * dies with the browser, which used to strand staged bytes with no way to
 * reopen them after a browser close. The descriptor therefore also lives
 * as a staged record (`<fileKey>::session`), encrypted under the sandbox
 * passcode when one is set, plaintext only in chosen skip/unconfigured
 * mode — same protection as the document bytes themselves.
 */
export const SESSION_DESCRIPTOR_SUFFIX = "::session";
export function sessionDescriptorKey(fileKey: string): string {
  return `${fileKey}${SESSION_DESCRIPTOR_SUFFIX}`;
}

/** Record enough to rebuild the session after the worker is recycled. */

function persistSession(session: DocSession): void {
  const record: PersistedSession = {
    docId: session.docId,
    fileKey: session.fileKey,
    name: session.name,
    mimeType: session.mimeType,
    kind: session.kind,
    digest: session.digest,
    pages: session.pages,
    categories: session.categories,
    pageOffset: session.pageOffset,
    totalPages: session.totalPages,
    pageLimit: session.pageLimit,
    truncated: session.truncated,
    exceptedCount: session.exceptedCount,
    lastActivityAt: Date.now(),
  };
  void chrome.storage.session.set({ [LAST_SESSION_KEY]: record }).catch(() => undefined);
  void docStoreFile(
    sessionDescriptorKey(session.fileKey),
    new TextEncoder().encode(JSON.stringify(record)).buffer as ArrayBuffer,
  ).catch(() => undefined);
}

/** True when a staged document can be reopened (durable descriptor exists). */
export async function hasReopenableStagedDocument(): Promise<boolean> {
  const keys = await docListKeys().catch(() => [] as string[]);
  return keys.some((k) => k.endsWith(SESSION_DESCRIPTOR_SUFFIX));
}

async function loadDurableDescriptor(): Promise<PersistedSession | undefined> {
  const keys = await docListKeys().catch(() => [] as string[]);
  const key = keys.find((k) => k.endsWith(SESSION_DESCRIPTOR_SUFFIX));
  if (!key) return undefined;
  const bytes = await readFile(key).catch(() => null);
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as PersistedSession;
  } catch {
    return undefined;
  }
}

function forgetPersistedSession(): void {
  void chrome.storage.session.remove(LAST_SESSION_KEY).catch(() => undefined);
  void (async () => {
    const keys = await docListKeys().catch(() => [] as string[]);
    for (const key of keys.filter((k) => k.endsWith(SESSION_DESCRIPTOR_SUFFIX))) {
      await docDeleteFile(key).catch(() => undefined);
    }
  })();
}

export function getSession(docId: string): DocSession | null {
  return sessions.get(docId) ?? null;
}

export function getLastSession(): DocSession | null {
  return lastDocId ? sessions.get(lastDocId) ?? null : null;
}

/**
 * Return the last document session, rebuilding it from IndexedDB if the worker
 * was recycled. Returns null when there is nothing to restore or the file the
 * descriptor points at is gone.
 */
export async function restoreLastSession(): Promise<DocSession | null> {
  // Skip-passcode delete-on-timeout: an expired skip session (idle/browser
  // close) deletes staged copies instead of reopening them.
  const wiped = await docSandbox()
    .enforceSkipExpiry(async () => {
      sessions.clear();
      lockedDocIds.clear();
      lastDocId = null;
      await docClearFiles({ confirmClearFiles: true }).catch(() => undefined);
      await clearStagedMarker().catch(() => undefined);
      forgetPersistedSession();
    })
    .catch(() => false);
  if (wiped) return null;
  // Skip keep-mode with ask-again: withhold restore on re-entry until the
  // popup gate offers passcode setup / skip again.
  const skipPreference = await docSandbox().getSkipPreference().catch(() => null);
  if (skipPreference?.askAgain && (await docSandbox().skipSessionStatus()) === "expired") return null;
  if (skipPreference && !skipPreference.askAgain && (await docSandbox().skipSessionStatus()) === "expired") {
    await docSandbox().beginSkipSession();
  }
  // Passcode-locked sandbox: do not decrypt staged bytes or hand findings to
  // the popup. The popup prompts for the passcode first, then asks again.
  if (await isDocSandboxLocked()) {
    lockAllSessions();
    return null;
  }
  const live = getLastSession();
  if (live) return live;

  const raw = await chrome.storage.session.get(LAST_SESSION_KEY).catch(() => ({} as Record<string, unknown>));
  // eslint-disable-next-line security/detect-object-injection
  let record = raw[LAST_SESSION_KEY] as PersistedSession | undefined;
  if (!record || typeof record.docId !== "string" || typeof record.fileKey !== "string" || !Array.isArray(record.pages)) {
    // Browser-close path: session storage is gone, durable descriptor remains.
    record = await loadDurableDescriptor();
  }
  if (!record || typeof record.docId !== "string" || typeof record.fileKey !== "string" || !Array.isArray(record.pages)) {
    return null;
  }

  // The descriptor can outlive its file (cleared, or the browser evicted it).
  const bytes = await readFile(record.fileKey).catch(() => null);
  if (!bytes) {
    forgetPersistedSession();
    return null;
  }

  const pageOffset =
    typeof record.pageOffset === "number" && Number.isSafeInteger(record.pageOffset) && record.pageOffset >= 0
      ? record.pageOffset
      : 0;
  // Compute a fresh digest on restore: an older persisted record has none,
  // and either way the session must carry the digest of the bytes it holds.
  const digest = await sha256Hex(bytes);
  const session: DocSession = {
    docId: record.docId,
    fileKey: record.fileKey,
    name: record.name,
    mimeType: record.mimeType,
    kind: record.kind,
    bytes,
    digest,
    pages: record.pages,
    categories: Array.isArray(record.categories) ? record.categories : uniqueCategories(record.pages),
    pageOffset,
    // An older record has no total; the scanned pages are then all that is known.
    totalPages:
      typeof record.totalPages === "number" && Number.isSafeInteger(record.totalPages) && record.totalPages >= 1
        ? record.totalPages
        : record.pages.length + pageOffset,
    pageLimit:
      typeof record.pageLimit === "number" && Number.isSafeInteger(record.pageLimit) && record.pageLimit >= 1
        ? record.pageLimit
        : Math.max(1, record.pages.length),
    // Only ever coerced to true from a real signal; an absent or malformed
    // field means "not disclosed", which is the safe direction for a claim
    // about what was read.
    truncated: record.truncated === true,
    exceptedCount: typeof record.exceptedCount === "number" ? record.exceptedCount : 0,
  };
  sessions.set(session.docId, session);
  setLastDocId(session.docId);
  persistSession(session);
  await markDocumentStaged(session.fileKey).catch(() => undefined);
  // Rebuilt after a worker recycle/idle timeout: locked until the user
  // resumes it explicitly (partial #8). Nothing is deleted by locking.
  lockedDocIds.add(session.docId);
  return session;
}

export async function clearSession(docId?: string, fileKey?: string): Promise<void> {
  const byId = docId ? sessions.get(docId) : undefined;
  const byFileKey =
    !byId && fileKey ? [...sessions.values()].find((s) => s.fileKey === fileKey) : undefined;
  const session = byId ?? byFileKey;
  const targetFileKey = session?.fileKey ?? fileKey;
  const targetDocId = session?.docId ?? docId;

  if (targetDocId) {
    sessions.delete(targetDocId);
    lockedDocIds.delete(targetDocId);
  }
  if (targetFileKey) {
    // Keep any waiting redacted copy: clearing the staged original must not
    // retire a copy whose download is not yet confirmed (A5).
    await docDeleteByPrefix(targetFileKey, { keepRedacted: true }).catch(() => undefined);
  }
  const persisted = await chrome.storage.session.get([LAST_DOC_KEY, LAST_SESSION_KEY]).catch(() => ({} as Record<string, unknown>));
  // eslint-disable-next-line security/detect-object-injection
  const persistedSession = persisted[LAST_SESSION_KEY] as PersistedSession | undefined;
  const matchesPersisted =
    // eslint-disable-next-line security/detect-object-injection
    (targetDocId && (lastDocId === targetDocId || persisted[LAST_DOC_KEY] === targetDocId || persistedSession?.docId === targetDocId)) ||
    (targetFileKey && persistedSession?.fileKey === targetFileKey);

  if (matchesPersisted || sessions.size === 0) {
    setLastDocId(null);
    forgetPersistedSession();
  }
  if (sessions.size === 0 && inFlightFileKeys.size === 0) {
    await clearStagedMarker();
  }
}

const pipeline = new BrowserDocumentPipeline();

export async function cancelDocument(docId?: string, fileKey?: string): Promise<void> {
  const byId = docId ? sessions.get(docId) : undefined;
  const targetKey =
    byId?.fileKey ??
    fileKey ??
    (inFlightFileKeys.size === 1 ? [...inFlightFileKeys][0] : undefined);
  if (targetKey) {
    cancelledFileKeys.add(targetKey);
  }
  await pipeline.cancel(targetKey).catch(() => undefined);
  if (targetKey) {
    inFlightFileKeys.delete(targetKey);
  }
  await clearSession(docId, targetKey);
  if (targetKey) {
    await docDeleteByPrefix(targetKey, { keepRedacted: true }).catch(() => undefined);
  }
}

async function collectLiveStagedRoots(): Promise<Set<string>> {
  const liveRoots = new Set<string>();
  for (const s of sessions.values()) liveRoots.add(s.fileKey);
  for (const fk of inFlightFileKeys) liveRoots.add(fk);

  const raw = await chrome.storage.session.get(LAST_SESSION_KEY).catch(() => ({} as Record<string, unknown>));
  // eslint-disable-next-line security/detect-object-injection
  const persisted = raw[LAST_SESSION_KEY] as Partial<PersistedSession> | undefined;
  if (persisted && typeof persisted.fileKey === "string" && persisted.fileKey) {
    liveRoots.add(persisted.fileKey);
  }
  if (await hasStagedDocument()) {
    const stagedKey = await getStagedFileKey();
    if (stagedKey) liveRoots.add(stagedKey);
  }
  // A reopenable staged document (durable descriptor) is live across a
  // browser close, so startup orphan/TTL purges must not delete it before
  // the user can open it — unless they chose skip delete-on-timeout and
  // that session expired, in which case deletion is exactly their choice.
  const skipPreference = await docSandbox().getSkipPreference().catch(() => null);
  const skipDeleteExpired =
    skipPreference?.mode === "delete-on-timeout" && (await docSandbox().skipSessionStatus()) === "expired";
  if (!skipDeleteExpired) {
    const keys = await docListKeys().catch(() => [] as string[]);
    for (const key of keys) {
      if (key.endsWith(SESSION_DESCRIPTOR_SUFFIX)) liveRoots.add(key.slice(0, -SESSION_DESCRIPTOR_SUFFIX.length));
    }
  }
  // Never orphan-purge documents that still have a pending/interrupted redacted download copy.
  const pendingDownloads = await loadPendingRedactedDownloads().catch(() => []);
  for (const pd of pendingDownloads) {
    if (pd.fileKey) liveRoots.add(pd.fileKey);
  }
  return liveRoots;
}

export async function purgeOrphanedStagedKeys(): Promise<number> {
  const liveRoots = await collectLiveStagedRoots();

  let keys: string[];
  try {
    keys = await docListKeys();
  } catch {
    return 0;
  }

  const orphanRoots = new Set<string>();
  for (const k of keys) {
    const root = k.split("::")[0] || k;
    if (!liveRoots.has(root)) {
      orphanRoots.add(root);
    }
  }

  let deletedCount = 0;
  for (const root of orphanRoots) {
    deletedCount += await docDeleteByPrefix(root).catch(() => 0);
  }
  return deletedCount;
}

/**
 * Age after which staged documents are purged by the TTL sweep. Temporary
 * documents (popup previews, redaction outputs) are meant to be short-lived;
 * this bounds how long they can linger in IndexedDB after cleanup fails.
 */
/**
 * Unclaimed staged jobs (no live session, no waiting redacted copy) expire
 * after 24 hours. A root with an un-downloaded redacted copy is live by
 * definition and is never TTL-deleted (A5 retention).
 */
export const STAGED_DOCUMENT_TTL_MS = 24 * 60 * 60 * 1000;

export interface ExpiredDocumentPurgeResult {
  /** Roots that were actually deleted (best effort). */
  roots: string[];
  deletedKeys: number;
  /** Roots that could not be deleted; surfaced, never swallowed. */
  failures: string[];
}

/**
 * Delete staged documents whose write timestamp is older than the TTL.
 *
 * Roots with live sessions or in-flight jobs are skipped. Failures are
 * collected per root rather than thrown, so the caller can report them
 * visibly instead of losing the whole sweep.
 */
export async function purgeExpiredDocuments(
  maxAgeMs: number = STAGED_DOCUMENT_TTL_MS
): Promise<ExpiredDocumentPurgeResult> {
  let roots: string[];
  try {
    roots = await docListStaleMetaRoots(maxAgeMs);
  } catch {
    return { roots: [], deletedKeys: 0, failures: ["Could not list expired document records."] };
  }
  let liveRoots: Set<string>;
  try {
    liveRoots = await collectLiveStagedRoots();
  } catch {
    // Fail closed: if we cannot prove a root has no waiting redacted copy,
    // delete nothing this sweep.
    return { roots: [], deletedKeys: 0, failures: ["Could not verify live staged documents; expiry skipped."] };
  }
  const expired = roots.filter((root) => root.length > 0 && !liveRoots.has(root));

  const deletedRoots: string[] = [];
  const failures: string[] = [];
  let deletedKeys = 0;
  for (const root of expired) {
    try {
      deletedKeys += await docDeleteByPrefix(root);
      deletedRoots.push(root);
    } catch {
      failures.push(root);
    }
    await docDeleteMetaByPrefix(root).catch(() => undefined);
  }
  return { roots: deletedRoots, deletedKeys, failures };
}

export async function getStagedStorageAudit(): Promise<StagedStorageAudit> {
  const [rawStats, liveRoots] = await Promise.all([
    docGetStagedStats().catch(() => ({ keyCount: 0, totalBytes: 0, byPrefix: {} })),
    collectLiveStagedRoots(),
  ]);

  let liveKeys = 0;
  let liveBytes = 0;
  let orphanKeys = 0;
  let orphanBytes = 0;

  for (const [prefix, entry] of Object.entries(rawStats.byPrefix)) {
    if (liveRoots.has(prefix)) {
      liveKeys += entry.keyCount;
      liveBytes += entry.bytes;
    } else {
      orphanKeys += entry.keyCount;
      orphanBytes += entry.bytes;
    }
  }

  return {
    totalKeys: rawStats.keyCount,
    totalBytes: rawStats.totalBytes,
    liveKeys,
    liveBytes,
    orphanKeys,
    orphanBytes,
    hasInFlightJob: inFlightFileKeys.size > 0,
  };
}

export async function purgeStagedData(options?: {
  includeIdleSession?: boolean;
}): Promise<PurgeStagedDataResult> {
  const includeIdle = options?.includeIdleSession !== false;
  const before = await docGetStagedStats().catch(() => ({ keyCount: 0, totalBytes: 0, byPrefix: {} }));
  // Waiting redacted copies are protected from every purge, including the
  // manual full purge: Discard on the waiting banner is the only way to
  // delete one before its download is confirmed (A5).
  const pendingRoots = new Set(
    (await loadPendingRedactedDownloads().catch(() => [])).map((d) => d.fileKey).filter(Boolean)
  );
  const protectedRoots = includeIdle
    ? new Set([...inFlightFileKeys, ...pendingRoots])
    : await collectLiveStagedRoots();

  if (includeIdle) {
    for (const [docId, s] of [...sessions.entries()]) {
      if (!protectedRoots.has(s.fileKey)) {
        sessions.delete(docId);
        lockedDocIds.delete(docId);
      }
    }
    if (inFlightFileKeys.size === 0) {
      await chrome.storage.session.remove([LAST_DOC_KEY, LAST_SESSION_KEY]).catch(() => undefined);
      await clearStagedMarker().catch(() => undefined);
      lastDocId = null;
    }
  }

  let deletedKeys = 0;
  let deletedBytes = 0;
  for (const [prefix, entry] of Object.entries(before.byPrefix)) {
    if (!protectedRoots.has(prefix)) {
      const removed = await docDeleteByPrefix(prefix).catch(() => 0);
      deletedKeys += removed;
      if (removed > 0) deletedBytes += entry.bytes;
    }
  }

  const remaining = await getStagedStorageAudit();
  return {
    deletedKeys,
    deletedBytes,
    preservedLiveSession: remaining.liveKeys > 0,
    remaining,
  };
}

function uniqueCategories(pages: DocumentPage[]): FindingCategory[] {
  const seen = new Set<FindingCategory>();
  for (const page of pages) for (const f of page.findings) seen.add(f.category);
  return [...seen];
}

/**
 * Count a document's pages without scanning it.
 *
 * The popup asks before the slow pass so the user can choose which window to
 * scan. Without it, every document longer than the cap was truncated to its
 * first pages in silence and then reported as complete.
 */
export async function countDocument(input: {
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
}): Promise<number> {
  if (!isDocumentPipelineSupported()) throw new Error(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE);
  await assertDocSandboxUnlocked();
  const bytes = await readFile(input.fileKey);
  if (!bytes) throw new Error("The selected file is no longer available. Please re-open it.");
  if (bytes.byteLength > MAX_DOC_BYTES) throw new Error("Document is too large to process on this device.");

  const countInput: CountInput = {
    kind: input.kind,
    bytes,
    name: input.name,
    mimeType: input.mimeType,
    documentKey: input.fileKey,
  };
  const total = await pipeline.count(countInput);
  // A document always has at least one page; anything else is a bug or a lie.
  return Number.isSafeInteger(total) && total >= 1 ? total : 1;
}

export async function previewDocument(
  fileKey: string,
  name: string,
  mimeType: string,
  kind: DocKind,
  /** 0-based index of the first page to scan; 0 scans from the start. */
  pageOffset = 0,
  /** The document's page count, known from the count pass that precedes this. */
  totalPages?: number,
  selectedProfileIds?: string[],
  /** Maximum pages to process in this pass; full-document uses the count. */
  maxPages = MAX_DOC_PAGES,
  priorityItems?: import("../shared/priorityItems.js").PriorityItem[],
  options?: { ephemeral?: boolean }
): Promise<{ docId: string; pages: DocumentPage[]; pageOffset: number; totalPages: number; truncated: boolean; exceptedCount: number }> {
  const ephemeral = options?.ephemeral === true;
  // The pipeline runs in an offscreen document (Chromium-only). On browsers
  // without it, say so plainly instead of failing deep in the job queue.
  if (!isDocumentPipelineSupported()) throw new Error(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE);
  await assertDocSandboxUnlocked();
  const bytes = await readFile(fileKey);
  if (!bytes) throw new Error("The selected file is no longer available. Please re-open it.");
  if (bytes.byteLength > MAX_DOC_BYTES) throw new Error("Document is too large to process on this device.");
  // Digest at preview time; redaction re-checks it so boxes can never be
  // painted onto bytes the user has since replaced.
  const digest = await sha256Hex(bytes);

  const settings = await loadSettings();
  const customPatterns = await loadCustomPatterns();
  const allProfiles = await loadCustomNameProfiles();
  const lastRunByProfile = await loadProfileRunTimestamps();
  const profileEval = evaluateProfilesForScan(allProfiles, {
    scanNumber: 1,
    documentKind: kind,
    language: settings.ocrLanguage,
    selectedProfileIds,
    lastRunByProfile,
  });
  if (!ephemeral) {
    await recordProfileRunTimestamps(profileEval.activeProfiles.map((p) => p.id));
  }

  const docId = crypto.randomUUID();
  // The cap is applied here, against a real total, so an offset the popup
  // computed before the document changed still yields a bounded window.
  const effectiveMaxPages = Number.isSafeInteger(maxPages) && maxPages >= 1 ? maxPages : MAX_DOC_PAGES;
  const pageWindow = resolvePageWindow(totalPages ?? 1, pageOffset + 1, effectiveMaxPages);
  const enabledCategories: FindingCategory[] = settings.alwaysScanNames && !settings.enabledCategories.includes("possible_name")
    ? [...settings.enabledCategories, "possible_name" as FindingCategory]
    : settings.enabledCategories;
  cancelledFileKeys.delete(fileKey);
  inFlightFileKeys.add(fileKey);
  let previewed: { pages: DocumentPage[]; truncated: boolean; exceptedCount?: number };
  try {
    if (!ephemeral) {
      await clearAllFiles();
      if (cancelledFileKeys.has(fileKey)) {
        throw new DocumentCancelledError();
      }
      await storeFile(fileKey, bytes);
    }
    previewed = await pipeline.preview({
      kind,
      bytes,
      name,
      mimeType,
      enabledCategories,
      maxPages: effectiveMaxPages,
      pageOffset: pageWindow.offset,
      padding: settings.maskPadding,
      previewPages: [],
      categories: [],
      ocrLanguage: settings.ocrLanguage,
      customPatterns,
      customNameProfiles: profileEval.activeProfiles,
      autoMaskSingleNames: settings.autoMaskSingleNames,
      medicalDictionaryEnabled: settings.medicalDictionaryEnabled || settings.alwaysScanMedicalTerms,
      clinicMode: settings.clinicMode,
      // A8: honor the Priority Items toggle in the document path. The
      // caller passes the unlocked session items unconditionally; without
      // this gate, turning the toggle off still scanned documents for them
      // (page scans already gate on priorityItemsEnabled).
      priorityItems: settings.priorityItemsEnabled ? priorityItems : undefined,
      previewKeyPrefix: fileKey,
      documentKey: fileKey,
      ephemeral,
    });
    if (cancelledFileKeys.has(fileKey)) {
      throw new DocumentCancelledError();
    }
  } catch (error) {
    await docDeleteByPrefix(fileKey, { keepRedacted: !ephemeral }).catch(() => undefined);
    if (!ephemeral) {
      await clearStagedMarker().catch(() => undefined);
    }
    throw error;
  } finally {
    inFlightFileKeys.delete(fileKey);
  }
  if (cancelledFileKeys.has(fileKey)) {
    cancelledFileKeys.delete(fileKey);
    await docDeleteByPrefix(fileKey, { keepRedacted: !ephemeral }).catch(() => undefined);
    if (!ephemeral) {
      await clearStagedMarker().catch(() => undefined);
    }
    throw new DocumentCancelledError();
  }
  // Confidence thresholds are enforced server-side (here), not in the UI.
  const pages = previewed.pages.map((p) => ({
    ...p,
    findings: p.findings.filter((f) => meetsThreshold(settings, f.category, f.confidence)),
  }));

  if (ephemeral) {
    await docDeleteByPrefix(fileKey).catch(() => undefined);
    await docDeleteMetaByPrefix(fileKey).catch(() => undefined);
  } else {
    sessions.set(docId, {
      docId,
      fileKey,
      name,
      mimeType,
      kind,
      bytes,
      digest,
      pages,
      categories: uniqueCategories(pages),
      pageOffset: pageWindow.offset,
      // Never claim a total smaller than what was scanned: if the count pass is
      // missing, the document is exactly as long as the pages that came back.
      totalPages: Math.max(pageWindow.total, pages.length + pageWindow.offset),
      pageLimit: effectiveMaxPages,
      truncated: previewed.truncated === true,
      exceptedCount: previewed.exceptedCount ?? 0,
    });
    setLastDocId(docId);
    persistSession(sessions.get(docId)!);
  }
  return {
    docId,
    pages,
    pageOffset: pageWindow.offset,
    totalPages: Math.max(pageWindow.total, pages.length + pageWindow.offset),
    truncated: previewed.truncated === true,
    exceptedCount: previewed.exceptedCount ?? 0,
  };
}

export async function scanDocumentForNames(
  docId?: string,
  selectedProfileIds?: string[]
): Promise<{
  docId: string;
  name: string;
  fileKey: string;
  mimeType: string;
  kind: DocKind;
  pages: DocumentPage[];
  pageOffset: number;
  totalPages: number;
  truncated: boolean;
  addedCount: number;
}> {
  if (!isDocumentPipelineSupported()) throw new Error(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE);
  await assertDocSandboxUnlocked();
  const live = (docId ? sessions.get(docId) : undefined) ?? (await restoreLastSession());
  if (!live) {
    throw new Error("Load a document first before scanning for additional names.");
  }
  const settings = await loadSettings();
  const customPatterns = await loadCustomPatterns();
  const allProfiles = await loadCustomNameProfiles();
  const lastRunByProfile = await loadProfileRunTimestamps();
  const profileEval = evaluateProfilesForScan(allProfiles, {
    scanNumber: 2,
    documentKind: live.kind,
    language: settings.ocrLanguage,
    selectedProfileIds,
    lastRunByProfile,
  });
  await recordProfileRunTimestamps(profileEval.activeProfiles.map((p) => p.id));

  const nameCategories: FindingCategory[] = settings.enabledCategories.includes("possible_name")
    ? settings.enabledCategories
    : [...settings.enabledCategories, "possible_name"];

  const focused = await pipeline.preview({
    kind: live.kind,
    bytes: live.bytes,
    name: live.name,
    mimeType: live.mimeType,
    enabledCategories: nameCategories,
    maxPages: live.pageLimit,
    pageOffset: live.pageOffset,
    padding: settings.maskPadding,
    previewPages: [],
    categories: [],
    ocrLanguage: settings.ocrLanguage,
    customPatterns,
    customNameProfiles: profileEval.activeProfiles,
    focusedNameScan: true,
    autoMaskSingleNames: settings.autoMaskSingleNames,
    previewKeyPrefix: live.fileKey,
    documentKey: live.fileKey,
  });

  let addedCount = 0;
  const pageByIdx = new Map(live.pages.map((p) => [p.index, p]));
  for (const scannedPage of focused.pages) {
    const targetPage = pageByIdx.get(scannedPage.index);
    if (!targetPage) continue;
    for (const f of scannedPage.findings) {
      if (f.category !== "possible_name" && f.category !== "custom") continue;
      if (!meetsThreshold(settings, f.category, f.confidence) && f.confidence < 0.4) continue;
      const duplicate = targetPage.findings.some(
        (existing) =>
          existing.id === f.id ||
          (existing.startOffset >= 0 &&
            f.startOffset >= 0 &&
            existing.startOffset < f.endOffset &&
            existing.endOffset > f.startOffset)
      );
      if (duplicate) continue;
      targetPage.findings.push({ ...f, selected: false });
      addedCount += 1;
    }
  }
  live.categories = uniqueCategories(live.pages);
  persistSession(live);

  return {
    docId: live.docId,
    name: live.name,
    fileKey: live.fileKey,
    mimeType: live.mimeType,
    kind: live.kind,
    pages: live.pages,
    pageOffset: live.pageOffset,
    totalPages: live.totalPages,
    truncated: live.truncated,
    addedCount,
  };
}

export async function scanDocumentForMedicalTerms(
  docId?: string
): Promise<{
  docId: string;
  name: string;
  fileKey: string;
  mimeType: string;
  kind: DocKind;
  pages: DocumentPage[];
  pageOffset: number;
  totalPages: number;
  truncated: boolean;
  addedCount: number;
}> {
  if (!isDocumentPipelineSupported()) throw new Error(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE);
  await assertDocSandboxUnlocked();
  const live = (docId ? sessions.get(docId) : undefined) ?? (await restoreLastSession());
  if (!live) throw new Error("Load a document first before scanning for medical terms.");
  const settings = await loadSettings();
  const customPatterns = await loadCustomPatterns();
  const medical = await pipeline.preview({
    kind: live.kind,
    bytes: live.bytes,
    name: live.name,
    mimeType: live.mimeType,
    enabledCategories: settings.enabledCategories,
    maxPages: live.pageLimit,
    pageOffset: live.pageOffset,
    padding: settings.maskPadding,
    previewPages: [],
    categories: [],
    ocrLanguage: settings.ocrLanguage,
    customPatterns,
    medicalDictionaryEnabled: true,
    clinicMode: settings.clinicMode,
    previewKeyPrefix: live.fileKey,
    documentKey: live.fileKey,
  });
  let addedCount = 0;
  const pageByIdx = new Map(live.pages.map((p) => [p.index, p]));
  for (const scannedPage of medical.pages) {
    const targetPage = pageByIdx.get(scannedPage.index);
    if (!targetPage) continue;
    for (const finding of scannedPage.findings) {
      // Every medical entity type, not just "medical_term": conditions,
      // medications and abbreviations were merged out here (A8/B8).
      if (!isMedicalEntityType(finding.entityType)) continue;
      const duplicate = targetPage.findings.some(
        (existing) =>
          existing.id === finding.id ||
          (existing.startOffset >= 0 && finding.startOffset >= 0 && existing.startOffset < finding.endOffset && existing.endOffset > finding.startOffset)
      );
      if (duplicate) continue;
      targetPage.findings.push({ ...finding, selected: false, additive: true });
      addedCount += 1;
    }
  }
  live.categories = uniqueCategories(live.pages);
  persistSession(live);
  return {
    docId: live.docId,
    name: live.name,
    fileKey: live.fileKey,
    mimeType: live.mimeType,
    kind: live.kind,
    pages: live.pages,
    pageOffset: live.pageOffset,
    totalPages: live.totalPages,
    truncated: live.truncated,
    addedCount,
  };
}

export async function redactDocument(
  docId: string,
  fileKey: string,
  name: string,
  mimeType: string,
  kind: DocKind,
  boxes: { pageIndex: number; rects: Rect[] }[],
  findingIds: string[],
  options?: RedactionOptions
): Promise<{ outputName: string; outputBytes: Uint8Array; outputMimeType: string; verification: RedactionVerification; redactedRegions: number; printRef: RedactedDocRef | null }> {
  const session = sessions.get(docId);
  if (!session || session.fileKey !== fileKey || session.kind !== kind || session.name !== name) {
    throw new Error("This document is no longer loaded. Please re-open it.");
  }
  if (lockedDocIds.has(docId)) {
    throw new Error("This staged document is locked. Resume it first, then redact.");
  }
  await assertDocSandboxUnlocked();
  // Require the original document bytes: if they changed since the preview,
  // the boxes describe a different file and redacting now would paint them
  // onto the wrong content while every pixel check still passes.
  const currentDigest = await sha256Hex(session.bytes);
  if (currentDigest !== session.digest) {
    throw new Error("This document has changed since it was previewed. Please re-open it.");
  }
  const settings = await loadSettings();
  const selectedIds = new Set(findingIds);
  if (selectedIds.size === 0 || selectedIds.size !== findingIds.length) {
    if (!boxes || boxes.length === 0) {
      throw new Error("Select at least one finding to redact.");
    }
  }
  const availableIds = new Set(session.pages.flatMap((page) => page.findings.map((finding) => finding.id)));
  if ([...selectedIds].some((id) => !availableIds.has(id) && !id.startsWith("custom:") && !id.startsWith("user:"))) {
    throw new Error("The selected findings are no longer available.");
  }

  // If explicit boxes (including custom drawn boxes) are provided, use them;
  // otherwise derive from selected session findings.
  const explicitBoxes = (boxes ?? []).filter((b) => b.rects && b.rects.length > 0);
  const derivedBoxes = session.pages
    .map((page) => ({
      pageIndex: page.index,
      rects: page.findings.filter((finding) => selectedIds.has(finding.id)).flatMap((finding) => finding.rects),
    }))
    .filter((page) => page.rects.length > 0);

  const targetBoxes = explicitBoxes.length > 0 ? explicitBoxes : derivedBoxes;
  const groupedTargetBoxesMap = new Map<number, Rect[]>();
  for (const b of targetBoxes) {
    const existing = groupedTargetBoxesMap.get(b.pageIndex);
    if (existing) {
      existing.push(...b.rects);
    } else {
      groupedTargetBoxesMap.set(b.pageIndex, [...b.rects]);
    }
  }
  const mergedTargetBoxes = Array.from(groupedTargetBoxesMap.entries()).map(([pageIndex, rects]) => ({
    pageIndex,
    rects,
  }));
  if (mergedTargetBoxes.length === 0) {
    throw new Error("The selected findings have no redactable regions.");
  }

  const effectivePadding = options?.padding ?? settings.maskPadding;
  const result = await pipeline.redact(
    {
      kind: session.kind,
      bytes: session.bytes,
      name: session.name,
      mimeType: session.mimeType,
      // The same key the preview staged the bytes under; the offscreen
      // document reads them from the shared store instead of a base64 copy.
      documentKey: session.fileKey,
      expectedDigest: session.digest,
      enabledCategories: settings.enabledCategories,
      maxPages: session.pageLimit,
      // The same window the findings came from. A different one here paints the
      // right boxes onto the wrong pages.
      pageOffset: session.pageOffset,
      padding: effectivePadding,
      previewKeyPrefix: session.fileKey,
      previewPages: session.pages,
      categories: session.categories,
      options,
    },
    mergedTargetBoxes,
    options
  );
  // A windowed pass produces a file that covers only part of the document, so
  // the name has to say which part: "report-redacted-p21-40.pdf" cannot be
  // mistaken for the whole document, and two windows do not collide on disk.
  const outputName = windowedOutputName(result.outputName, session.pageOffset, session.totalPages, session.pageLimit);
  return {
    outputName,
    outputBytes: result.outputBytes,
    outputMimeType: result.outputMimeType,
    verification: result.verification,
    redactedRegions: mergedTargetBoxes.reduce((n, b) => n + b.rects.length, 0),
    printRef: result.printRef ?? null
  };
}
