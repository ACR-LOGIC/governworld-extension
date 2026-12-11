// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { Finding } from "./types.js";

/**
 * UX-truth helpers (A2/A3/A4): one source of truth for "how many findings",
 * "how many are actually hidden", and "why is this one still visible".
 * Pure and dependency-free so popup, worker and tests share the same rules.
 */

/**
 * Authoritative finding count for display (A4).
 * `totalFindings` may exceed the findings array only when chunk delivery was
 * truncated (findingsTruncated) — then the larger total is the honest count.
 * Otherwise the array IS the count: a stale totalFindings from a previous
 * page/scan must never resurrect "7 detected" beside "no sensitive data".
 */
export function authoritativeFindingCount(
  findings: readonly unknown[],
  totalFindings?: number,
  findingsTruncated?: boolean
): number {
  if (findingsTruncated === true && typeof totalFindings === "number" && totalFindings > findings.length) {
    return totalFindings;
  }
  return findings.length;
}

export interface MaskTruth {
  /** Findings selected for masking; masks paint automatically on scan (A2). */
  hidden: number;
  /** Maskable findings left visible; each must be labelled with a reason (A3). */
  leftVisible: number;
  /** Report-only attribute findings: never maskable, not page-visible text. */
  reportOnly: number;
}

export function maskTruth(findings: readonly Finding[]): MaskTruth {
  let hidden = 0;
  let leftVisible = 0;
  let reportOnly = 0;
  for (const f of findings) {
    if (f.source === "attr") reportOnly += 1;
    else if (f.selected) hidden += 1;
    else leftVisible += 1;
  }
  return { hidden, leftVisible, reportOnly };
}

export interface CountSummary extends MaskTruth {
  /** Findings found: authoritative count (truncated delivery included). */
  detected: number;
  /** Findings currently masked/applied on the page. Same value as `hidden`. */
  protectedCount: number;
  /**
   * Detected but not protected: left-visible + report-only + any findings
   * lost to truncated delivery. Derived as detected - protectedCount, so
   * protected + unprotected === detected and unprotected is never negative.
   */
  unprotected: number;
}

/**
 * THE count summary for a scan (Dec 11 blocker): every surface that shows
 * detected/protected/hidden numbers derives them here, from the same
 * findings/mask state, in one computation. The popup compact bar used to
 * read cumulative audit totals instead — auto-masks painted on scan write
 * no masks_applied audit event, so it said "0 items protected · 7
 * detected" while six findings were hidden on the page. Deriving both
 * numbers from one summary makes that combination impossible.
 */
export function countSummary(
  findings: readonly Finding[],
  totalFindings?: number,
  findingsTruncated?: boolean
): CountSummary {
  const detected = authoritativeFindingCount(findings, totalFindings, findingsTruncated);
  const truth = maskTruth(findings);
  // hidden <= findings.length <= detected by construction (detected only
  // exceeds the array when truncated delivery says more exist).
  const protectedCount = truth.hidden;
  return {
    ...truth,
    detected,
    protectedCount,
    unprotected: Math.max(0, detected - protectedCount),
  };
}

/** i18n key labelling why a finding stays visible, or null when it is hidden. */
export function leftVisibleLabelKey(finding: Finding): string | null {
  if (finding.selected) return null;
  switch (finding.leftVisibleReason) {
    case "review-only":
      return "left_visible_review_only";
    case "single-name-review":
      return "left_visible_single_name";
    case "report-only-attribute":
      return "left_visible_report_only";
    case "no-page-rect":
      return "left_visible_no_page_rect";
    default:
      return "left_visible_deselected";
  }
}
