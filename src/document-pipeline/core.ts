// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { Finding, FindingCategory, Rect } from "../shared/types.js";
import type { ClinicMode } from "../shared/types.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import type { CustomNameProfile } from "../shared/nameProfiles.js";
import { detectCustomProfileEntries } from "../shared/nameProfiles.js";
import { maskContext, maskValue, type RawMatch } from "../content/detect.js";
import { detect } from "../content/detect.js";
import { detectMedicalDictionaryTerms } from "../content/detectors/medicalDictionary.js";
import { detectPriorityItems } from "../shared/priorityItems.js";
import { isMedicalEntityType } from "../shared/types.js";
import type { PriorityItem } from "../shared/priorityItems.js";
import { enrichAndBoostNames, isNameStructured, parseName } from "../content/detectors/nameParser.js";
import {
  detectTieredBareNames,
  detectTextTableNames,
  runFocusedNameScanPass,
} from "../content/detectors/nameScanner.js";
import type { OcrPageResult, OcrToken } from "./ocr.js";
import { tokenSpans as computeTokenSpans, type TokenSpan } from "./offsets.js";
import { mergeOverlappingRects, sortReadingOrder } from "./spatial.js";

/**
 * Pure document-analysis logic shared by preview and redact paths. Runs inside
 * the offscreen document where DOM canvas + worker APIs exist. Everything here
 * is metadata/rect-based: raw recognized text never leaves the pipeline as a
 * value, only masked previews and rectangles are surfaced.
 */

const TOKEN_GAP_PX = 10;
const CONTEXT_WINDOW = 40;

export type { TokenSpan };

/**
 * Char offsets of each token within the page's fullText.
 *
 * Delegates to the shared implementation in offsets.ts, which is the same
 * function ocr.ts uses to build fullText. It used to be a second copy of that
 * rule here, kept in sync only by a comment; when the two drifted, redaction
 * boxes were drawn over content that was never detected.
 */
export function tokenSpans(tokens: OcrToken[]): TokenSpan<OcrToken>[] {
  return computeTokenSpans(tokens);
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  const pad = TOKEN_GAP_PX;
  return a.x < b.x + b.width + pad && b.x < a.x + a.width + pad;
}

function bboxToRect(b: OcrToken["bbox"]): Rect {
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

function unionRect(rects: Rect[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Merge matched token boxes into one or more rects, splitting on line changes
 * so a multi-line match yields separate redaction boxes. Boxes are emitted in
 * reading order (top-to-bottom, left-to-right) and overlapping boxes from
 * adjacent OCR line groups are unioned into a single block.
 */
function rectsForSpans(spans: TokenSpan<OcrToken>[]): Rect[] {
  // Reading order first so each line group emits left-to-right and lines emit
  // top-to-bottom, regardless of the order OCR returned tokens.
  const ordered = sortReadingOrder(spans);
  const groups: TokenSpan<OcrToken>[][] = [];
  for (const span of ordered) {
    const last = groups[groups.length - 1];
    if (last && span.token.lineIndex === last[0].token.lineIndex) {
      last.push(span);
    } else {
      groups.push([span]);
    }
  }
  const out: Rect[] = [];
  for (const group of groups) {
    const boxes = group.map((s) => bboxToRect(s.token.bbox));
    const merged: Rect[] = [];
    for (const box of boxes) {
      const idx = merged.findIndex((m) => rectsIntersect(m, box));
      if (idx >= 0) {
        // eslint-disable-next-line security/detect-object-injection
        const target = merged[idx];
        const combined = unionRect([target, box]);
        // eslint-disable-next-line security/detect-object-injection
        merged[idx] = combined;
      } else {
        merged.push(box);
      }
    }
    out.push(...merged);
  }
  // Prune pathological rects (e.g. zero-area) and merge anything that still
  // overlaps across line groups into one block.
  return mergeOverlappingRects(out.filter((r) => r.width > 0 && r.height > 0));
}

function maskedContext(fullText: string, start: number, end: number): string {
  const before = fullText.slice(Math.max(0, start - CONTEXT_WINDOW), start);
  const after = fullText.slice(end, Math.min(fullText.length, end + CONTEXT_WINDOW));
  return maskContext(`${before} ${after}`.trim());
}

export interface OcrNameDetectionOptions {
  customNameProfiles?: readonly CustomNameProfile[];
  focusedNameScan?: boolean;
  autoMaskSingleNames?: boolean;
  scanId?: string;
  jobId?: string;
  targetId?: string;
  detectorVersion?: string;
  resourceVersion?: string;
  medicalDictionaryEnabled?: boolean;
  clinicMode?: ClinicMode;
  priorityItems?: readonly PriorityItem[];
}

/**
 * Run local detectors over OCR text and produce reviewable findings whose rects
 * are expressed in full-resolution page pixels (OCR coordinates == canvas px).
 */
export function findingsFromOcrPages(
  pages: OcrPageResult[],
  enabledCategories: FindingCategory[],
  customPatterns?: CustomPattern[],
  options?: OcrNameDetectionOptions
): Finding[] {
  const findings: Finding[] = [];
  const activeProfiles = options?.customNameProfiles ?? [];
  const nameCategoryEnabled = enabledCategories.includes("possible_name");
  const focusedNameScan = options?.focusedNameScan === true;

  for (const page of pages) {
    const spans = tokenSpans(page.tokens);
    type AnnotatedMatch = RawMatch & { reviewOnly?: boolean; customIdPrefix?: boolean; priorityItemId?: string; priorityAction?: "mask" | "review" };
    let matches: AnnotatedMatch[] = detect(page.fullText, enabledCategories, customPatterns);
    const occupied: Array<{ start: number; end: number }> = matches.map((m) => ({ start: m.start, end: m.end }));
    const overlapsOccupied = (s: number, e: number): boolean =>
      occupied.some((o) => s < o.end && e > o.start);
    if (options?.medicalDictionaryEnabled === true) {
      const medicalHits = detectMedicalDictionaryTerms(page.fullText, options.clinicMode ?? "general");
      for (const hit of medicalHits) {
        if (overlapsOccupied(hit.start, hit.end)) continue;
        matches.push(hit);
        occupied.push({ start: hit.start, end: hit.end });
      }
    }
    if (options?.priorityItems && options.priorityItems.length > 0) {
      for (const hit of detectPriorityItems(page.fullText, options.priorityItems)) {
        if (overlapsOccupied(hit.start, hit.end)) continue;
        matches.push(hit);
        occupied.push({ start: hit.start, end: hit.end });
      }
    }
    if (activeProfiles.length > 0) {
      const profileHits = detectCustomProfileEntries(page.fullText, activeProfiles);
      for (const h of profileHits) {
        if (overlapsOccupied(h.start, h.end)) continue;
        matches.push({
          ...h,
          reviewOnly: h.entryAction === "review",
        });
        occupied.push({ start: h.start, end: h.end });
      }
    }

    if (nameCategoryEnabled) {
      const bareHits = detectTieredBareNames(page.fullText, {
        strictMode: false,
        existingSpans: occupied,
      });
      for (const h of bareHits) {
        if (overlapsOccupied(h.start, h.end)) continue;
        matches.push(h);
        occupied.push({ start: h.start, end: h.end });
      }
      matches = enrichAndBoostNames(matches);
    }

    if (focusedNameScan) {
      const pass = runFocusedNameScanPass(page.fullText, occupied, { activeProfiles });
      for (const cand of pass.newCandidates) {
        if (overlapsOccupied(cand.start, cand.end)) continue;
        matches.push({ ...cand, reviewOnly: true, customIdPrefix: true });
        occupied.push({ start: cand.start, end: cand.end });
      }
      const textTableHits = detectTextTableNames(page.fullText, occupied);
      for (const tbl of textTableHits) {
        if (overlapsOccupied(tbl.start, tbl.end)) continue;
        matches.push({ ...tbl, reviewOnly: true, customIdPrefix: true });
        occupied.push({ start: tbl.start, end: tbl.end });
      }
    }

    for (let i = 0; i < matches.length; i++) {
      // eslint-disable-next-line security/detect-object-injection
      const match = matches[i];
      const covered = spans.filter((s) => s.start < match.end && s.end > match.start);
      if (covered.length === 0) continue;
      const rects = rectsForSpans(covered);
      if (rects.length === 0) continue;
      const value = page.fullText.slice(match.start, match.end);
      const parsedName =
        match.parsedName ?? (match.category === "possible_name" ? parseName(value) : undefined);
      const defaultSelected =
        match.reviewOnly === true
          ? false
          : match.category !== "possible_name" ||
            options?.autoMaskSingleNames === true ||
            isNameStructured(parsedName);
      const detectorId =
        match.priorityItemId
          ? "priority-items"
          : isMedicalEntityType(match.entityType)
          ? "medical-terms"
          : match.category === "possible_name"
            ? "names"
            : match.category === "custom"
              ? "custom-patterns"
              : "standard";
      findings.push({
        id: match.customIdPrefix
          ? `doc:${page.pageIndex}:name_${i}`
          : `doc:${page.pageIndex}:${i}`,
        category: match.category,
        ...(match.entityType ? { entityType: match.entityType } : {}),
        confidence: match.confidence,
        source: match.category === "custom" ? "custom-pattern" : "local-rules",
        preview: maskValue(match.category, value),
        nodeId: `doc:${page.pageIndex}`,
        startOffset: match.start,
        endOffset: match.end,
        rects,
        contextPreview: maskedContext(page.fullText, match.start, match.end),
        ...(parsedName ? { parsedName } : {}),
        provenance: {
          scanId: options?.scanId,
          jobId: options?.jobId,
          targetId: options?.targetId,
          pageId: `page-${page.pageIndex}`,
          detectorId,
          detectorVersion: options?.detectorVersion ?? "1",
          resourceVersion: options?.resourceVersion,
        },
        selected: defaultSelected,
        ...(match.priorityItemId ? { policyAction: match.priorityAction === "mask" ? "redact" : "review" } : {}),
      });
    }
  }
  return findings;
}
