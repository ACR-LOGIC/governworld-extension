// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
//
// Mask/finding parity (Dec 11 release blocker): every painted mask maps to
// exactly one reviewable finding, deselecting a finding removes its mask(s),
// and countSummary agrees with what is painted.
//
// Verified before the fix: repeated always-scan names alone were already
// 3 occurrences -> 3 findings -> 3 masks on page and document. The break was
// overlapping detections on the page: Priority Item hits pushed unmerged, so
// a priority name that was also a detected name produced 6 findings and 6
// stacked masks for 3 occurrences (countSummary claimed 6 protected), and
// deselecting either duplicate left the other mask over the occurrence.
// Custom profile hits were only checked against base detector matches, so a
// profile name duplicating a bare-name finding stacked the same way.
// Same-origin frame text and mutation-rescan deltas also ran fewer layers
// than the top document (frame: no bare/profile/priority; mutation: no
// Priority Items), so a name there could be missed entirely.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_CATEGORIES } from "../src/shared/settings.js";
import { countSummary } from "../src/shared/scanTruth.js";
import { mergeUserEntryMatches } from "../src/shared/priorityItems.js";
import {
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import { assembleOcrText } from "../src/document-pipeline/offsets.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";
import type { Finding } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadRealDictionaries(): void {
  const raw = JSON.parse(readFileSync(join(extRoot, "vendor/name-dictionaries.json"), "utf8")) as {
    first: string;
    last: string;
  };
  setNameDictionariesFromPayload(raw.first, raw.last);
}

const PRIORITY_NAME = {
  id: "p1",
  label: "Patient",
  value: "Elena Torres",
  enabled: true,
  matchMode: "exact",
  action: "mask",
};

// ── Page harness (same shape as tests/ux-truth-a2a3a4b7.test.ts) ────────────

interface Env {
  sent: Array<Record<string, unknown>>;
  shadows: Map<Element, ShadowRoot>;
  dispatch: (msg: unknown) => Promise<unknown>;
  restore: () => void;
}

function setupEnv(stored: Record<string, unknown> = {}): Env {
  delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
  const sent: Array<Record<string, unknown>> = [];
  const shadows = new Map<Element, ShadowRoot>();
  const listeners: Array<(m: unknown, s: unknown, r: (v?: unknown) => void) => boolean | void> = [];

  const origAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
    const root = origAttach.call(this, init);
    shadows.set(this, root);
    return root;
  };
  const origRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = function (): DOMRectList {
    const rect = { x: 10, y: 10, width: 120, height: 18, top: 10, left: 10, right: 130, bottom: 28, toJSON: () => ({}) } as DOMRect;
    const list = [rect] as unknown as DOMRectList & { item: (i: number) => DOMRect | null };
    list.item = (i: number) => (i === 0 ? rect : null);
    return list;
  };
  const prevChrome = (globalThis as Record<string, unknown>).chrome;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "test-extension-id",
      onMessage: {
        addListener: (fn: (typeof listeners)[number]) => listeners.push(fn),
        removeListener: () => undefined,
      },
      sendMessage: (msg: Record<string, unknown>) => {
        sent.push(msg);
        return Promise.resolve({ ok: true });
      },
    },
    storage: {
      local: {
        get: vi.fn(async (key: string | string[]) => {
          const keys = Array.isArray(key) ? key : [key];
          const out: Record<string, unknown> = {};
          for (const k of keys) out[k] = stored[k];
          return out;
        }),
        set: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
  return {
    sent,
    shadows,
    dispatch: (msg) =>
      new Promise((resolve) => {
        listeners[listeners.length - 1]?.(msg, { id: "test-extension-id" }, resolve);
      }),
    restore: () => {
      Element.prototype.attachShadow = origAttach;
      Range.prototype.getClientRects = origRects;
      (globalThis as Record<string, unknown>).chrome = prevChrome;
      delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    },
  };
}

function settings(extra: Record<string, unknown> = {}) {
  return {
    enabledCategories: [...ALL_CATEGORIES],
    maxVisibleChars: 250_000,
    maxNodeChars: 20_000,
    maskPlaceholders: false,
    sessionTimeoutMs: 900_000,
    alwaysScanNames: true,
    ...extra,
  };
}

function maskLabels(env: Env): string[] {
  const host = document.querySelector("[data-gw-scan-overlay]");
  if (!host) return [];
  const shadow = env.shadows.get(host);
  if (!shadow) return [];
  return Array.from(shadow.querySelectorAll('[data-kind="mask"]')).map(
    (el) => el.getAttribute("data-label") || ""
  );
}

function scanFindings(env: Env): Finding[] {
  const res = env.sent.filter((m) => m.type === "SCAN_RESULT").at(-1);
  if (!res) throw new Error("missing SCAN_RESULT");
  return (res as unknown as { findings: Finding[] }).findings;
}

describe("mask/finding parity: page", () => {
  let env: Env | null = null;
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.resetModules();
    loadRealDictionaries();
  });
  afterEach(() => {
    env?.restore();
    env = null;
    document.body.innerHTML = "";
    resetNameDictionariesForTests(false);
  });

  it("3 repeated name occurrences -> 3 findings, 3 masks, counts agree; rescan does not accumulate", async () => {
    document.body.innerHTML =
      "<main><p>Patient: Elena Torres</p><p>Patient: Elena Torres</p><p>Elena Torres returned.</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r1", sessionId: "s1", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => f.selected)).toBe(true);
    expect(maskLabels(env)).toHaveLength(3);
    expect(countSummary(findings)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });

    // Second pass / rescan: same parity, no accumulation.
    env.sent.length = 0;
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r2", sessionId: "s2", mode: "local", settings: settings(),
    });
    expect(scanFindings(env)).toHaveLength(3);
    expect(maskLabels(env)).toHaveLength(3);
  });

  it("priority name overlapping detected names: one finding/mask per occurrence, deselect removes that mask", async () => {
    document.body.innerHTML =
      "<main><p>Patient: Elena Torres</p><p>Elena Torres returned.</p><p>Elena Torres left.</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r3", sessionId: "s3", mode: "local",
      settings: settings({ priorityItemsEnabled: true, priorityItems: [PRIORITY_NAME] }),
    });
    const findings = scanFindings(env);
    // Not 6: the priority hit and the name hit over one occurrence are one
    // reviewable finding, so counts cannot double-count the overlap.
    expect(findings).toHaveLength(3);
    expect(maskLabels(env)).toHaveLength(3);
    expect(countSummary(findings)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });

    // Deselecting one finding removes exactly its mask; the other two stay.
    const keep = findings.slice(1).map((f) => f.id);
    await env.dispatch({
      type: "APPLY_MASKS", requestId: "r3b", sessionId: "s3", findingIds: keep,
    });
    expect(maskLabels(env)).toHaveLength(2);

    // Deselecting all removes every mask — no orphan mask without a finding.
    await env.dispatch({
      type: "APPLY_MASKS", requestId: "r3c", sessionId: "s3", findingIds: [],
    });
    expect(maskLabels(env)).toHaveLength(0);
  });

  it("custom profile name overlapping bare-name findings does not stack a second mask", async () => {
    document.body.innerHTML = "<main><p>Elena Torres arrived.</p><p>Elena Torres left.</p></main>";
    env = setupEnv({
      customNameProfiles: [
        {
          id: "prof1",
          name: "Clinic",
          mode: "always",
          schedule: null,
          enabled: true,
          entries: [{ value: "Elena Torres", type: "person", action: "mask" }],
        },
      ],
    });
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r4", sessionId: "s4", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(2);
    expect(maskLabels(env)).toHaveLength(2);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });
  });

  it("mutation rescan: a priority name introduced after the scan gets one finding and one mask", async () => {
    document.body.innerHTML = "<main id=\"root\"><p>Patient: Elena Torres</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r5", sessionId: "s5", mode: "local",
      settings: settings({ priorityItemsEnabled: true, priorityItems: [PRIORITY_NAME] }),
    });
    expect(scanFindings(env)).toHaveLength(1);
    expect(maskLabels(env)).toHaveLength(1);

    const added = document.createElement("p");
    added.textContent = "Elena Torres returned.";
    document.getElementById("root")?.appendChild(added);
    await new Promise((r) => setTimeout(r, 600));

    const findings = scanFindings(env);
    expect(findings).toHaveLength(2);
    expect(maskLabels(env)).toHaveLength(2);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });
  });
});

// ── Document parity ─────────────────────────────────────────────────────────

/** Word tokens with realistic spacing (one rect per name). */
function wordPage(text: string): OcrPageResult {
  const tokens: OcrToken[] = [];
  text.split("\n").forEach((line, li) => {
    let x = 20;
    line.split(" ").filter(Boolean).forEach((w) => {
      const width = Math.max(12, w.length * 7);
      tokens.push({
        text: w,
        confidence: 96,
        lineIndex: li,
        bbox: { x, y: 20 + li * 20, width, height: 14 },
      });
      x += width + 6;
    });
  });
  return { pageIndex: 0, widthPx: 1200, heightPx: 600, tokens, fullText: assembleOcrText(tokens) };
}

describe("mask/finding parity: documents (always-scan names)", () => {
  beforeEach(() => loadRealDictionaries());
  afterEach(() => resetNameDictionariesForTests(false));

  it("3 repeated occurrences -> 3 findings, 3 painted rects, counts agree", () => {
    const page = wordPage("Elena Torres arrived. Elena Torres left. Elena Torres returned.");
    const findings = findingsFromOcrPages([page], ["possible_name"]);
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => f.selected)).toBe(true);
    expect(findings.reduce((n, f) => n + f.rects.length, 0)).toBe(3);
    expect(countSummary(findings)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });
  });

  it("priority overlap and focused second pass do not duplicate findings", () => {
    const page = wordPage("Elena Torres arrived. Elena Torres left. Elena Torres returned.");
    const withPriority = findingsFromOcrPages([page], ["possible_name"], undefined, {
      priorityItems: [PRIORITY_NAME as never],
    });
    expect(withPriority).toHaveLength(3);
    expect(withPriority.reduce((n, f) => n + f.rects.length, 0)).toBe(3);

    const focused = findingsFromOcrPages([page], ["possible_name"], undefined, {
      focusedNameScan: true,
    });
    expect(focused).toHaveLength(3);
    expect(countSummary(focused)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });
  });

  it("a name split into two rects is one finding: counts say 2 protected for 3 painted rects, deselect removes both rects", () => {
    // Wide token gap (justified/table layout): the first occurrence paints
    // two rects, the second one rect — 3 painted rects, 2 findings. The
    // model is explicit: one finding per occurrence, countSummary counts
    // occurrences, and deselecting the split finding removes both its rects.
    const tokens: OcrToken[] = [
      { text: "Elena", confidence: 96, lineIndex: 0, bbox: { x: 20, y: 20, width: 35, height: 14 } },
      { text: "Torres", confidence: 96, lineIndex: 0, bbox: { x: 220, y: 20, width: 42, height: 14 } },
      { text: "arrived.", confidence: 96, lineIndex: 0, bbox: { x: 280, y: 20, width: 56, height: 14 } },
      { text: "Elena", confidence: 96, lineIndex: 1, bbox: { x: 20, y: 40, width: 35, height: 14 } },
      { text: "Torres", confidence: 96, lineIndex: 1, bbox: { x: 61, y: 40, width: 42, height: 14 } },
      { text: "left.", confidence: 96, lineIndex: 1, bbox: { x: 109, y: 40, width: 35, height: 14 } },
    ];
    const page: OcrPageResult = {
      pageIndex: 0, widthPx: 800, heightPx: 600, tokens, fullText: assembleOcrText(tokens),
    };
    const findings = findingsFromOcrPages([page], ["possible_name"]);
    expect(findings).toHaveLength(2);
    expect(findings[0].rects).toHaveLength(2);
    expect(findings[1].rects).toHaveLength(1);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });

    const paintedRects = (selectedIds: Set<string>) =>
      findings.filter((f) => selectedIds.has(f.id)).reduce((n, f) => n + f.rects.length, 0);
    expect(paintedRects(new Set(findings.map((f) => f.id)))).toBe(3);
    // Deselect the split finding: both of its rects go, the other stays.
    expect(paintedRects(new Set([findings[1].id]))).toBe(1);
    expect(paintedRects(new Set())).toBe(0);
  });
});

// ── Merge unit ──────────────────────────────────────────────────────────────

describe("mergeUserEntryMatches", () => {
  const base = [
    { category: "possible_name" as const, confidence: 0.85, value: "Elena Torres", start: 9, end: 21 },
  ];

  it("mask hit over the same span replaces it instead of stacking", () => {
    const merged = mergeUserEntryMatches("Patient: Elena Torres", base, [
      { category: "custom" as const, confidence: 0.98, value: "Elena Torres", start: 9, end: 21, action: "mask" as const },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ start: 9, end: 21, category: "custom" });
  });

  it("mask hit partially overlapping unions the span (no sub-span left visible)", () => {
    const merged = mergeUserEntryMatches("Patient: Elena Torres", [
      { category: "possible_name" as const, confidence: 0.55, value: "Elena", start: 9, end: 14 },
    ], [
      { category: "possible_name" as const, confidence: 0.92, value: "Elena Torres", start: 9, end: 21, action: "mask" as const },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ start: 9, end: 21, value: "Elena Torres" });
  });

  it("review hit already covered is dropped; uncovered review hit is kept", () => {
    const covered = mergeUserEntryMatches("Patient: Elena Torres", base, [
      { category: "custom" as const, confidence: 0.7, value: "Elena Torres", start: 9, end: 21, action: "review" as const },
    ]);
    expect(covered).toHaveLength(1);

    const uncovered = mergeUserEntryMatches("Patient: Elena Torres", [], [
      { category: "custom" as const, confidence: 0.7, value: "Elena Torres", start: 9, end: 21, action: "review" as const },
    ]);
    expect(uncovered).toHaveLength(1);
    expect(uncovered[0]).toMatchObject({ start: 9, end: 21 });
  });
});
