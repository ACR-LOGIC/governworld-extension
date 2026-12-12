// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { Rect } from "./types.js";

/**
 * Mask-unit model (Item 3 parity): one selected finding is ONE mask unit,
 * however many geometry rects its occurrence spans. A name split across
 * inline elements (`<span>Elena</span> <span>Torres</span>`) or OCR tokens
 * yields one rect per segment/token; painting each as its own mask made
 * the page show 5 black boxes for 3 protected findings. Same-line rects
 * coalesce into their union box; a wrapped (multi-line) occurrence keeps
 * one sub-rect per line — a single union box would paint over the
 * unrelated text between the lines — but the sub-rects stay grouped as
 * the one unit the finding counts as, and deselecting the finding
 * removes every sub-rect. Page overlay and document redaction share
 * this coalescing so both surfaces count the same way.
 */
export function coalesceMaskRects(rects: readonly Rect[]): Rect[] {
  const valid = rects.filter(
    (r) =>
      Number.isFinite(r.x) &&
      Number.isFinite(r.y) &&
      Number.isFinite(r.width) &&
      Number.isFinite(r.height) &&
      r.width > 0 &&
      r.height > 0
  );
  if (valid.length <= 1) return valid.map((r) => ({ ...r }));
  const sorted = [...valid].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Rect[] = [];
  for (const rect of sorted) {
    const line = lines.find((l) => {
      const overlap = Math.min(l.y + l.height, rect.y + rect.height) - Math.max(l.y, rect.y);
      return overlap >= Math.min(l.height, rect.height) / 2;
    });
    if (!line) {
      lines.push({ ...rect });
      continue;
    }
    const x = Math.min(line.x, rect.x);
    const y = Math.min(line.y, rect.y);
    line.width = Math.max(line.x + line.width, rect.x + rect.width) - x;
    line.height = Math.max(line.y + line.height, rect.y + rect.height) - y;
    line.x = x;
    line.y = y;
  }
  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Union bounding box of a mask unit's sub-rects (the unit's own geometry). */
export function maskUnitBounds(rects: readonly Rect[]): Rect | null {
  const valid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (valid.length === 0) return null;
  const x = Math.min(...valid.map((r) => r.x));
  const y = Math.min(...valid.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...valid.map((r) => r.x + r.width)) - x,
    height: Math.max(...valid.map((r) => r.y + r.height)) - y,
  };
}
