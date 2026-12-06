// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
//
// The OCR languages whose traineddata is actually bundled in the package.
//
// This lives apart from src/document-pipeline/ocr.ts on purpose: that module
// imports tesseract.js, and the popup needs this list to build its language
// <select>. Importing it from there would pull the whole OCR engine into
// popup.js. Keeping the data here means the popup, the engine, and the build can
// all read it without dragging in tesseract.

export interface BundledOcrLanguage {
  /** ISO 639-3 code, as tesseract.js expects. */
  code: string;
  label: string;
  /** File name in vendor/tessdata/. */
  file: string;
  /** Approximate compressed size in MB (standard tessdata 4.0.0). */
  sizeMB: number;
}

export interface OcrLanguageOption {
  /** Single ISO 639-3 code (e.g. "eng", "spa") or combined pass (e.g. "eng+spa"). */
  code: string;
  label: string;
  /** Component ISO 639-3 codes whose bundled traineddata files are required. */
  components: readonly string[];
}

/**
 * Single source of truth for offline OCR languages.
 *
 * The selector, `getWorker`, and the build's copy list all derive from this, and
 * tests/ocr-bundled-languages.test.ts asserts they agree. Both English (`eng`)
 * and Spanish (`spa`) standard 4.0.0 traineddata are vendored in `vendor/tessdata/`
 * and lazy-loaded on first selection (never fetched from a CDN).
 */
export const BUNDLED_OCR_LANGUAGES: readonly BundledOcrLanguage[] = [
  { code: "eng", label: "English", file: "eng.traineddata.gz", sizeMB: 10.4 },
  { code: "spa", label: "Spanish", file: "spa.traineddata.gz", sizeMB: 8.0 },
] as const;

export const BUNDLED_OCR_CODES: readonly string[] = BUNDLED_OCR_LANGUAGES.map((l) => l.code);

/**
 * Picker options derived from BUNDLED_OCR_LANGUAGES.
 * Offers single-language passes plus bilingual English + Spanish (`eng+spa`)
 * in one OCR pass backed by the two bundled traineddata files.
 */
export const OCR_LANGUAGE_OPTIONS: readonly OcrLanguageOption[] = [
  ...BUNDLED_OCR_LANGUAGES.map((lang) => ({
    code: lang.code,
    label: `${lang.label} (${lang.code})`,
    components: [lang.code] as readonly string[],
  })),
  ...(BUNDLED_OCR_CODES.includes("eng") && BUNDLED_OCR_CODES.includes("spa")
    ? [
        {
          code: "eng+spa",
          label: "English + Spanish (eng+spa)",
          components: ["eng", "spa"] as readonly string[],
        },
      ]
    : []),
];

export function isBundledOcrLanguage(code: string): boolean {
  return BUNDLED_OCR_CODES.includes(code);
}

/**
 * Split a requested OCR language code (e.g. "eng", "spa", or "eng+spa") into
 * its component codes, returning null if empty, malformed, or containing any
 * unbundled language.
 */
export function parseOcrLanguageComponents(code: string): string[] | null {
  if (typeof code !== "string" || code.trim().length === 0) return null;
  const parts = code.split("+").map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => part.length === 0)) return null;
  const unique: string[] = [];
  for (const part of parts) {
    if (!BUNDLED_OCR_CODES.includes(part)) return null;
    if (!unique.includes(part)) unique.push(part);
  }
  return unique;
}

export function isSupportedOcrLanguageSelection(code: string): boolean {
  return parseOcrLanguageComponents(code) !== null;
}

export function traineddataFile(code: string): string | null {
  return BUNDLED_OCR_LANGUAGES.find((l) => l.code === code)?.file ?? null;
}

export function traineddataFilesForSelection(code: string): string[] | null {
  const components = parseOcrLanguageComponents(code);
  if (!components) return null;
  const files: string[] = [];
  for (const part of components) {
    const file = traineddataFile(part);
    if (!file) return null;
    files.push(file);
  }
  return files;
}
