// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import {
  OFFSCREEN_CHANNEL,
  DocumentCancelledError,
  isOffscreenRequest,
  base64ToBytes,
  MAX_DOC_PAGES,
} from "../document-pipeline/contract.js";
import {
  runDocumentPreview,
  runDocumentRedact,
  runDocumentCount,
  getDocumentFindingValue,
} from "../document-pipeline/impl.js";
import { resetOcr } from "../document-pipeline/ocr.js";
import { getDocBytes, putDocBytes } from "../shared/docStore.js";
import {
  isDocSandboxLockedError,
  withDelegatedStagedCrypto,
} from "../shared/docSandbox.js";
import { sanitizeErrorForLog } from "../shared/errorSanitizer.js";

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Offscreen document entry point. This page exists only to host pdf.js +
 * tesseract workers and to do canvas work — capabilities a service worker
 * lacks. It has no UI; document jobs are dispatched through a bounded
 * scheduler (`MAX_CONCURRENT_DOCUMENT_JOBS`) and always reply over the
 * dedicated port it opened to the service worker.
 *
 * MAX_DOC_PAGES comes from the shared contract rather than a local copy: the
 * cap is a policy value the popup discloses to the user, and a second copy here
 * is a second thing to forget to change.
 */

/**
 * Load the document bytes for a job.
 *
 * The service worker stages documents in the shared IndexedDB-backed document
 * store (shared/docStore.ts) and passes the store key. A legacy inline base64
 * `bytes` field is still accepted so older callers keep working.
 */
async function loadDocumentBytes(raw: { documentKey?: unknown; bytes?: unknown }): Promise<ArrayBuffer> {
  const documentKey = typeof raw.documentKey === "string" && raw.documentKey ? raw.documentKey : null;
  if (documentKey) {
    const bytes = await getDocBytes(documentKey);
    if (!bytes) throw new Error("The staged document bytes are no longer available.");
    return bytes;
  }
  if (typeof raw.bytes === "string" && raw.bytes) {
    return base64ToBytes(raw.bytes).buffer as ArrayBuffer;
  }
  throw new Error("Document bytes are missing from the request.");
}

const port = (() => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return chrome.runtime.connect({ name: OFFSCREEN_CHANNEL });
    } catch (err) {
      lastError = err;
      // Back off before retrying so the service worker has time to become ready.
      const delay = 200 * (attempt + 1);
      const start = Date.now();
      while (Date.now() - start < delay) {
        // Synchronous busy-wait is intentional here: module-scope code cannot
        // await, and a sleep helper would add a dependency. The delays are
        // short (200-1000ms total) and only occur on connection failure.
      }
    }
  }
  throw lastError ?? new Error("Offscreen document could not connect to service worker.");
})();
const activeJobs = new Map<string, { controller: AbortController; fileKey?: string }>();
const activeBlobUrls = new Set<string>();

// Offscreen Blob URL bridge for large (>2 MB) durable redacted downloads:
// Service workers have no DOM / URL.createObjectURL, so the offscreen document
// reads the durable redacted copy directly from IndexedDB and mints a short-lived
// blob: URL that is revoked immediately on download completion or discard.
chrome.runtime.onMessage?.addListener((msg: unknown, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  const req = msg as {
    type?: string;
    redactedKey?: string;
    mimeType?: string;
    blobUrl?: string;
    fileKey?: string;
    findingId?: string;
    stagedCrypto?: unknown;
  };
  if (
    req.type === "OFFSCREEN_FINDING_VALUE" &&
    typeof req.fileKey === "string" &&
    typeof req.findingId === "string"
  ) {
    // Three-dot menu: the one document finding value the user is acting on,
    // from this document's in-memory session. Extension pages only — web
    // pages cannot send runtime messages to the extension.
    const value = getDocumentFindingValue(req.fileKey, req.findingId);
    sendResponse(value ? { ok: true, value } : { ok: false, error: "Value no longer available." });
    return false;
  }
  if (req.type === "OFFSCREEN_CREATE_BLOB_URL" && typeof req.redactedKey === "string") {
    void (async () => {
      try {
        // No chrome.storage here: the sender delegates the sandbox mode.
        // Absent delegation fails closed inside withDelegatedStagedCrypto.
        const bytes = await withDelegatedStagedCrypto(req.stagedCrypto, () =>
          getDocBytes(req.redactedKey!),
        );
        if (!bytes || bytes.byteLength === 0) {
          sendResponse({ ok: false, error: "Redacted copy missing from IndexedDB." });
          return;
        }
        const blob = new Blob([bytes], { type: req.mimeType || "application/octet-stream" });
        const blobUrl = URL.createObjectURL(blob);
        activeBlobUrls.add(blobUrl);
        sendResponse({ ok: true, blobUrl });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Failed to create blob URL." });
      }
    })();
    return true;
  }
  if (req.type === "OFFSCREEN_REVOKE_BLOB_URL" && typeof req.blobUrl === "string") {
    try {
      URL.revokeObjectURL(req.blobUrl);
      activeBlobUrls.delete(req.blobUrl);
    } catch {
      // Ignore already-revoked URLs
    }
    sendResponse({ ok: true });
    return false;
  }
});

/**
 * Reclaim Tesseract WASM memory after an idle period once all document jobs finish,
 * while keeping staged bytes intact in IndexedDB.
 */
const OCR_IDLE_RESET_MS = 180_000;
let idleResetTimer: ReturnType<typeof setTimeout> | undefined;

function clearIdleOcrReset(): void {
  if (idleResetTimer !== undefined) {
    clearTimeout(idleResetTimer);
    idleResetTimer = undefined;
  }
}

function scheduleIdleOcrReset(): void {
  clearIdleOcrReset();
  idleResetTimer = setTimeout(() => {
    idleResetTimer = undefined;
    if (activeJobs.size === 0 && activeJobCount === 0) {
      void resetOcr().catch(() => undefined);
    }
  }, OCR_IDLE_RESET_MS);
}

port.onDisconnect?.addListener(() => {
  clearIdleOcrReset();
  if (activeJobs.size === 0) {
    void resetOcr().catch(() => undefined);
  }
});

/**
 * Bounded document job scheduler.
 *
 * Document jobs share offscreen resources — the OCR workers, canvas contexts
 * and tesseract workers — and running several of them at once produced
 * collisions and corrupted results. At most this many run concurrently; the
 * rest wait for a slot. A waiting job that gets cancelled is skipped when it
 * reaches the head of the queue.
 */
const MAX_CONCURRENT_DOCUMENT_JOBS = 1;
let activeJobCount = 0;
const slotWaiters: Array<{ resolve: () => void }> = [];

function acquireSlot(): Promise<void> {
  if (activeJobCount < MAX_CONCURRENT_DOCUMENT_JOBS) {
    activeJobCount += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    slotWaiters.push({ resolve });
  });
}

function releaseSlot(): void {
  const next = slotWaiters.shift();
  if (next) {
    // The waiter takes this slot; the count is unchanged.
    next.resolve();
    return;
  }
  activeJobCount -= 1;
}

/** Ceiling for one document job inside the offscreen document. */
const JOB_TIMEOUT_MS = 300_000;

/**
 * Race a job against a timeout; the timeout aborts the job's controller so
 * cooperative cancellation (DocumentCancelledError, cancel messages) can take
 * over from the timer.
 */
async function withJobTimeout<T>(controller: AbortController, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new DocumentCancelledError(`Document processing timed out after ${JOB_TIMEOUT_MS} ms.`));
        }, JOB_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function toError(error: unknown): { code: string; userMessage: string } {
  if (error instanceof DocumentCancelledError || (error instanceof Error && error.name === "DocumentCancelledError")) {
    return { code: "DOC_CANCELLED", userMessage: "Document processing cancelled." };
  }
  if (isDocSandboxLockedError(error)) {
    return {
      code: "DOC_SANDBOX_LOCKED",
      userMessage: "The document sandbox is locked. Unlock it with your passcode to continue.",
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (lower.includes("password") || lower.includes("encrypted")) {
    return { code: "PASSWORD_PROTECTED", userMessage: "This PDF is password-protected and cannot be processed." };
  }
  if (lower.includes("too large")) {
    return { code: "DOC_TOO_LARGE", userMessage: "This document is too large to process on this device." };
  }
  if (lower.includes("language data") || lower.includes("ocr") || lower.includes("tesseract")) {
    return { code: "OCR_UNAVAILABLE", userMessage: "Text recognition is unavailable in offline mode." };
  }
  if (lower.includes("canvas") || lower.includes("worker")) {
    return { code: "PIPELINE_UNAVAILABLE", userMessage: "Document processing is unavailable right now." };
  }
  if (lower.includes("changed since it was previewed")) {
    return { code: "DOC_MODIFIED", userMessage: "This document has changed since it was previewed. Please re-open it." };
  }
  return { code: "DOC_ERROR", userMessage: "This document could not be processed." };
}

port.onMessage.addListener((raw: unknown) => {
  if (!isOffscreenRequest(raw)) return;
  const jobId = raw.jobId;
  const op = raw.op;
  if (op === "cancel") {
    let abortedAny = false;
    for (const [id, entry] of activeJobs) {
      if (
        (raw.targetJobId && id === raw.targetJobId) ||
        (raw.fileKey && entry.fileKey === raw.fileKey) ||
        (!raw.targetJobId && !raw.fileKey)
      ) {
        entry.controller.abort();
        abortedAny = true;
      }
    }
    void resetOcr().catch(() => undefined);
    port.postMessage({ channel: OFFSCREEN_CHANNEL, op: "cancel", jobId, ok: true, cancelled: abortedAny });
    return;
  }

  clearIdleOcrReset();
  const controller = new AbortController();
  const fileKey = op === "preview" ? raw.previewKeyPrefix : op === "redact" ? raw.fileKey : undefined;
  activeJobs.set(jobId, { controller, fileKey });

  const executeJob = async (): Promise<void> => {
    const bytes = await loadDocumentBytes(raw);
    if (controller.signal.aborted) throw new DocumentCancelledError();
    if (op === "redact" && typeof raw.expectedDigest === "string" && raw.expectedDigest.length > 0) {
      const actualDigest = await sha256Hex(bytes);
      if (actualDigest !== raw.expectedDigest) {
        throw new Error("This document has changed since it was previewed. Please re-open it.");
      }
    }
    if (op === "count") {
      // The cheap pass: a page count the studio shows the user so they can
      // choose which window to scan. Renders nothing, so it fails fast on a
      // broken document instead of after a minute of work.
      const totalPages = await runDocumentCount({
        kind: raw.kind,
        bytes,
        name: raw.name,
        mimeType: raw.mimeType,
      });
      port.postMessage({ channel: OFFSCREEN_CHANNEL, op: "count", jobId, ok: true, totalPages });
      return;
    }
    if (op === "preview") {
      const { pages, truncated, exceptedCount } = await runDocumentPreview(
        {
          kind: raw.kind,
          bytes,
          name: raw.name,
          mimeType: raw.mimeType,
          enabledCategories: raw.enabledCategories,
          maxPages: raw.maxPages,
          pageOffset: raw.pageOffset ?? 0,
          ocrLanguage: raw.ocrLanguage,
          customPatterns: raw.customPatterns,
          customNameProfiles: raw.customNameProfiles,
          focusedNameScan: raw.focusedNameScan,
          autoMaskSingleNames: raw.autoMaskSingleNames,
          // A8: these three were accepted by the contract and sent by the
          // worker but dropped here, so Priority Items and medical terms
          // silently never ran in documents (and the document Scan for
          // Medical Terms button could never add anything).
          medicalDictionaryEnabled: raw.medicalDictionaryEnabled,
          clinicMode: raw.clinicMode,
          priorityItems: raw.priorityItems,
          previewKeyPrefix: raw.previewKeyPrefix,
          ephemeral: raw.ephemeral,
        },
        controller.signal
      );
      if (controller.signal.aborted) throw new DocumentCancelledError();
      port.postMessage({
        channel: OFFSCREEN_CHANNEL,
        op: "preview",
        jobId,
        ok: true,
        pages,
        truncated,
        exceptedCount,
      });
      return;
    }
    const out = await runDocumentRedact(
      { kind: raw.kind, bytes, name: raw.name, mimeType: raw.mimeType },
      raw.boxes,
      // A8: redact the same window the preview scanned. Hardcoding
      // MAX_DOC_PAGES (20) here truncated 40/60/80-page previews to a
      // 20-page output whose filename still claimed the larger window.
      Number.isSafeInteger(raw.maxPages) && (raw.maxPages as number) >= 1
        ? (raw.maxPages as number)
        : MAX_DOC_PAGES,
      raw.padding,
      raw.options,
      raw.fileKey,
      // The findings were produced for this window; redacting a different one
      // paints the right pages by the wrong address.
      raw.pageOffset ?? 0,
      controller.signal
    );
    if (controller.signal.aborted) throw new DocumentCancelledError();
    const outputKey = `${raw.fileKey || "redact"}::redacted-output::${jobId}`;
    await putDocBytes(
      outputKey,
      out.outputBytes.buffer.slice(
        out.outputBytes.byteOffset,
        out.outputBytes.byteOffset + out.outputBytes.byteLength
      ) as ArrayBuffer
    );
    port.postMessage({
      channel: OFFSCREEN_CHANNEL,
      op: "redact",
      jobId,
      ok: true,
      outputKey,
      outputMimeType: out.outputMimeType,
      outputName: out.outputName,
      redactedCount: out.redactedCount,
      verification: out.verification,
      printRef: out.printRef ?? null,
    });
  };

  void (async () => {
    // Bounded scheduler: wait for a slot so at most
    // MAX_CONCURRENT_DOCUMENT_JOBS document jobs run at once (they share the
    // OCR workers and other offscreen resources). A job cancelled while
    // queued is skipped when it reaches its slot.
    await acquireSlot();
    if (controller.signal.aborted) {
      releaseSlot();
      return;
    }
    try {
      // Delegated sandbox mode for the whole job: reads, preview/page
      // writes, redacted output. Cleared when the job ends.
      // withDelegatedStagedCrypto serializes against blob-URL requests,
      // which arrive outside this job slot.
      await withDelegatedStagedCrypto(raw.stagedCrypto, async () => {
        const job = executeJob();
        try {
          await withJobTimeout(controller, job);
        } catch (error) {
          // Timeout/cancel rejects the race while executeJob may still be
          // running and staging bytes. Delegation (and the job slot) must
          // stay in force until the job actually settles; clearing early
          // let late writes fall back to no-mode plaintext staging and
          // raced the next delegation. The timeout error still wins.
          await job.catch(() => undefined);
          throw error;
        }
      });
    } catch (error) {
      const e = toError(error);
      if (e.code !== "DOC_CANCELLED") {
        console.warn(`[governworld] offscreen ${op} failed (${e.code}):`, sanitizeErrorForLog(error));
      }
      port.postMessage({ channel: OFFSCREEN_CHANNEL, op, jobId, ok: false, ...e });
    } finally {
      releaseSlot();
      activeJobs.delete(jobId);
      if (activeJobs.size === 0 && activeJobCount === 0) {
        scheduleIdleOcrReset();
      }
    }
  })();
});
