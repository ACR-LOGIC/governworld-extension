// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Durable redacted-document download manager (MV3 lifecycle safe).
//
// Design invariants:
// 1. Write-then-download, never download-then-write: redacted bytes are committed
//    to IndexedDB BEFORE chrome.downloads.download() is invoked.
// 2. Separate durable copy: redacted output lives at `${fileKey}::redacted-copy::${copyId}`.
//    The original document at `${fileKey}` is NEVER deleted as a side-effect of
//    download completion — it stays available for undo until explicitly discarded.
// 3. Survives SW shutdown & popup close: metadata lives in chrome.storage.local
//    (not chrome.storage.session and not SW memory), bytes live in IndexedDB.
// 4. Delete ONLY after confirmed download completion (via top-level
//    chrome.downloads.onChanged or startup reconciliation), or explicit user Discard.

import { docDeleteFile, docReadFile, docStoreFile } from "../shared/docDb.js";

export const PENDING_REDACTED_DOWNLOADS_KEY = "pendingRedactedDownloads";
export const ALARM_NAME_PENDING_DOWNLOADS_SWEEP = "governworld-pending-downloads-sweep";
export const OFFSCREEN_BLOB_THRESHOLD_BYTES = 2 * 1024 * 1024;
/**
 * Age at which a waiting redacted copy is flagged for the user's attention.
 * This is NOT an expiry: the approved flow keeps the copy until a download is
 * confirmed complete or the user explicitly discards it, even days later.
 * Nothing may auto-delete a copy for crossing this age.
 */
export const PENDING_RETENTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SAVE_AS_GRACE_MS = 60_000;

export function schedulePendingDownloadsRetentionAlarm(): void {
  try {
    if (typeof chrome !== "undefined" && chrome.alarms?.create) {
      chrome.alarms.create(ALARM_NAME_PENDING_DOWNLOADS_SWEEP, {
        periodInMinutes: 24 * 60, // daily TTL/reconciliation sweep
      });
    }
  } catch {
    // Best-effort alarm registration
  }
}

export type PendingDownloadState = "pending" | "complete" | "interrupted";

export interface PendingRedactedDownload {
  copyId: string;
  fileKey: string;
  redactedKey: string;
  docHash: string;
  downloadId: number | null;
  filename: string;
  mimeType: string;
  bytes: number;
  createdAt: number;
  state: PendingDownloadState;
  error?: string;
  canResume?: boolean;
  blobUrl?: string;
  /** True when older than PENDING_RETENTION_TTL_MS; waits for explicit user confirmation before deletion. */
  needsRetentionConfirm?: boolean;
}

export interface DownloadUrlProvider {
  createUrl: (redactedKey: string, bytes: Uint8Array, mimeType: string) => Promise<{ url: string; blobUrl?: string }>;
  revokeUrl?: (blobUrl: string) => Promise<void>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The one filename a redacted download may land with: a bare basename ending
 * in "-redacted" plus the extension matching the output type. Chrome derives
 * a name from the download URL when the suggested name is unusable, which is
 * how a blob:/data: download landed as a bare UUID with no ".pdf" while the
 * UI claimed "Saved …-redacted.pdf" (A5). Sanitising here, at staging time,
 * means the pending record, the downloads API call, the
 * onDeterminingFilename suggestion and the UI all carry the same real name.
 */
export function sanitizeRedactedFilename(filename: string, mimeType: string): string {
  const ext = mimeType === "image/png" ? ".png" : ".pdf";
  const base = (filename || "")
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "-")
    .replace(/\.(pdf|docx|png|jpe?g|webp)$/i, "")
    .replace(/^-+|-+$/g, "")
    .trim();
  const stem = base && base.toLowerCase() !== "redacted" ? base : "document";
  const lower = stem.toLowerCase();
  const windowMarker = lower.lastIndexOf("-redacted-p");
  const hasMarker =
    lower.endsWith("-redacted") ||
    (windowMarker > 0 && /^[0-9]+-[0-9]+$/.test(lower.slice(windowMarker + "-redacted-p".length)));
  const withMarker = hasMarker ? stem : `${stem}-redacted`;
  return `${withMarker}${ext}`;
}

export interface DownloadExistenceItem {
  id?: number;
  state?: string;
  exists?: boolean;
  filename?: string;
  bytesReceived?: number;
  totalBytes?: number;
  fileSize?: number;
  mime?: string;
  url?: string;
  finalUrl?: string;
  error?: string;
  canResume?: boolean;
}

/**
 * Existence/completion check that must pass before the durable copy may be
 * deleted (A5). A "complete" delta alone is not proof the file is on disk:
 * the item must still be in the downloads list, report complete, not report
 * itself missing, and have received bytes. Anything else keeps the copy.
 */
export function isVerifiedCompleteDownload(
  item: DownloadExistenceItem | undefined | null,
  rec: Pick<PendingRedactedDownload, "bytes">
): boolean {
  if (!item || item.state !== "complete" || item.exists === false) return false;
  const received = typeof item.bytesReceived === "number" ? item.bytesReceived : 0;
  if (received <= 0) return false;
  const total = typeof item.totalBytes === "number" && item.totalBytes > 0 ? item.totalBytes : rec.bytes;
  return total <= 0 || received >= total;
}

export async function verifyDownloadComplete(
  downloadId: number,
  rec: Pick<PendingRedactedDownload, "bytes">,
  search?: (q: { id: number }) => Promise<DownloadExistenceItem[]>
): Promise<boolean> {
  try {
    const doSearch =
      search ??
      (typeof chrome !== "undefined" && chrome.downloads?.search
        ? (q: { id: number }) => chrome.downloads.search(q) as Promise<DownloadExistenceItem[]>
        : null);
    if (!doSearch) return false;
    const items = await doSearch({ id: downloadId });
    return isVerifiedCompleteDownload(items?.[0], rec);
  } catch {
    return false;
  }
}

/**
 * Filename to suggest from chrome.downloads.onDeterminingFilename. Matches a
 * pending record by download id, or — because that event can fire before the
 * download() promise hands us the id — by exact byte size against a record
 * that has no id yet. Returns null for downloads that are not ours, so other
 * downloads keep Chrome's own naming.
 */
export function suggestedFilenameForDownload(
  item: DownloadExistenceItem,
  records: PendingRedactedDownload[]
): string | null {
  const byId = records.find((r) => r.downloadId !== null && r.downloadId === item.id);
  if (byId) return sanitizeRedactedFilename(byId.filename, byId.mimeType);
  const size = typeof item.totalBytes === "number" && item.totalBytes > 0 ? item.totalBytes : item.fileSize;
  if (typeof size !== "number" || size <= 0) return null;
  const unattached = records.filter((r) => r.downloadId === null && r.bytes === size);
  return unattached.length === 1 ? sanitizeRedactedFilename(unattached[0].filename, unattached[0].mimeType) : null;
}

export function redactedCopyKey(fileKey: string, copyId: string): string {
  return `${fileKey}::redacted-copy::${copyId}`;
}

export function bytesToBase64Chunked(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export async function loadPendingRedactedDownloads(): Promise<PendingRedactedDownload[]> {
  try {
    const raw = await chrome.storage.local.get(PENDING_REDACTED_DOWNLOADS_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const arr = raw[PENDING_REDACTED_DOWNLOADS_KEY];
    if (!Array.isArray(arr)) return [];
    const now = Date.now();
    return arr
      .filter((item): item is PendingRedactedDownload => {
        if (!isRecord(item)) return false;
        return (
          typeof item.copyId === "string" &&
          typeof item.fileKey === "string" &&
          typeof item.redactedKey === "string" &&
          typeof item.filename === "string" &&
          typeof item.mimeType === "string" &&
          typeof item.bytes === "number" &&
          typeof item.createdAt === "number" &&
          (item.state === "pending" || item.state === "complete" || item.state === "interrupted")
        );
      })
      .map((item) => ({
        ...item,
        needsRetentionConfirm: now - item.createdAt > PENDING_RETENTION_TTL_MS,
      }));
  } catch {
    return [];
  }
}

async function savePendingRedactedDownloads(records: PendingRedactedDownload[]): Promise<void> {
  await chrome.storage.local.set({ [PENDING_REDACTED_DOWNLOADS_KEY]: records });
}

/**
 * Step 1 (Write-then-download): persist the redacted copy to IndexedDB and record
 * it as pending in chrome.storage.local BEFORE starting chrome.downloads.download().
 */
export async function stageRedactedCopyForDownload(
  input: {
    fileKey: string;
    filename: string;
    mimeType: string;
    bytes: Uint8Array;
    docHash: string;
  },
  storeBytes: (key: string, buf: ArrayBuffer) => Promise<void> = docStoreFile
): Promise<PendingRedactedDownload> {
  const copyId = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `rc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const key = redactedCopyKey(input.fileKey, copyId);
  const copyBuffer = input.bytes.slice().buffer as ArrayBuffer;

  // Commit redacted bytes to IndexedDB first.
  await storeBytes(key, copyBuffer);

  // Only mark pending-download AFTER the IndexedDB transaction committed.
  const record: PendingRedactedDownload = {
    copyId,
    fileKey: input.fileKey,
    redactedKey: key,
    docHash: input.docHash,
    downloadId: null,
    filename: sanitizeRedactedFilename(input.filename, input.mimeType),
    mimeType: input.mimeType,
    bytes: input.bytes.byteLength,
    createdAt: Date.now(),
    state: "pending",
  };
  const existing = await loadPendingRedactedDownloads();
  existing.push(record);
  await savePendingRedactedDownloads(existing);
  return record;
}

export async function updatePendingRedactedDownload(
  copyId: string,
  patch: Partial<PendingRedactedDownload>
): Promise<PendingRedactedDownload | null> {
  const records = await loadPendingRedactedDownloads();
  const idx = records.findIndex((r) => r.copyId === copyId);
  if (idx < 0) return null;
  // eslint-disable-next-line security/detect-object-injection
  const updated: PendingRedactedDownload = { ...records[idx], ...patch };
  // eslint-disable-next-line security/detect-object-injection
  records[idx] = updated;
  await savePendingRedactedDownloads(records);
  return updated;
}

export interface DownloadChangeOutcome {
  matched: boolean;
  outcome?: "complete" | "interrupted" | "unverified";
  record?: PendingRedactedDownload;
}

/**
 * Process a chrome.downloads.onChanged delta (called from a top-level synchronous
 * listener in the service worker).
 *
 * - On `complete`: deletes ONLY the IndexedDB redacted copy and revokes any blob
 *   URL. Never deletes the original document.
 * - On `interrupted`: keeps the IndexedDB copy intact, records error & canResume.
 */
export async function handleRedactedDownloadChanged(
  delta: { id: number; state?: { current?: string; previous?: string }; error?: { current?: string } },
  deps?: {
    deleteBytes?: (key: string) => Promise<void>;
    revokeUrl?: (blobUrl: string) => Promise<void>;
    search?: (q: { id: number }) => Promise<DownloadExistenceItem[]>;
  }
): Promise<DownloadChangeOutcome> {
  const state = delta.state?.current;
  if (state !== "complete" && state !== "interrupted") {
    return { matched: false };
  }

  const records = await loadPendingRedactedDownloads();
  const idx = records.findIndex((r) => r.downloadId === delta.id);
  if (idx < 0) return { matched: false };

  // eslint-disable-next-line security/detect-object-injection
  const rec = records[idx];
  const deleteBytes = deps?.deleteBytes ?? docDeleteFile;

  if (state === "complete") {
    // Existence check first (A5): only a download Chrome still lists as
    // complete, present on disk, with its bytes received may retire the
    // durable copy. An unverifiable completion keeps the copy recoverable.
    if (!(await verifyDownloadComplete(delta.id, rec, deps?.search))) {
      const kept: PendingRedactedDownload = {
        ...rec,
        state: "interrupted",
        error: "Download could not be verified on disk — redacted copy kept. Click Retry to save it again.",
        canResume: false,
      };
      // eslint-disable-next-line security/detect-object-injection
      records[idx] = kept;
      await savePendingRedactedDownloads(records);
      return { matched: true, outcome: "unverified", record: kept };
    }
    // Confirmed complete: delete ONLY the redacted copy, preserve original for undo.
    await deleteBytes(rec.redactedKey).catch(() => undefined);
    if (rec.blobUrl && deps?.revokeUrl) {
      await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
    }
    const remaining = records.filter((r) => r.copyId !== rec.copyId);
    await savePendingRedactedDownloads(remaining);
    return { matched: true, outcome: "complete", record: { ...rec, state: "complete" } };
  }

  // Interrupted: KEEP the IndexedDB copy intact and inspect whether Chrome can resume it.
  let canResume = false;
  let errorCode = delta.error?.current ?? "INTERRUPTED";
  try {
    if (typeof chrome !== "undefined" && chrome.downloads?.search) {
      const items = await chrome.downloads.search({ id: delta.id });
      const item = items?.[0];
      if (item) {
        canResume = Boolean(item.canResume);
        if (item.error) errorCode = item.error;
      }
    }
  } catch {
    // Keep defaults
  }

  const updated: PendingRedactedDownload = {
    ...rec,
    state: "interrupted",
    error: errorCode,
    canResume,
  };
  // eslint-disable-next-line security/detect-object-injection
  records[idx] = updated;
  await savePendingRedactedDownloads(records);
  return { matched: true, outcome: "interrupted", record: updated };
}

/**
 * Reconcile pending redacted downloads on SW startup / install / alarm.
 * - Completed downloads: clean up ONLY the redacted copy & pending record.
 * - Interrupted or missing downloads: KEEP the IndexedDB copy and surface as recoverable.
 */
export async function reconcilePendingRedactedDownloads(deps?: {
  deleteBytes?: (key: string) => Promise<void>;
  revokeUrl?: (blobUrl: string) => Promise<void>;
  search?: (q: { id?: number; startedAfter?: string }) => Promise<DownloadExistenceItem[]>;
}): Promise<{ cleaned: number; recoverable: number; stillPending: number }> {
  const records = await loadPendingRedactedDownloads();
  if (records.length === 0) return { cleaned: 0, recoverable: 0, stillPending: 0 };

  const deleteBytes = deps?.deleteBytes ?? docDeleteFile;
  const next: PendingRedactedDownload[] = [];
  let cleaned = 0;
  let recoverable = 0;
  let stillPending = 0;

  const now = Date.now();
  for (const rec of records) {
    if (rec.downloadId === null) {
      let matchedItem: DownloadExistenceItem | undefined;
      try {
        const doSearch =
          deps?.search ??
          (typeof chrome !== "undefined" && chrome.downloads?.search
            ? (q: { id?: number; startedAfter?: string }) =>
                chrome.downloads.search(q) as Promise<DownloadExistenceItem[]>
            : null);
        if (doSearch) {
          const candidates = await doSearch({
            startedAfter: new Date(Math.max(0, rec.createdAt - 5000)).toISOString(),
          });
          const expectedName = sanitizeRedactedFilename(rec.filename, rec.mimeType).toLowerCase();
          // Both name AND size must match. The old name-OR-size match let an
          // unrelated same-size (or same-name) completed download retire a
          // copy that was never downloaded — the waiting banner then never
          // appeared because reconciliation had already deleted the record.
          matchedItem = candidates.find((c) => {
            const base = (c.filename || "").split(/[/\\]/).pop()?.toLowerCase() ?? "";
            return base === expectedName && rec.bytes > 0 && c.totalBytes === rec.bytes;
          });
        }
      } catch {
        matchedItem = undefined;
      }

      if (matchedItem?.state === "complete" && isVerifiedCompleteDownload(matchedItem, rec)) {
        await deleteBytes(rec.redactedKey).catch(() => undefined);
        if (rec.blobUrl && deps?.revokeUrl) {
          await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
        }
        cleaned += 1;
        continue;
      }
      if (matchedItem?.state === "in_progress" && typeof matchedItem.id === "number") {
        next.push({ ...rec, downloadId: matchedItem.id, state: "pending" });
        stillPending += 1;
        continue;
      }
      if (matchedItem?.state === "interrupted" && typeof matchedItem.id === "number") {
        next.push({
          ...rec,
          downloadId: matchedItem.id,
          state: "interrupted",
          error: matchedItem.error ?? rec.error ?? "Download interrupted — click Retry",
          canResume: Boolean(matchedItem.canResume),
        });
        recoverable += 1;
        continue;
      }
      if (rec.state === "pending" && now - rec.createdAt < SAVE_AS_GRACE_MS) {
        next.push({ ...rec, state: "pending" });
        stillPending += 1;
        continue;
      }
      next.push({
        ...rec,
        state: "interrupted",
        error: rec.error ?? "Save dialog did not complete — click Retry to save your redacted copy",
      });
      recoverable += 1;
      continue;
    }

    let item: DownloadExistenceItem | undefined;
    try {
      const doSearch =
        deps?.search ??
        (typeof chrome !== "undefined" && chrome.downloads?.search
          ? (q: { id?: number; startedAfter?: string }) =>
              chrome.downloads.search(q) as Promise<DownloadExistenceItem[]>
          : null);
      if (doSearch) {
        const items = await doSearch({ id: rec.downloadId });
        item = items?.[0];
      }
    } catch {
      item = undefined;
    }

    if (item?.state === "complete" && isVerifiedCompleteDownload(item, rec)) {
      await deleteBytes(rec.redactedKey).catch(() => undefined);
      if (rec.blobUrl && deps?.revokeUrl) {
        await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
      }
      cleaned += 1;
      continue;
    }

    if (item?.state === "in_progress") {
      next.push({ ...rec, state: "pending" });
      stillPending += 1;
      continue;
    }

    // Interrupted or missing from downloads history: keep IndexedDB copy so user never loses redaction.
    next.push({
      ...rec,
      state: "interrupted",
      error: item?.error ?? rec.error ?? "Download interrupted — redacted copy preserved locally",
      canResume: Boolean(item?.canResume),
    });
    recoverable += 1;
  }

  await savePendingRedactedDownloads(next);
  return { cleaned, recoverable, stillPending };
}

/**
 * Retry or resume a pending/interrupted redacted download from its durable IndexedDB copy.
 */
export async function retryPendingRedactedDownload(
  copyId: string,
  urlProvider?: DownloadUrlProvider,
  readBytes: (key: string) => Promise<ArrayBuffer | null> = docReadFile
): Promise<{ ok: boolean; downloadId?: number; error?: string }> {
  const records = await loadPendingRedactedDownloads();
  const rec = records.find((r) => r.copyId === copyId);
  if (!rec) return { ok: false, error: "Pending redacted download record not found." };

  // Prefer native resume when Chrome reports item.canResume
  if (rec.canResume && rec.downloadId !== null && typeof chrome !== "undefined" && chrome.downloads?.resume) {
    try {
      await chrome.downloads.resume(rec.downloadId);
      await updatePendingRedactedDownload(copyId, { state: "pending", error: undefined });
      return { ok: true, downloadId: rec.downloadId };
    } catch {
      // Fall through to starting a fresh download from the durable IndexedDB copy
    }
  }

  let buf: ArrayBuffer | null;
  try {
    buf = await readBytes(rec.redactedKey);
  } catch (err) {
    // Sandbox passcode lock: the waiting copy stays put, encrypted, until
    // the user unlocks and retries. Never discard it for being locked.
    const msg = err instanceof Error ? err.message : "Redacted copy could not be read.";
    await updatePendingRedactedDownload(copyId, { state: "interrupted", error: msg });
    return { ok: false, error: msg };
  }
  if (!buf || buf.byteLength === 0) {
    return { ok: false, error: "Redacted copy is no longer available in local storage." };
  }
  const bytes = new Uint8Array(buf);

  let url: string;
  let blobUrl: string | undefined;
  if (urlProvider) {
    const provided = await urlProvider.createUrl(rec.redactedKey, bytes, rec.mimeType);
    url = provided.url;
    blobUrl = provided.blobUrl;
  } else {
    url = `data:${rec.mimeType};base64,${bytesToBase64Chunked(bytes)}`;
  }

  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename: sanitizeRedactedFilename(rec.filename, rec.mimeType),
      saveAs: true,
    });
    await updatePendingRedactedDownload(copyId, {
      downloadId,
      state: "pending",
      error: undefined,
      canResume: false,
      ...(blobUrl ? { blobUrl } : {}),
    });
    return { ok: true, downloadId };
  } catch (err) {
    if (blobUrl && urlProvider?.revokeUrl) {
      await urlProvider.revokeUrl(blobUrl).catch(() => undefined);
    }
    const msg = err instanceof Error ? err.message : "Could not restart download.";
    await updatePendingRedactedDownload(copyId, { state: "interrupted", error: msg });
    return { ok: false, error: msg };
  }
}

export async function cancelPendingRedactedDownload(copyId: string): Promise<boolean> {
  const records = await loadPendingRedactedDownloads();
  const rec = records.find((r) => r.copyId === copyId);
  if (!rec) return false;
  if (rec.downloadId !== null && typeof chrome !== "undefined" && chrome.downloads?.cancel) {
    await chrome.downloads.cancel(rec.downloadId).catch(() => undefined);
  }
  await updatePendingRedactedDownload(copyId, {
    state: "interrupted",
    error: "USER_CANCELED",
    canResume: false,
  });
  return true;
}

export async function confirmFallbackRedactedDownload(
  copyId: string,
  deps?: {
    deleteBytes?: (key: string) => Promise<void>;
    revokeUrl?: (blobUrl: string) => Promise<void>;
    /** Download the popup started for this copy, so completion can be tracked. */
    downloadId?: number;
    search?: (q: { id: number }) => Promise<DownloadExistenceItem[]>;
  }
): Promise<boolean> {
  const records = await loadPendingRedactedDownloads();
  const rec = records.find((r) => r.copyId === copyId);
  if (!rec) return false;
  const downloadId = typeof deps?.downloadId === "number" ? deps.downloadId : rec.downloadId;
  // A started download (or an anchor click) is not a saved file (A5). Attach
  // the id so onChanged/reconciliation can retire the copy later, and delete
  // now only if Chrome already verifies the file complete and present.
  if (downloadId === null || !(await verifyDownloadComplete(downloadId, rec, deps?.search))) {
    if (downloadId !== null && downloadId !== rec.downloadId) {
      await updatePendingRedactedDownload(copyId, { downloadId, state: "pending", error: undefined });
    }
    return false;
  }
  const deleteBytes = deps?.deleteBytes ?? docDeleteFile;
  await deleteBytes(rec.redactedKey).catch(() => undefined);
  if (rec.blobUrl && deps?.revokeUrl) {
    await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
  }
  await savePendingRedactedDownloads(records.filter((r) => r.copyId !== copyId));
  return true;
}

/**
 * Explicit user Discard: deletes the durable redacted copy from IndexedDB and removes
 * the pending download record. Calls chrome.downloads.erase (list entry only, never removeFile).
 */
export async function discardPendingRedactedDownload(
  copyId: string,
  deps?: {
    deleteBytes?: (key: string) => Promise<void>;
    revokeUrl?: (blobUrl: string) => Promise<void>;
  }
): Promise<boolean> {
  const records = await loadPendingRedactedDownloads();
  const rec = records.find((r) => r.copyId === copyId);
  if (!rec) return false;

  const deleteBytes = deps?.deleteBytes ?? docDeleteFile;
  await deleteBytes(rec.redactedKey).catch(() => undefined);
  if (rec.blobUrl && deps?.revokeUrl) {
    await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
  }
  // chrome.downloads.erase removes only the download-list entry, NOT the file on disk.
  if (rec.downloadId !== null && typeof chrome !== "undefined" && chrome.downloads?.erase) {
    await chrome.downloads.erase({ id: rec.downloadId }).catch(() => undefined);
  }
  await savePendingRedactedDownloads(records.filter((r) => r.copyId !== copyId));
  return true;
}
