// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isRecord } from "./types.js";
import { isCategory } from "./settings.js";
import { isSafeRegex } from "./wizardAnalyzer.js";
import type { FindingCategory } from "./types.js";
import type { LocationRule } from "./locationAwareWizard.js";

/**
 * Custom user-authored detection patterns for the Logic Wizard.
 *
 * A CustomPattern is a user-approved regex + category binding that integrates
 * into the existing detection pipeline without creating a second engine.
 *
 * Privacy invariants enforced here:
 *   - Raw example text is NEVER stored in a CustomPattern.
 *   - Custom patterns are local-only unless the user expressly shares a rule
 *     through the separate, workspace-authorized Share Rule gateway submission.
 *   - Submission payloads strip identity and timestamp fields.
 */

export type CustomPatternCategory = FindingCategory | "custom";

/** Detection strategy for a custom rule. Defaults to "text" for backwards compat. */
export type CustomPatternStrategy = "text" | "location" | "hybrid";

export type ContributionStatus =
  | "local_only"
  | "submitted"
  | "under_review"
  | "accepted"
  | "rejected";

export interface CustomPattern {
  /** Stable per-device UUID. Never sent as part of a contribution. */
  id: string;
  /** User-visible label (1–80 chars). */
  name: string;
  /** Which category lane this pattern serves. */
  category: CustomPatternCategory;
  /** Detection strategy. Defaults to "text" for legacy regex-only rules. */
  strategy?: CustomPatternStrategy;
  /** Regex source string (max 512 chars, user-reviewed). Required for text/hybrid. */
  pattern?: string;
  /** Allowed flags: g, i, m only. Required for text/hybrid. */
  flags?: string;
  /** Normalized page-region rule for location/hybrid strategies. */
  location?: LocationRule;
  /** Which capture group holds the sensitive value (0 = full match). */
  captureGroup?: number;
  /** 0..1 — user-set after testing. */
  confidence: number;
  /** Optional nearby-keyword hints (max 10 items, max 40 chars each). */
  contextCues?: string[];
  /** Whether any cue ("any", default) or every cue ("all", for AND rules) must appear nearby. */
  contextCuesMode?: "any" | "all";
  /** Optional length bounds for the captured value. */
  minLength?: number;
  maxLength?: number;
  /** ISO-8601 creation timestamp. Never sent as part of a contribution. */
  createdAt: string;
  /** "local" = wizard-authored. */
  source: "local";
  /** Lifecycle tracking for the optional contribution flow. */
  contributionStatus: ContributionStatus;
  /** Server-assigned ID returned after a successful contribution POST. */
  contributionId?: string;
  /** False for saved drafts that have not yet been explicitly activated. Defaults to true. */
  enabled?: boolean;
  /** Human-auditable plain-language description of what this rule catches. */
  plainLanguageSummary?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Storage keys
// ─────────────────────────────────────────────────────────────────────────────

export const CUSTOM_PATTERNS_KEY = "customPatterns";

// ─────────────────────────────────────────────────────────────────────────────
// Validation constants
// ─────────────────────────────────────────────────────────────────────────────

const MAX_PATTERN_SOURCE = 512;
const MAX_PATTERN_NAME = 80;
const ALLOWED_FLAGS = /^[gim]*$/;
const MAX_CONTEXT_CUES = 10;
const MAX_CUE_LENGTH = 40;
const MAX_PATTERNS = 200;

function isValidFlags(flags: string): boolean {
  return ALLOWED_FLAGS.test(flags) && flags.length <= 4;
}

function isCustomCategory(value: unknown): value is CustomPatternCategory {
  return value === "custom" || isCategory(value);
}

// ─────────────────────────────────────────────────────────────────────────────
// Parser / validator
// ─────────────────────────────────────────────────────────────────────────────

export type ParseCustomPatternResult =
  | { ok: true; pattern: CustomPattern }
  | { ok: false; error: string };

function isLocationRule(value: unknown): value is LocationRule {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<LocationRule>;
  if (v.version !== 1) return false;
  if (v.strategy !== "location") return false;
  if (typeof v.sampleCount !== "number" || !Number.isInteger(v.sampleCount) || v.sampleCount < 3) return false;
  if (typeof v.pageAspectRatio !== "number" || !Number.isFinite(v.pageAspectRatio) || v.pageAspectRatio <= 0) return false;
  if (typeof v.confidence !== "number" || !Number.isFinite(v.confidence)) return false;
  if (v.requiresReview !== true) return false;
  if (typeof v.region !== "object" || v.region === null) return false;
  const r = v.region as Partial<LocationRule["region"]>;
  for (const n of [r.x, r.y, r.width, r.height]) {
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
  }
  if (typeof v.tolerance !== "object" || v.tolerance === null) return false;
  const t = v.tolerance as Partial<LocationRule["tolerance"]>;
  for (const n of [t.center, t.sizeRatio]) {
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
  }
  return true;
}

export function parseCustomPattern(raw: unknown): ParseCustomPatternResult {
  if (!isRecord(raw)) return { ok: false, error: "Not an object" };

  if (typeof raw.id !== "string" || !/^[0-9a-f-]{36}$/.test(raw.id))
    return { ok: false, error: "id must be a UUID string" };

  if (
    typeof raw.name !== "string" ||
    raw.name.length === 0 ||
    raw.name.length > MAX_PATTERN_NAME
  )
    return { ok: false, error: `name must be 1–${MAX_PATTERN_NAME} chars` };

  if (!isCustomCategory(raw.category))
    return { ok: false, error: `Unknown category: ${String(raw.category)}` };

  const strategy: CustomPatternStrategy =
    raw.strategy === "location" || raw.strategy === "hybrid" || raw.strategy === "text"
      ? raw.strategy
      : "text";

  // Location-only rules do not carry a regex; text/hybrid rules do.
  const needsPattern = strategy === "text" || strategy === "hybrid";

  let pattern: string | undefined;
  let flags: string | undefined;
  if (needsPattern) {
    if (
      typeof raw.pattern !== "string" ||
      raw.pattern.length === 0 ||
      raw.pattern.length > MAX_PATTERN_SOURCE
    )
      return {
        ok: false,
        error: `pattern must be 1–${MAX_PATTERN_SOURCE} chars`,
      };
    if (typeof raw.flags !== "string" || !isValidFlags(raw.flags))
      return {
        ok: false,
        error: "flags must contain only g, i, m (no s, u, d, v)",
      };
    try {
      // eslint-disable-next-line security/detect-non-literal-regexp
      new RegExp(raw.pattern, raw.flags);
    } catch {
      return { ok: false, error: "pattern is not a valid regular expression" };
    }
    if (!isSafeRegex(raw.pattern, raw.flags)) {
      return { ok: false, error: "pattern is not safe to execute" };
    }
    pattern = raw.pattern;
    flags = raw.flags;
  } else {
    // Location-only: ignore any supplied pattern/flags.
    pattern = undefined;
    flags = undefined;
  }

  // Validate the location rule shape when present.
  let location: LocationRule | undefined;
  if (raw.location !== undefined) {
    if (!isLocationRule(raw.location)) {
      return { ok: false, error: "location must be a valid location rule" };
    }
    location = raw.location as LocationRule;
  }
  if (strategy === "location" && !location) {
    return { ok: false, error: "location strategy requires a location rule" };
  }
  if (strategy === "hybrid" && (!location || !pattern)) {
    return { ok: false, error: "hybrid strategy requires both a pattern and a location rule" };
  }

  const captureGroup =
    typeof raw.captureGroup === "number" &&
    Number.isInteger(raw.captureGroup) &&
    raw.captureGroup >= 0 &&
    raw.captureGroup <= 9
      ? raw.captureGroup
      : 0;

  if (
    typeof raw.confidence !== "number" ||
    !Number.isFinite(raw.confidence) ||
    raw.confidence < 0 ||
    raw.confidence > 1
  )
    return { ok: false, error: "confidence must be a number between 0 and 1" };

  let contextCues: string[] | undefined;
  if (raw.contextCues !== undefined) {
    if (
      !Array.isArray(raw.contextCues) ||
      raw.contextCues.length > MAX_CONTEXT_CUES ||
      !raw.contextCues.every(
        (c) => typeof c === "string" && c.length > 0 && c.length <= MAX_CUE_LENGTH
      )
    )
      return {
        ok: false,
        error: `contextCues must be up to ${MAX_CONTEXT_CUES} strings of max ${MAX_CUE_LENGTH} chars`,
      };
    contextCues = raw.contextCues as string[];
  }

  let minLength: number | undefined;
  let maxLength: number | undefined;
  if (raw.minLength !== undefined) {
    if (
      typeof raw.minLength !== "number" ||
      !Number.isInteger(raw.minLength) ||
      raw.minLength < 1
    )
      return { ok: false, error: "minLength must be a positive integer" };
    minLength = raw.minLength;
  }
  if (raw.maxLength !== undefined) {
    if (
      typeof raw.maxLength !== "number" ||
      !Number.isInteger(raw.maxLength) ||
      raw.maxLength < 1
    )
      return { ok: false, error: "maxLength must be a positive integer" };
    maxLength = raw.maxLength;
  }
  if (
    minLength !== undefined &&
    maxLength !== undefined &&
    minLength > maxLength
  )
    return { ok: false, error: "minLength must not exceed maxLength" };

  if (typeof raw.createdAt !== "string" || raw.createdAt.length === 0)
    return { ok: false, error: "createdAt must be a non-empty string" };

  if (raw.source !== "local")
    return { ok: false, error: "source must be 'local'" };

  const validStatuses: ContributionStatus[] = [
    "local_only",
    "submitted",
    "under_review",
    "accepted",
    "rejected",
  ];
  const contributionStatus = validStatuses.includes(
    raw.contributionStatus as ContributionStatus
  )
    ? (raw.contributionStatus as ContributionStatus)
    : "local_only";

  const contributionId =
    typeof raw.contributionId === "string" &&
    raw.contributionId.length > 0 &&
    raw.contributionId.length <= 128
      ? raw.contributionId
      : undefined;

  const contextCuesMode =
    raw.contextCuesMode === "all" || raw.contextCuesMode === "any" ? raw.contextCuesMode : undefined;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : undefined;
  const plainLanguageSummary =
    typeof raw.plainLanguageSummary === "string" && raw.plainLanguageSummary.length > 0 && raw.plainLanguageSummary.length <= 280
      ? raw.plainLanguageSummary
      : undefined;

  return {
    ok: true,
    pattern: {
      id: raw.id,
      name: raw.name,
      category: raw.category as CustomPatternCategory,
      strategy,
      ...(pattern !== undefined ? { pattern } : {}),
      ...(flags !== undefined ? { flags } : {}),
      ...(location !== undefined ? { location } : {}),
      captureGroup,
      confidence: raw.confidence,
      ...(contextCues ? { contextCues } : {}),
      ...(contextCuesMode ? { contextCuesMode } : {}),
      ...(minLength !== undefined ? { minLength } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      createdAt: raw.createdAt,
      source: raw.source,
      contributionStatus,
      ...(contributionId ? { contributionId } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(plainLanguageSummary ? { plainLanguageSummary } : {}),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Contribution payload — strips identity + timestamps, NEVER includes examples
// ─────────────────────────────────────────────────────────────────────────────

export interface ContributionPayload {
  name: string;
  category: CustomPatternCategory;
  pattern: string;
  flags: string;
  captureGroup: number;
  confidence: number;
  contextCues?: string[];
  minLength?: number;
  maxLength?: number;
}

/**
 * Build the payload that may be sent to GovernWorld for rule review.
 *
 * The `id`, `createdAt`, and `source` fields are stripped. The wizard's example
 * text is held in memory only and is never part of `CustomPattern`, so it cannot
 * appear here.
 */
export function buildContributionPayload(
  pattern: CustomPattern
): ContributionPayload {
  const payload: ContributionPayload = {
    name: pattern.name,
    category: pattern.category,
    pattern: pattern.pattern!,
    flags: pattern.flags!,
    captureGroup: pattern.captureGroup ?? 0,
    confidence: pattern.confidence,
  };
  if (pattern.contextCues) payload.contextCues = pattern.contextCues;
  if (pattern.minLength !== undefined) payload.minLength = pattern.minLength;
  if (pattern.maxLength !== undefined) payload.maxLength = pattern.maxLength;
  return payload;
}

// ─────────────────────────────────────────────────────────────────────────────
// Chrome storage helpers
// ─────────────────────────────────────────────────────────────────────────────

export async function loadCustomPatterns(): Promise<CustomPattern[]> {
  const raw = await chrome.storage.local.get(CUSTOM_PATTERNS_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const arr = raw[CUSTOM_PATTERNS_KEY];
  if (!Array.isArray(arr)) return [];
  const valid: CustomPattern[] = [];
  for (const item of arr) {
    const result = parseCustomPattern(item);
    if (result.ok) valid.push(result.pattern);
  }
  return valid;
}

export async function saveCustomPatterns(
  patterns: CustomPattern[]
): Promise<void> {
  // Hard cap to prevent storage quota exhaustion.
  const capped = patterns.slice(0, MAX_PATTERNS);
  await chrome.storage.local.set({ [CUSTOM_PATTERNS_KEY]: capped });
}

export async function saveCustomPattern(pattern: CustomPattern): Promise<CustomPattern[]> {
  const existing = await loadCustomPatterns();
  const idx = existing.findIndex((p) => p.id === pattern.id);
  if (idx >= 0) {
    // eslint-disable-next-line security/detect-object-injection
    existing[idx] = pattern;
  } else {
    existing.push(pattern);
  }
  await saveCustomPatterns(existing);
  return existing;
}

export async function deleteCustomPattern(id: string): Promise<CustomPattern[]> {
  const existing = await loadCustomPatterns();
  const filtered = existing.filter((p) => p.id !== id);
  await saveCustomPatterns(filtered);
  return filtered;
}
