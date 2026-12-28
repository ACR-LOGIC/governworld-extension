// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isRecord, MAX_MESSAGE_BYTES } from "./types.js";
import type { Finding, FindingCategory, ScanMode, ScanSettingsMessage } from "./types.js";
import { isCategory } from "./settings.js";

/**
 * Shared message-validation primitives used by BOTH the full validator
 * (shared/messages.ts, service worker + popup) and the content-script
 * validator subset (content/messageValidation.ts). Extracted verbatim from
 * messages.ts so the two validators can never drift: a rule changed here
 * changes everywhere. The content script imports only this module plus its
 * 10-case subset instead of the full 121-type validator, which is what keeps
 * dist/content.js under its size gate with genuine headroom.
 */

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && REQUEST_ID_RE.test(value);
}

export function isMode(value: unknown): value is ScanMode {
  return value === "local" || value === "cloud";
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function isRect(value: unknown): value is { x: number; y: number; width: number; height: number } {
  return (
    isRecord(value) &&
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.width === "number" &&
    typeof value.height === "number" &&
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.width) &&
    Number.isFinite(value.height) &&
    value.x >= 0 &&
    value.y >= 0 &&
    value.width >= 0 &&
    value.height >= 0
  );
}

const FINDING_ID_RE = /^[a-z][a-z0-9:_-]{0,127}$/;
// eslint-disable-next-line security/detect-unsafe-regex
const NODE_ID_RE = /^(?:[A-Za-z0-9][A-Za-z0-9:_-]{0,127})?$/;
const ATTRIBUTE_NAMES = new Set(["aria-label", "alt", "placeholder", "title"]);
const ALL_MASKED_PREVIEW_RE = /^[\s*]+$/;

export function isMaskedPreview(category: FindingCategory, preview: string): boolean {
  if (preview.length === 0 || preview.length > 256) return false;
  switch (category) {
    case "email":
      return /^(?:[\p{L}\p{N}._%+-]{0,2}\*{3,}@[\p{L}\p{N}.-]{1,190}|[\s*]+)$/u.test(preview);
    case "phone":
      return /^(?:\*{3}-\*{3}-\d{4}|[\s*]+)$/.test(preview);
    case "ssn":
      return /^(?:\*{3}-\*{2}-\d{4}|[\s*]+)$/.test(preview);
    case "payment_card":
      return /^(?:\*{12}\d{4}|[\s*]+)$/.test(preview);
    case "npi":
      return /^(?:\*{6}-\d{4}|[\s*]+)$/.test(preview);
    case "mbi":
      return /^(?:\*{7}\d{4}|[\s*]+)$/.test(preview);
    case "dob":
      return preview === "**/**/****";
    case "dea":
      return preview === "*********";
    case "secrets":
      return /^(?:[^\s*]\*{3,}|[\s*]+)$/.test(preview);
    case "canadian_sin":
      return /^(?:\*{3}-\*{3}-\d{3}|[\s*]+)$/.test(preview);
    case "uk_nhs":
      return /^(?:\*{3}-\*{3}-\d{4}|[\s*]+)$/.test(preview);
    case "aadhaar":
      return /^(?:\*{4}-\*{4}-\d{4}|[\s*]+)$/.test(preview);
    case "pan_india":
      return /^(?:\*{5}[0-9A-Za-z]{5}|[\s*]+)$/.test(preview);
    case "australian_tfn":
      return /^(?:\*{3}-\*{3}-\d{2,3}|[\s*]+)$/.test(preview);
    case "cpf":
      return /^(?:\*{3}\.\*{3}\.\*{3}-\d{2}|[\s*]+)$/.test(preview);
    case "bank_account":
      return /^(?:\*{4}\d{4}|[\s*]+)$/.test(preview);
    case "username":
      return /^(?:[^\s*]\*{3,}|[\s*]+)$/.test(preview);
    case "ip_address":
    case "financial":
      return ALL_MASKED_PREVIEW_RE.test(preview);
    case "possible_name":
    case "medical_record_number":
    case "member_id":
    case "address":
    case "government_id":
    case "custom":
      return ALL_MASKED_PREVIEW_RE.test(preview);
    default:
      return false;
  }
}

export function isFinding(value: unknown): value is Finding {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || !FINDING_ID_RE.test(value.id) || !isCategory(value.category)) return false;
  if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return false;
  if (
    value.source !== "local-rules" &&
    value.source !== "local-model" &&
    value.source !== "gateway" &&
    value.source !== "attr" &&
    value.source !== "custom-pattern" &&
    value.source !== "selection" &&
    value.source !== "field-tag"
  ) return false;
  if (typeof value.preview !== "string" || !isMaskedPreview(value.category, value.preview)) return false;
  if (
    value.contextPreview !== undefined &&
    (typeof value.contextPreview !== "string" || value.contextPreview.length > 512 || !/^[\s*]*$/.test(value.contextPreview))
  ) return false;
  if (typeof value.nodeId !== "string" || !NODE_ID_RE.test(value.nodeId)) return false;
  if (
    typeof value.startOffset !== "number" ||
    typeof value.endOffset !== "number" ||
    !Number.isSafeInteger(value.startOffset) ||
    !Number.isSafeInteger(value.endOffset) ||
    value.startOffset < 0 ||
    value.endOffset < value.startOffset
  ) return false;
  if (value.entityType !== undefined && (typeof value.entityType !== "string" || value.entityType.length > 64)) return false;
  if (value.frameId !== undefined && (typeof value.frameId !== "number" || !Number.isSafeInteger(value.frameId) || value.frameId < 0)) return false;
  if (!Array.isArray(value.rects) || value.rects.length > 1000 || !value.rects.every(isRect)) return false;
  if (
    value.leftVisibleReason !== undefined &&
    value.leftVisibleReason !== "review-only" &&
    value.leftVisibleReason !== "single-name-review" &&
    value.leftVisibleReason !== "report-only-attribute" &&
    value.leftVisibleReason !== "no-page-rect" &&
    value.leftVisibleReason !== "deselected"
  ) return false;
  if (value.mismatch !== undefined) {
    if (!isRecord(value.mismatch) || !isCategory(value.mismatch.declaredCategory)) return false;
    if (value.mismatch.detectedCategory !== undefined && !isCategory(value.mismatch.detectedCategory)) return false;
  }
  if (value.source === "attr") {
    if (typeof value.attribute !== "string" || !ATTRIBUTE_NAMES.has(value.attribute) || value.selected !== false) return false;
  } else if (value.attribute !== undefined) return false;
  return typeof value.selected === "boolean";
}

export function normalizeFindingArray(value: unknown): Finding[] | null {
  if (!Array.isArray(value) || !value.every(isFinding)) return null;
  return value.map((finding) => ({
    id: finding.id,
    category: finding.category,
    confidence: finding.confidence,
    source: finding.source,
    preview: finding.preview,
    nodeId: finding.nodeId,
    startOffset: finding.startOffset,
    endOffset: finding.endOffset,
    rects: finding.rects.map((rect) => ({ ...rect })),
    ...(finding.contextPreview !== undefined ? { contextPreview: finding.contextPreview } : {}),
    ...(finding.entityType !== undefined ? { entityType: finding.entityType } : {}),
    ...(finding.attribute !== undefined ? { attribute: finding.attribute } : {}),
    ...(finding.mismatch !== undefined ? { mismatch: { ...finding.mismatch } } : {}),
    ...(finding.frameId !== undefined ? { frameId: finding.frameId } : {}),
    ...(finding.leftVisibleReason !== undefined ? { leftVisibleReason: finding.leftVisibleReason } : {}),
    selected: finding.selected,
  }));
}

export const DEFAULT_FINDINGS_CHUNK_BYTES = 48 * 1024;

/**
 * Partition findings into byte-bounded chunks so every IPC message stays
 * comfortably under Chrome's 64 KB MAX_MESSAGE_BYTES limit without dropping findings.
 */
export function chunkFindingsByByteBudget(
  findings: Finding[],
  budgetBytes: number = DEFAULT_FINDINGS_CHUNK_BYTES
): Finding[][] {
  if (findings.length <= 1) return [findings];
  const full = JSON.stringify(findings);
  if (full.length <= budgetBytes) return [findings];

  const chunks: Finding[][] = [];
  let current: Finding[] = [];
  let currentBytes = 2; // "[]"
  for (const finding of findings) {
    const serializedLen = JSON.stringify(finding).length;
    const addition = current.length > 0 ? serializedLen + 1 : serializedLen;
    if (current.length > 0 && currentBytes + addition > budgetBytes) {
      chunks.push(current);
      current = [finding];
      currentBytes = 2 + serializedLen;
    } else {
      current.push(finding);
      currentBytes += addition;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [[]];
}

/** Serialized size guard - reject oversized payloads before trusting them. */
export function withinSizeLimit(raw: Record<string, unknown>): boolean {
  try {
    return JSON.stringify(raw).length <= MAX_MESSAGE_BYTES;
  } catch {
    return false;
  }
}

function isConfidenceThresholds(value: unknown): value is Record<FindingCategory, number> {
  if (!isRecord(value)) return false;
  for (const [k, v] of Object.entries(value)) {
    if (!isCategory(k)) return false;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) return false;
  }
  return true;
}

export function isScanSettings(value: unknown): value is ScanSettingsMessage {
  if (!isRecord(value)) return false;
  return (
    Array.isArray(value.enabledCategories) &&
    value.enabledCategories.every(isCategory) &&
    typeof value.maxVisibleChars === "number" &&
    typeof value.maxNodeChars === "number" &&
    typeof value.maskPlaceholders === "boolean" &&
    typeof value.sessionTimeoutMs === "number" &&
    value.sessionTimeoutMs >= 0 &&
    (value.confidenceThresholds === undefined || isConfidenceThresholds(value.confidenceThresholds)) &&
    (value.autoMaskSingleNames === undefined || typeof value.autoMaskSingleNames === "boolean") &&
    (value.medicalDictionaryEnabled === undefined || typeof value.medicalDictionaryEnabled === "boolean") &&
    (value.priorityItemsEnabled === undefined || typeof value.priorityItemsEnabled === "boolean") &&
    (value.priorityItemsLocked === undefined || typeof value.priorityItemsLocked === "boolean") &&
    (value.priorityItems === undefined || (Array.isArray(value.priorityItems) && value.priorityItems.every((item) => {
      if (!isRecord(item)) return false;
      return typeof item.id === "string" && typeof item.label === "string" && typeof item.value === "string" &&
        typeof item.enabled === "boolean" && (item.matchMode === "exact" || item.matchMode === "partial") &&
        (item.action === "mask" || item.action === "review");
    }))) &&
    (value.alwaysScanNames === undefined || typeof value.alwaysScanNames === "boolean") &&
    (value.alwaysScanMedicalTerms === undefined || typeof value.alwaysScanMedicalTerms === "boolean") &&
    (value.rescanOnNavigation === undefined || typeof value.rescanOnNavigation === "boolean") &&
    (value.protectedCategories === undefined ||
      (Array.isArray(value.protectedCategories) && value.protectedCategories.every(isCategory))) &&
    (value.clinicMode === undefined || (typeof value.clinicMode === "string" && ["general", "pediatrics", "obgyn", "geriatrics", "urology"].includes(value.clinicMode))) &&
    (value.windowChars === undefined || (typeof value.windowChars === "number" && Number.isSafeInteger(value.windowChars) && value.windowChars >= 100)) &&
    (value.windowOverlapChars === undefined || (typeof value.windowOverlapChars === "number" && Number.isSafeInteger(value.windowOverlapChars) && value.windowOverlapChars >= 0)) &&
    (value.maxTotalWindows === undefined || (typeof value.maxTotalWindows === "number" && Number.isSafeInteger(value.maxTotalWindows) && value.maxTotalWindows >= 1))
  );
}

const MANUAL_REDACT_LABEL_KEYS = [
  "title",
  "instructions",
  "apply",
  "cancel",
  "coverSelection",
  "removeCover",
  "coverCount",
  "noSelection",
  "addText",
  "textPlaceholder",
  "fontSize",
  "alignment",
  "alignCenter",
  "alignSide",
] as const;

export function isManualRedactLabels(value: unknown): value is import("./types.js").ManualRedactLabels {
  if (!isRecord(value)) return false;
  return MANUAL_REDACT_LABEL_KEYS.every((key) => {
    // eslint-disable-next-line security/detect-object-injection
    const v = value[key];
    return typeof v === "string" && v.length > 0 && v.length <= 300;
  });
}
