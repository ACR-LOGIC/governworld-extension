// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { extractVisibleText, buildScanText, mapRange, buildRedactedText, maskCombinedRange, selectionCombinedSpan } from "./extract.js";
import type { RangeLike } from "./extract.js";
import { isExcludedElement } from "./extract.js";
import { applySelectionExcludingAttrs, attributeAt, buildAttrScan, collectAttrRecords } from "./attrs.js";
import type { AttrScan } from "./attrs.js";
import { detect, detectWithCoverage, maskValue, maskContext, placeholderLabelFor, type RawMatch } from "./detect.js";
import { parseName, enrichAndBoostNames, isNameStructured } from "./detectors/nameParser.js";
import {
  awaitNameDictionariesReady,
  isNameDictionariesLoaded,
} from "./detectors/nameDictionaries.js";
import {
  detectTableLabeledNames,
  detectTieredBareNames,
  runFocusedNameScanPass,
} from "./detectors/nameScanner.js";
import { detectSpanishLabelledFields } from "../document-pipeline/spanishLabels.js";
import {
  detectCustomProfileEntries,
  evaluateProfilesForScan,
  loadCustomNameProfiles,
  type CustomNameProfile,
} from "../shared/nameProfiles.js";
import {
  ensureMedicalDictionaryLoaded,
  isMedicalDictionaryLoaded,
  detectMedicalDictionaryTerms,
} from "./detectors/medicalDictionary.js";
import { createOverlay } from "./overlay.js";
import { createManualRedaction } from "./manualRedaction.js";
import type { OverlayController, OverlayRect } from "./overlay.js";
import { coalesceMaskRects, maskUnitBounds } from "../shared/maskUnits.js";
import { initPasteGuard } from "./pasteGuard.js";
import { fieldTagMatch } from "./fieldTag.js";
import { isLoginUsernameField } from "./paste-guard/loginAndAutofill.js";
import { initFamilyGuard } from "./familyGuard.js";
import { showToast } from "./toast.js";
import { validateContentMessage } from "./messageValidation.js";
import { DEFAULT_FINDINGS_CHUNK_BYTES, chunkFindingsByByteBudget } from "../shared/messageValidationCore.js";
import { isMedicalEntityType, type Finding, type FindingCategory, type IncompleteWindowInfo, type Rect } from "../shared/types.js";
import { ALL_CATEGORIES, coverageIsReduced, normalizeSettings, SETTINGS_KEY } from "../shared/settings.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import { createScanId, mergeFindings } from "../shared/scanOrchestrator.js";
import { detectPriorityItems, mergeUserEntryMatches } from "../shared/priorityItems.js";
import {
  loadFindingExceptions,
  pageScopeKeyForUrl,
  partitionByExceptions,
  type FindingExceptionRule,
} from "../shared/findingExceptions.js";
import { buildCanonicalDocumentWindows } from "./normalization/canonical.js";
import {
  observeMutations,
  getAffectedNodeIds,
  SMALL_BATCH_NODE_THRESHOLD,
  type MutationObserverHandle,
  type MutationBatch,
} from "./normalization/mutation.js";

const SMALL_BATCH_RESCAN_DELAY_MS = 20;
const BURST_RESCAN_DELAY_MS = 500;
import { setDynamicContentMonitored, updateCoverageWithBoundaries } from "./normalization/coverage.js";
import { traverseIframes } from "./normalization/iframe.js";
import { extractTableStructures, annotateSegmentsWithTableStructure } from "./normalization/table.js";
import { runDOMInventoryPass, resolveScanCoverageStatus } from "./normalization/pageInventory.js";
import { buildMediaQueue, extractVideoCaptions } from "./mediaQueue.js";
import { extractSvgText } from "./svgExtract.js";

/**
 * Content script (isolated world). Runs only after a deliberate user action
 * triggers injection via activeTab. Owns in-page state for the current scan
 * session and communicates with the service worker through validated messages.
 * The page's own DOM is only read; masks are drawn in a shadow-root overlay.
 */

const g = globalThis as unknown as Record<string, unknown>;
if (g.__gwRedactionContentLoaded !== true) {
  g.__gwRedactionContentLoaded = true;
  const isTopFrame = (() => {
    try {
      return window.top === window;
    } catch {
      return false;
    }
  })();
  const isTinyTrackingFrame =
    !isTopFrame &&
    typeof window !== "undefined" &&
    typeof window.innerWidth === "number" &&
    typeof window.innerHeight === "number" &&
    window.innerWidth <= 1 &&
    window.innerHeight <= 1;
  if (!isTinyTrackingFrame) {
    initPasteGuard();
    initFamilyGuard();
  }

  const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000;
  let activeSessionTimeoutMs = DEFAULT_SESSION_TIMEOUT_MS;

  let sessionId: string | null = null;
  /** URL the live session describes; a different href means navigation. */
  let sessionUrl = "";
  let pageTargetId: string | null = null;
  let lastScanMode: "local" | "cloud" = "local";
  let lastSelectedProfileIds: string[] | undefined;
  let navigationRescanTimer: ReturnType<typeof setTimeout> | null = null;
  let activeCustomProfiles: CustomNameProfile[] = [];
  let lastSkippedProfiles: string[] = [];
  let lastFirstPassSpans: Array<{ start: number; end: number }> = [];
  let pageScanCount = 0;

  async function prepareNameDetectionGate(
    settings: ScanSettings,
    selectedProfileIds?: readonly string[]
  ): Promise<{ dictionaryOk: boolean; activeProfiles: CustomNameProfile[]; skippedProfiles: string[] }> {
    let dictionaryOk = true;
    if (settings.enabledCategories.includes("possible_name") && !isNameDictionariesLoaded()) {
      const gate = await awaitNameDictionariesReady(5000);
      dictionaryOk = gate.ok;
    }
    const profiles = await loadCustomNameProfiles();
    const evalRes = evaluateProfilesForScan(profiles, {
      scanNumber: Math.max(1, pageScanCount),
      url: typeof location !== "undefined" ? location.href : "",
      documentKind: "web",
      language: typeof document !== "undefined" ? document.documentElement?.lang || "en" : "en",
      selectedProfileIds,
    });
    activeCustomProfiles = evalRes.activeProfiles;
    return {
      dictionaryOk,
      activeProfiles: evalRes.activeProfiles,
      skippedProfiles: evalRes.skipped.map((s) => s.summaryText),
    };
  }
  let nodeIds = new Map<string, Node>();
  let tableCandidateFallbacks = new Map<
    string,
    { value: string; confidence: number; label: string; cell: HTMLTableCellElement }
  >();
  let segments: import("./normalization/types.js").CanonicalSegment[] = [];
  let segmentStarts: number[] = [];
  let segmentIndexById = new Map<string, number>();
  let combined = "";
  let attrScan: AttrScan | null = null;
  let findings: Finding[] = [];
  let overlay: OverlayController | null = null;
  let sessionTimer: ReturnType<typeof setTimeout> | null = null;
  let placeholdersEnabled = false;
  let currentSettings: ScanSettings | null = null;
  let currentCustomPatterns: CustomPattern[] = [];
  /** Manual selection ranges from CONTEXT_MASK_SELECTION (selection, not scan findings). */
  let manualSelectionRanges: Array<{ range: Range; rects: DOMRectList; label: string; placeholder?: string }> = [];
  /**
   * Manual live-redaction covers (custom editing). In-memory only, page
   * lifetime: never stored, never audited, never counted as findings.
   * onChange re-renders the shared overlay so manual covers and scan
   * masks coexist in one layer with one scroll/resize recalculator.
   */
  const manualRedaction = createManualRedaction(document, () => recomputeOverlay(4));
  let mutationObserver: MutationObserverHandle | null = null;
  let pendingMutationBatch: MutationBatch | null = null;
  let mutationDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  // Circuit breaker: stop scheduling rescans after N consecutive failures to
  // prevent a continuously-mutating page (e.g. live chat feed) from blocking
  // the main thread indefinitely. Resets on any successful rescan.
  let rescanConsecutiveFailures = 0;
  let rescanBreakerNotified = false;
  const RESCAN_CIRCUIT_BREAKER_THRESHOLD = 5;
  let nextRescanSegId = 0;
  let nextRescanFindingSeq = 0;
  let lastAttrChars = 0;
  let lastTruncated = false;
  let lastCoverageStatus: import("../shared/types.js").ScanCoverageStatus | undefined;
  let lastDeferredMediaCount = 0;
  let lastWindowsScanned: number | undefined;
  let lastWindowsTotal: number | undefined;
  let lastIncompleteWindows: IncompleteWindowInfo[] | undefined;
  let lastCoverageWarnings: import("../shared/types.js").CoverageWarning[] | undefined;
  /** Findings excepted by the user's Never block rules in the last scan (disclosed, never hidden). */
  let lastExceptedCount = 0;
  let activeExceptionRules: FindingExceptionRule[] = [];
  /**
   * Raw values by finding id, in memory for this scan session only, so the
   * finding's three-dot menu can add the value to a profile or hash it into
   * a Never block rule. Findings themselves carry only masked previews;
   * this map never leaves the content script except as the single value
   * the user explicitly acts on, sent to our own popup. Cleared with the
   * session.
   */
  const findingValues = new Map<string, string>();

  function clearSession() {
    sessionId = null;
    sessionUrl = "";
    pageTargetId = null;
    nodeIds.clear();
    tableCandidateFallbacks.clear();
    segments = [];
    segmentStarts = [];
    segmentIndexById.clear();
    combined = "";
    attrScan = null;
    findings = [];
    lastFirstPassSpans = [];
    lastSkippedProfiles = [];
    placeholdersEnabled = false;
    // Manual covers/selection masks are page-lifetime, not scan-session:
    // starting or timing out a scan must not silently uncover what the
    // user covered by hand. They clear on reload/navigation/close, or
    // via Remove All.
    pendingMutationBatch = null;
    rescanConsecutiveFailures = 0;
    rescanBreakerNotified = false;
    nextRescanSegId = 0;
    nextRescanFindingSeq = 0;
    lastAttrChars = 0;
    lastTruncated = false;
    lastCoverageStatus = undefined;
    lastDeferredMediaCount = 0;
    lastWindowsScanned = undefined;
    lastWindowsTotal = undefined;
    lastIncompleteWindows = undefined;
    lastCoverageWarnings = undefined;
    lastExceptedCount = 0;
    activeExceptionRules = [];
    findingValues.clear();
    if (mutationDebounceTimer !== null) {
      clearTimeout(mutationDebounceTimer);
      mutationDebounceTimer = null;
    }
    overlay?.clear();
    overlay?.destroy();
    overlay = null;
    if (manualRedaction.getCovers().length > 0 || manualSelectionRanges.length > 0) {
      recomputeOverlay(4);
    }
    if (sessionTimer) {
      clearTimeout(sessionTimer);
      sessionTimer = null;
    }
  }

  function touchSession() {
    if (sessionTimer) clearTimeout(sessionTimer);
    if (activeSessionTimeoutMs <= 0) return;
    sessionTimer = setTimeout(() => {
      if (sessionId) clearSession();
    }, activeSessionTimeoutMs);
  }

  function contextFor(start: number, end: number): string | undefined {
    const pad = 120;
    const from = Math.max(0, start - pad);
    const to = Math.min(combined.length, end + pad);
    const slice = combined.slice(from, to);
    return maskContext(slice);
  }

  function computeFormInputTokenRect(
    el: HTMLInputElement | HTMLTextAreaElement,
    r: DOMRect,
    val: string,
    startOffset: number,
    endOffset: number
  ): Rect | null {
    try {
      if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
      const style = window.getComputedStyle(el);
      const paddingLeft = parseFloat(style.paddingLeft) || 0;
      const paddingTop = parseFloat(style.paddingTop) || 0;
      const borderLeft = parseFloat(style.borderLeftWidth) || 0;
      const borderTop = parseFloat(style.borderTopWidth) || 0;
      const fontSize = parseFloat(style.fontSize) || 14;
      const font = style.font || `${style.fontSize || "14px"} ${style.fontFamily || "sans-serif"}`;
      const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.2;

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.font = font;

      const tag = el.tagName.toLowerCase();
      if (tag === "textarea") {
        const beforeText = val.slice(0, startOffset);
        const beforeLines = beforeText.split("\n");
        const lineIdx = beforeLines.length - 1;
        // eslint-disable-next-line security/detect-object-injection
        const lineBefore = beforeLines[lineIdx];
        const tokenText = val.slice(startOffset, endOffset).split("\n")[0];

        const beforeWidth = ctx.measureText(lineBefore).width;
        const tokenWidth = ctx.measureText(tokenText).width;

        const x = r.x + borderLeft + paddingLeft + beforeWidth - el.scrollLeft;
        const y = r.y + borderTop + paddingTop + lineIdx * lineHeight - el.scrollTop;
        const width = Math.min(tokenWidth, Math.max(0, r.x + r.width - x));
        const height = Math.min(lineHeight, Math.max(0, r.y + r.height - y));
        if (width > 0 && height > 0) {
          return { x, y, width, height };
        }
      } else {
        const beforeText = val.slice(0, startOffset);
        const tokenText = val.slice(startOffset, endOffset);

        const beforeWidth = ctx.measureText(beforeText).width;
        const tokenWidth = ctx.measureText(tokenText).width;

        const x = r.x + borderLeft + paddingLeft + beforeWidth - el.scrollLeft;
        const y = r.y + borderTop + paddingTop;
        const width = Math.min(tokenWidth, Math.max(0, r.x + r.width - x));
        const height = Math.min(lineHeight, Math.max(0, r.height - borderTop * 2 - paddingTop * 2));
        if (width > 0 && height > 0) {
          return { x, y, width, height };
        }
      }
    } catch {
      // Fallback to full element rect
    }
    return null;
  }

  function findingRectsFromRanges(ranges: ReturnType<typeof mapRange>): Rect[] {
    const rects: Rect[] = [];
    for (const range of ranges) {
      const node = nodeIds.get(range.nodeId);
      if (!node || !node.isConnected) continue;
      try {
        if (node.nodeType === Node.TEXT_NODE) {
          const domRange = document.createRange();
          domRange.setStart(node, range.startOffset);
          domRange.setEnd(node, range.endOffset);
          for (const r of domRange.getClientRects()) {
            rects.push({ x: r.x, y: r.y, width: r.width, height: r.height });
          }
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as HTMLElement;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            const tag = el.tagName.toLowerCase();
            if (
              (tag === "input" || tag === "textarea") &&
              typeof (el as HTMLInputElement).value === "string"
            ) {
              const val = (el as HTMLInputElement).value;
              const tokenRect = computeFormInputTokenRect(
                el as HTMLInputElement | HTMLTextAreaElement,
                r,
                val,
                range.startOffset,
                range.endOffset
              );
              if (tokenRect) {
                rects.push(tokenRect);
                continue;
              }
            }
            rects.push({ x: r.x, y: r.y, width: r.width, height: r.height });
          }
        }
      } catch {
        // Node partially detached between scan and render; skip safely.
      }
    }
    return rects;
  }

  function findingRects(start: number, end: number): Rect[] {
    return findingRectsFromRanges(mapRange(segments, segmentStarts, combined.length, start, end));
  }

  /**
   * Locate a table-cell value in the combined scan text, whitespace-
   * flexibly: a roster name split across inline elements
   * (`<span>Maria</span> <span>Garcia</span>`) is "Maria Garcia" in the
   * cell but "Maria / Garcia" across canonical segments, so an exact
   * indexOf missed it and the header-table name went unmasked. Words
   * must match in order with only whitespace between them, inside this
   * cell's own segment span — "Maria X Garcia" or a match reaching into
   * a neighbouring cell never counts.
   */
  function findCellValueSpan(
    cell: HTMLTableCellElement,
    value: string
  ): { start: number; end: number } | null {
    let spanStart = Infinity;
    let spanEnd = -Infinity;
    for (let i = 0; i < segments.length; i++) {
      // eslint-disable-next-line security/detect-object-injection
      const node = nodeIds.get(segments[i].nodeId);
      if (!node || !cell.contains(node)) continue;
      // eslint-disable-next-line security/detect-object-injection
      spanStart = Math.min(spanStart, segmentStarts[i]);
      // eslint-disable-next-line security/detect-object-injection
      spanEnd = Math.max(spanEnd, segmentStarts[i] + segments[i].text.length);
    }
    if (!Number.isFinite(spanStart) || spanEnd <= spanStart) return null;
    const words = value.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    const pattern = words
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    // eslint-disable-next-line security/detect-non-literal-regexp
    const re = new RegExp(`(?<![\\p{L}\\p{M}\\d])${pattern}(?![\\p{L}\\p{M}\\d])`, "iu");
    const m = re.exec(combined.slice(spanStart, spanEnd));
    if (!m) return null;
    return { start: spanStart + m.index, end: spanStart + m.index + m[0].length };
  }

  /**
   * Layer bare names, custom profiles/watchlists, Priority Items and medical
   * terms over the base detector matches for one text slice (page window,
   * same-origin frame text, or a mutation-rescan delta), in slice-local
   * coordinates. Mask/finding parity: user-entry hits merge by union span
   * instead of stacking a second finding/mask over a span already covered,
   * so one occurrence yields exactly one reviewable finding and deselecting
   * it removes the mask over that occurrence. Previously Priority Items
   * pushed unmerged (a priority name that was also a detected name painted
   * two stacked masks and counted twice; deselecting either left the other
   * mask in place) and profile hits were only checked against base matches,
   * duplicating bare-name findings the same way.
   */
  async function layerNameAndUserMatches(
    text: string,
    baseMatches: RawMatch[],
    settings: ScanSettings,
    activeProfiles: CustomNameProfile[]
  ): Promise<RawMatch[]> {
    let matches: RawMatch[] = [...baseMatches];
    // Spanish label-bound fields on pages too ("Nombre del paciente:",
    // "Fecha de nacimiento:", …), reusing the document-pipeline detector:
    // the base detectors key on English labels, so a Spanish page kept
    // those values visible. Labelled spans land before bare-name
    // detection so the full labelled value wins over a shorter bare span.
    for (const hit of detectSpanishLabelledFields(
      text,
      settings.enabledCategories as FindingCategory[]
    )) {
      if (matches.some((m) => hit.start < m.end && hit.end > m.start)) continue;
      matches.push(hit);
    }
    if (settings.enabledCategories.includes("possible_name")) {
      // Tier 1 & Tier 2 bare-name detection (dictionary awaited at the gate).
      const bareMatches = detectTieredBareNames(text, {
        strictMode: false,
        // Unknown-side names (invented/rare first or surname) surface as
        // review-only candidates on pages too, not just documents.
        unknownSurnameReview: true,
        existingSpans: matches,
      });
      matches.push(...bareMatches);
      matches = enrichAndBoostNames(matches);
    }
    if (activeProfiles.length > 0) {
      const profileHits = detectCustomProfileEntries(text, activeProfiles).map((m) => ({
        ...m,
        action: m.entryAction,
        reviewOnly: m.entryAction === "review",
      }));
      matches = mergeUserEntryMatches(text, matches, profileHits);
    }
    if (settings.priorityItemsEnabled === true && settings.priorityItems && settings.priorityItems.length > 0) {
      const priorityHits = detectPriorityItems(text, settings.priorityItems).map((m) => ({
        ...m,
        action: m.priorityAction,
        reviewOnly: m.priorityAction === "review",
      }));
      matches = mergeUserEntryMatches(text, matches, priorityHits);
    }
    if (settings.medicalDictionaryEnabled === true) {
      const mode = settings.clinicMode ?? "general";
      await ensureMedicalDictionaryLoaded(mode);
      const medMatches = detectMedicalDictionaryTerms(text, mode)
        // Merge, don't duplicate: a span already found (e.g. a labelled
        // diagnosis) must not reappear as a second medical finding (B8).
        .filter((m) => !matches.some((b) => m.start < b.end && m.end > b.start));
      matches.push(...medMatches);
    }
    return matches;
  }

  /** Findings travel via chunkFindingsByByteBudget so all findings survive Chrome IPC. */

  function buildFindings(
    rawMatches: ReturnType<typeof detect>,
    enabledCategories: string[],
    customPatterns: CustomPattern[] = []
  ): Finding[] {
    return rawMatches.map((match, i) => {
      findingValues.set(`${match.category}_${match.start}_${match.end}_${i}`, match.value);
      const mapped = mapRange(segments, segmentStarts, combined.length, match.start, match.end);
      const rects = findingRectsFromRanges(mapped);
      const isCustom = match.category === "custom" || customPatterns.some((cp) => cp.category === match.category && cp.pattern);
        const parsedName =
          match.parsedName ??
          (match.category === "possible_name" ? parseName(match.value) : undefined);
        const detectorId =
          isMedicalEntityType(match.entityType)
            ? "medical-terms"
            : match.category === "possible_name"
              ? "names"
              : isCustom
                ? "custom-patterns"
                : "standard";
        return {
          id: `${match.category}_${match.start}_${match.end}_${i}`,
          category: match.category,
          entityType: match.entityType,
          confidence: match.confidence,
          source: isCustom ? "custom-pattern" : "local-rules",
          preview: maskValue(match.category, match.value),
          nodeId: mapped[0]?.nodeId ?? "",
          startOffset: match.start,
          endOffset: match.end,
          rects,
          contextPreview: contextFor(match.start, match.end),
          ...(match.category === "possible_name" ? { parsedName } : {}),
          selected: (() => {
            // autoMaskSingleNames is the user's explicit opt-in to auto-mask
            // single names: it overrides the review-only flag Tier-2/table
            // single names carry (previously checked first, so the setting
            // was dead for those), but never an explicit per-entry "review"
            // action and never a full-name review candidate.
            const isSingleName =
              match.category === "possible_name" && !isNameStructured(parsedName);
            const explicitReviewAction =
              match.entityType === "custom_profile_name" ||
              match.entityType === "custom_watchlist" ||
              match.entityType === "priority_item";
            const autoMaskApplies =
              currentSettings?.autoMaskSingleNames === true &&
              isSingleName &&
              !explicitReviewAction;
            if (match.reviewOnly === true && !autoMaskApplies) return false;
            return (
              match.category !== "possible_name" ||
              autoMaskApplies ||
              currentSettings?.autoMaskSingleNames === true ||
              isNameStructured(parsedName)
            );
          })(),
          // A3: an unselected finding stays readable on the page, so it must
          // carry the reason the popup labels it with — never silent. A
          // single name auto-masked by the user's setting is selected, so it
          // carries no left-visible reason.
          ...(match.reviewOnly === true &&
          !(
            currentSettings?.autoMaskSingleNames === true &&
            match.category === "possible_name" &&
            !isNameStructured(parsedName) &&
            match.entityType !== "custom_profile_name" &&
            match.entityType !== "custom_watchlist" &&
            match.entityType !== "priority_item"
          )
            ? { leftVisibleReason: "review-only" as const }
            : match.category === "possible_name" &&
                currentSettings?.autoMaskSingleNames !== true &&
                !isNameStructured(parsedName)
              ? { leftVisibleReason: "single-name-review" as const }
              : {}),
          provenance: {
            scanId: sessionId ?? undefined,
            detectorId,
            detectorVersion: "1",
            targetId: pageTargetId ?? undefined,
          },
        } satisfies Finding;
    });
  }

  /**
   * One overlay item per selected finding (Item 3 parity): same-line
   * segment rects coalesce to their union box, a wrapped occurrence
   * keeps one sub-rect per line inside the single grouped unit, so the
   * black boxes on the page count the same as protected findings and
   * deselecting a finding removes exactly its unit — no orphan rects.
   */
  function maskUnitItem(
    rects: Rect[],
    padding: number,
    label: string,
    placeholder: string | undefined,
    findingId?: string
  ): OverlayRect | null {
    const padded = rects.map((r) => ({
      x: r.x - padding,
      y: r.y - padding,
      width: r.width + padding * 2,
      height: r.height + padding * 2,
    }));
    const coalesced = coalesceMaskRects(padded);
    const bounds = maskUnitBounds(coalesced);
    if (!bounds) return null;
    return {
      kind: "mask",
      label,
      ...(placeholder ? { placeholder } : {}),
      ...(findingId ? { findingId } : {}),
      ...bounds,
      ...(coalesced.length > 1 ? { subRects: coalesced } : {}),
    };
  }

  function getOverlayItems(
    padding: number,
    // Scan completion only: buildFindings computed every finding's rects in
    // this same synchronous pass and nothing layout-affecting ran between
    // there and the overlay paint, so recomputing fresh Range rects here
    // would repeat the single most expensive geometry step of a large-page
    // scan (measured: ~10.7s of a ~24s 10,000-node scan in happy-dom, where
    // each Range.getClientRects() walks the document; the duplicate pass
    // was the other ~10.7s). Scroll/resize/selection recalculations keep
    // the default fresh-rect behaviour.
    reuseCurrentRects = false
  ): OverlayRect[] {
    const items: OverlayRect[] = [];
    for (const finding of findings) {
      if (!finding.selected) continue;
      if (finding.source !== "attr" && finding.nodeId && finding.nodeId !== "svg" && !finding.nodeId.startsWith("media")) {
        const mappedNode = nodeIds.get(finding.nodeId);
        if (!mappedNode || !mappedNode.isConnected) {
          finding.rects = [];
          continue;
        }
        if (reuseCurrentRects) {
          // Rects already computed by buildFindings in this pass; keep them.
        } else if (finding.startOffset >= 0 && finding.endOffset > finding.startOffset) {
          const fresh = findingRects(finding.startOffset, finding.endOffset);
          finding.rects = fresh;
        } else if (mappedNode.nodeType === Node.ELEMENT_NODE) {
          const r = (mappedNode as HTMLElement).getBoundingClientRect();
          finding.rects = r.width > 0 && r.height > 0 ? [{ x: r.x, y: r.y, width: r.width, height: r.height }] : [];
        }
      }
      const unit = maskUnitItem(
        finding.rects,
        padding,
        `${finding.entityType ?? finding.category}: ${finding.preview}`,
        placeholdersEnabled ? placeholderLabelFor(finding.category) : undefined,
        finding.id
      );
      if (unit) items.push(unit);
    }
    // Manual covers: labelled as manual, appended after scan masks, and
    // deliberately absent from findings/counts/truth states.
    for (const rect of manualRedaction.getOverlayRects()) {
      items.push(rect);
    }
    for (const msr of manualSelectionRanges) {
      let fresh: DOMRectList;
      try {
        fresh = msr.range.getClientRects();
      } catch {
        continue;
      }
      const unit = maskUnitItem(
        Array.from(fresh).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
        padding,
        msr.label,
        msr.placeholder
      );
      if (unit) items.push(unit);
    }
    return items;
  }

  function recomputeOverlay(padding: number, reuseCurrentRects = false) {
    if (overlay && overlay.isConnected && !overlay.isConnected()) {
      overlay.destroy();
      overlay = null;
    }
    if (!overlay) {
      overlay = createOverlay(document, () => getOverlayItems(padding));
    } else {
      overlay.setRecalculator?.(() => getOverlayItems(padding));
    }
    const items = getOverlayItems(padding, reuseCurrentRects);
    overlay.render(items);

    // Deterministic render-state reconciliation: if active findings fall inside
    // the viewport yet no mask elements were painted, schedule a corrective repaint.
    if (items.length > 0 && overlay.getRenderedCount && overlay.getRenderedCount() === 0) {
      const vw = Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1024);
      const vh = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 768);
      const hasVisibleItem = items.some(
        (r) => r.width > 0 && r.height > 0 && r.x + r.width >= 0 && r.y + r.height >= 0 && r.x <= vw && r.y <= vh
      );
      if (hasVisibleItem) {
        queueMicrotask(() => {
          if (!sessionId || !overlay) return;
          const refreshed = getOverlayItems(padding);
          overlay.render(refreshed);
        });
      }
    }
  }

  async function handleScan(
    mode: "local" | "cloud",
    requestId: string,
    settings: ScanSettings,
    selectedProfileIds?: readonly string[]
  ): Promise<void> {
    lastScanMode = mode;
    lastSelectedProfileIds = selectedProfileIds ? [...selectedProfileIds] : undefined;
    const runSessionId = sessionId;
    if (mode === "cloud") {
      respond(
        {
          type: "CONTENT_ERROR",
          requestId,
          sessionId: sessionId as string,
          code: "CLOUD_NOT_ALLOWED",
          userMessage: "Cloud scanning is disabled. Switch to local mode in settings.",
        },
        requestId
      );
      return;
    }
    const sessionTimeoutMs = settings.sessionTimeoutMs;
    activeSessionTimeoutMs = sessionTimeoutMs;
    currentSettings = settings;
    sessionUrl = typeof location !== "undefined" ? location.href : "";
    findingValues.clear();
    lastExceptedCount = 0;
    activeExceptionRules = await loadFindingExceptions();

    // ── Layer 0: Single DOM Inventory Pass (Item 16) ──────────────────────
    let passResult: import("./normalization/pageInventory.js").DOMInventoryPassResult | null = null;
    let inventory: import("./normalization/pageInventory.js").PageInventory | null = null;
    try {
      passResult = runDOMInventoryPass(document);
      inventory = passResult.inventory;
    } catch {
      passResult = null;
      inventory = null;
    }

    // ── Layer 1: DOM canonical text (windowed full-page scan, P6 / D4) ────
    const canonical = buildCanonicalDocumentWindows({
      root: document,
      sourceKind: "web-dom",
      maxVisibleChars: settings.maxVisibleChars,
      maxNodeChars: settings.maxNodeChars,
      windowChars: settings.windowChars,
      windowOverlapChars: settings.windowOverlapChars,
      maxTotalWindows: settings.maxTotalWindows,
      nodeIds,
    });

    const tables = extractTableStructures(document, passResult?.tables);
    if (tables.length > 0) {
      canonical.segments = annotateSegmentsWithTableStructure(canonical.segments, nodeIds);
      canonical.metadata.tableCount = tables.length;
    }

    const frameGlobalStart = canonical.combined.length > 0 ? canonical.combined.length + 1 : 0;
    const frameTextParts: string[] = [];

    // Frame text is appended after the top document's, so the scan string
    // contains every frame. Each frame contributes an independently offset
    // segment list; the shift is applied here, once, against the combined
    // string that is actually built below.
    const allFrames = passResult ? [...passResult.frames.sameOrigin, ...passResult.frames.crossOrigin] : undefined;
    const iframeResult = traverseIframes(document, {
      maxVisibleChars: settings.maxVisibleChars,
      maxNodeChars: settings.maxNodeChars,
      nodeIds,
      preCollectedFrames: allFrames,
    });
    for (const frameDoc of iframeResult.frameDocuments) {
      const shift = canonical.combined.length > 0 ? canonical.combined.length + 1 : 0;
      canonical.segments.push(
        ...frameDoc.segments.map((seg) => ({
          ...seg,
          combinedStartOffset: seg.combinedStartOffset + shift,
          combinedEndOffset: seg.combinedEndOffset + shift,
        }))
      );
      canonical.combined += (canonical.combined.length > 0 ? "\n" : "") + frameDoc.combined;
      canonical.segmentStarts.push(...frameDoc.segmentStarts.map((s) => s + shift));
      if (frameDoc.combined.length > 0) frameTextParts.push(frameDoc.combined);
    }
    canonical.boundaries.push(...iframeResult.boundaries);

    // Coverage is derived from what the traversal actually read, through the
    // same function buildCanonicalDocument used. A frame we could not open is
    // not "complete", and saying so is what stops a cross-origin frame full of
    // PII from being reported as clean.
    canonical.coverage = updateCoverageWithBoundaries(
      canonical.coverage,
      canonical.boundaries,
      {
        // framesSeen is authoritative: it counts frames the inventory may have
        // missed, and it includes cross-origin ones that can never be read.
        present: iframeResult.framesSeen,
        // Fully-loaded reads only: a hanging frame's partial text is in
        // frameDocuments, but counting it as read would resurrect the
        // "All frames scanned" lie over a frame that never finished.
        read: iframeResult.framesFullyRead,
      },
      // The inventory walk hitting its node cap means frames/media/shadow
      // roots past the cap were never catalogued: coverage is incomplete
      // even when the text extraction itself was not truncated.
      canonical.truncated || inventory?.domScanTruncated === true
    );

    canonical.coverage = setDynamicContentMonitored(canonical.coverage);

    segments = canonical.segments;
    combined = canonical.combined;
    segmentStarts = canonical.segmentStarts;
    segmentIndexById.clear();
    // eslint-disable-next-line security/detect-object-injection
    for (let i = 0; i < segments.length; i++) segmentIndexById.set(segments[i].nodeId, i);

    placeholdersEnabled = settings.maskPlaceholders;

    let customPatterns: CustomPattern[] = [];
    try {
      const stored = await chrome.storage.local.get(["customPatterns"]);
      if (Array.isArray(stored.customPatterns)) {
        customPatterns = [...stored.customPatterns];
      }
    } catch {
      // Local storage read failed, fall back to empty
    }
    currentCustomPatterns = customPatterns;

    // eslint-disable-next-line security/detect-object-injection
    const threshold = (cat: FindingCategory) => settings.confidenceThresholds?.[cat] ?? 0;
    let customPatternsPartiallyScanned = false;
    let rawMatches: RawMatch[] = [];

    const totalWindows = canonical.windowsTotal;
    const charsTotal = combined.length;
    const incompleteWindows: IncompleteWindowInfo[] = [...canonical.incompleteWindows];
    let windowsScanned = 0;
    let charsScanned = 0;

    if (totalWindows > 1) {
      respond(
        {
          type: "SCAN_PROGRESS",
          requestId,
          sessionId: sessionId as string,
          windowsCompleted: 0,
          windowsTotal: totalWindows,
          charsScanned: 0,
          charsTotal,
          findingsSoFar: 0,
        },
        requestId
      );
    }

    pageScanCount += 1;
    const nameGate = await prepareNameDetectionGate(settings, selectedProfileIds);
    lastSkippedProfiles = nameGate.skippedProfiles;

    for (let wIdx = 0; wIdx < canonical.windowSlices.length; wIdx++) {
      // eslint-disable-next-line security/detect-object-injection
      const slice = canonical.windowSlices[wIdx];
      try {
        const winDetected = detectWithCoverage(slice.combined, settings.enabledCategories, customPatterns);
        if (winDetected.partiallyScanned) customPatternsPartiallyScanned = true;
        const winMatches = await layerNameAndUserMatches(
          slice.combined,
          winDetected.matches,
          settings,
          nameGate.activeProfiles
        );
        rawMatches.push(
          ...winMatches.map((m) => ({
            ...m,
            start: slice.globalStartOffset + m.start,
            end: slice.globalStartOffset + m.end,
          }))
        );
        windowsScanned += 1;
      } catch (err) {
        incompleteWindows.push({
          windowIndex: slice.windowIndex,
          reason: err instanceof Error && err.message ? err.message.slice(0, 120) : "Window scan failed",
        });
      }
      charsScanned += slice.charCount;
      if (totalWindows > 1) {
        respond(
          {
            type: "SCAN_PROGRESS",
            requestId,
            sessionId: sessionId as string,
            windowsCompleted: wIdx + 1,
            windowsTotal: totalWindows,
            charsScanned: Math.min(charsScanned, charsTotal),
            charsTotal,
            findingsSoFar: rawMatches.filter((m) => m.confidence >= threshold(m.category)).length,
          },
          requestId
        );
        if (wIdx < canonical.windowSlices.length - 1) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }

    if (settings.enabledCategories.includes("possible_name")) {
      // Structural DOM table-cell label pass (Item 2): catches single names in the
      // next cell in the same row OR the cell directly below a header/label cell.
      const tableHits = detectTableLabeledNames(document);
      for (const hit of tableHits) {
        const cellSpan = findCellValueSpan(hit.cell, hit.value);
        if (cellSpan) {
          const absStart = cellSpan.start;
          const absEnd = cellSpan.end;
          const overlapping = rawMatches.filter((m) => absStart < m.end && absEnd > m.start);
          // A labelled multi-token table value ("Carlos Torres") replaces a
          // contained single-name match ("Carlos") instead of being rejected
          // for overlapping it — that rejection left the surname visible (V3).
          const containedSinglesOnly =
            overlapping.length > 0 &&
            overlapping.every(
              (m) =>
                m.category === "possible_name" &&
                m.start >= absStart &&
                m.end <= absEnd &&
                !/\s/.test(m.value.trim())
            );
          const alreadyCovered = overlapping.length > 0 && !containedSinglesOnly;
          if (containedSinglesOnly) {
            rawMatches = rawMatches.filter((m) => !overlapping.includes(m));
          }
          if (!alreadyCovered) {
            rawMatches.push({
              category: "possible_name",
              confidence: hit.confidence,
              value: combined.slice(absStart, absEnd),
              start: absStart,
              end: absEnd,
              entityType: "patient_name",
              reviewOnly: hit.reviewOnly,
            });
          }
        }
      }
    }

    if (frameTextParts.length > 0) {
      const frameCombined = frameTextParts.join("\n");
      const frameDetected = detectWithCoverage(frameCombined, settings.enabledCategories, customPatterns);
      if (frameDetected.partiallyScanned) customPatternsPartiallyScanned = true;
      // Same layers as the top document: a bare/priority/profile name inside
      // a same-origin frame gets exactly one finding and one mask here (the
      // child frame is not rescanned, so nothing duplicates it), instead of
      // being missed because only the base detectors ran on frame text.
      const frameMatches = await layerNameAndUserMatches(
        frameCombined,
        frameDetected.matches,
        settings,
        nameGate.activeProfiles
      );
      rawMatches.push(
        ...frameMatches.map((m) => ({
          ...m,
          start: frameGlobalStart + m.start,
          end: frameGlobalStart + m.end,
        }))
      );
    }

    const effectiveTruncated =
      canonical.truncated ||
      canonical.hardLimitReached ||
      customPatternsPartiallyScanned ||
      incompleteWindows.length > 0;

    const thresholdMatches = rawMatches.filter(
      (m) => m.confidence >= threshold(m.category)
    );
    // Never block rules: explicit user exceptions, applied deterministically
    // and counted for disclosure. Administrator-enforced categories are
    // protected from user exceptions.
    const exceptionPartition = partitionByExceptions(
      thresholdMatches,
      activeExceptionRules,
      pageScopeKeyForUrl(typeof location !== "undefined" ? location.href : ""),
      new Set(settings.protectedCategories ?? [])
    );
    const filteredMatches = exceptionPartition.kept;
    lastExceptedCount += exceptionPartition.excepted.length;
    lastFirstPassSpans = filteredMatches.map((m) => ({ start: m.start, end: m.end }));
    findings = buildFindings(filteredMatches, settings.enabledCategories, customPatterns);

    // ── Layer 2 (SVG branch): Inline SVG text → run through detect ────────
    try {
      const svgSegments = extractSvgText(document, passResult?.media.svgs);
      if (svgSegments.length > 0) {
        const svgText = svgSegments.map((s) => s.text).join("\n");
        const svgDetected = detectWithCoverage(svgText, settings.enabledCategories, customPatterns);
        if (svgDetected.partiallyScanned) customPatternsPartiallyScanned = true;
        const svgPartition = partitionByExceptions(
          svgDetected.matches.filter((m) => m.confidence >= threshold(m.category)),
          activeExceptionRules,
          pageScopeKeyForUrl(typeof location !== "undefined" ? location.href : ""),
          new Set(settings.protectedCategories ?? [])
        );
        const svgMatches = svgPartition.kept;
        lastExceptedCount += svgPartition.excepted.length;
        const svgOffset = combined.length + 1; // beyond the DOM scan text
        svgMatches.forEach((match, i) => {
          const value = svgText.slice(match.start, match.end);
          let accumulated = 0;
          const matchedRects: Rect[] = [];
          for (const s of svgSegments) {
            const segLen = s.text.length;
            if (match.start < accumulated + segLen && match.end > accumulated) {
              if (s.boundingRect.width > 0 && s.boundingRect.height > 0) {
                matchedRects.push({ ...s.boundingRect });
              }
            }
            accumulated += segLen + 1;
          }
          findingValues.set(`svg_${match.category}_${match.start}_${match.end}_${i}`, value);
          findings.push({
            id: `svg_${match.category}_${match.start}_${match.end}_${i}`,
            category: match.category,
            entityType: match.entityType,
            confidence: match.confidence,
            source: "local-rules",
            preview: maskValue(match.category, value),
            nodeId: "svg",
            startOffset: svgOffset + match.start,
            endOffset: svgOffset + match.end,
            rects: matchedRects,
            contextPreview: maskContext(svgText.slice(Math.max(0, match.start - 80), Math.min(svgText.length, match.end + 80))),
            selected: true, // SVG findings are active and render masks
          } satisfies Finding);
        });
      }
    } catch {
      // SVG extraction is best-effort — never fail the scan.
    }

    // ── Layer 4 (video captions, deterministic): run through detect ───────
    try {
      const captions = extractVideoCaptions(document, passResult?.media.videos);
      if (captions.length > 0) {
        const captionText = captions.map((c) => c.text).join("\n");
        const captionDetected = detectWithCoverage(captionText, settings.enabledCategories, customPatterns);
        if (captionDetected.partiallyScanned) customPatternsPartiallyScanned = true;
        const captionPartition = partitionByExceptions(
          captionDetected.matches.filter((m) => m.confidence >= threshold(m.category)),
          activeExceptionRules,
          pageScopeKeyForUrl(typeof location !== "undefined" ? location.href : ""),
          new Set(settings.protectedCategories ?? [])
        );
        const captionMatches = captionPartition.kept;
        lastExceptedCount += captionPartition.excepted.length;
        const captionOffset = combined.length + 2000; // well beyond DOM text
        captionMatches.forEach((match, i) => {
          const value = captionText.slice(match.start, match.end);
          findingValues.set(`caption_${match.category}_${match.start}_${match.end}_${i}`, value);
          findings.push({
            id: `caption_${match.category}_${match.start}_${match.end}_${i}`,
            category: match.category,
            entityType: match.entityType,
            confidence: match.confidence,
            source: "local-rules",
            preview: maskValue(match.category, value),
            nodeId: "video-caption",
            startOffset: captionOffset + match.start,
            endOffset: captionOffset + match.end,
            rects: [],
            contextPreview: maskContext(captionText.slice(Math.max(0, match.start - 80), Math.min(captionText.length, match.end + 80))),
            selected: false,
            leftVisibleReason: "no-page-rect" as const,
          } satisfies Finding);
        });
      }
    } catch {
      // Caption extraction is best-effort.
    }

    // Accessibility-surface pass (report-only): scan aria-label/alt/placeholder/
    // title values. Read-only; these findings are never maskable.
    let attrChars = 0;
    try {
      const collected = collectAttrRecords(document, {
        maxTotalChars: settings.maxVisibleChars,
        maxPerValue: Math.min(settings.maxNodeChars, 2048),
      });
      attrScan = buildAttrScan(collected.records);
      attrChars = attrScan.combined.length;
      const attrDetected = detectWithCoverage(attrScan.combined, settings.enabledCategories, customPatterns);
      if (attrDetected.partiallyScanned) customPatternsPartiallyScanned = true;
      const attrPartition = partitionByExceptions(
        attrDetected.matches.filter((m) => m.confidence >= threshold(m.category)),
        activeExceptionRules,
        pageScopeKeyForUrl(typeof location !== "undefined" ? location.href : ""),
        new Set(settings.protectedCategories ?? [])
      );
      const attrMatches = attrPartition.kept;
      lastExceptedCount += attrPartition.excepted.length;
      const attrFindings = attrMatches.map((match, i) => {
        const value = attrScan!.combined.slice(match.start, match.end);
        findingValues.set(`attr_${match.category}_${match.start}_${match.end}_${i}`, value);
        const pad = 120;
        const ctxSlice = attrScan!.combined.slice(Math.max(0, match.start - pad), Math.min(attrScan!.combined.length, match.end + pad));
        return {
          id: `attr_${match.category}_${match.start}_${match.end}_${i}`,
          category: match.category,
          entityType: match.entityType,
          confidence: match.confidence,
          source: "attr" as const,
          preview: maskValue(match.category, value),
          nodeId: "",
          startOffset: match.start,
          endOffset: match.end,
          rects: [],
          contextPreview: maskContext(ctxSlice),
          attribute: attributeAt(attrScan!, match.start),
          selected: false,
          leftVisibleReason: "report-only-attribute" as const,
        } satisfies Finding;
      });
      // Attr/DOM dedup (Item 3 parity): title="Patient: Elena Torres" on
      // an element whose visible text already produced a selected,
      // painted finding for the same value is the same occurrence, not a
      // second unprotected one — counting it made a fully masked roster
      // read "unprotected 1". An attr value with no selected DOM finding
      // is a real exposure (hover text, screen-reader label) and stays.
      const normalizeValueKey = (v: string): string =>
        v
          .normalize("NFKC")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLocaleLowerCase()
          .replace(/\s+/g, " ")
          .trim();
      const coveredValues = new Set<string>();
      for (const f of findings) {
        if (!f.selected || f.rects.length === 0) continue;
        const raw = findingValues.get(f.id);
        if (raw) coveredValues.add(normalizeValueKey(raw));
      }
      const dedupedAttrFindings = attrFindings.filter((f) => {
        const raw = findingValues.get(f.id);
        return !raw || !coveredValues.has(normalizeValueKey(raw));
      });
      findings = [...findings, ...dedupedAttrFindings];
    } catch {
      // Attribute collection is best-effort reporting; never fail the scan.
      attrScan = null;
    }
    // Field-tag pass: a high-confidence declared category governs coverage
    // of the field's whole value, even when implausible/mismatched (yellow,
    // top of list, selected; deselect to uncover). Scan-more-never-less:
    // content findings in the field survive alongside the field-tag
    // finding; neither replaces the other. Login username/email fields
    // excluded; Never block rules still apply.
    try {
      for (const seg of segments) {
        const rawNode = nodeIds.get(seg.nodeId) as (HTMLElement & { value?: string }) | undefined;
        if (!rawNode) continue;
        // INPUT/TEXTAREA, or a segment inside a contenteditable (its
        // data-placeholder/aria-label declares the category).
        const node = (rawNode.nodeName === "INPUT" || rawNode.nodeName === "TEXTAREA")
          ? rawNode
          : (rawNode.closest?.("[contenteditable='true'],[contenteditable=''],[contenteditable='plaintext-only']") as HTMLElement | null) ??
            (rawNode.parentElement?.closest?.("[contenteditable='true'],[contenteditable=''],[contenteditable='plaintext-only']") as HTMLElement | null);
        if (!node) continue;
        if (isLoginUsernameField(node, document)) continue;
        const detected = findings
          .filter((f) => f.source !== "attr" && f.endOffset > seg.combinedStartOffset && f.startOffset < seg.combinedEndOffset)
          .map((f) => ({ category: f.category, start: f.startOffset - seg.combinedStartOffset, end: f.endOffset - seg.combinedStartOffset }));
        const ft = fieldTagMatch(node, seg.text, settings.enabledCategories, detected);
        if (!ft) continue;
        const part = partitionByExceptions(
          [{ ...ft, start: seg.combinedStartOffset + ft.start, end: seg.combinedStartOffset + ft.end }],
          activeExceptionRules,
          pageScopeKeyForUrl(sessionUrl),
          new Set(settings.protectedCategories ?? [])
        );
        if (part.kept.length === 0) { lastExceptedCount += part.excepted.length; continue; }
        // Scan-more-never-less: content findings in the field survive
        // alongside the field-tag finding; neither replaces the other.
        const id = `ft_${sessionId ?? "nosession"}_${seg.nodeId}`;
        const r = node.getBoundingClientRect?.();
        findings.push({
          id, category: ft.category, confidence: ft.confidence, source: "field-tag",
          preview: maskValue(ft.category, ft.value), nodeId: seg.nodeId,
          startOffset: seg.combinedStartOffset + ft.start, endOffset: seg.combinedStartOffset + ft.end,
          rects: r && r.width > 0 && r.height > 0 ? [{ x: r.x, y: r.y, width: r.width, height: r.height }] : [],
          ...(ft.mismatch ? { mismatch: ft.mismatch } : {}),
          selected: true,
        } satisfies Finding);
      }
      // Mismatches first (stable), so the popup list leads with them.
      findings = [...findings.filter((f) => f.mismatch), ...findings.filter((f) => !f.mismatch)];
    } catch { /* field-tag pass is best-effort; never fail the scan */ }
    findings = findings.filter((f) => f.confidence >= threshold(f.category));
    touchSession();

    // ── Layers 2–5: Build visual-capture and PDF queues ───────────────────
    let visualQueue: import("../shared/types.js").VisualCaptureRequestItem[] | undefined;
    let pdfQueue: import("../shared/types.js").PdfExtractRequestItem[] | undefined;
    let deferredMediaCount = 0;
    let coverageStatus: import("../shared/types.js").ScanCoverageStatus | undefined;

    try {
      if (inventory) {
        const mediaResult = buildMediaQueue(document, inventory, 8, location.href, passResult?.media);
        if (mediaResult.visualQueue.length > 0) visualQueue = mediaResult.visualQueue;
        if (mediaResult.pdfQueue.length > 0) pdfQueue = mediaResult.pdfQueue;
        deferredMediaCount = mediaResult.deferredCount;
        const allUnresolved = [
          ...inventory.unscannableRegions,
          ...mediaResult.newUnscannableRegions,
        ];
        // Exclude items that were successfully queued for processing.
        const queuedIds = new Set((visualQueue ?? []).map((q) => q.cssSelector));
        const remainingUnresolved = allUnresolved.filter((r) => !queuedIds.has(r.cssSelector));
        coverageStatus = resolveScanCoverageStatus({
          findingsCount: findings.filter((f) => f.source !== "attr" && f.selected).length,
          unresolvedRegions: remainingUnresolved,
          deferredMediaCount,
          visibleChars: combined.length,
          // Inventory truncation alone must not read as full coverage:
          // media/frames/shadow roots past the node cap were never
          // catalogued, even when every text window was scanned.
          truncated: effectiveTruncated || inventory.domScanTruncated === true,
          customPatternsPartiallyScanned,
        });
      } else if (effectiveTruncated) {
        coverageStatus = "PARTIALLY_SCANNED";
      }
    } catch {
      // Media queue is best-effort — never fail the scan.
      if (effectiveTruncated) {
        coverageStatus = "PARTIALLY_SCANNED";
      }
    }

    const coverageWarnings: import("../shared/types.js").CoverageWarning[] = [];
    if (incompleteWindows.length > 0) {
      coverageWarnings.push({
        cause: "incomplete_window",
        count: incompleteWindows.length,
        detail: incompleteWindows.map((w) => `Window ${w.windowIndex}: ${w.reason}`).join("; "),
      });
    } else if (effectiveTruncated || inventory?.domScanTruncated === true) {
      coverageWarnings.push({
        cause: "truncated",
        count: 1,
        ...(inventory?.domScanTruncated === true && !effectiveTruncated
          ? { detail: "Page inventory stopped at the DOM node cap; media, frames, or shadow roots past the cap were not catalogued." }
          : {}),
      });
    }
    if ((inventory?.crossOriginIframes ?? 0) > 0) {
      coverageWarnings.push({
        cause: "cross_origin_iframe",
        count: inventory!.crossOriginIframes,
      });
    }
    const closedShadowCount =
      (inventory?.closedShadowRootsAccessed ?? 0) + (inventory?.closedShadowRootsBlocked ?? 0);
    if (closedShadowCount > 0) {
      coverageWarnings.push({
        cause: "closed_shadow_root",
        count: closedShadowCount,
      });
    }
    if ((inventory?.canvases ?? 0) > 0 && combined.length === 0) {
      coverageWarnings.push({
        cause: "canvas_only",
        count: inventory!.canvases,
      });
    }

    // Honest coverage: never report "Full" when a category, threshold,
    // preset or policy removes a class of data from checking. Downgrade any
    // green status so the popup, banner, exports and audit all agree that a
    // class of data was not inspected.
    const reduction = coverageIsReduced(settings);
    const priorityLocked = settings.priorityItemsEnabled === true && settings.priorityItemsLocked === true;
    if (
      (reduction.reduced || priorityLocked) &&
      (coverageStatus === "FULLY_SCANNED" || coverageStatus === "NO_SENSITIVE_DATA_DETECTED")
    ) {
      coverageStatus = "PARTIALLY_SCANNED";
      coverageWarnings.push({
        cause: "category_off",
        count: reduction.disabledCategories.length + reduction.raisedThresholds.length + (priorityLocked ? 1 : 0),
        detail: [
          ...reduction.disabledCategories,
          ...reduction.raisedThresholds,
          ...(priorityLocked ? ["Priority Items (vault locked)"] : []),
        ].join(", "),
      });
    }

    lastAttrChars = attrChars;
    lastTruncated = effectiveTruncated;
    const rawCoverageStatus = incompleteWindows.length > 0 ? "PARTIALLY_SCANNED" : coverageStatus;
    lastCoverageStatus =
      coverageWarnings.length > 0 &&
      (rawCoverageStatus === "FULLY_SCANNED" ||
        rawCoverageStatus === "NO_SENSITIVE_DATA_DETECTED" ||
        rawCoverageStatus === undefined)
        ? "PARTIALLY_SCANNED"
        : rawCoverageStatus;
    lastDeferredMediaCount = deferredMediaCount;
    lastWindowsScanned = windowsScanned;
    lastWindowsTotal = totalWindows;
    lastIncompleteWindows = incompleteWindows.length > 0 ? incompleteWindows : undefined;
    lastCoverageWarnings = coverageWarnings.length > 0 ? coverageWarnings : undefined;

    const imageCandidates = (combined.length === 0 || (combined.length < 300 && findings.length === 0)) ? collectImageCandidates() : undefined;
    const inaccessibleFrameBoundaries = iframeResult.boundaries
      .filter(
        (b) =>
          (b.kind === "cross-origin-frame" && b.status === "inaccessible") ||
          // Same-origin frame that never finished loading: partial boundary,
          // reported so the SW names it skipped instead of complete.
          (b.kind === "iframe" && b.status === "partial" && b.skipReason !== undefined)
      )
      .map((b) => ({
        ...(b.skipReason ? { skipReason: b.skipReason } : {}),
        ...(b.origin ? { origin: b.origin } : {}),
        ...(b.fixable !== undefined ? { fixable: b.fixable } : {}),
      }));
    // Denominator is observed, never derived: framesSeen counts every frame
    // element reached, so a duplicate-document frame or any other
    // unaccounted frame stays in the denominator and forces Partial in the
    // SW reconciliation instead of shrinking it to a false n/n.
    const domFramesSeen = iframeResult.framesSeen;

    // A2/B7 UX-truth: paint masks for selected findings as part of scan
    // completion — manual scan, navigation rescan and mutation rescan alike.
    // Previously handleScan never painted; masks appeared only after the
    // user found "Apply selected masks" below the findings list, while the
    // popup already said "Scan Complete / Action: BLOCK" over a fully
    // readable page. Selected = hidden, immediately, or not claimed.
    if (findings.some((f) => f.selected)) {
      recomputeOverlay(4, true);
    } else {
      overlay?.clear();
    }

    await emitScanResult(requestId, {
      ...(imageCandidates ? { imageCandidates } : {}),
      ...(visualQueue ? { visualQueue } : {}),
      ...(pdfQueue ? { pdfQueue } : {}),
      ...(domFramesSeen > 0 ? { domFramesSeen, sameOriginFramesRead: iframeResult.framesFullyRead } : {}),
      ...(inaccessibleFrameBoundaries.length > 0 ? { frameBoundaries: inaccessibleFrameBoundaries } : {}),
      ...(lastSkippedProfiles.length > 0 ? { skippedProfiles: lastSkippedProfiles } : {}),
    }, runSessionId);
  }

  async function emitScanResult(
    requestId: string,
    extraStats: Record<string, unknown> = {},
    expectedSessionId?: string | null
  ): Promise<void> {
    if (!sessionId) return;
    if (expectedSessionId !== undefined && expectedSessionId !== sessionId) return;
    const currentSessionId = sessionId;
    const result: Finding[] = findings.map((f) => ({
      ...f,
      // Transport copy only: drop rects the message validator cannot
      // represent (non-finite or negative viewport coords, e.g. a promoted
      // table cell scrolled above/left of the viewport). One such rect
      // otherwise fails isFinding() and invalidates the whole SCAN_RESULT,
      // losing every finding's persistence/count. The live overlay still
      // recomputes rects from the DOM, so painting is unaffected.
      rects: f.rects
        .filter(
          (r) =>
            Number.isFinite(r.x) &&
            Number.isFinite(r.y) &&
            Number.isFinite(r.width) &&
            Number.isFinite(r.height) &&
            r.x >= 0 &&
            r.y >= 0 &&
            r.width >= 0 &&
            r.height >= 0
        )
        .map((r) => ({ ...r })),
    }));
    const chunks = chunkFindingsByByteBudget(result, DEFAULT_FINDINGS_CHUNK_BYTES);
    const totalFindings = result.length;

    if (chunks.length > 1) {
      for (let i = 0; i < chunks.length - 1; i++) {
        try {
          await chrome.runtime.sendMessage({
            type: "SCAN_RESULT_CHUNK",
            requestId,
            sessionId: currentSessionId,
            chunkIndex: i,
            totalChunks: chunks.length,
            // eslint-disable-next-line security/detect-object-injection
            findings: chunks[i],
          });
        } catch {
          // Best-effort chunk delivery; final SCAN_RESULT will report honest completeness.
        }
      }
    }

    const lastChunk = chunks[chunks.length - 1] ?? [];
    const payload = {
      type: "SCAN_RESULT",
      requestId,
      sessionId: currentSessionId,
      findings: lastChunk,
      ...(chunks.length > 1 ? { chunkIndex: chunks.length - 1, totalChunks: chunks.length } : {}),
      stats: {
        visibleChars: combined.length,
        attrChars: lastAttrChars,
        truncated: lastTruncated,
        findingsTruncated: false,
        totalFindings,
        ...(lastWindowsScanned !== undefined ? { windowsScanned: lastWindowsScanned } : {}),
        ...(lastWindowsTotal !== undefined ? { windowsTotal: lastWindowsTotal } : {}),
        ...(lastIncompleteWindows && lastIncompleteWindows.length > 0
          ? { incompleteWindows: lastIncompleteWindows }
          : {}),
        ...(lastDeferredMediaCount > 0 ? { deferredMediaCount: lastDeferredMediaCount } : {}),
        ...(lastExceptedCount > 0 ? { exceptedCount: lastExceptedCount } : {}),
        ...(lastCoverageStatus !== undefined ? { coverageStatus: lastCoverageStatus } : {}),
        ...(lastCoverageWarnings && lastCoverageWarnings.length > 0
          ? { coverageWarnings: lastCoverageWarnings }
          : {}),
        ...extraStats,
      },
    };
    try {
      await chrome.runtime.sendMessage(payload);
    } catch {
      // SW may have suspended; delivery is best-effort.
    }
  }


  /**
   * List the page's images so a textless page can still be protected.
   *
   * Only images that actually carry pixels are reported, ranked largest first,
   * and the list is capped: a gallery page can hold thousands of thumbnails and
   * none of them are the document. `sameOrigin` marks the images this page is
   * allowed to read directly, which is what decides whether the original file
   * can be used or a rendered capture is needed.
   */
  function collectImageCandidates(): Array<{ src: string; width: number; height: number; sameOrigin: boolean }> {
    const found: Array<{ src: string; width: number; height: number; sameOrigin: boolean; pixels: number }> = [];
    let images: HTMLImageElement[];
    try {
      images = Array.from(document.querySelectorAll("img"));
    } catch {
      return [];
    }
    for (const img of images) {
      if (isExcludedElement(img)) continue;
      const width = img.naturalWidth || img.width || 0;
      const height = img.naturalHeight || img.height || 0;
      // Below this the image cannot hold readable text; it is an icon.
      if (width * height < 40_000) continue;
      const src = img.currentSrc || img.src || "";
      if (!src) continue;
      let sameOrigin = false;
      try {
        sameOrigin = new URL(src, location.href).origin === location.origin;
      } catch {
        continue;
      }
      found.push({ src: src.slice(0, 2048), width, height, sameOrigin, pixels: width * height });
    }
    found.sort((a, b) => b.pixels - a.pixels);
    return found.slice(0, 12).map(({ src, width, height, sameOrigin }) => ({ src, width, height, sameOrigin }));
  }

  function respond(message: unknown, requestId: string): void {
    void chrome.runtime.sendMessage(message).catch(() => {
      // SW may have suspended; delivery is best-effort for fire-and-forget.
    });
  }

  // Same-document navigation (hash change, back/forward, pushState /
  // replaceState) ends the page the last scan described: masks and counts
  // from that page must never stand over the new content, and manual
  // covers must not drift onto different content. Clear first, then —
  // when rescan-on-navigation is on (the default) and protection was
  // active on this tab — re-detect and re-mask automatically, with no
  // manual rescan and no Apply step. A deliberate opt-out is respected:
  // the session clears and the page stays honestly unscanned.
  let lastNavigationUrl = "";
  let lastNavigationAt = 0;
  /**
   * Opt-out navigation clear: session, painted masks, and manual covers
   * all end together, so nothing painted stands over a page the popup
   * reports as unscanned. Used by the worker NAVIGATION_CLEAR nudge
   * (page-world pushState the isolated-world patch cannot see), by
   * hash/popstate opt-out, and by the mutation gate below.
   */
  const clearForNavigationOptOut = (url: string): void => {
    lastNavigationUrl = url;
    lastNavigationAt = Date.now();
    if (navigationRescanTimer !== null) {
      clearTimeout(navigationRescanTimer);
      navigationRescanTimer = null;
    }
    manualSelectionRanges = [];
    manualRedaction.clear();
    clearSession();
  };
  /**
   * True when the live session describes a URL we have left and the user
   * opted out of rescan-on-navigation: the mutation layer must not
   * re-detect, repaint, or emit for the new page until a manual scan.
   */
  const navigationOptOutPending = (): boolean =>
    Boolean(sessionId) &&
    currentSettings?.rescanOnNavigation === false &&
    sessionUrl !== "" &&
    typeof location !== "undefined" &&
    location.href !== sessionUrl;
  const invalidateOnNavigation = (override?: {
    settings: ScanSettings;
    mode: "local" | "cloud";
    selectedProfileIds?: string[];
  }): boolean => {
    const settings = override?.settings ?? currentSettings;
    // No scan ever ran in this document and the worker did not authorize a
    // rescan: navigation alone never starts scanning a fresh page.
    if (!settings) return false;
    const shouldRescan = settings.rescanOnNavigation === true;
    if (navigationRescanTimer !== null) clearTimeout(navigationRescanTimer);
    const selectedProfiles = override?.selectedProfileIds
      ? [...override.selectedProfileIds]
      : lastSelectedProfileIds
        ? [...lastSelectedProfileIds]
        : undefined;
    const mode = override?.mode ?? lastScanMode;
    lastNavigationUrl = typeof location !== "undefined" ? location.href : "";
    lastNavigationAt = Date.now();
    if (!shouldRescan) {
      clearForNavigationOptOut(lastNavigationUrl);
      return false;
    }
    clearSession();
    navigationRescanTimer = setTimeout(() => {
      navigationRescanTimer = null;
      const nextSession = crypto.randomUUID();
      sessionId = nextSession;
      pageTargetId = createScanId("page");
      void handleScan(mode, `navigation_${Date.now()}`, settings, selectedProfiles);
    }, 200);
    return true;
  };
  window.addEventListener("popstate", () => {
    if (manualRedaction.getCovers().length > 0 || manualSelectionRanges.length > 0) {
      manualSelectionRanges = [];
      manualRedaction.clear();
    }
    invalidateOnNavigation();
  });
  window.addEventListener("hashchange", () => invalidateOnNavigation());
  // Best-effort only: this patch lives in the isolated world, so page-world
  // pushState/replaceState calls do not pass through it. The service worker
  // sees those URL changes via tabs.onUpdated and nudges this script with
  // NAVIGATION_RESCAN instead (handled below, deduped by URL).
  const pushState = history.pushState;
  const replaceState = history.replaceState;
  history.pushState = function (...args: unknown[]) {
    pushState.apply(this, args as Parameters<typeof pushState>);
    invalidateOnNavigation();
  };
  history.replaceState = function (...args: unknown[]) {
    replaceState.apply(this, args as Parameters<typeof replaceState>);
    invalidateOnNavigation();
  };
  // A toggle flipped after the scan must govern the next navigation, not
  // the settings snapshot the scan started with.
  try {
    chrome.storage?.onChanged?.addListener((changes, area) => {
      if (area !== "local" || !currentSettings) return;
      // eslint-disable-next-line security/detect-object-injection
      const change = changes[SETTINGS_KEY];
      if (!change) return;
      currentSettings = {
        ...currentSettings,
        rescanOnNavigation: normalizeSettings(change.newValue).rescanOnNavigation,
      };
    });
  } catch {
    // Storage events unavailable (test harness): scan-time settings stand.
  }

  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (sender && sender.id && sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: "Unauthorized sender" });
      return;
    }
    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "PING") {
      sendResponse({
        ok: true,
        status: "ready",
        isTopFrame,
        tiny: isTinyTrackingFrame,
        href: typeof location !== "undefined" ? location.href : "",
        origin: typeof location !== "undefined" ? location.origin : "",
      });
      return true;
    }

    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "FINDING_ACTION_VALUE") {
      // Three-dot menu: the popup asks for the one value the user is acting
      // on. Only a finding in the current session can be resolved, and only
      // to our own extension pages (sender checked above).
      const findingId = (raw as { findingId?: unknown }).findingId;
      const reqSession = (raw as { sessionId?: unknown }).sessionId;
      // Scan/session binding: a stale popup/rescan cannot resolve an id
      // against a different scan's findings or values.
      if (!sessionId || reqSession !== sessionId) {
        sendResponse({ ok: false, error: "Finding no longer available." });
        return true;
      }
      const finding = typeof findingId === "string" ? findings.find((f) => f.id === findingId) : undefined;
      if (!finding) {
        sendResponse({ ok: false, error: "Finding no longer available." });
        return true;
      }
      let value: string | undefined;
      if (finding.source === "field-tag") {
        // Eyeball reveal: transient fetch from the live field only; if the
        // field is gone or its value no longer matches the scanned span,
        // fail closed with no reveal. Never stored on the finding.
        const rawNode = nodeIds.get(finding.nodeId) as (HTMLElement & { value?: string }) | undefined;
        const node = rawNode && (rawNode.nodeName === "INPUT" || rawNode.nodeName === "TEXTAREA")
          ? rawNode
          : (rawNode?.closest?.("[contenteditable='true'],[contenteditable=''],[contenteditable='plaintext-only']") as HTMLElement | null) ??
            (rawNode?.parentElement?.closest?.("[contenteditable='true'],[contenteditable=''],[contenteditable='plaintext-only']") as HTMLElement | null);
        const live = node && node.isConnected
          ? ((node as HTMLInputElement).value ?? node.textContent ?? "").trim() : "";
        const span = finding.endOffset > finding.startOffset && finding.endOffset <= combined.length
          ? combined.slice(finding.startOffset, finding.endOffset) : "";
        value = live && span && live === span ? live : undefined;
      } else {
        value = findingValues.get(finding.id);
      }
      if (!value && finding.source === "attr" && attrScan && finding.endOffset > finding.startOffset) {
        value = attrScan.combined.slice(finding.startOffset, finding.endOffset);
      }
      if (
        !value &&
        finding.source !== "field-tag" &&
        finding.endOffset > finding.startOffset &&
        finding.endOffset <= combined.length &&
        finding.nodeId !== "svg" &&
        finding.nodeId !== "video-caption" &&
        !finding.nodeId.startsWith("media")
      ) {
        value = combined.slice(finding.startOffset, finding.endOffset);
      }
      sendResponse(
        value
          ? { ok: true, value, category: finding.category, pageUrl: typeof location !== "undefined" ? location.href : "" }
          : { ok: false, error: "Value no longer available." }
      );
      return true;
    }

    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "FINDING_ACTION_SPAN_VALUE") {
      // Three-dot menu on a Scan-for-Medical candidate: resolve its span in
      // the current scan text. Bounded, session-only, own pages only.
      const req = raw as { start?: unknown; end?: unknown; sessionId?: unknown };
      const valid =
        req.sessionId === sessionId &&
        typeof req.start === "number" &&
        typeof req.end === "number" &&
        req.start >= 0 &&
        req.end > req.start &&
        req.end - req.start <= 500 &&
        req.end <= combined.length &&
        Boolean(sessionId);
      sendResponse(
        valid
          ? { ok: true, value: combined.slice(req.start as number, req.end as number) }
          : { ok: false, error: "Value no longer available." }
      );
      return true;
    }

    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "SCAN_FOR_NAMES_PASS") {
      void (async () => {
        if (!currentSettings || !combined) {
          sendResponse({ ok: false, error: "Run a page scan first before scanning for additional names." });
          return;
        }
        const gate = await awaitNameDictionariesReady(5000);
        // Reload and re-evaluate custom name profiles so any profile created,
        // edited, or toggled after the initial scan is honored in Pass 2.
        const freshProfiles = await loadCustomNameProfiles();
        const profileEval = evaluateProfilesForScan(freshProfiles, {
          scanNumber: Math.max(2, pageScanCount + 1),
          url: typeof location !== "undefined" ? location.href : "",
          documentKind: "web",
          language: typeof document !== "undefined" ? document.documentElement?.lang || "en" : "en",
          selectedProfileIds: lastSelectedProfileIds,
        });
        activeCustomProfiles = profileEval.activeProfiles;
        // Diff accurately against first-pass spans AND any already-promoted DOM findings.
        const existingSpans: Array<{ start: number; end: number }> = [
          ...lastFirstPassSpans,
          ...findings
            .filter(
              (f) =>
                f.source !== "attr" &&
                f.nodeId !== "svg" &&
                f.nodeId !== "video-caption" &&
                typeof f.startOffset === "number" &&
                typeof f.endOffset === "number" &&
                // Exclude 0/0 no-text-span findings (promoted cell-only
                // names): they occupy no combined-text range.
                f.endOffset > f.startOffset
            )
            .map((f) => ({ start: f.startOffset, end: f.endOffset })),
        ];
        const pass = runFocusedNameScanPass(combined, existingSpans, {
          root: document,
          activeProfiles: activeCustomProfiles,
          // Parity with documents: page Scan for Names must surface
          // unknown-side names review-only, not silently miss them.
          unknownSurnameReview: true,
        });

        const candidates: Array<{
          candidateId?: string;
          value: string;
          tier: number;
          confidence: number;
          reviewOnly: boolean;
          source: string;
          contextSnippet?: string;
          start: number;
          end: number;
        }> = pass.newCandidates.map((c) => ({
          value: maskValue(c.category, c.value),
          tier: c.tier,
          confidence: c.confidence,
          reviewOnly: c.reviewOnly,
          source: c.source,
          contextSnippet: c.contextSnippet ? maskContext(c.contextSnippet) : undefined,
          start: c.start,
          end: c.end,
        }));

        const findCellCombinedSpan = findCellValueSpan;

        for (const tc of pass.tableCandidates) {
          const span = findCellCombinedSpan(tc.cell, tc.value);
          // Skip values already covered by an existing first-pass finding OR
          // an earlier candidate — except a multi-token table value that
          // strictly contains an existing single-name span: surfacing the
          // full name is the point of the second pass (V3), and promotion
          // removes the contained single.
          const containedSingleOnly =
            span !== null &&
            !tc.isSingleToken &&
            existingSpans
              .filter((s) => span.start < s.end && span.end > s.start)
              .every((s) => s.start >= span.start && s.end <= span.end && s.end - s.start < span.end - span.start);
          if (
            span &&
            !containedSingleOnly &&
            (existingSpans.some((s) => span.start < s.end && span.end > s.start) ||
              candidates.some((c) => c.start >= 0 && span.start < c.end && span.end > c.start))
          ) {
            continue;
          }
          const candidateId = `tbl_${tc.tableIndex}_${tc.row}_${tc.col}`;
          if (!span) {
            const alreadyNormalized = tc.value.trim().toLowerCase();
            if (
              findings.some(
                (f) => f.nodeId === candidateId || f.id.includes(`_${candidateId}_`)
              ) ||
              candidates.some(
                (c) => c.candidateId === candidateId || (c.source === "table-cell" && c.contextSnippet === maskContext(`${tc.label}: ${tc.value}`))
              )
            ) {
              continue;
            }
            if (findings.some((f) => f.category === "possible_name" && f.parsedName?.rawName?.trim().toLowerCase() === alreadyNormalized)) {
              continue;
            }
          }
          tableCandidateFallbacks.set(candidateId, {
            value: tc.value,
            confidence: tc.confidence,
            label: tc.label,
            cell: tc.cell,
          });
          candidates.push({
            candidateId,
            value: maskValue("possible_name", tc.value),
            tier: tc.isSingleToken ? 2 : 1,
            confidence: tc.confidence,
            reviewOnly: tc.reviewOnly,
            source: "table-cell",
            contextSnippet: maskContext(`${tc.label}: ${tc.value}`),
            start: span ? span.start : -1,
            end: span ? span.end : -1,
          });
        }

        sendResponse({
          ok: true,
          sessionId,
          dictionaryReady: gate.ok,
          degraded: gate.degraded,
          ...(gate.error ? { dictionaryError: gate.error } : {}),
          candidates,
          tableCandidatesCount: pass.tableCandidates.length,
        });
      })();
      return true;
    }


    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "SCAN_FOR_MEDICAL_TERMS_PASS") {
      void (async () => {
        if (!currentSettings || !combined) {
          sendResponse({ ok: false, error: "Run a page scan first before scanning for medical terms." });
          return;
        }
        // V4: page-level counterpart of the document Scan for Medical Terms
        // button, mirroring Scan for Names: a focused second pass over the
        // already-extracted text, diffed against what the first pass (and
        // any already-promoted finding) already covers, returned as review
        // candidates the user promotes with Add & Mask. The explicit click
        // is the opt-in, so this runs even when the medical dictionary
        // toggle is off, exactly like the document button.
        const mode = currentSettings.clinicMode ?? "general";
        await ensureMedicalDictionaryLoaded(mode);
        if (!isMedicalDictionaryLoaded(mode)) {
          sendResponse({ ok: false, error: "Medical dictionary unavailable — medical terms may be missed." });
          return;
        }
        const existingSpans: Array<{ start: number; end: number }> = [
          ...lastFirstPassSpans,
          ...findings
            .filter(
              (f) =>
                f.source !== "attr" &&
                typeof f.startOffset === "number" &&
                typeof f.endOffset === "number" &&
                f.endOffset > f.startOffset
            )
            .map((f) => ({ start: f.startOffset, end: f.endOffset })),
        ];
        const candidates = detectMedicalDictionaryTerms(combined, mode)
          .filter((hit) => !existingSpans.some((s) => hit.start < s.end && hit.end > s.start))
          .map((hit) => ({
            value: maskValue(hit.category, hit.value),
            entityType: hit.entityType,
            confidence: hit.confidence,
            contextSnippet: maskContext(combined.slice(Math.max(0, hit.start - 40), Math.min(combined.length, hit.end + 40))),
            start: hit.start,
            end: hit.end,
          }));
        sendResponse({ ok: true, sessionId, candidates });
      })();
      return true;
    }

    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "PROMOTE_MEDICAL_TERM_CANDIDATE") {
      void (async () => {
        const req = raw as { start?: unknown; end?: unknown; confidence?: unknown; entityType?: unknown; sessionId?: unknown };
        if (!sessionId || !currentSettings || !combined) {
          sendResponse({ ok: false, error: "Run a page scan first before promoting candidates." });
          return;
        }
        // Candidates are bound to the session that produced them: a stale
        // panel's offsets must never mask whatever text now sits there.
        if (req.sessionId !== sessionId) {
          sendResponse({ ok: false, error: "Stale candidate: the page was rescanned or navigated. Run the scan again." });
          return;
        }
        const hasValidSpan =
          typeof req.start === "number" &&
          typeof req.end === "number" &&
          req.start >= 0 &&
          req.end > req.start &&
          req.end <= combined.length;
        if (!hasValidSpan) {
          sendResponse({ ok: false, error: "Invalid medical term candidate span." });
          return;
        }
        const start = req.start as number;
        const end = req.end as number;
        const entityType =
          typeof req.entityType === "string" && isMedicalEntityType(req.entityType)
            ? req.entityType
            : "medical_term";
        const id = `medical_record_number_${start}_${end}_promoted_${Date.now().toString(36)}`;
        const already = findings.some((f) => f.startOffset === start && f.endOffset === end);
        if (!already) {
          const mapped = mapRange(segments, segmentStarts, combined.length, start, end);
          const promoted: Finding = {
            id,
            category: "medical_record_number",
            entityType,
            confidence: typeof req.confidence === "number" ? Math.max(0.4, Math.min(1, req.confidence)) : 0.65,
            source: "local-rules",
            preview: maskValue("medical_record_number", combined.slice(start, end)),
            nodeId: mapped[0]?.nodeId ?? "",
            startOffset: start,
            endOffset: end,
            rects: findingRectsFromRanges(mapped),
            contextPreview: contextFor(start, end),
            selected: true,
            provenance: {
              scanId: sessionId ?? undefined,
              detectorId: "medical-terms",
              detectorVersion: "1",
              targetId: pageTargetId ?? undefined,
            },
          };
          findingValues.set(id, combined.slice(start, end));
          findings.push(promoted);
          lastFirstPassSpans.push({ start, end });
          recomputeOverlay(4);
          await emitScanResult(`promote_medical_${Date.now()}`);
        }
        sendResponse({ ok: true, id });
      })();
      return true;
    }

    if (typeof raw === "object" && raw !== null && (raw as { type?: unknown }).type === "PROMOTE_NAME_CANDIDATE") {
      void (async () => {
        const req = raw as { candidateId?: unknown; start?: unknown; end?: unknown; confidence?: unknown; sessionId?: unknown };
        if (!sessionId || !currentSettings || !combined) {
          sendResponse({ ok: false, error: "Run a page scan first before promoting candidates." });
          return;
        }
        if (req.sessionId !== sessionId) {
          sendResponse({ ok: false, error: "Stale candidate: the page was rescanned or navigated. Run the scan again." });
          return;
        }
        const hasValidSpan =
          typeof req.start === "number" &&
          typeof req.end === "number" &&
          req.start >= 0 &&
          req.end > req.start &&
          req.end <= combined.length;
        const fallback =
          typeof req.candidateId === "string" ? tableCandidateFallbacks.get(req.candidateId) : undefined;

        if (!hasValidSpan && !fallback) {
          sendResponse({ ok: false, error: "Invalid name candidate span." });
          return;
        }

        if (hasValidSpan) {
          const start = req.start as number;
          const end = req.end as number;
          const rawValue = combined.slice(start, end);
          const mapped = mapRange(segments, segmentStarts, combined.length, start, end);
          let rects = findingRectsFromRanges(mapped);
          let nodeId = mapped[0]?.nodeId ?? "";
          if (rects.length === 0 && fallback && fallback.cell.isConnected) {
            const cr = fallback.cell.getBoundingClientRect();
            if (cr.width > 0 && cr.height > 0) {
              rects = [{ x: cr.x, y: cr.y, width: cr.width, height: cr.height }];
              nodeId = req.candidateId as string;
              nodeIds.set(nodeId, fallback.cell);
            }
          }
          const id = `possible_name_${start}_${end}_promoted_${Date.now().toString(36)}`;
          const already = findings.some((f) => f.startOffset === start && f.endOffset === end);
          // Promoting a full name supersedes a contained single-name finding
          // ("Carlos" inside "Carlos Torres") so it is not double-counted.
          findings = findings.filter(
            (f) =>
              !(
                f.category === "possible_name" &&
                f.startOffset >= start &&
                f.endOffset <= end &&
                f.endOffset - f.startOffset < end - start
              )
          );
          if (!already) {
            const promoted: Finding = {
              id,
              category: "possible_name",
              entityType: "patient_name",
              confidence: typeof req.confidence === "number" ? Math.max(0.4, Math.min(1, req.confidence)) : 0.65,
              source: "local-rules",
              preview: maskValue("possible_name", rawValue),
              nodeId,
              startOffset: start,
              endOffset: end,
              rects,
              contextPreview: contextFor(start, end),
              parsedName: parseName(rawValue),
              selected: true,
            };
            findingValues.set(id, rawValue);
            findings.push(promoted);
            lastFirstPassSpans.push({ start, end });
            recomputeOverlay(4);
            await emitScanResult(`promote_${Date.now()}`);
          }
          sendResponse({ ok: true, id });
          return;
        }

        // Cell-only fallback promotion (table candidate outside mapped text segments)
        const cellEntry = fallback!;
        const cellNodeId = req.candidateId as string;
        if (cellEntry.cell.isConnected) {
          nodeIds.set(cellNodeId, cellEntry.cell);
        }
        const cellRect = cellEntry.cell.isConnected ? cellEntry.cell.getBoundingClientRect() : null;
        const rects =
          cellRect && cellRect.width > 0 && cellRect.height > 0
            ? [{ x: cellRect.x, y: cellRect.y, width: cellRect.width, height: cellRect.height }]
            : [];
        const id = `possible_name_${cellNodeId}_promoted_${Date.now().toString(36)}`;
        const already = findings.some((f) => f.nodeId === cellNodeId);
        if (!already) {
          const promoted: Finding = {
            id,
            category: "possible_name",
            entityType: "patient_name",
            confidence:
              typeof req.confidence === "number"
                ? Math.max(0.4, Math.min(1, req.confidence))
                : cellEntry.confidence,
            source: "local-rules",
            preview: maskValue("possible_name", cellEntry.value),
            nodeId: cellNodeId,
            // No combined-text span exists for a cell-only candidate (its
            // value could not be located in the extracted segments), so use
            // the 0/0 "no text span" sentinel already used for document
            // custom areas. The previous -1/-1 made isFinding() reject this
            // finding, and normalizeFindingArray() then invalidated the
            // ENTIRE SCAN_RESULT, so Add & Mask painted locally but the
            // promoted finding never persisted, was never counted, and was
            // lost on popup reopen/rescan (A6). Location is carried by
            // nodeId (the cell element) + rects; span consumers already
            // require endOffset > startOffset, so 0/0 is inert for
            // copy-redaction/clipboard/overlay span recomputation, and the
            // overlay falls back to the cell element's live rect.
            startOffset: 0,
            endOffset: 0,
            rects,
            contextPreview: maskContext(`${cellEntry.label}: ${cellEntry.value}`),
            parsedName: parseName(cellEntry.value),
            selected: true,
          };
          findingValues.set(id, cellEntry.value);
          findings.push(promoted);
          recomputeOverlay(4);
          await emitScanResult(`promote_${Date.now()}`);
        }
        sendResponse({ ok: true, id });
      })();
      return true;
    }

    const validation = validateContentMessage(raw);
    if (!validation.ok) {
      sendResponse({ ok: false, error: validation.error });
      return;
    }
    const msg = validation.message;

    void (async () => {
      try {
        switch (msg.type) {
          case "CONTENT_SHOW_TOAST": {
            showToast({
              title: msg.title,
              message: msg.message,
              level: msg.level,
              durationMs: msg.durationMs,
              actionLabel: msg.actionLabel,
            });
            sendResponse({ ok: true });
            break;
          }
          case "SCAN_PAGE_VISUAL_RESULT": {
            if (msg.sessionId !== sessionId) {
              sendResponse({ ok: false, error: "Stale session" });
              break;
            }
            for (const f of msg.findings) {
              if (!findings.some((existing) => existing.id === f.id)) {
                findings.push(f);
              }
            }
            sendResponse({ ok: true });
            break;
          }
          case "NAVIGATION_RESCAN": {
            // Worker nudge for a same-document URL change. Ignore a stale
            // nudge for a URL we already left, and dedupe against a
            // hash/popstate rescan already scheduled for this exact URL so
            // one navigation never runs two competing scans.
            const here = typeof location !== "undefined" ? location.href : "";
            const alreadyHandled =
              here === msg.url &&
              lastNavigationUrl === msg.url &&
              Date.now() - lastNavigationAt < 2000;
            if (here !== msg.url || alreadyHandled) {
              sendResponse({ ok: true, deduped: true });
              break;
            }
            const started = invalidateOnNavigation({
              settings: msg.settings,
              mode: msg.mode,
              selectedProfileIds: msg.selectedProfileIds,
            });
            sendResponse({ ok: true, started });
            break;
          }
          case "NAVIGATION_CLEAR": {
            // Worker clear for an opt-out same-document navigation. A
            // stale clear for a URL we already left must not wipe a fresh
            // manual scan of the current page; a session that describes
            // some other URL than the one shown is stale either way.
            const here = typeof location !== "undefined" ? location.href : "";
            if (here !== msg.url && sessionUrl === here && sessionId) {
              sendResponse({ ok: true, deduped: true });
              break;
            }
            clearForNavigationOptOut(here || msg.url);
            sendResponse({ ok: true, cleared: true });
            break;
          }
          case "SCAN_PAGE": {
            if (navigationRescanTimer !== null) {
              clearTimeout(navigationRescanTimer);
              navigationRescanTimer = null;
            }
            clearSession();
            sessionId = msg.sessionId;
            pageTargetId = createScanId("page");
            await handleScan(msg.mode, msg.requestId, msg.settings, msg.selectedProfileIds);
            sendResponse({ ok: true });
            break;
          }
          case "APPLY_MASKS": {
            if (msg.sessionId !== sessionId) {
              sendResponse({ ok: false, error: "Stale session" });
              break;
            }
            const idSet = new Set(msg.findingIds);
            findings = applySelectionExcludingAttrs(findings, idSet);
            recomputeOverlay(4);
            touchSession();
            sendResponse({ ok: true });
            break;
          }
          case "REMOVE_MASKS": {
            // Allow removing manual masks without an active scan session
            const hasManualMasks =
              manualSelectionRanges.length > 0 || manualRedaction.getCovers().length > 0;
            if (msg.sessionId !== sessionId && !hasManualMasks) {
              sendResponse({ ok: false, error: "Stale session" });
              break;
            }
            findings = findings.map((f) => ({ ...f, selected: false }));
            manualSelectionRanges = [];
            manualRedaction.clear();
            if (overlay) {
              overlay.clear();
              overlay.setRecalculator?.(() => {});
            }
            touchSession();
            sendResponse({ ok: true });
            break;
          }
          case "COPY_REDACTED_TEXT": {
            if (msg.sessionId !== sessionId) {
              sendResponse({ ok: false, error: "Stale session" });
              break;
            }
            const idSet = new Set(msg.findingIds);
            // Report-only attribute findings are never included in redacted copy.
            const selectedFindings = applySelectionExcludingAttrs(findings, idSet).filter(
              (f) => f.source !== "attr"
            );
            const text = buildRedactedText(segments, segmentStarts, combined.length, selectedFindings);
            respond(
              { type: "COPY_REDACTED_TEXT_RESULT", requestId: msg.requestId, sessionId, text },
              msg.requestId
            );
            touchSession();
            sendResponse({ ok: true });
            break;
          }
          case "CONTEXT_REDACT_SELECTION": {
            const selText = msg.selectionText ?? window.getSelection()?.toString() ?? "";
            if (!selText) {
              sendResponse({ ok: false, error: "No text selected" });
              break;
            }
            let customPatterns: CustomPattern[] = [];
            try {
              const stored = await chrome.storage.local.get("customPatterns");
              if (Array.isArray(stored.customPatterns)) {
                customPatterns = stored.customPatterns as CustomPattern[];
              }
            } catch {
              // Ignore
            }
            const enabledCategories: FindingCategory[] = msg.settings?.enabledCategories ?? ALL_CATEGORIES;
            // eslint-disable-next-line security/detect-object-injection
            const threshold = (cat: FindingCategory) => msg.settings?.confidenceThresholds?.[cat] ?? 0;
            const matches = detect(selText, enabledCategories, customPatterns).filter(
              (m) => m.confidence >= threshold(m.category)
            );
            let redacted = selText;
            const sorted = matches.toSorted((a, b) => b.start - a.start);
            for (const m of sorted) {
              const repl = msg.settings?.maskPlaceholders
                ? placeholderLabelFor(m.category)
                : "\u2588".repeat(m.end - m.start);
              redacted = redacted.slice(0, m.start) + repl + redacted.slice(m.end);
            }
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(redacted);
            }
            // Same honesty as the export verification gate: deterministic
            // detection can miss, so say so at the moment of copying.
            showToast({
              title: "GovernWorld — Redacted selection copied",
              message: "Detection is deterministic and can miss sensitive data. Verify the copied text before sharing.",
              level: "warning",
              durationMs: 5000,
            });
            // Counts only. The redacted text is the product of this action — it
            // belongs on the clipboard, which is where the user asked for it —
            // and returning it to the worker only put page-derived content on a
            // second boundary for no consumer. The worker needs the counts to
            // write a metadata-only audit record.
            const counts: Record<string, number> = {};
            for (const m of matches) counts[m.category] = (counts[m.category] ?? 0) + 1;
            sendResponse({ ok: true, counts });
            break;
          }
          case "CONTEXT_MASK_SELECTION": {
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
              sendResponse({ ok: false, error: "No active selection to mask" });
              break;
            }
            if (!overlay) overlay = createOverlay(document);
            placeholdersEnabled = msg.settings?.maskPlaceholders ?? false;
            const range = sel.getRangeAt(0);
            const rects = range.getClientRects();
            const padding = 4;
            // Store for recalculation on scroll/resize
            manualSelectionRanges.push({
              range,
              rects,
              label: "Manual cover",
              ...(placeholdersEnabled ? { placeholder: "[REDACTED]" } : {}),
            });
            // Render through the shared overlay path so scan masks and
            // manual covers coexist instead of replacing each other.
            recomputeOverlay(padding);
            touchSession();
            sendResponse({ ok: true });
            break;
          }
          case "MANUAL_REDACT_START": {
            if (!isTopFrame) {
              sendResponse({ ok: false, error: "Manual redaction runs in the top frame" });
              break;
            }
            manualRedaction.start(msg.labels);
            sendResponse({ ok: true });
            break;
          }
          default:
            sendResponse({ ok: false, error: "Unsupported content message" });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  });

  /**
   * While a mask session is active, replace clipboard content with the
   * redacted form of the current selection so plain copy/cut cannot leak
   * masked values. The DOM is never mutated; the redacted text is derived
   * from the scan state. With no selected findings, copy behaves normally.
   * For input/textarea, preserves native newlines and selection.
   *
   * Wrapped in defensive try/catch boundaries (Priority 2 — Item 10) so rare
   * selection/range anomalies (detached nodes, cross-shadow boundaries) never
   * crash clipboard handling.
   */
  function onClipboard(event: ClipboardEvent): void {
    try {
      if (!sessionId) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

      const activeElement = document.activeElement;
      const isInputOrTextarea =
        activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement;

      // If selection is inside an input/textarea, use native value with preserved newlines
      if (isInputOrTextarea && activeElement === sel.anchorNode?.parentElement) {
        const input = activeElement;
        const start = input.selectionStart;
        const end = input.selectionEnd;
        if (
          start !== null &&
          end !== null &&
          start !== end &&
          start >= 0 &&
          end <= input.value.length
        ) {
          const selectedText = input.value.slice(start, end);
          const active = findings.filter(
            (f) => f.selected && f.startOffset < end && f.endOffset > start
          );
          if (active.length > 0) {
            let resultText = selectedText;
            const sortedActive = active.toSorted((a, b) => b.startOffset - a.startOffset);
            for (const f of sortedActive) {
              const fs = Math.max(start, f.startOffset) - start;
              const fe = Math.min(end, f.endOffset) - start;
              if (fe <= fs) continue;
              const repl = placeholdersEnabled
                ? `[${placeholderLabelFor(f.category)}]`
                : "\u2588".repeat(fe - fs);
              resultText = resultText.slice(0, fs) + repl + resultText.slice(fe);
            }
            event.clipboardData?.setData("text/plain", resultText);
            event.preventDefault();
            touchSession();
          }
          return;
        }
      }

      // Fallback: combined scan text approach (may flatten newlines across segments)
      const range = sel.getRangeAt(0) as unknown as RangeLike<Text>;
      const span = selectionCombinedSpan(
        range,
        segments,
        segmentStarts,
        segmentIndexById,
        nodeIds,
        combined.length,
        (node) => node.isConnected
      );
      if (!span) return;
      const active = findings.filter(
        (f) => f.selected && f.startOffset < span.end && f.endOffset > span.start
      );
      if (active.length === 0) return;
      const text = maskCombinedRange(combined, span.start, span.end, active, placeholdersEnabled);
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
      touchSession();
    } catch {
      // Graceful fallback: if DOM selection mapping fails (e.g., detached range
      // or cross-shadow boundary), redact the raw selection string on-the-fly
      // if active findings exist so sensitive data is still protected.
      try {
        const hasActiveFindings = findings.some((f) => f.selected);
        if (!hasActiveFindings || !currentSettings) return;
        const rawSelText = window.getSelection()?.toString() ?? "";
        if (!rawSelText) return;
        // eslint-disable-next-line security/detect-object-injection
        const threshold = (cat: FindingCategory) => currentSettings?.confidenceThresholds?.[cat] ?? 0;
        const matches = detect(rawSelText, currentSettings.enabledCategories, currentCustomPatterns).filter(
          (m) => m.confidence >= threshold(m.category)
        );
        if (matches.length === 0) return;
        let redacted = rawSelText;
        const sorted = matches.toSorted((a, b) => b.start - a.start);
        for (const m of sorted) {
          const repl = (placeholdersEnabled || currentSettings?.maskPlaceholders)
            ? `[${placeholderLabelFor(m.category)}]`
            : "\u2588".repeat(m.end - m.start);
          redacted = redacted.slice(0, m.start) + repl + redacted.slice(m.end);
        }
        event.clipboardData?.setData("text/plain", redacted);
        event.preventDefault();
      } catch {
        // Never allow clipboard handler to throw an uncaught exception.
      }
    }
  }

  document.addEventListener("copy", onClipboard);
  // Intercepting cut also prevents the selection from being deleted from the
  // source page while masks are active.
  document.addEventListener("cut", onClipboard);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") clearSession();
  });

  async function appendAndDetectNode(sourceNode: Element | Text, settings: ScanSettings): Promise<void> {
    const newNodeIds = new Map<string, Node>();
    const extracted = extractVisibleText(
      sourceNode,
      settings.maxVisibleChars,
      settings.maxNodeChars,
      newNodeIds
    );
    if (extracted.segments.length === 0) return;

    const newBuilt = buildScanText(extracted.segments);
    const offset = combined.length > 0 ? combined.length + 1 : 0;
    for (let i = 0; i < extracted.segments.length; i++) {
      // eslint-disable-next-line security/detect-object-injection
      const seg = extracted.segments[i];
      const uniqueNodeId = `rescan_seg_${nextRescanSegId++}`;
      const newSeg: import("./normalization/types.js").CanonicalSegment = {
        nodeId: uniqueNodeId,
        startOffset: seg.startOffset,
        endOffset: seg.endOffset,
        text: seg.text,
        // eslint-disable-next-line security/detect-object-injection
        combinedStartOffset: offset + newBuilt.segmentStarts[i],
        // eslint-disable-next-line security/detect-object-injection
        combinedEndOffset: offset + newBuilt.segmentStarts[i] + seg.text.length,
      };
      segments.push(newSeg);
      const targetNode = newNodeIds.get(seg.nodeId) ?? sourceNode;
      nodeIds.set(uniqueNodeId, targetNode);
      segmentIndexById.set(uniqueNodeId, segments.length - 1);
    }
    combined += (combined.length > 0 ? "\n" : "") + newBuilt.combined;
    segmentStarts.push(...newBuilt.segmentStarts.map((s) => s + offset));

    // eslint-disable-next-line security/detect-object-injection
    const threshold = (cat: FindingCategory) => settings.confidenceThresholds?.[cat] ?? 0;
    if (settings.enabledCategories.includes("possible_name") && !isNameDictionariesLoaded()) {
      await awaitNameDictionariesReady(5000);
    }
    // Same layers as the first pass, Priority Items included: a name that
    // appears after a mutation gets exactly one finding/mask, and a priority
    // name introduced by the mutation is not left unmasked until a rescan.
    let deltaMatches = await layerNameAndUserMatches(
      newBuilt.combined,
      detect(newBuilt.combined, settings.enabledCategories, currentCustomPatterns),
      settings,
      activeCustomProfiles
    );
    deltaMatches = deltaMatches.filter((m) => m.confidence >= threshold(m.category));
    const deltaPartition = partitionByExceptions(
      deltaMatches,
      activeExceptionRules,
      pageScopeKeyForUrl(typeof location !== "undefined" ? location.href : ""),
      new Set(settings.protectedCategories ?? [])
    );
    deltaMatches = deltaPartition.kept;
    lastExceptedCount += deltaPartition.excepted.length;
    if (deltaMatches.length === 0) return;

    const adjustedMatches = deltaMatches.map((m) => ({
      ...m,
      start: m.start + offset,
      end: m.end + offset,
    }));
    const newFindings = buildFindings(adjustedMatches, settings.enabledCategories, currentCustomPatterns)
      .filter((finding) => finding.confidence >= threshold(finding.category))
      .map((finding) => ({
        ...finding,
        id: `rescan_${finding.category}_${nextRescanFindingSeq++}`,
        additive: true,
      }));
    findings = mergeFindings(findings, newFindings, {
      scanId: sessionId ?? undefined,
      targetId: pageTargetId ?? undefined,
      detectorId: "mutation-rescan",
      detectorVersion: "1",
      preserveDecisions: true,
    });
  }

  async function rescanAffectedRegions(batch: MutationBatch): Promise<void> {
    if (!sessionId || !currentSettings) return;
    if (navigationOptOutPending()) {
      clearForNavigationOptOut(location.href);
      return;
    }
    const settings = currentSettings;

    try {
      const affectedNodeIds = getAffectedNodeIds(batch, nodeIds);
      if (
        affectedNodeIds.size === 0 &&
        batch.addedNodes.length === 0 &&
        batch.mutatedTextNodes.length === 0
      ) {
        rescanConsecutiveFailures = 0;
        rescanBreakerNotified = false;
        return;
      }

      const findingsToRemove = new Set<string>();
      for (const finding of findings) {
        if (finding.nodeId && affectedNodeIds.has(finding.nodeId)) {
          findingsToRemove.add(finding.id);
        }
      }
      if (findingsToRemove.size > 0) {
        findings = findings.filter((f) => !findingsToRemove.has(f.id));
      }

      // Record surviving findings' segment-local offsets so rebuilding `combined`
      // after splicing keeps surviving mask and copy ranges aligned.
      const survivingOffsets = new Map<string, { nodeId: string; deltaStart: number; len: number }>();
      for (const f of findings) {
        if (f.source !== "attr" && f.nodeId && f.nodeId !== "svg" && f.nodeId !== "video-caption" && !f.nodeId.startsWith("media")) {
          const oldIdx = segmentIndexById.get(f.nodeId);
          if (oldIdx !== undefined) {
            survivingOffsets.set(f.id, {
              nodeId: f.nodeId,
              // eslint-disable-next-line security/detect-object-injection
              deltaStart: f.startOffset - segmentStarts[oldIdx],
              len: f.endOffset - f.startOffset,
            });
          }
        }
      }

      const removedIndices: number[] = [];
      for (const nodeId of affectedNodeIds) {
        const idx = segmentIndexById.get(nodeId);
        if (idx !== undefined) {
          removedIndices.push(idx);
          nodeIds.delete(nodeId);
          segmentIndexById.delete(nodeId);
        }
      }
      if (removedIndices.length > 0) {
        removedIndices.sort((a, b) => b - a);
        for (const idx of removedIndices) {
          segments.splice(idx, 1);
        }
        segmentIndexById.clear();
        const rebuilt = buildScanText(segments);
        segmentStarts = rebuilt.segmentStarts;
        combined = rebuilt.combined;
        for (let i = 0; i < segments.length; i++) {
          // eslint-disable-next-line security/detect-object-injection
          segmentIndexById.set(segments[i].nodeId, i);
          // eslint-disable-next-line security/detect-object-injection
          segments[i].combinedStartOffset = segmentStarts[i];
          // eslint-disable-next-line security/detect-object-injection
          segments[i].combinedEndOffset = segmentStarts[i] + segments[i].text.length;
        }
        for (const f of findings) {
          const saved = survivingOffsets.get(f.id);
          if (!saved) continue;
          const newIdx = segmentIndexById.get(saved.nodeId);
          if (newIdx !== undefined) {
            // eslint-disable-next-line security/detect-object-injection
            f.startOffset = segmentStarts[newIdx] + saved.deltaStart;
            f.endOffset = f.startOffset + saved.len;
          }
        }
      }

      const connectedAdded = batch.addedNodes.filter(
        (n): n is Element | Text =>
          n.isConnected && (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.TEXT_NODE)
      );
      for (const node of connectedAdded) {
        await appendAndDetectNode(node, settings);
      }

      // Option (a) for characterData mutations: re-extract and re-detect connected
      // mutated Text nodes not already covered by an added ancestor node in this batch.
      const uniqueMutatedTextNodes = new Set(batch.mutatedTextNodes);
      for (const textNode of uniqueMutatedTextNodes) {
        if (!textNode.isConnected) continue;
        const coveredByAdded = connectedAdded.some(
          (added) => added === textNode || (added.nodeType === Node.ELEMENT_NODE && added.contains(textNode))
        );
        if (coveredByAdded) continue;
        await appendAndDetectNode(textNode, settings);
      }

      if (findings.some((f) => f.selected)) {
        recomputeOverlay(4);
      } else {
        overlay?.clear();
      }

      // The URL may have changed under an opt-out while this rescan ran:
      // never emit (or leave painted) results for a page the user left.
      if (navigationOptOutPending()) {
        clearForNavigationOptOut(location.href);
        return;
      }
      // Notify service worker and popup after every incremental rescan so badge
      // and findings count stay synchronized with on-page overlay masks (Task P3).
      void emitScanResult(`rescan_${Date.now()}`);

      rescanConsecutiveFailures = 0;
      rescanBreakerNotified = false;
    } catch {
      rescanConsecutiveFailures += 1;
      if (
        rescanConsecutiveFailures >= RESCAN_CIRCUIT_BREAKER_THRESHOLD &&
        !rescanBreakerNotified
      ) {
        // The breaker must not stop silently: from here new page content is
        // no longer checked, so say so once — toast on the page, coverage
        // downgraded to partial with the reason named, result re-emitted so
        // the popup/badge agree. A manual scan (session reset) re-arms it.
        rescanBreakerNotified = true;
        lastCoverageStatus = "PARTIALLY_SCANNED";
        lastCoverageWarnings = [
          ...(lastCoverageWarnings ?? []).filter(
            (w) => !(w.cause === "incomplete_window" && (w.detail ?? "").includes("Mutation rescan stopped"))
          ),
          {
            cause: "incomplete_window",
            count: 1,
            detail: `Mutation rescan stopped after ${RESCAN_CIRCUIT_BREAKER_THRESHOLD} consecutive failures; new page content is not being checked. Run Scan this page again.`,
          },
        ];
        showToast({
          title: "GovernWorld — Live checking stopped",
          message:
            "Automatic checking of new page content stopped after repeated failures. Run Scan this page again to re-check this page.",
          level: "warning",
          durationMs: 8000,
        });
        void emitScanResult(`rescan_breaker_${Date.now()}`);
      }
    }
  }

  function mergeMutationBatch(existing: MutationBatch | null, incoming: MutationBatch): MutationBatch {
    if (!existing) return incoming;
    const addedSet = new Set(existing.addedNodes);
    for (const n of incoming.addedNodes) addedSet.add(n);
    const removedSet = new Set(existing.removedNodes);
    for (const n of incoming.removedNodes) removedSet.add(n);
    const textSet = new Set(existing.mutatedTextNodes);
    for (const t of incoming.mutatedTextNodes) textSet.add(t);
    return {
      addedNodes: Array.from(addedSet),
      removedNodes: Array.from(removedSet),
      mutatedTextNodes: Array.from(textSet),
      timestamp: incoming.timestamp,
    };
  }

  function isInternalUiNode(node: Node): boolean {
    if (!node || node.nodeType !== 1) return false;
    const el = node as Element;
    return Boolean(
      el.hasAttribute?.("data-gw-scan-overlay") ||
      el.hasAttribute?.("data-gw-toast-host") ||
      el.hasAttribute?.("data-governworld-ui") ||
      el.id === "gw-autofill-detect-style" ||
      el.id === "gw-login-mode-indicator" ||
      el.id?.startsWith?.("__governworld-") ||
      el.closest?.("[data-gw-scan-overlay], [data-gw-toast-host], [data-governworld-ui], [id^='__governworld-']")
    );
  }

  function startMutationObserver(): void {
    if (mutationObserver) return;
    mutationObserver = observeMutations(document, (batch) => {
      if (!sessionId) return;
      if (navigationOptOutPending()) {
        // SPA swap under an opt-out, seen before the worker clear lands:
        // clear once and never repaint/emit for the new page.
        clearForNavigationOptOut(location.href);
        return;
      }

      const filteredBatch: MutationBatch = {
        addedNodes: batch.addedNodes.filter((n) => !isInternalUiNode(n)),
        removedNodes: batch.removedNodes.filter((n) => !isInternalUiNode(n)),
        mutatedTextNodes: batch.mutatedTextNodes,
        timestamp: batch.timestamp,
      };
      const affectedCount =
        filteredBatch.addedNodes.length +
        filteredBatch.removedNodes.length +
        filteredBatch.mutatedTextNodes.length;
      if (affectedCount === 0) return;

      pendingMutationBatch = mergeMutationBatch(pendingMutationBatch, filteredBatch);
      const pendingSize =
        pendingMutationBatch.addedNodes.length +
        pendingMutationBatch.removedNodes.length +
        pendingMutationBatch.mutatedTextNodes.length;
      const rescanDelayMs = pendingSize <= SMALL_BATCH_NODE_THRESHOLD ? SMALL_BATCH_RESCAN_DELAY_MS : BURST_RESCAN_DELAY_MS;

      if (mutationDebounceTimer !== null) clearTimeout(mutationDebounceTimer);
      mutationDebounceTimer = setTimeout(() => {
        mutationDebounceTimer = null;
        if (rescanConsecutiveFailures >= RESCAN_CIRCUIT_BREAKER_THRESHOLD) {
          // Circuit breaker open: drop the pending batch and stop rescanning
          // until the page is reloaded or the session is reset.
          pendingMutationBatch = null;
          return;
        }
        if (pendingMutationBatch && sessionId && navigationOptOutPending()) {
          pendingMutationBatch = null;
          clearForNavigationOptOut(location.href);
        } else if (pendingMutationBatch && sessionId) {
          const batchToScan = pendingMutationBatch;
          pendingMutationBatch = null;
          void rescanAffectedRegions(batchToScan);
        }
      }, rescanDelayMs);
    });
  }

  function stopMutationObserver(): void {
    mutationObserver?.disconnect();
    mutationObserver = null;
    pendingMutationBatch = null;
    if (mutationDebounceTimer !== null) {
      clearTimeout(mutationDebounceTimer);
      mutationDebounceTimer = null;
    }
  }

  startMutationObserver();
}

interface ScanSettings {
  enabledCategories: FindingCategory[];
  maxVisibleChars: number;
  maxNodeChars: number;
  maskPlaceholders: boolean;
  sessionTimeoutMs: number;
  confidenceThresholds?: Record<FindingCategory, number>;
  autoMaskSingleNames?: boolean;
  medicalDictionaryEnabled?: boolean;
  clinicMode?: import("../shared/types.js").ClinicMode;
  priorityItemsEnabled?: boolean;
  priorityItems?: import("../shared/priorityItems.js").PriorityItem[];
  priorityItemsLocked?: boolean;
  alwaysScanNames?: boolean;
  alwaysScanMedicalTerms?: boolean;
  rescanOnNavigation?: boolean;
  protectedCategories?: FindingCategory[];
  windowChars?: number;
  windowOverlapChars?: number;
  maxTotalWindows?: number;
}
