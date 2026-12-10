// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Bounded local in-memory maps/records keyed by internal IDs; no prototype mutation or untrusted sink. */

import type {
  Finding,
  FindingPolicyAction,
  FindingReviewStatus,
  FindingUserDecision,
  Rect,
} from "./types.js";

export type ScanTargetKind = "web" | "pdf" | "docx" | "image";

export interface ScanConfig {
  mode: "web" | "document";
  targetKind?: ScanTargetKind;
  detectors: {
    standard: boolean;
    names: boolean;
    medical: boolean;
    priorityItems: boolean;
    clientProfiles: string[];
  };
  scanOrder?: string[];
  presetId?: string;
  policyVersion?: number;
}

export type DetectorRunStatus = "not-run" | "running" | "complete" | "failed" | "skipped";

export interface DetectorRun {
  detectorId: string;
  detectorVersion: string;
  resourceVersion?: string;
  status: DetectorRunStatus;
  processedUnits: number;
  totalUnits?: number;
  errorCode?: string;
}

export type ScanJobStatus =
  | "queued"
  | "extracting"
  | "scanning"
  | "reviewing"
  | "complete"
  | "partial"
  | "failed"
  | "interrupted"
  | "expired";

export interface ScanCoverage {
  state: "not-scanned" | "scanning" | "complete" | "partial" | "failed";
  processedUnits: number;
  totalUnits?: number;
  scanId: string;
  targetId: string;
  contentVersion: string;
  errors: string[];
}

export interface ScanJob {
  jobId: string;
  targetId: string;
  status: ScanJobStatus;
  scanId?: string;
  contentVersion: string;
  detectorRuns: DetectorRun[];
  coverage: ScanCoverage;
}

export interface ScanFindingInput {
  id?: string;
  category: Finding["category"];
  confidence: number;
  source: Finding["source"];
  preview: string;
  nodeId: string;
  startOffset: number;
  endOffset: number;
  rects: Rect[];
  contextPreview?: string;
  entityType?: string;
  frameId?: number;
  selected?: boolean;
  scanId?: string;
  jobId?: string;
  detectorId?: string;
  detectorVersion?: string;
  resourceVersion?: string;
  targetId?: string;
  pageId?: string;
  reviewStatus?: FindingReviewStatus;
  policyAction?: FindingPolicyAction;
  userDecision?: FindingUserDecision;
  manualRedaction?: boolean;
}

export interface AdditiveMergeOptions {
  scanId?: string;
  jobId?: string;
  detectorId?: string;
  detectorVersion?: string;
  resourceVersion?: string;
  targetId?: string;
  pageId?: string;
  preserveDecisions?: boolean;
}

function stablePart(value: string | number | undefined): string {
  return value === undefined ? "" : String(value);
}

/**
 * Stable, privacy-safe identity for a finding. It intentionally excludes the
 * matched value and masked preview so the merge key can never become a data
 * exfiltration channel.
 */
export function stableFindingKey(finding: Pick<Finding, "category" | "nodeId" | "startOffset" | "endOffset" | "frameId" | "provenance">): string {
  const p = finding.provenance;
  return [
    stablePart(p?.targetId),
    stablePart(p?.pageId),
    stablePart(finding.frameId ?? p?.frameId),
    stablePart(finding.nodeId),
    finding.startOffset,
    finding.endOffset,
    stablePart(finding.category),
    stablePart(p?.detectorId),
  ].join("|");
}

function cloneFinding(finding: Finding): Finding {
  return {
    ...finding,
    rects: finding.rects.map((rect) => ({ ...rect })),
    provenance: finding.provenance ? { ...finding.provenance } : undefined,
  };
}

/**
 * Add findings without resetting review decisions or manual redactions.
 * Existing IDs are authoritative; new findings receive additive=true.
 */
export function mergeFindings(
  existing: readonly Finding[],
  additions: readonly Finding[],
  options: AdditiveMergeOptions = {},
): Finding[] {
  const merged = existing.map(cloneFinding);
  const keys = new Map<string, number>();
  for (let i = 0; i < merged.length; i += 1) {
    keys.set(stableFindingKey(merged[i]), i);
  }

  for (const addition of additions) {
    const candidate = cloneFinding({
      ...addition,
      additive: true,
      provenance: {
        ...addition.provenance,
        ...(options.scanId ? { scanId: options.scanId } : {}),
        ...(options.jobId ? { jobId: options.jobId } : {}),
        ...(options.detectorId ? { detectorId: options.detectorId } : {}),
        ...(options.detectorVersion ? { detectorVersion: options.detectorVersion } : {}),
        ...(options.resourceVersion ? { resourceVersion: options.resourceVersion } : {}),
        ...(options.targetId ? { targetId: options.targetId } : {}),
        ...(options.pageId ? { pageId: options.pageId } : {}),
      },
    });
    const key = stableFindingKey(candidate);
    const existingIndex = keys.get(key);
    if (existingIndex === undefined) {
      keys.set(key, merged.length);
      merged.push(candidate);
      continue;
    }

    // Preserve the original user-facing state. Only missing provenance may be
    // enriched by a later detector pass.
    const original = merged[existingIndex];
    merged[existingIndex] = {
      ...candidate,
      id: original.id,
      selected: options.preserveDecisions === false ? candidate.selected : original.selected,
      reviewStatus: options.preserveDecisions === false ? candidate.reviewStatus : original.reviewStatus,
      policyAction: options.preserveDecisions === false ? candidate.policyAction : original.policyAction,
      userDecision: options.preserveDecisions === false ? candidate.userDecision : original.userDecision,
      manualRedaction: original.manualRedaction === true || candidate.manualRedaction === true,
      additive: original.additive === true || candidate.additive === true,
      provenance: { ...candidate.provenance, ...original.provenance },
    };
  }

  return merged;
}

export function createScanId(prefix = "scan"): string {
  const random = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${random}`;
}

export function createJobId(prefix = "job"): string {
  return createScanId(prefix);
}

