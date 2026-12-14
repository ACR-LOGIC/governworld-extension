// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { ClinicMode, DocKind, Finding, FindingCategory, Rect, RedactionOptions } from "../shared/types.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import type { CustomNameProfile } from "../shared/nameProfiles.js";
import type { PriorityItem } from "../shared/priorityItems.js";
import type { RedactionVerification } from "./verify.js";
import type { RedactedDocRef } from "../shared/docStore.js";

/**
 * Document redaction pipeline seam (spec step 6).
 *
 * The extension's in-page scanning pipeline (steps 1-5) is complete. The
 * document pipeline is a separate, browser-compatible port of the standalone
 * `packages/document-redaction` package (which is Node-only: it relies on
 * `sharp`). This interface defines the contract the popup can drive without
 * knowing the implementation. The concrete implementation
 * (`BrowserDocumentPipeline`) delegates to a dedicated offscreen document.
 */

export type DocumentKind = DocKind;

/** What a page count needs: the bytes and enough identity to reject them. */
export interface CountInput {
  kind: DocumentKind;
  bytes: ArrayBuffer;
  name: string;
  mimeType: string;
  /**
   * Key of the document's staged bytes in the shared document store. When
   * present, the offscreen document reads the bytes from IndexedDB instead of
   * receiving them in the message.
   */
  documentKey?: string;
}

export interface DocumentInput {
  kind: DocumentKind;
  /** File bytes (the user's own selected local file). */
  bytes: ArrayBuffer;
  name: string;
  mimeType: string;
  /** Categories to detect; mirrors the extension's detection settings. */
  enabledCategories: FindingCategory[];
  /** Hard cap on pages processed per document. */
  maxPages: number;
  /**
   * 0-based index of the first page to process, when the document is being
   * scanned one window at a time. Optional so an omitted value means "from the
   * start", the behaviour before windowed passes existed.
   *
   * Preview and redact MUST be called with the same offset for the same
   * document: findings are keyed by absolute page index, and redaction
   * re-renders from the original bytes.
   */
  pageOffset?: number;
  /**
   * Identifier used to derive the page-preview store keys. The offscreen
   * document persists the rendered page bitmaps under these keys instead of
   * returning them inline, because a base64 page image exceeds the runtime
   * message size limit.
   */
  previewKeyPrefix: string;
  /**
   * Key of the document's bytes in the shared document store (shared/docStore.ts).
   * When present, the offscreen document reads the bytes from IndexedDB instead
   * of receiving them in the message — documents are large, and big base64
   * strings are both slow to transfer and memory-hungry in both ends.
   */
  documentKey?: string;
  /** Padding (px) added around applied redaction boxes. */
  padding: number;
  /** Preview pages already produced for this document (used for the redact summary). */
  previewPages: DocumentPage[];
  /** Detected categories present in the document (used for the redact summary). */
  categories: FindingCategory[];
  /** Optional redaction styling and stamps. */
  options?: RedactionOptions;
  /** Optional OCR language code. */
  ocrLanguage?: string;
  /** User-defined custom patterns from the Redaction Wizard. */
  customPatterns?: CustomPattern[];
  /** Active local-only custom name/watchlist profiles (Item 2 parity). */
  customNameProfiles?: CustomNameProfile[];
  /** Whether to run focused Tier 3 + columnar table "Scan for Names" pass. */
  focusedNameScan?: boolean;
  /** User setting for single-token bare names. */
  autoMaskSingleNames?: boolean;
  /** Run the local medical terminology dictionary over extracted text. */
  medicalDictionaryEnabled?: boolean;
  /** Deterministic local dictionary specialty. */
  clinicMode?: ClinicMode;
  /** Decrypted only in the local extension process; never serialized to telemetry. */
  priorityItems?: readonly PriorityItem[];
  /** Expected SHA-256 hex digest of the staged document bytes for redaction integrity check. */
  expectedDigest?: string;
  /** Ephemeral background media scan: skip retaining finding values or persisting preview artifacts. */
  ephemeral?: boolean;
}

export interface DocumentPage {
  index: number;
  widthPx: number;
  heightPx: number;
  findings: Finding[];
  /**
   * Key of the rendered page bitmap in the shared document store, not the image
   * itself. Page previews are hundreds of kilobytes of base64 and cannot travel
   * inside a runtime message, which is bounded by MAX_MESSAGE_BYTES.
   */
  previewKey: string;
  /**
   * Key of the same page at real resolution, for the full-screen review page.
   * Optional: a smaller thumbnail is a usable fallback, so a failure to stage
   * this one degrades the review surface instead of failing the preview.
   */
  pageImageKey?: string;
  /** True when OCR ran on this page with low/empty token confidence (uncertain, never clean). */
  lowOcrConfidence?: boolean;
}

export interface RedactedDocumentResult {
  /** Flattened output bytes (PDF or image) with redaction baked in. */
  outputBytes: Uint8Array;
  outputMimeType: string;
  outputName: string;
  pages: DocumentPage[];
  /** Safe, metadata-only processing summary (never raw findings). */
  summary: { pages: number; redacted: number; categories: string[] };
  /**
   * Evidence that the redaction actually landed in the produced pixels. Callers
  * must not report success on the strength of `outputBytes` alone.
   */
  verification: RedactionVerification;
  /**
   * Store-backed handle to the redacted pages for the print/PDF view, or null
   * when staging failed. Absent is not an error: the flattened download is
   * already produced and verified; only the print affordance is missing.
   */
  printRef?: RedactedDocRef | null;
}

export interface PreviewResult {
  pages: DocumentPage[];
  /** Findings excepted by the user's Never block rules in this pass. */
  exceptedCount?: number;
  /**
   * True when the document was cut short by a limit the user must be told
   * about - currently the Word character cap. A partial read that is reported
   * as a complete one is the failure mode this product exists to prevent.
   */
  truncated: boolean;
}

export interface DocumentPipeline {
  /**
   * Count the document's pages without rendering or detecting anything.
   *
   * The studio uses it to disclose the document's real length and ask which
   * window to scan BEFORE the slow pass, so a 45-page document is never
   * silently reduced to its first 20 pages.
   */
  count(input: CountInput): Promise<number>;
  /**
   * Render pages + run local OCR/detectors, returning reviewable findings.
   * Must reject encrypted/malformed inputs without exposing their contents.
   */
  preview(input: DocumentInput): Promise<PreviewResult>;
  /**
   * Produce a flattened redacted copy using the provided boxes.
   * The original bytes are never mutated.
   */
  redact(
    input: DocumentInput,
    boxes: { pageIndex: number; rects: Rect[] }[],
    options?: RedactionOptions
  ): Promise<RedactedDocumentResult>;
}

export class UnavailableDocumentPipeline implements DocumentPipeline {
  async count(): Promise<number> {
    throw new Error("Document redaction is not available in this build yet.");
  }
  async preview(): Promise<PreviewResult> {
    throw new Error("Document redaction is not available in this build yet.");
  }
  async redact(): Promise<RedactedDocumentResult> {
    throw new Error("Document redaction is not available in this build yet.");
  }
}
