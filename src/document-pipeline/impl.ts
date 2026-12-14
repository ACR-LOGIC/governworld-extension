// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { DocumentPage, RedactedDocumentResult } from "./adapter.js";
import type { DocKind, FindingCategory, Rect, RedactionOptions } from "../shared/types.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import type { CustomNameProfile } from "../shared/nameProfiles.js";
import { awaitNameDictionariesReady } from "../content/detectors/nameDictionaries.js";
import { renderPdfPages, countPdfPages, type RenderedPage } from "./pdf.js";
import { ocrCanvas, type OcrPageResult, type OcrToken } from "./ocr.js";
import { assembleOcrText } from "./offsets.js";
import { loadImagePage, type ImagePage } from "./image.js";
import { loadDocxPages, countDocxPages } from "./docx.js";
import { findingsFromOcrPages } from "./core.js";
import { ensureMedicalDictionaryLoaded } from "../content/detectors/medicalDictionary.js";
import type { ClinicMode } from "../shared/types.js";
import type { PriorityItem } from "../shared/priorityItems.js";
import { applyBoxes, canvasToPngBytes, pagesToPdf } from "./render.js";
import { pagePixelVerification, regionKey, verifyCanvasRegions, verifyEncodedPng, type RedactionVerification, type RegionCoverage } from "./verify.js";
import { DocumentCancelledError } from "./contract.js";
import {
  loadFindingExceptions,
  type FindingExceptionRule,
} from "../shared/findingExceptions.js";
import {
  previewKey as previewStoreKey,
  pageImageKey as pageImageStoreKey,
  putDocBytes,
  deleteDocBytesByPrefix,
  redactedKey,
  redactedManifestKey,
  type RedactedDocRef,
  type RedactedPageRef,
} from "../shared/docStore.js";

/**
 * Document pipeline implementation. Runs inside the offscreen document where
 * DOM canvas + Worker APIs exist. The service worker never touches these — it
 * talks to this via the offscreen contract.
 */

export interface PipelineInput {
  kind: DocKind | "docx";
  bytes: ArrayBuffer;
  name: string;
  mimeType: string;
}

const THUMB_MAX_WIDTH = 320;
const THUMB_MAX_HEIGHT = 480;
/**
 * Longest edge of the review page image, in pixels.
 *
 * This is a real-resolution copy of the rendered page, so it is the expensive
 * one: IndexedDB has to hold it for the life of the session. A 1240x1754 letter
 * page at 150 DPI is 1275x1650, which is what the review surface actually shows,
 * so this bound passes a normal page through untouched and only trims a very
 * large scan. Anything above it would cost storage without making the page
 * more readable, because the review page scales to the window.
 */
const PAGE_IMAGE_MAX_EDGE = 2000;
const DEFAULT_PADDING = 4;

async function canvasToThumbnailBytes(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  const scale = Math.min(1, THUMB_MAX_WIDTH / canvas.width, THUMB_MAX_HEIGHT / canvas.height);
  const thumb = document.createElement("canvas");
  thumb.width = Math.max(1, Math.floor(canvas.width * scale));
  thumb.height = Math.max(1, Math.floor(canvas.height * scale));
  const ctx = thumb.getContext("2d");
  if (!ctx) throw new Error("Canvas rendering is unavailable.");
  ctx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  const blob = await new Promise<Blob | null>((resolve) => thumb.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not encode the page preview.");
  return blob.arrayBuffer();
}

/**
 * Encode the page at (bounded) native resolution for the review surface.
 *
 * The thumbnail is 320px wide because the popup is a narrow column; the review
 * page shows the document large enough to read, and upscaling a 320px bitmap to
 * that size is a blurry guess at the words the user is about to decide whether
 * to redact. This is the real render.
 *
 * Returns null instead of throwing when the copy cannot be made. A missing
 * review image degrades that page to the thumbnail; it must never fail a
 * preview whose findings are already computed.
 */
async function canvasToPageImageBytes(canvas: HTMLCanvasElement): Promise<ArrayBuffer | null> {
  try {
    const scale = Math.min(1, PAGE_IMAGE_MAX_EDGE / Math.max(canvas.width, canvas.height));
    let source = canvas;
    if (scale < 1) {
      const scaled = document.createElement("canvas");
      scaled.width = Math.max(1, Math.floor(canvas.width * scale));
      scaled.height = Math.max(1, Math.floor(canvas.height * scale));
      const ctx = scaled.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height);
      source = scaled;
    }
    const blob = await new Promise<Blob | null>((resolve) => source.toBlob(resolve, "image/png"));
    if (!blob) return null;
    return await blob.arrayBuffer();
  } catch {
    return null;
  }
}

export interface PreviewInput extends PipelineInput {
  enabledCategories: FindingCategory[];
  maxPages: number;
  /**
   * 0-based index of the first page to process. The user picks which pages a
   * pass covers (documents longer than the cap are processed one window at a
   * time), so the preview must render exactly the window the studio asked for
   * and hand its pages back with their real, absolute indices.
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
  /** User Never block rules; loaded from local storage when omitted. */
  exceptionRules?: readonly FindingExceptionRule[];
  /**
   * Identifier the caller uses to derive preview store keys. The preview bitmap
   * is written to the shared document store rather than returned inline, because
   * a base64 page image is far larger than a runtime message may be.
   */
  previewKeyPrefix: string;
  /** Ephemeral background media scan: skip retaining finding values or persisting preview bitmaps. */
  ephemeral?: boolean;
}

/**
 * Every page source, unified on the fields the preview path needs.
 *
 * The three loaders now all report the text they can read themselves, so the
 * OCR decision is made once, here, instead of inside each loader.
 */
type LoadedPage = (RenderedPage | ImagePage) & { tokens: OcrToken[] | null };

export interface RedactOutput {
  outputBytes: Uint8Array;
  outputMimeType: string;
  outputName: string;
  redactedCount: number;
  verification: RedactionVerification;
  /** Store-backed handle for the print/PDF view, or null if staging failed. */
  printRef?: RedactedDocRef | null;
}

async function loadPages(
  input: PipelineInput,
  maxPages: number,
  pageOffset = 0,
  signal?: AbortSignal
): Promise<{ pages: LoadedPage[]; flattenToPdf: boolean; truncated: boolean }> {
  if (signal?.aborted) throw new DocumentCancelledError();
  if (input.kind === "pdf") {
    // Indices come back absolute (page 20 is page 20), so a windowed pass lines
    // up with the boxes and store keys the preview produced.
    const rendered = await renderPdfPages(input.bytes, maxPages, undefined, pageOffset, signal);
    return { pages: rendered, flattenToPdf: true, truncated: false };
  }
  if (input.kind === "docx") {
    const { pages: all, truncated } = await loadDocxPages(input.bytes);
    if (signal?.aborted) throw new DocumentCancelledError();
    // The layout already carries absolute indices, so a slice is the window.
    const from = Math.min(Math.max(0, Math.floor(Number.isFinite(pageOffset) ? pageOffset : 0)), Math.max(0, all.length - 1));
    return { pages: all.slice(from, from + maxPages), flattenToPdf: true, truncated };
  }
  const page = await loadImagePage(input.bytes);
  if (signal?.aborted) throw new DocumentCancelledError();
  return { pages: [page], flattenToPdf: false, truncated: false };
}

/**
 * The result of a preview: the pages to review, plus whether the document was
 * cut short by a limit the user needs to be told about.
 */
export interface PreviewOutput {
  pages: DocumentPage[];
  /** True when a Word document exceeded the character cap and was cut. */
  truncated: boolean;
  /** Findings excepted by the user's Never block rules in this pass. */
  exceptedCount: number;
}

/**
 * Raw finding values for the three-dot menu, keyed by preview prefix +
 * finding id. Memory only, latest document only: values never enter a
 * message, storage, or the findings themselves (masked previews only).
 * The popup/review ask the offscreen document for the one value the user
 * explicitly acts on.
 */
const documentFindingValues = new Map<string, string>();

export function getDocumentFindingValue(fileKey: string, findingId: string): string | null {
  return documentFindingValues.get(`${fileKey}\n${findingId}`) ?? null;
}

export function clearDocumentFindingValues(): void {
  documentFindingValues.clear();
}

export const LOW_OCR_CONFIDENCE_THRESHOLD = 60;

export function isLowOcrConfidencePage(tokens: readonly { text: string; confidence: number }[]): boolean {
  const nonEmpty = tokens.filter((t) => t.text.trim().length > 0);
  if (nonEmpty.length === 0) return true;
  const mean = nonEmpty.reduce((sum, t) => sum + t.confidence, 0) / nonEmpty.length;
  return mean < LOW_OCR_CONFIDENCE_THRESHOLD;
}

export async function runDocumentPreview(input: PreviewInput, signal?: AbortSignal): Promise<PreviewOutput> {
  if (signal?.aborted) throw new DocumentCancelledError();
  const { pages, truncated } = await loadPages(input, input.maxPages, input.pageOffset ?? 0, signal);
  const ocrResults: OcrPageResult[] = [];
  const grouped = new Map<number, DocumentPage>();

  try {
    for (const page of pages) {
      if (signal?.aborted) throw new DocumentCancelledError();
      let pageLowOcr = false;
      if (page.tokens && page.tokens.length > 0) {
        // Same assembler OCR uses, so text and offsets cannot disagree.
        ocrResults.push({
          pageIndex: page.index,
          widthPx: page.widthPx,
          heightPx: page.heightPx,
          tokens: page.tokens,
          fullText: assembleOcrText(page.tokens),
        });
      } else {
        const ocrPage = await ocrCanvas(page.canvas, page.index, input.ocrLanguage ?? "eng", signal);
        pageLowOcr = isLowOcrConfidencePage(ocrPage.tokens);
        ocrResults.push(ocrPage);
      }
      if (signal?.aborted) throw new DocumentCancelledError();

      // Persist preview and page bitmaps per-page so mid-job cancellation
      // stops key growth immediately and aborts cleanly. Ephemeral page-media
      // scans only extract findings and skip staging preview bitmaps.
      const previewKey = previewStoreKey(input.previewKeyPrefix, page.index);
      let pageBytes: ArrayBuffer | null = null;
      const pageImageKey = pageImageStoreKey(input.previewKeyPrefix, page.index);
      if (!input.ephemeral) {
        await putDocBytes(previewKey, await canvasToThumbnailBytes(page.canvas));
        if (signal?.aborted) throw new DocumentCancelledError();

        pageBytes = await canvasToPageImageBytes(page.canvas);
        if (signal?.aborted) throw new DocumentCancelledError();
        if (pageBytes) await putDocBytes(pageImageKey, pageBytes);
        if (signal?.aborted) throw new DocumentCancelledError();
      }

      grouped.set(page.index, {
        index: page.index,
        widthPx: page.widthPx,
        heightPx: page.heightPx,
        previewKey,
        ...(pageBytes ? { pageImageKey } : {}),
        ...(pageLowOcr ? { lowOcrConfidence: true } : {}),
        findings: [],
      });
    }

    if (signal?.aborted) throw new DocumentCancelledError();
    if (input.enabledCategories.includes("possible_name") || input.focusedNameScan) {
      await awaitNameDictionariesReady(5000);
    }
    if (input.medicalDictionaryEnabled === true) {
      await ensureMedicalDictionaryLoaded(input.clinicMode ?? "general");
    }
    if (signal?.aborted) throw new DocumentCancelledError();
    const exceptionRules = input.exceptionRules ?? (await loadFindingExceptions());
    const exceptedOut = { count: 0 };
    const collectedValues = new Map<string, string>();
    const findings = findingsFromOcrPages(ocrResults, input.enabledCategories, input.customPatterns, {
      customNameProfiles: input.customNameProfiles,
      focusedNameScan: input.focusedNameScan,
      autoMaskSingleNames: input.autoMaskSingleNames,
      medicalDictionaryEnabled: input.medicalDictionaryEnabled,
      clinicMode: input.clinicMode,
      priorityItems: input.priorityItems,
      exceptionRules,
      documentName: input.name,
      exceptedOut,
      ...(input.ephemeral ? {} : { collectValues: collectedValues }),
    });
    if (!input.ephemeral) {
      // Latest document only: a new preview replaces retained values wholesale.
      documentFindingValues.clear();
      for (const [findingId, value] of collectedValues) {
        if (documentFindingValues.size >= 5000) break;
        documentFindingValues.set(`${input.previewKeyPrefix}\n${findingId}`, value);
      }
    }
    for (const f of findings) {
      const pageIndex = Number(f.nodeId.split(":").pop());
      const page = grouped.get(pageIndex);
      if (page) page.findings.push(f);
    }
    return { pages: [...grouped.values()], truncated, exceptedCount: exceptedOut.count };
  } catch (error) {
    if (signal?.aborted || error instanceof DocumentCancelledError) {
      await deleteDocBytesByPrefix(input.previewKeyPrefix).catch(() => undefined);
      throw error instanceof DocumentCancelledError
        ? error
        : new DocumentCancelledError(error instanceof Error ? error.message : String(error));
    }
    throw error;
  }
}

/**
 * Count a document's pages without rendering, OCR-ing or detecting anything.
 *
 * The studio uses this to ask the user which pages to scan BEFORE the slow
 * pass, which is what makes an honest choice possible: "this document has 45
 * pages, pick up to 20" beats discovering the 45 only after 21-40 were already
 * dropped. It is also a fail-fast: a corrupt or encrypted document fails here,
 * in about a second, instead of after a full render.
 */
export async function runDocumentCount(input: PipelineInput): Promise<number> {
  if (input.kind === "pdf") return countPdfPages(input.bytes);
  if (input.kind === "docx") return countDocxPages(input.bytes);
  // An image is one page by definition; decoding it here would only spend time
  // to be told something that is already true.
  return 1;
}

/**
 * Write the redacted page bitmaps and a manifest into the shared document store,
 * keyed by fileKey, so redact.html can render and print them later.
 *
 * Runs after applyBoxes + verifyCanvasRegions, so what is staged is exactly what
 * was verified. A failure here is non-fatal: the flattened output is already
 * produced, and a print view is an extra affordance, not part of the redaction
 * guarantee.
 */
async function stageRedactedPages(
  pages: LoadedPage[],
  name: string,
  redactedCount: number,
  fileKey: string,
  signal?: AbortSignal
): Promise<RedactedDocRef | null> {
  try {
    const refs: RedactedPageRef[] = [];
    for (const page of pages) {
      if (signal?.aborted) return null;
      const png = await canvasToPngBytes(page.canvas);
      if (signal?.aborted) return null;
      const key = redactedKey(fileKey, page.index);
      await putDocBytes(key, png.buffer as ArrayBuffer);
      refs.push({
        pageIndex: page.index,
        key,
        widthPx: page.canvas.width,
        heightPx: page.canvas.height,
        widthPt: page.widthPt,
        heightPt: page.heightPt,
      });
    }
    if (refs.length === 0) return null;
    const manifest: RedactedDocRef = {
      fileKey,
      key: redactedManifestKey(fileKey),
      name,
      pages: refs,
      redactedCount,
      createdAt: Date.now(),
    };
    await putDocBytes(manifest.key, new TextEncoder().encode(JSON.stringify(manifest)).buffer as ArrayBuffer);
    return manifest;
  } catch {
    // Never let the print path turn a completed redaction into a failure.
    return null;
  }
}

export async function runDocumentRedact(
  input: PipelineInput,
  boxes: { pageIndex: number; rects: Rect[] }[],
  maxPages: number,
  padding = DEFAULT_PADDING,
  options?: RedactionOptions,
  fileKey = "print",
  /**
   * 0-based index of the first page this pass covers, when the document is
   * being processed one window at a time.
   *
   * This MUST be the same window the findings came from. Redaction re-renders
   * from the original bytes and matches boxes by absolute page index, so
   * rendering a different window here paints page 21's boxes over page 1 - and
   * the pixel verification, which checks the canvases it painted, still passes,
   * because the wrong page was correctly redacted.
   */
  pageOffset = 0,
  signal?: AbortSignal
): Promise<RedactOutput> {
  if (signal?.aborted) throw new DocumentCancelledError();
  const { pages, flattenToPdf } = await loadPages(input, maxPages, pageOffset, signal);
  if (signal?.aborted) throw new DocumentCancelledError();
  const boxMap = new Map<number, Rect[]>();
  for (const b of boxes) {
    const existing = boxMap.get(b.pageIndex);
    if (existing) {
      existing.push(...b.rects);
    } else {
      boxMap.set(b.pageIndex, [...b.rects]);
    }
  }

  // Verify the page bitmaps as they are painted. For flattened output these are
  // the exact pixels that end up on each output page, so a painter that silently
  // no-ops is caught here rather than being reported to the user as a success.
  //
  // The expectation registry is built from the request, not from the scan: every
  // requested region must show up in the coverage as checked AND passed. The old
  // contract only compared counts, so a run could report success while one of
  // several requested regions was never checked at all.
  const expectedRegions = new Set<string>();
  for (const b of boxes) {
    for (const rect of b.rects) {
      expectedRegions.add(regionKey(b.pageIndex, rect));
    }
  }
  const verifiedPassedKeys = new Set<string>();
  const totals: RegionCoverage = { checked: 0, dark: 0, failures: [], regions: [] };
  for (const page of pages) {
    if (signal?.aborted) throw new DocumentCancelledError();
    const rects = boxMap.get(page.index);
    if (!rects || rects.length === 0) continue;
    applyBoxes(page.canvas, rects, padding, options);
    const coverage = verifyCanvasRegions(page.canvas, rects, padding, `page ${page.index + 1}`, options, page.index);
    totals.checked += coverage.checked;
    totals.dark += coverage.dark;
    totals.failures.push(...coverage.failures);
    for (const region of coverage.regions) {
      if (region.checked && region.passed) verifiedPassedKeys.add(region.key);
    }
  }
  for (const key of expectedRegions) {
    if (!verifiedPassedKeys.has(key)) {
      totals.failures.push(
        `Expected redaction region ${key} was not verified as covered on its page.`
      );
    }
  }
  if (signal?.aborted) throw new DocumentCancelledError();
  const redactedCount = boxes.reduce((n, b) => n + b.rects.length, 0);

  // Stage the redacted pages for the print view. These are the verified pixels,
  // not the source document, so the print view is a pure renderer and cannot
  // itself fail to redact. Written by key rather than inlined: a base64 page
  // image would exceed the runtime message limit.
  const printRef = await stageRedactedPages(pages, input.name, redactedCount, fileKey, signal);
  if (signal?.aborted) throw new DocumentCancelledError();

  if (flattenToPdf) {
    const pngs: { pngBytes: Uint8Array; widthPt: number; heightPt: number }[] = [];
    for (const p of pages) {
      if (signal?.aborted) throw new DocumentCancelledError();
      pngs.push({ pngBytes: await canvasToPngBytes(p.canvas), widthPt: p.widthPt, heightPt: p.heightPt });
    }
    if (signal?.aborted) throw new DocumentCancelledError();
    const outputBytes = await pagesToPdf(pngs);
    if (signal?.aborted) throw new DocumentCancelledError();
    const base = input.name.replace(/\.(pdf|docx)$/i, "");
    return {
      outputBytes,
      outputMimeType: "application/pdf",
      outputName: `${base}-redacted.pdf`,
      redactedCount,
      verification: pagePixelVerification(totals),
      printRef,
    };
  }

  const outputBytes = await canvasToPngBytes(pages[0].canvas);
  if (signal?.aborted) throw new DocumentCancelledError();
  const base = input.name.replace(/\.[a-z0-9]+$/i, "");
  // Image output is single-page, so the finished PNG can be re-decoded and
  // checked directly. That is the strongest claim available: these are the exact
  // bytes the browser will write to disk.
  const verification = await verifyEncodedPng(outputBytes, boxMap.get(pages[0].index) ?? [], padding, options);
  if (signal?.aborted) throw new DocumentCancelledError();
  return {
    outputBytes,
    outputMimeType: "image/png",
    outputName: `${base}-redacted.png`,
    redactedCount,
    verification,
    printRef,
  };
}
