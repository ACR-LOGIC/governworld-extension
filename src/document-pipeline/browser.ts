// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { CountInput, DocumentPipeline, DocumentInput, DocumentPage, PreviewResult, RedactedDocumentResult } from "./adapter.js";
import type { Rect, RedactionOptions } from "../shared/types.js";
import {
  OFFSCREEN_CHANNEL,
  DocumentCancelledError,
  isOffscreenResponse,
  base64ToBytes,
  type OffscreenRequest,
  type OffscreenResponse,
} from "./contract.js";
import { deleteDocBytes, getDocBytes } from "../shared/docStore.js";
import {
  delegatedStagedCryptoForOffscreen,
  DocSandboxLockedError,
  type DelegatedStagedCrypto,
} from "../shared/docSandbox.js";

/**
 * Service-worker-facing pipeline that delegates the actual work to a dedicated
 * offscreen document (which has DOM canvas + Worker support). Uses a
 * 1:1 MessagePort so requests/responses never race with broadcast listeners.
 */

const JOB_TIMEOUT_MS = 180_000;
const CONNECT_TIMEOUT_MS = 10_000;

interface PendingJob {
  fileKey?: string;
  resolve: (response: OffscreenResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * The browser reclaims offscreen documents when they go idle, which can happen
 * after `waitForPort()` resolved but before the reply arrives. Chrome documents
 * that the offscreen document "may be destroyed at any time", so a job must
 * treat a disconnect as a retryable transport failure rather than waiting out
 * the full job timeout.
 */
class OffscreenGoneError extends Error {
  constructor() {
    super("The document processor closed before it finished.");
    this.name = "OffscreenGoneError";
  }
}

const pending = new Map<string, PendingJob>();
let offscreenPort: chrome.runtime.Port | null = null;
let pendingPortPromise: Promise<chrome.runtime.Port> | null = null;

function isTrustedOffscreenPort(port: chrome.runtime.Port): boolean {
  return (
    port.sender?.id === chrome.runtime.id &&
    port.sender.url === chrome.runtime.getURL("offscreen.html")
  );
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== OFFSCREEN_CHANNEL) return;
  if (!isTrustedOffscreenPort(port)) {
    port.disconnect();
    return;
  }
  offscreenPort = port;
  port.onMessage.addListener((raw: unknown) => {
    if (!isOffscreenResponse(raw)) return;
    const job = pending.get(raw.jobId);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(raw.jobId);
    job.resolve(raw);
  });
  port.onDisconnect.addListener(() => {
    if (offscreenPort === port) offscreenPort = null;
    // Anything still in flight has no route home. The document handles one job
    // at a time, so a disconnect invalidates every pending job - including one
    // still waiting for its port, which has no port to compare against yet.
    // Failing them now lets the caller rebuild instead of stalling.
    for (const [jobId, job] of [...pending]) {
      clearTimeout(job.timer);
      pending.delete(jobId);
      job.reject(new OffscreenGoneError());
    }
  });
});

async function hasOffscreenDocument(): Promise<boolean> {
  const runtime = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: { contextTypes: string[] }) => Promise<unknown[]>;
  };
  if (typeof runtime.getContexts !== "function") return true;
  try {
    const contexts = await runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    return Array.isArray(contexts) && contexts.length > 0;
  } catch {
    return true;
  }
}

async function openOffscreenPort(): Promise<chrome.runtime.Port> {
  if (offscreenPort) return offscreenPort;
  // Register the onConnect listener BEFORE creating the document. The offscreen
  // module connects at module load, which happens while createDocument() is
  // still pending; a listener added after createDocument resolves would miss
  // that connect and time out even though the port exists.
  return new Promise<chrome.runtime.Port>((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.runtime.onConnect.removeListener?.(listener);
      reject(new Error("Offscreen document did not become ready."));
    }, CONNECT_TIMEOUT_MS);
    const listener = (port: chrome.runtime.Port) => {
      if (port.name !== OFFSCREEN_CHANNEL) return;
      if (!isTrustedOffscreenPort(port)) {
        port.disconnect();
        return;
      }
      clearTimeout(timer);
      chrome.runtime.onConnect.removeListener?.(listener);
      resolve(port);
    };
    chrome.runtime.onConnect.addListener(listener);
    void (async () => {
      try {
        if (await hasOffscreenDocument()) {
          await chrome.offscreen.closeDocument().catch(() => undefined);
        }
        await chrome.offscreen.createDocument({
          url: chrome.runtime.getURL("offscreen.html"),
          reasons: [chrome.offscreen.Reason.WORKERS],
          justification: "Process local PDF/image/Word redaction entirely on this device.",
        });
      } catch (error) {
        clearTimeout(timer);
        chrome.runtime.onConnect.removeListener?.(listener);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

async function waitForPort(): Promise<chrome.runtime.Port> {
  if (offscreenPort) return offscreenPort;
  if (pendingPortPromise) return pendingPortPromise;
  let inFlight: Promise<chrome.runtime.Port> | null = null;
  inFlight = (async () => {
    try {
      return await openOffscreenPort();
    } finally {
      if (pendingPortPromise === inFlight) {
        pendingPortPromise = null;
      }
    }
  })();
  pendingPortPromise = inFlight;
  return inFlight;
}

/**
 * Ensure the offscreen document is created and connected before sending it
 * runtime messages (e.g., minting >2 MB Blob URLs for durable redacted downloads).
 */
export async function ensureOffscreenDocument(): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.offscreen?.createDocument !== "function") {
    return false;
  }
  try {
    await waitForPort();
    return true;
  } catch {
    return false;
  }
}

async function closeOffscreenDocument(): Promise<void> {
  const port = offscreenPort;
  offscreenPort = null;
  pendingPortPromise = null;
  port?.disconnect();
  await chrome.offscreen.closeDocument().catch(() => undefined);
}

function postOnce(request: OffscreenRequest, fileKey?: string): Promise<OffscreenResponse> {
  return new Promise<OffscreenResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(request.jobId);
      reject(new Error("Document processing timed out."));
    }, JOB_TIMEOUT_MS);
    pending.set(request.jobId, { fileKey, resolve, reject, timer });
    void (async () => {
      try {
        const port = await waitForPort();
        if (!pending.has(request.jobId)) return;
        port.postMessage(request);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(request.jobId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

/**
 * Send one job to the offscreen document, retrying once if the document was
 * reclaimed underneath us. Without the retry, a browser-initiated teardown
 * turned into a three-minute stall with no message shown to the user.
 */
async function callOffscreen(request: OffscreenRequest, fileKey?: string, attempt = 0): Promise<OffscreenResponse> {
  try {
    return await postOnce(request, fileKey);
  } catch (error) {
    if (error instanceof DocumentCancelledError) throw error;
    if (error instanceof OffscreenGoneError && attempt === 0) {
      await closeOffscreenDocument().catch(() => undefined);
      return callOffscreen(request, fileKey, attempt + 1);
    }
    throw error;
  }
}

function assertOk(response: OffscreenResponse, _operation: "preview" | "redact" | "count" | "cancel"): asserts response is Extract<OffscreenResponse, { ok: true }> {
  if (response.ok) return;
  if (response.code === "DOC_CANCELLED") throw new DocumentCancelledError(response.userMessage);
  throw new Error(response.userMessage);
}

/**
 * Resolve the sandbox mode in this storage-capable context and delegate it
 * with the job. Locked fails here, before any bytes move: the offscreen
 * document must never be asked to work around a locked sandbox.
 */
async function stagedCryptoForJob(): Promise<DelegatedStagedCrypto> {
  const delegated = await delegatedStagedCryptoForOffscreen();
  if (delegated.mode === "locked") throw new DocSandboxLockedError();
  return delegated;
}

export class BrowserDocumentPipeline implements DocumentPipeline {
  async cancel(fileKey?: string): Promise<void> {
    for (const [jobId, job] of [...pending]) {
      if (!fileKey || !job.fileKey || job.fileKey === fileKey) {
        clearTimeout(job.timer);
        pending.delete(jobId);
        job.reject(new DocumentCancelledError());
      }
    }
    if (offscreenPort) {
      try {
        offscreenPort.postMessage({
          channel: OFFSCREEN_CHANNEL,
          op: "cancel",
          jobId: crypto.randomUUID(),
          ...(fileKey ? { fileKey } : {}),
        });
      } catch {
        // Offscreen port already closing; closeOffscreenDocument will tear down any orphan worker.
      }
    }
  }

  async count(input: CountInput, fileKey?: string): Promise<number> {
    const stagedCrypto = await stagedCryptoForJob();
    const response = await callOffscreen(
      {
        channel: OFFSCREEN_CHANNEL,
        op: "count",
        jobId: crypto.randomUUID(),
        kind: input.kind,
        // The service worker stages the file before calling; the key is the
        // same identifier it stored the bytes under.
        documentKey: input.documentKey ?? fileKey ?? "",
        stagedCrypto,
        name: input.name,
        mimeType: input.mimeType,
      },
      fileKey
    );
    assertOk(response, "count");
    if (response.op !== "count") throw new Error("Unexpected offscreen response.");
    return response.totalPages;
  }

  async preview(input: DocumentInput): Promise<PreviewResult> {
    const stagedCrypto = await stagedCryptoForJob();
    const response = await callOffscreen(
      {
        channel: OFFSCREEN_CHANNEL,
        op: "preview",
        jobId: crypto.randomUUID(),
        kind: input.kind,
        documentKey: input.documentKey ?? input.previewKeyPrefix,
        stagedCrypto,
        name: input.name,
        mimeType: input.mimeType,
        enabledCategories: input.enabledCategories,
        maxPages: input.maxPages,
        pageOffset: input.pageOffset,
        ocrLanguage: input.ocrLanguage,
        customPatterns: input.customPatterns,
        customNameProfiles: input.customNameProfiles,
        focusedNameScan: input.focusedNameScan,
        autoMaskSingleNames: input.autoMaskSingleNames,
        medicalDictionaryEnabled: input.medicalDictionaryEnabled,
        clinicMode: input.clinicMode,
        priorityItems: input.priorityItems,
        previewKeyPrefix: input.previewKeyPrefix,
        ...(input.ephemeral ? { ephemeral: true } : {}),
      },
      input.previewKeyPrefix
    );
    assertOk(response, "preview");
    if (response.op !== "preview") throw new Error("Unexpected offscreen response.");
    return {
      pages: response.pages,
      truncated: response.truncated === true,
      exceptedCount: response.exceptedCount ?? 0,
    };
  }

  async redact(
    input: DocumentInput,
    boxes: { pageIndex: number; rects: Rect[] }[],
    options?: RedactionOptions
  ): Promise<RedactedDocumentResult> {
    const effectiveOptions = options ?? input.options;
    const stagedCrypto = await stagedCryptoForJob();
    const response = await callOffscreen(
      {
        channel: OFFSCREEN_CHANNEL,
        op: "redact",
        jobId: crypto.randomUUID(),
        kind: input.kind,
        documentKey: input.documentKey ?? input.previewKeyPrefix,
        stagedCrypto,
        name: input.name,
        mimeType: input.mimeType,
        boxes,
        // Same window the preview scanned (A8): without this the offscreen
        // document fell back to 20 pages for 40/60/80-page previews.
        maxPages: input.maxPages,
        padding: effectiveOptions?.padding ?? input.padding,
        options: effectiveOptions,
        pageOffset: input.pageOffset,
        fileKey: input.previewKeyPrefix,
        ...(input.expectedDigest ? { expectedDigest: input.expectedDigest } : {}),
      },
      input.previewKeyPrefix
    );
    assertOk(response, "redact");
    if (response.op !== "redact") throw new Error("Unexpected offscreen response.");
    let outputBytes: Uint8Array;
    if (typeof response.outputKey === "string" && response.outputKey.length > 0) {
      const stored = await getDocBytes(response.outputKey);
      await deleteDocBytes(response.outputKey).catch(() => undefined);
      if (!stored) {
        throw new Error("The redacted output bytes are no longer available in local storage.");
      }
      outputBytes = new Uint8Array(stored);
    } else if (typeof response.outputBytes === "string") {
      outputBytes = base64ToBytes(response.outputBytes);
    } else {
      throw new Error("Unexpected offscreen redaction output.");
    }
    return {
      outputBytes,
      outputMimeType: response.outputMimeType,
      outputName: response.outputName,
      pages: input.previewPages,
      summary: {
        pages: input.previewPages.length,
        redacted: response.redactedCount,
        categories: input.categories,
      },
      verification: response.verification,
      printRef: response.printRef ?? null,
    };
  }
}
