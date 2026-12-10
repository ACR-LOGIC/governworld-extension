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
  return value.normalize("NFKC").toLocaleLowerCase();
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
    const pattern = item.matchMode === "partial" ? escaped(normalizedValue) : `(?<![\\p{L}\\p{M}\\d_])${escaped(normalizedValue)}(?![\\p{L}\\p{M}\\d_])`;
    // eslint-disable-next-line security/detect-non-literal-regexp
    const matcher = new RegExp(pattern, "gu");
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(normalizedText.value)) !== null) {
      const normalizedStart = match.index;
      const normalizedEnd = normalizedStart + match[0].length;
      if (item.matchMode === "partial" && match[0].length < 3) continue;
      if (item.matchMode === "partial" && (!isBoundaryCharacter(normalizedText.value[normalizedStart - 1]) || !isBoundaryCharacter(normalizedText.value[normalizedEnd]))) continue;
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

