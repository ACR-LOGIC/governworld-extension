// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Bounded local in-memory maps/records keyed by internal IDs; no prototype mutation or untrusted sink. */

import type { RawMatch } from "../content/detect.js";

export type PriorityMatchMode = "exact" | "partial";
export type PriorityAction = "mask" | "review";

export interface PriorityItem {
  id: string;
  label: string;
  value: string;
  enabled: boolean;
  matchMode: PriorityMatchMode;
  action: PriorityAction;
}

interface NormalizedText {
  value: string;
  starts: number[];
  ends: number[];
}

function normalizePart(value: string): string {
  // NFKC first so fullwidth forms ("ｊｏｓｅ") collapse to ASCII, then strip
  // accents (NFD + drop combining marks) and lowercase so an accented stored
  // value ("José") matches its plain-text form ("JOSE" / "jose") and vice
  // versa, mirroring foldTokenForDict in nameScanner.ts.
  return value
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
}

function normalizeWithMap(value: string): NormalizedText {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace = false;
  let pendingStart = 0;
  let pendingEnd = 0;
  let sourceOffset = 0;
  for (const sourceChar of value) {
    const start = sourceOffset;
    sourceOffset += sourceChar.length;
    const normalized = normalizePart(sourceChar);
    if (/^\s+$/.test(normalized)) {
      if (chars.length > 0) {
        pendingSpace = true;
        pendingStart = pendingStart || start;
        pendingEnd = sourceOffset;
      }
      continue;
    }
    if (pendingSpace) {
      chars.push(" ");
      starts.push(pendingStart);
      ends.push(pendingEnd);
      pendingSpace = false;
      pendingStart = 0;
      pendingEnd = 0;
    }
    for (const normalizedChar of normalized) {
      chars.push(normalizedChar);
      starts.push(start);
      ends.push(sourceOffset);
    }
  }
  return { value: chars.join(""), starts, ends };
}

function isBoundaryCharacter(value: string | undefined): boolean {
  return value === undefined || !/[\p{L}\p{M}\d_]/u.test(value);
}

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A stored account-style value is a digit sequence, however the user grouped
 * it ("1234 5678 9012", "1234-5678-9012", or ungrouped). Documents and pasted
 * text group the same number differently, so matching must be over the digit
 * sequence with optional single separators between digits — otherwise the
 * same account slips past because a space became a dash. At least six digits
 * are required so short numeric values keep literal matching.
 */
function digitSequencePattern(normalizedValue: string): string | null {
  if (!/^\d[\d .\-]*\d$/.test(normalizedValue)) return null;
  const digits = normalizedValue.replace(/\D/g, "");
  if (digits.length < 6) return null;
  return digits.split("").join("(?: ?[-.] ?| )?");
}

/** True when the character before/after a digit-sequence match continues the number. */
function continuesDigitSequence(text: string, index: number, direction: -1 | 1): boolean {
  const ch = text[index];
  if (ch === undefined) return false;
  if (/[\p{L}\p{M}\d_]/u.test(ch)) return true;
  if (ch === " " || ch === "-" || ch === ".") {
    // A separator only continues the number when a digit sits beyond it
    // (allowing the spaced-dash shape "1234 - 5678").
    let j = index + direction;
    if (text[j] === " " && (ch === "-" || ch === ".")) j += direction;
    const beyond = text[j];
    return beyond !== undefined && /\d/.test(beyond);
  }
  return false;
}

/**
 * Deterministic local matching for user-owned values. The returned offsets are
 * in the original text, while matching is performed against normalized text.
 */
export function detectPriorityItems(text: string, items: readonly PriorityItem[]): Array<RawMatch & { priorityItemId: string; priorityAction: PriorityAction }> {
  if (!text || items.length === 0) return [];
  const normalizedText = normalizeWithMap(text);
  const results: Array<RawMatch & { priorityItemId: string; priorityAction: PriorityAction }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.enabled) continue;
    const normalizedValue = normalizeWithMap(item.value.trim()).value;
    if (normalizedValue.length < 2) continue;
    const digitPattern = digitSequencePattern(normalizedValue);
    const pattern = digitPattern ?? (item.matchMode === "partial" ? escaped(normalizedValue) : `(?<![\\p{L}\\p{M}\\d_])${escaped(normalizedValue)}(?![\\p{L}\\p{M}\\d_])`);
    // eslint-disable-next-line security/detect-non-literal-regexp
    const matcher = new RegExp(pattern, "gu");
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(normalizedText.value)) !== null) {
      const normalizedStart = match.index;
      const normalizedEnd = normalizedStart + match[0].length;
      if (item.matchMode === "partial" && match[0].length < 3) continue;
      if (digitPattern) {
        if (continuesDigitSequence(normalizedText.value, normalizedStart - 1, -1) || continuesDigitSequence(normalizedText.value, normalizedEnd, 1)) continue;
      } else if (item.matchMode === "partial" && (!isBoundaryCharacter(normalizedText.value[normalizedStart - 1]) || !isBoundaryCharacter(normalizedText.value[normalizedEnd]))) continue;
      const start = normalizedText.starts[normalizedStart];
      const end = normalizedText.ends[normalizedEnd - 1];
      const key = `${start}:${end}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          category: "custom",
          confidence: item.action === "review" ? 0.7 : 0.98,
          value: text.slice(start, end),
          start,
          end,
          entityType: "priority_item",
          priorityItemId: item.id,
          priorityAction: item.action,
          reviewOnly: item.action === "review",
        });
      }
      if (match[0].length === 0) matcher.lastIndex += 1;
    }
  }
  return results;
}


export type PriorityMatch = RawMatch & { priorityItemId: string; priorityAction: PriorityAction };

/**
 * Merge user-entry hits (Priority Items, custom name profiles/watchlists)
 * into detector matches without ever shrinking coverage, and without ever
 * stacking a second finding/mask over a span another finding already
 * covers: one occurrence, one reviewable finding, one mask — deselecting
 * that finding removes the mask over the occurrence, and counts never
 * double-count an overlap. A mask-action hit replaces every match it
 * overlaps with the union span: the labelled-account failure was a base
 * detector matching only a sub-span (e.g. the last four digits) and the
 * full priority value then being discarded for overlapping it, leaving the
 * rest visible. A review-action hit fully covered by an existing match
 * is dropped; one that only partially overlaps (review "Elena Torres
 * Garcia" over detected "Elena Torres") merges by union like a mask hit
 * — one occurrence, one finding, widest span wins — instead of stacking
 * a second overlapping finding. The merged finding stays review-only
 * only when every overlapped match was review-only too; if any part was
 * already auto-masked, protection never shrinks to review.
 */
export function mergeUserEntryMatches<T extends RawMatch, H extends RawMatch & { action: "mask" | "review" }>(
  text: string,
  base: readonly T[],
  hits: readonly H[]
): Array<T | H> {
  const merged: Array<T | H> = [...base];
  const ordered = [...hits].sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const hit of ordered) {
    const overlapping = merged.filter((m) => hit.start < m.end && hit.end > m.start);
    if (hit.action === "review") {
      const covered = overlapping.some((m) => m.start <= hit.start && m.end >= hit.end);
      if (covered) continue;
      if (overlapping.length === 0) {
        merged.push(hit);
        continue;
      }
      const start = Math.min(hit.start, ...overlapping.map((m) => m.start));
      const end = Math.max(hit.end, ...overlapping.map((m) => m.end));
      const reviewOnly = overlapping.every((m) => m.reviewOnly === true);
      for (const m of overlapping) merged.splice(merged.indexOf(m), 1);
      merged.push({
        ...hit,
        start,
        end,
        value: text.slice(start, end),
        confidence: Math.max(hit.confidence, ...overlapping.map((m) => m.confidence)),
        action: reviewOnly ? "review" : "mask",
        reviewOnly,
      });
      continue;
    }
    const start = Math.min(hit.start, ...overlapping.map((m) => m.start));
    const end = Math.max(hit.end, ...overlapping.map((m) => m.end));
    for (const m of overlapping) merged.splice(merged.indexOf(m), 1);
    merged.push({
      ...hit,
      start,
      end,
      value: text.slice(start, end),
      confidence: Math.max(hit.confidence, ...overlapping.map((m) => m.confidence)),
      reviewOnly: false,
    });
  }
  return merged.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function mergePriorityMatches<T extends RawMatch>(
  text: string,
  base: readonly T[],
  hits: readonly PriorityMatch[]
): Array<T | PriorityMatch> {
  return mergeUserEntryMatches(
    text,
    base,
    hits.map((hit) => ({ ...hit, action: hit.priorityAction }))
  );
}
