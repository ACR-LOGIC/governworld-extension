// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { Finding, FindingCategory, Rect } from "../shared/types.js";
import type { ClinicMode } from "../shared/types.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import type { CustomNameProfile } from "../shared/nameProfiles.js";
import { detectCustomProfileEntries } from "../shared/nameProfiles.js";
import { maskContext, maskValue, type RawMatch } from "../content/detect.js";
import { detect } from "../content/detect.js";
import { detectMedicalDictionaryTerms } from "../content/detectors/medicalDictionary.js";
import { detectSpanishLabelledFields } from "./spanishLabels.js";
import { detectPriorityItems, mergePriorityMatches } from "../shared/priorityItems.js";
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
import {
  documentScopeKeyForName,
  partitionByExceptions,
  type FindingExceptionRule,
} from "../shared/findingExceptions.js";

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
  /** User Never block rules; matching findings are excepted and counted. */
  exceptionRules?: readonly FindingExceptionRule[];
  /** Document file name, for document-scoped Never block rules. */
  documentName?: string;
  /** Out-param: how many findings the rules excepted in this pass. */
  exceptedOut?: { count: number };
  /** Out-param: raw value by finding id, for the three-dot menu (memory only). */
  collectValues?: Map<string, string>;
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
    type AnnotatedMatch = RawMatch & { reviewOnly?: boolean; customIdPrefix?: boolean; priorityItemId?: string; priorityAction?: "mask" | "review"; source?: string };
    let matches: AnnotatedMatch[] = detect(page.fullText, enabledCategories, customPatterns);
    // Spanish label-bound fields (Nombre del paciente:, Fecha de
    // nacimiento:, ...): the base detectors key on English labels, so a
    // perfectly OCR'd Spanish page kept those values visible.
    for (const hit of detectSpanishLabelledFields(page.fullText, enabledCategories)) {
      if (matches.some((m) => hit.start < m.end && hit.end > m.start)) continue;
      matches.push(hit);
    }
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
      // Priority hits merge by union, never by overlap-rejection: a base
      // detector matching only part of a labelled account value must not
      // cause the full priority span to be discarded (partial redaction).
      matches = mergePriorityMatches(
        page.fullText,
        matches,
        detectPriorityItems(page.fullText, options.priorityItems)
      ) as AnnotatedMatch[];
      occupied.length = 0;
      occupied.push(...matches.map((m) => ({ start: m.start, end: m.end })));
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
        // Documents are name-dense and user-supplied: a dictionary first
        // name + unknown Title-Case surname surfaces as Tier-2 review
        // instead of being missed (B1). Review-only, never auto-masked.
        unknownSurnameReview: true,
      });
      for (const h of bareHits) {
        if (overlapsOccupied(h.start, h.end)) continue;
        matches.push(h);
        occupied.push({ start: h.start, end: h.end });
      }
      // Text-layout tables (label column / single-column name list) run in
      // the normal document pass, not only behind Scan for Names: a labelled
      // full name in a document table must be caught on first pass (V3). A
      // multi-token table value replaces a contained single-name match
      // ("Carlos" alone) instead of being rejected for overlapping it —
      // that overlap rejection is what left surnames visible.
      const textTableHits = detectTextTableNames(page.fullText, []);
      for (const tbl of textTableHits) {
        const overlapping = matches.filter((mm) => tbl.start < mm.end && tbl.end > mm.start);
        const containedSinglesOnly =
          overlapping.length > 0 &&
          overlapping.every(
            (mm) =>
              mm.category === "possible_name" &&
              mm.start >= tbl.start &&
              mm.end <= tbl.end &&
              // Contained single name, or the exact same span found at a
              // lower tier (unknown-surname review): label context wins.
              (!/\s/.test(mm.value.trim()) || (mm.start === tbl.start && mm.end === tbl.end))
          );
        if (overlapping.length > 0 && !containedSinglesOnly) continue;
        if (containedSinglesOnly) {
          matches = matches.filter((mm) => !overlapping.includes(mm));
        }
        matches.push(tbl);
      }
      // Rebuild occupancy after any contained-single replacement.
      occupied.length = 0;
      occupied.push(...matches.map((mm) => ({ start: mm.start, end: mm.end })));
      matches = enrichAndBoostNames(matches);
    }

    if (focusedNameScan) {
      const pass = runFocusedNameScanPass(page.fullText, occupied, {
        activeProfiles,
        unknownSurnameReview: true,
      });
      for (const cand of pass.newCandidates) {
        if (overlapsOccupied(cand.start, cand.end)) continue;
        matches.push({ ...cand, reviewOnly: true, customIdPrefix: true });
        occupied.push({ start: cand.start, end: cand.end });
      }
      const textTableHits = detectTextTableNames(page.fullText, []);
      for (const tbl of textTableHits) {
        const overlapping = matches.filter((mm) => tbl.start < mm.end && tbl.end > mm.start);
        const containedSinglesOnly =
          overlapping.length > 0 &&
          overlapping.every(
            (mm) =>
              mm.category === "possible_name" &&
              mm.start >= tbl.start &&
              mm.end <= tbl.end &&
              // Contained single name, or the exact same span found at a
              // lower tier (unknown-surname review): label context wins.
              (!/\s/.test(mm.value.trim()) || (mm.start === tbl.start && mm.end === tbl.end))
          );
        if (overlapping.length > 0 && !containedSinglesOnly) continue;
        if (containedSinglesOnly) {
          matches = matches.filter((mm) => !overlapping.includes(mm));
          occupied.length = 0;
          occupied.push(...matches.map((mm) => ({ start: mm.start, end: mm.end })));
        }
        matches.push({ ...tbl, reviewOnly: true, customIdPrefix: true });
        occupied.push({ start: tbl.start, end: tbl.end });
      }
    }

    // Never block rules: explicit user exceptions, counted for disclosure.
    if (options?.exceptionRules && options.exceptionRules.length > 0) {
      const partition = partitionByExceptions(
        matches,
        options.exceptionRules,
        documentScopeKeyForName(options.documentName)
      );
      matches = partition.kept;
      if (options.exceptedOut) options.exceptedOut.count += partition.excepted.length;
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
      // autoMaskSingleNames is the user's explicit opt-in to auto-mask
      // single names, so it must override the review-only flag that Tier-2/
      // Tier-3/table single names carry — previously reviewOnly was checked
      // first and the setting was dead in the document path (B1). It never
      // overrides an explicit per-entry "review" action (custom profile /
      // priority item) and never auto-masks a full-name review candidate
      // (structured first+last, e.g. unknown-surname Tier 2).
      const isSingleName =
        match.category === "possible_name" && !isNameStructured(parsedName);
      const explicitReviewAction =
        match.priorityItemId !== undefined ||
        match.entityType === "custom_profile_name" ||
        match.entityType === "custom_watchlist" ||
        match.entityType === "priority_item" ||
        match.source === "custom-profile";
      const autoMaskApplies =
        options?.autoMaskSingleNames === true && isSingleName && !explicitReviewAction;
      const defaultSelected =
        match.reviewOnly === true && !autoMaskApplies
          ? false
          : match.category !== "possible_name" ||
            autoMaskApplies ||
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
      const findingId = match.customIdPrefix
        ? `doc:${page.pageIndex}:name_${i}`
        : `doc:${page.pageIndex}:${i}`;
      options?.collectValues?.set(findingId, value);
      findings.push({
        id: findingId,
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
        // An unselected document finding stays readable in the export, so it
        // carries the reason the popup labels it with — never silent.
        ...(!defaultSelected && match.reviewOnly === true && !autoMaskApplies
          ? { leftVisibleReason: "review-only" as const }
          : !defaultSelected &&
              match.category === "possible_name" &&
              options?.autoMaskSingleNames !== true &&
              !isNameStructured(parsedName)
            ? { leftVisibleReason: "single-name-review" as const }
            : {}),
        ...(match.priorityItemId ? { policyAction: match.priorityAction === "mask" ? "redact" : "review" } : {}),
      });
    }
  }
  return findings;
}
