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
/** Unclaimed interrupted redacted copies expire after 24 hours. */
export const PENDING_RETENTION_TTL_MS = 24 * 60 * 60 * 1000;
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
    filename: input.filename,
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
  outcome?: "complete" | "interrupted";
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
      let matchedItem: chrome.downloads.DownloadItem | undefined;
      try {
        if (typeof chrome !== "undefined" && chrome.downloads?.search) {
          const candidates = await chrome.downloads.search({
            startedAfter: new Date(Math.max(0, rec.createdAt - 5000)).toISOString(),
          });
          const expectedName = rec.filename.toLowerCase();
          matchedItem = candidates.find((c) => {
            const base = (c.filename || "").split(/[/\\]/).pop()?.toLowerCase() ?? "";
            return base === expectedName || (rec.bytes > 0 && c.totalBytes === rec.bytes);
          });
        }
      } catch {
        matchedItem = undefined;
      }

      if (matchedItem?.state === "complete") {
        await deleteBytes(rec.redactedKey).catch(() => undefined);
        if (rec.blobUrl && deps?.revokeUrl) {
          await deps.revokeUrl(rec.blobUrl).catch(() => undefined);
        }
        cleaned += 1;
        continue;
      }
      if (matchedItem?.state === "in_progress") {
        next.push({ ...rec, downloadId: matchedItem.id, state: "pending" });
        stillPending += 1;
        continue;
      }
      if (matchedItem?.state === "interrupted") {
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

    let item: chrome.downloads.DownloadItem | undefined;
    try {
      if (typeof chrome !== "undefined" && chrome.downloads?.search) {
        const items = await chrome.downloads.search({ id: rec.downloadId });
        item = items?.[0];
      }
    } catch {
      item = undefined;
    }

    if (item?.state === "complete") {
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

  const buf = await readBytes(rec.redactedKey);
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
      filename: rec.filename,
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
