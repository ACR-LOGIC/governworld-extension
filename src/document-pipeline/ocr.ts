// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { createWorker, type Worker } from "tesseract.js";
import { assembleOcrText } from "./offsets.js";
import { DocumentCancelledError } from "./contract.js";

/**
 * Local OCR via Tesseract. Worker/core/lang assets are resolved to bundled
 * extension URLs (chrome.runtime.getURL) so recognition never depends on the
 * network in local mode. If the bundled language data is absent, recognition
 * fails closed with a clear message instead of reaching out to a CDN.
 */

export interface OcrToken {
  text: string;
  confidence: number;
  lineIndex: number;
  bbox: { x: number; y: number; width: number; height: number };
}

export interface OcrPageResult {
  pageIndex: number;
  widthPx: number;
  heightPx: number;
  tokens: OcrToken[];
  fullText: string;
}

/**
 * OCR languages whose traineddata is actually bundled in the package.
 *
 * Re-exported from shared/ocrLanguages so the popup can build its language
 * selector from the same list without importing tesseract.js.
 */
export {
  BUNDLED_OCR_LANGUAGES,
  BUNDLED_OCR_CODES,
  OCR_LANGUAGE_OPTIONS,
  isBundledOcrLanguage,
  isSupportedOcrLanguageSelection,
  parseOcrLanguageComponents,
  traineddataFile,
  traineddataFilesForSelection,
} from "../shared/ocrLanguages.js";
import {
  BUNDLED_OCR_CODES,
  BUNDLED_OCR_LANGUAGES,
  normalizeOcrLanguageSelection,
  parseOcrLanguageComponents,
  traineddataFile,
} from "../shared/ocrLanguages.js";

export type OcrLanguage = string;

/** Languages the package can actually recognise offline. */
export const SUPPORTED_OCR_LANGUAGES: readonly string[] = BUNDLED_OCR_CODES;

let currentWorkerLang: string | null = null;
let workerPromise: Promise<Worker> | null = null;

// tesseract.js resolves `createWorker` only after worker core init + language
// load + API init. If any step rejects without posting a message (as happens
// when core wasm init fails under a restrictive CSP), the promise never
// settles. Bound it so OCR init failures DENY promptly instead of hanging to
// the job timeout, keeping the pipeline fail-closed.
const WORKER_INIT_TIMEOUT_MS = 30_000;

async function withInitTimeout(promise: Promise<Worker>): Promise<Worker> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("OCR engine failed to initialize in time; text recognition is unavailable in offline mode.")),
      WORKER_INIT_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function assetUrl(name: string): string {
  return chrome.runtime.getURL(`assets/${name}`);
}

export async function langDataPresent(lang: string): Promise<boolean> {
  // Traineddata is vendored into dist/assets/tessdata at build time. Every
  // component language (e.g. both "spa" and "eng" for "spa+eng") must be
  // present locally; if any is absent, fail closed rather than downloading
  // from a CDN or silently falling back to English.
  try {
    const components = parseOcrLanguageComponents(lang);
    if (!components) return false;
    for (const part of components) {
      const file = traineddataFile(part);
      if (!file) return false;
      const res = await fetch(assetUrl(`tessdata/${file}`));
      if (!res.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface BundledOcrSelfCheck {
  ok: boolean;
  available: string[];
  missing: string[];
}

/**
 * Self-check every bundled OCR language declared in BUNDLED_OCR_LANGUAGES.
 * Surfaces missing traineddata explicitly instead of silently falling back.
 */
export async function verifyBundledOcrAssets(): Promise<BundledOcrSelfCheck> {
  const available: string[] = [];
  const missing: string[] = [];
  for (const lang of BUNDLED_OCR_LANGUAGES) {
    const present = await langDataPresent(lang.code);
    if (present) available.push(lang.code);
    else missing.push(lang.code);
  }
  return { ok: missing.length === 0, available, missing };
}

/**
 * Worker options, assembled in one place so the contract is testable.
 *
 * tesseract.js ships defaults that point at a CDN: its default `workerPath` is
 * `https://cdn.jsdelivr.net/.../worker.min.js`, and inside the worker the
 * default `langPath` is `https://cdn.jsdelivr.net/npm/@tesseract.js-data/...`.
 * Every one of those is overridden here, so a correct build never touches the
 * network. That is an invariant worth a test rather than a comment, because
 * dropping any one of these three lines would silently reintroduce a remote
 * fetch of executable code and language data into the document pipeline - the
 * one pipeline that is supposed to have no network path at all.
 *
 * `tests/ocr-offline-assets.test.ts` asserts all three are local asset URLs and
 * that no value is an absolute URL.
 */
export function buildOcrWorkerOptions(): {
  workerPath: string;
  workerBlobURL: boolean;
  corePath: string;
  langPath: string;
  // tesseract calls the logger with a progress object, and depending on version
  // that object can carry recognised text. The signature is deliberately
  // variadic so the intent is explicit: arguments are accepted and discarded,
  // never logged.
  logger: (...args: unknown[]) => void;
} {
  return {
    workerPath: assetUrl("tesseract.worker.min.js"),
    workerBlobURL: false,
    corePath: assetUrl("tesseract-core.wasm.js"),
    langPath: assetUrl("tessdata"),
    logger: () => {}, // never log recognition output
  };
}

export async function getWorker(requestedLang = "eng"): Promise<Worker> {
  // Only bundled languages (and "+" combinations such as "spa+eng") are
  // accepted. Falling back silently to English when an unbundled language is
  // requested would produce wrong-language OCR that looks complete, so reject
  // fail-closed.
  const components = parseOcrLanguageComponents(requestedLang);
  if (!components) {
    throw new Error(
      `OCR language "${requestedLang}" is not bundled in this build. ` +
        `Available offline: ${BUNDLED_OCR_CODES.join(", ")} (or combined, e.g. spa+eng).`
    );
  }
  // Bilingual always runs Spanish-first (spa+eng), even for a legacy stored
  // "eng+spa": first language drives Tesseract's dictionary (see ocrLanguages).
  const activeLang = normalizeOcrLanguageSelection(requestedLang) ?? components.join("+");

  // Verify every required traineddata file is present in the bundle before
  // initializing Tesseract. Never fall back silently to English if Spanish (or
  // another selected language) is missing.
  for (const part of components) {
    const present = await langDataPresent(part);
    if (!present) {
      const label = BUNDLED_OCR_LANGUAGES.find((l) => l.code === part)?.label ?? part;
      throw new Error(
        `${label} (${part}) OCR language data is missing from this build — reinstall the extension. ` +
          `Recognition was not run to avoid silently falling back to another language.`
      );
    }
  }

  // Lazy-load on first selection: reuse an existing worker when the language
  // matches, or reinitialize/recreate it only when the user picks a different
  // language (e.g. switching from "eng" to "spa" or "spa+eng").
  if (workerPromise && currentWorkerLang !== activeLang) {
    try {
      const existing = await workerPromise;
      const maybeReinit = (existing as Worker & { reinitialize?: (langs: string, oem?: number) => Promise<unknown> }).reinitialize;
      if (typeof maybeReinit === "function") {
        await withInitTimeout(
          (async () => {
            await maybeReinit.call(existing, activeLang, 1);
            return existing;
          })()
        );
        currentWorkerLang = activeLang;
        return existing;
      }
    } catch {
      // Fall through to clean termination + fresh worker creation.
    }
    await resetOcr();
  }

  if (!workerPromise) {
    currentWorkerLang = activeLang;
    workerPromise = withInitTimeout(createWorker(activeLang, 1, buildOcrWorkerOptions()));
    // Reset so a failed init can be retried.
    workerPromise.catch(() => {
      workerPromise = null;
      currentWorkerLang = null;
    });
  }
  return workerPromise;
}

export async function resetOcr(): Promise<void> {
  if (workerPromise) {
    const p = workerPromise;
    workerPromise = null;
    currentWorkerLang = null;
    const w = await p.catch(() => null);
    if (w) {
      await w.terminate().catch(() => undefined);
    }
  }
}

/**
 * Upscale factor applied before recognition.
 *
 * Tesseract is tuned for ~300dpi; document pages here render at 150dpi
 * (1275px letter) and phone photos/screenshots can be far smaller, where
 * diacritics and "@" are a few pixels and get lost. Measured on a synthetic
 * Spanish intake page: at 434px wide spa+eng mangled the email and SSN
 * digits, at 620px it lost "@", and a 2x upscale read both exactly; the
 * 1240px page stayed exact at 2x, as did the English page. 3x was worse
 * than 2x, so the factor is capped at 2, pages already >=2000px wide are
 * left alone, and the scaled bitmap is capped at 16MP. Token boxes are
 * divided back by the factor, so coordinates stay in original page pixels.
 */
export function ocrUpscaleFactor(widthPx: number, heightPx: number): number {
  if (!(widthPx > 0) || !(heightPx > 0) || widthPx >= 2000) return 1;
  const pixelCap = Math.sqrt(16_000_000 / (widthPx * heightPx));
  return Math.max(1, Math.min(2, pixelCap));
}

function upscaleCanvas(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  factor: number
): HTMLCanvasElement | OffscreenCanvas {
  const width = Math.round(canvas.width * factor);
  const height = Math.round(canvas.height * factor);
  const scaled: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = scaled.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) return canvas;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, width, height);
  return scaled;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read canvas"))), "image/png");
  });
}

export async function ocrCanvas(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  pageIndex: number,
  lang = "eng",
  signal?: AbortSignal
): Promise<OcrPageResult> {
  if (signal?.aborted) throw new DocumentCancelledError();
  const onAbort = () => {
    void resetOcr();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const worker = await getWorker(lang);
    if (signal?.aborted) throw new DocumentCancelledError();
    const wanted = ocrUpscaleFactor(canvas.width, canvas.height);
    const prepared = wanted > 1 ? upscaleCanvas(canvas, wanted) : canvas;
    // If the upscale could not be drawn, prepared is the original canvas and
    // boxes must not be rescaled.
    const factor = prepared === canvas ? 1 : wanted;
    const source =
      prepared instanceof OffscreenCanvas ? await prepared.convertToBlob() : await canvasToBlob(prepared);
    if (signal?.aborted) throw new DocumentCancelledError();
    // tesseract.js 7 restructured the result tree to
    // page -> blocks -> paragraphs -> lines -> words, and `blocks` is NOT part of
    // the default output. Without this request `data.blocks` is null and
    // recognition returns zero tokens while still reporting success — the
    // document pipeline would quietly redact nothing.
    const result = await worker.recognize(source, undefined, { blocks: true, text: true });
    if (signal?.aborted) throw new DocumentCancelledError();
    const data = result.data;
    const tokens: OcrToken[] = [];
    // A flat line index across the whole page keeps the token stream comparable
    // with the pre-v7 shape, where every line of the page was in one list.
    let lineIndex = 0;
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          for (const w of line.words ?? []) {
            tokens.push({
              text: w.text,
              confidence: w.confidence,
              lineIndex,
              // Back to original page pixels (see ocrUpscaleFactor).
              bbox: {
                x: w.bbox.x0 / factor,
                y: w.bbox.y0 / factor,
                width: (w.bbox.x1 - w.bbox.x0) / factor,
                height: (w.bbox.y1 - w.bbox.y0) / factor,
              },
            });
          }
          lineIndex += 1;
        }
      }
    }
    const fullText = assembleOcrText(tokens);
    return {
      pageIndex,
      widthPx: canvas.width,
      heightPx: canvas.height,
      tokens,
      // Must be the token-derived text, not Tesseract's own `data.text`: detection
      // runs over this string and core.ts maps the resulting offsets back to page
      // rectangles with the same function. Tesseract's text uses different
      // spacing, so returning it here silently misplaces every redaction box.
      fullText,
    };
  } catch (error) {
    if (signal?.aborted) throw new DocumentCancelledError();
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function ocrPages(
  canvases: (HTMLCanvasElement | OffscreenCanvas)[],
  lang = "eng",
  signal?: AbortSignal
): Promise<OcrPageResult[]> {
  const out: OcrPageResult[] = [];
  for (let i = 0; i < canvases.length; i++) {
    // eslint-disable-next-line security/detect-object-injection
    out.push(await ocrCanvas(canvases[i], i, lang, signal));
  }
  return out;
}