// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { ClinicMode, DocKind, FindingCategory, Rect, RedactionOptions } from "../shared/types.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import type { CustomNameProfile } from "../shared/nameProfiles.js";
import type { PriorityItem } from "../shared/priorityItems.js";
import type { DocumentPage } from "./adapter.js";
import type { RedactionVerification } from "./verify.js";

/**
 * Contract between the service worker (orchestrator) and the offscreen
 * document (worker host with DOM + Worker access). The offscreen document is
 * where pdf.js/tesseract actually run; it is created on demand and owns zero
 * user-visible UI. All messages carry a `channel` marker so unrelated
 * extension contexts ignore them.
 */

import type { RedactedDocRef } from "../shared/docStore.js";
import type { DelegatedStagedCrypto } from "../shared/docSandbox.js";

export type { DelegatedStagedCrypto };

export const OFFSCREEN_CHANNEL = "doc-pipeline";

export class DocumentCancelledError extends Error {
  constructor(message = "Document processing cancelled.") {
    super(message);
    this.name = "DocumentCancelledError";
  }
}

/**
 * The page cap lives in `src/shared/docLimits.ts`, alongside the size cap and
 * the window arithmetic, so the popup, the worker, the offscreen document and
 * the tests all read ONE value. It is re-exported here because the pipeline
 * contract has always been the import path for it, and a second copy of a
 * disclosed limit is a second thing to forget to change.
 */
export { MAX_DOC_PAGES } from "../shared/docLimits.js";

/**
 * Extension messaging serializes as JSON (Chrome < 148 and the default), so
 * binary payloads must be base64-encoded at the wire boundary. Service worker
 * and offscreen document both implement btoa/atob, so these are safe to call
 * from either side.
 */
export function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < view.length; i += CHUNK) {
    binary += String.fromCharCode(...view.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  // eslint-disable-next-line security/detect-object-injection
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export interface OffscreenPreviewRequest {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "preview";
  jobId: string;
  kind: DocKind;
  /**
   * Key of the document's bytes in the shared document store (see
   * shared/docStore.ts). The bytes are staged in IndexedDB by the service
   * worker, so the message never carries a large base64 copy. A legacy
   * `bytes` base64 string is still accepted by the offscreen document.
   */
  documentKey: string;
  /**
   * Staged-crypto mode resolved by the service worker and delegated for
   * this job only. The offscreen document has no chrome.storage, so it
   * cannot resolve the sandbox state itself (Run14 P0); absent/invalid
   * delegation fails closed as locked, never plaintext.
   */
  stagedCrypto?: DelegatedStagedCrypto;
  name: string;
  mimeType: string;
  enabledCategories: FindingCategory[];
  maxPages: number;
  /**
   * 0-based index of the first page to process. Optional so an older caller
   * (or a test fixture) that omits it gets the document's first pages, which is
   * the behaviour before windowed passes existed.
   */
  pageOffset?: number;
  ocrLanguage?: string;
  customPatterns?: CustomPattern[];
  customNameProfiles?: CustomNameProfile[];
  focusedNameScan?: boolean;
  autoMaskSingleNames?: boolean;
  medicalDictionaryEnabled?: boolean;
  clinicMode?: ClinicMode;
  priorityItems?: readonly PriorityItem[];
  /**
   * Identifier used to derive the page-preview store keys returned in
   * `pages[].previewKey`. Previews are written to the shared document store
   * rather than inlined, because a base64 page image exceeds the runtime message
   * size limit.
   */
  previewKeyPrefix: string;
  /** Ephemeral background media scan: skip retaining finding values or persisting preview artifacts. */
  ephemeral?: boolean;
}

export interface OffscreenRedactRequest {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "redact";
  jobId: string;
  kind: DocKind;
  /** Key of the staged document bytes in the shared document store. */
  documentKey: string;
  /**
   * Staged-crypto mode resolved by the service worker and delegated for
   * this job only. The offscreen document has no chrome.storage, so it
   * cannot resolve the sandbox state itself (Run14 P0); absent/invalid
   * delegation fails closed as locked, never plaintext.
   */
  stagedCrypto?: DelegatedStagedCrypto;
  name: string;
  mimeType: string;
  boxes: { pageIndex: number; rects: Rect[] }[];
  /**
   * Page budget of the window the findings came from (20/40/60/80 or the
   * full count). Must match the preview's maxPages: redaction re-renders
   * from the original bytes, so a smaller budget here silently drops the
   * pages past it from the output while the filename still claims them
   * (A8). Optional only so an older caller gets the historical 20.
   */
  maxPages?: number;
  padding: number;
  options?: RedactionOptions;
  /**
   * 0-based index of the first page this pass covers. Must match the window the
   * findings came from: redaction re-renders from the original bytes and matches
   * boxes by absolute page index, so a different window paints the wrong pages.
   */
  pageOffset?: number;
  /**
   * Key used to namespace the staged redacted pages for the print view. Derived
   * from the document's own file key so a second redaction of the same file
   * replaces its print pages rather than accumulating stale ones.
   */
  fileKey?: string;
  /**
   * Expected SHA-256 hex digest of the staged document bytes, verified inside
   * offscreen immediately after loading from IndexedDB so replaced/corrupted
   * bytes cannot be redacted silently.
   */
  expectedDigest?: string;
}

/**
 * Cheap page count, used before the slow pass so the user can choose which
 * pages to scan. Renders nothing, OCRs nothing, detects nothing.
 */
export interface OffscreenCountRequest {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "count";
  jobId: string;
  kind: DocKind;
  /** Key of the staged document bytes in the shared document store. */
  documentKey: string;
  /**
   * Staged-crypto mode resolved by the service worker and delegated for
   * this job only. The offscreen document has no chrome.storage, so it
   * cannot resolve the sandbox state itself (Run14 P0); absent/invalid
   * delegation fails closed as locked, never plaintext.
   */
  stagedCrypto?: DelegatedStagedCrypto;
  name: string;
  mimeType: string;
}

export interface OffscreenCancelRequest {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "cancel";
  jobId: string;
  targetJobId?: string;
  fileKey?: string;
}

export type OffscreenRequest =
  | OffscreenPreviewRequest
  | OffscreenRedactRequest
  | OffscreenCountRequest
  | OffscreenCancelRequest;

export interface OffscreenPreviewResponse {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "preview";
  jobId: string;
  ok: true;
  pages: DocumentPage[];
  /** Findings excepted by the user's Never block rules in this pass. */
  exceptedCount?: number;
  /**
   * True when a Word document exceeded the character cap and was cut short.
   * The worker forwards this to the UI so a partial read is disclosed instead
   * of being reported as the whole document.
   */
  truncated?: boolean;
}

export interface OffscreenPreviewError {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "preview";
  jobId: string;
  ok: false;
  code: string;
  userMessage: string;
}

export interface OffscreenRedactResponse {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "redact";
  jobId: string;
  ok: true;
  /**
   * Store key in the shared IndexedDB document store holding the flattened
   * output bytes (avoids sending 30–80 MB base64 strings over MessagePort).
   */
  outputKey?: string;
  /** Legacy fallback base64-encoded flattened output bytes. */
  outputBytes?: string;
  outputMimeType: string;
  outputName: string;
  redactedCount: number;
  /** Evidence that the redaction actually landed in the produced pixels. */
  verification: RedactionVerification;
  /**
   * Store-backed handle for the print view. Carries geometry and store keys only
   * — no page content — so it stays well inside the runtime message limit.
   * Absent when staging failed, which is not an error: the download is still
   * correct, only the print affordance is unavailable.
   */
  printRef?: RedactedDocRef | null;
}

export interface OffscreenRedactError {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "redact";
  jobId: string;
  ok: false;
  code: string;
  userMessage: string;
}

export interface OffscreenCountResponse {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "count";
  jobId: string;
  ok: true;
  totalPages: number;
}

export interface OffscreenCountError {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "count";
  jobId: string;
  ok: false;
  code: string;
  userMessage: string;
}

export interface OffscreenCancelResponse {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "cancel";
  jobId: string;
  ok: true;
  cancelled: boolean;
}

export interface OffscreenCancelError {
  channel: typeof OFFSCREEN_CHANNEL;
  op: "cancel";
  jobId: string;
  ok: false;
  code: string;
  userMessage: string;
}

export type OffscreenResponse =
  | OffscreenPreviewResponse
  | OffscreenPreviewError
  | OffscreenRedactResponse
  | OffscreenRedactError
  | OffscreenCountResponse
  | OffscreenCountError
  | OffscreenCancelResponse
  | OffscreenCancelError;

const OFFSCREEN_OPS = ["preview", "redact", "count", "cancel"] as const;
type OffscreenOp = (typeof OFFSCREEN_OPS)[number];

function isOffscreenOp(value: unknown): value is OffscreenOp {
  return typeof value === "string" && (OFFSCREEN_OPS as readonly string[]).includes(value);
}

export function isOffscreenRequest(raw: unknown): raw is OffscreenRequest {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as Record<string, unknown>;
  if (r.channel !== OFFSCREEN_CHANNEL) return false;
  if (!isOffscreenOp(r.op)) return false;
  if (typeof r.jobId !== "string" || !r.jobId) return false;
  if (r.op === "cancel") return true;
  if (typeof r.kind !== "string" || (r.kind !== "pdf" && r.kind !== "image" && r.kind !== "docx")) return false;
  return true;
}

export function isOffscreenResponse(raw: unknown): raw is OffscreenResponse {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as Record<string, unknown>;
  if (r.channel !== OFFSCREEN_CHANNEL) return false;
  if (!isOffscreenOp(r.op)) return false;
  if (typeof r.jobId !== "string" || !r.jobId) return false;
  return true;
}
