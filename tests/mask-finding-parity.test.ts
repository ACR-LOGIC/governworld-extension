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
import { coalesceMaskRects } from "../src/shared/maskUnits.js";
import { detectCustomProfileEntries } from "../src/shared/nameProfiles.js";
import { detectTableLabeledNames } from "../src/content/detectors/nameScanner.js";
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

function setupEnv(stored: Record<string, unknown> = {}, opts: { wrappedSplit?: boolean } = {}): Env {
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
    // Wrapped-split mode: the lone "Torres" segment sits on the next line,
    // so its finding paints two line sub-rects inside one mask unit.
    const segText = (this.startContainer?.textContent ?? "").trim();
    const y = opts.wrappedSplit && segText === "Torres" ? 40 : 10;
    const rect = { x: 10, y, width: 120, height: 18, top: y, left: 10, right: 130, bottom: y + 18, toJSON: () => ({}) } as DOMRect;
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

function maskUnits(env: Env): Element[] {
  const host = document.querySelector("[data-gw-scan-overlay]");
  const shadow = host ? env.shadows.get(host) : undefined;
  return shadow ? Array.from(shadow.querySelectorAll('[data-kind="mask"]')) : [];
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

  it("split-span roster: 3 findings paint 3 mask units, deselect removes exactly its unit", async () => {
    document.body.innerHTML =
      "<main><p>Patient: <span>Elena</span> <span>Torres</span></p>" +
      "<p>Patient: Elena Torres</p><p>Elena Torres returned.</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r6", sessionId: "s6", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(3);
    expect(findings.every((f) => f.selected)).toBe(true);
    // Not 5: the split-span occurrence is one mask unit, not one box
    // per segment rect.
    expect(maskUnits(env)).toHaveLength(3);
    expect(countSummary(findings)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });

    await env.dispatch({
      type: "APPLY_MASKS", requestId: "r6b", sessionId: "s6",
      findingIds: findings.slice(1).map((f) => f.id),
    });
    expect(maskUnits(env)).toHaveLength(2);
    await env.dispatch({
      type: "APPLY_MASKS", requestId: "r6c", sessionId: "s6", findingIds: [],
    });
    expect(maskUnits(env)).toHaveLength(0);
  });

  it("wrapped split-span name: per-line sub-rects grouped as one mask unit", async () => {
    document.body.innerHTML =
      "<main><p>Patient: <span>Elena</span> <span>Torres</span></p>" +
      "<p>Patient: Elena Torres</p><p>Elena Torres returned.</p></main>";
    env = setupEnv({}, { wrappedSplit: true });
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r7", sessionId: "s7", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(3);
    const units = maskUnits(env);
    expect(units).toHaveLength(3);
    const grouped = units.filter((u) => u.classList.contains("gw-ov-unit"));
    expect(grouped).toHaveLength(1);
    expect(grouped[0].querySelectorAll(".gw-ov-sub")).toHaveLength(2);
    const splitFinding = findings.reduce((a, b) => (a.startOffset <= b.startOffset ? a : b));
    expect(grouped[0].getAttribute("data-finding-id")).toBe(splitFinding.id);
    expect(countSummary(findings)).toMatchObject({ detected: 3, protectedCount: 3, unprotected: 0 });

    // Deselecting the wrapped finding removes both sub-rects with it.
    await env.dispatch({
      type: "APPLY_MASKS", requestId: "r7b", sessionId: "s7",
      findingIds: findings.filter((f) => f.id !== splitFinding.id).map((f) => f.id),
    });
    expect(maskUnits(env)).toHaveLength(2);
    const host = document.querySelector("[data-gw-scan-overlay]");
    const shadow = host ? env.shadows.get(host) : undefined;
    expect(shadow?.querySelectorAll(".gw-ov-sub")).toHaveLength(0);
  });

  it("attr duplicate of a masked DOM value does not double-count as unprotected", async () => {
    document.body.innerHTML =
      '<main><p title="Patient: Elena Torres">Patient: Elena Torres</p>' +
      "<p>Elena Torres returned.</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r8", sessionId: "s8", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(2);
    expect(findings.some((f) => f.source === "attr")).toBe(false);
    expect(maskUnits(env)).toHaveLength(2);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });
  });

  it("attr value with no DOM finding stays as a real unprotected exposure", async () => {
    document.body.innerHTML =
      '<main><p title="Patient: Maria Garcia">Clinic hours are posted.</p></main>';
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r9", sessionId: "s9", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(1);
    expect(findings[0].source).toBe("attr");
    expect(maskUnits(env)).toHaveLength(0);
    expect(countSummary(findings)).toMatchObject({ detected: 1, protectedCount: 0, unprotected: 1 });
  });

  it("split-span name in a header table is caught by profile and table-label passes", async () => {
    document.body.innerHTML =
      "<table><tr><th>Patient Name</th><th>Status</th></tr>" +
      "<tr><td><span>Maria</span>\n<span>Garcia</span></td><td>Active</td></tr></table>";
    env = setupEnv({
      customNameProfiles: [
        {
          id: "prof2",
          name: "Roster",
          mode: "always",
          schedule: null,
          enabled: true,
          entries: [{ value: "Maria Garcia", type: "person", action: "mask" }],
        },
      ],
    });
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "r10", sessionId: "s10", mode: "local", settings: settings(),
    });
    const findings = scanFindings(env);
    expect(findings).toHaveLength(1);
    expect(findings[0].selected).toBe(true);
    expect(maskUnits(env)).toHaveLength(1);
    expect(countSummary(findings)).toMatchObject({ detected: 1, protectedCount: 1, unprotected: 0 });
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

  it("wide-gap same-line name coalesces to one rect: 2 findings, 2 painted rects", () => {
    // Wide token gap (justified/table layout): same mask-unit model as
    // the page — one occurrence on one line is one union rect, so
    // painted rects count like findings instead of 3 rects / 2 findings.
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
    expect(findings[0].rects).toHaveLength(1);
    expect(findings[0].rects[0]).toMatchObject({ x: 20, width: 242 });
    expect(findings[1].rects).toHaveLength(1);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });
  });

  it("wrapped name keeps per-line sub-rects of one finding; deselect removes both", () => {
    const tokens: OcrToken[] = [
      { text: "Elena", confidence: 96, lineIndex: 0, bbox: { x: 20, y: 20, width: 35, height: 14 } },
      { text: "Torres", confidence: 96, lineIndex: 1, bbox: { x: 20, y: 40, width: 42, height: 14 } },
      { text: "arrived.", confidence: 96, lineIndex: 1, bbox: { x: 68, y: 40, width: 56, height: 14 } },
      { text: "Elena", confidence: 96, lineIndex: 2, bbox: { x: 20, y: 60, width: 35, height: 14 } },
      { text: "Torres", confidence: 96, lineIndex: 2, bbox: { x: 61, y: 60, width: 42, height: 14 } },
      { text: "left.", confidence: 96, lineIndex: 2, bbox: { x: 109, y: 60, width: 35, height: 14 } },
    ];
    const page: OcrPageResult = {
      pageIndex: 0, widthPx: 800, heightPx: 600, tokens, fullText: assembleOcrText(tokens),
    };
    const findings = findingsFromOcrPages([page], ["possible_name"]);
    expect(findings).toHaveLength(2);
    // One finding, two line sub-rects — counted once as protected.
    expect(findings[0].rects).toHaveLength(2);
    expect(findings[1].rects).toHaveLength(1);
    expect(countSummary(findings)).toMatchObject({ detected: 2, protectedCount: 2, unprotected: 0 });
    const paintedRects = (selectedIds: Set<string>) =>
      findings.filter((f) => selectedIds.has(f.id)).reduce((n, f) => n + f.rects.length, 0);
    expect(paintedRects(new Set(findings.map((f) => f.id)))).toBe(3);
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

  it("review hit partially overlapping a detected name merges by union, widest span, protection kept", () => {
    const text = "Patient: Elena Torres Garcia";
    const merged = mergeUserEntryMatches(text, base, [
      { category: "custom" as const, confidence: 0.7, value: "Elena Torres Garcia", start: 9, end: 28, action: "review" as const, reviewOnly: true },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ start: 9, end: 28, value: "Elena Torres Garcia", reviewOnly: false });
  });

  it("review hit partially overlapping only review matches stays review-only", () => {
    const text = "Patient: Elena Torres Garcia";
    const merged = mergeUserEntryMatches(text, [
      { category: "possible_name" as const, confidence: 0.55, value: "Elena", start: 9, end: 14, reviewOnly: true },
    ], [
      { category: "custom" as const, confidence: 0.7, value: "Elena Torres", start: 9, end: 21, action: "review" as const, reviewOnly: true },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ start: 9, end: 21, reviewOnly: true });
  });
});

describe("coalesceMaskRects", () => {
  it("same-line rects union; wrapped lines stay separate sub-rects; invalid dropped", () => {
    expect(coalesceMaskRects([
      { x: 10, y: 10, width: 40, height: 18 },
      { x: 60, y: 11, width: 50, height: 18 },
    ])).toEqual([{ x: 10, y: 10, width: 100, height: 19 }]);
    expect(coalesceMaskRects([
      { x: 10, y: 10, width: 40, height: 18 },
      { x: 10, y: 40, width: 50, height: 18 },
      { x: 0, y: 0, width: 0, height: 10 },
    ])).toHaveLength(2);
  });
});

describe("whitespace-normalized profile/table matching", () => {
  const profile = [{
    id: "prof-ws",
    name: "Roster",
    mode: "always" as const,
    schedule: null,
    enabled: true,
    entries: [{ value: "Maria Garcia", type: "person" as const, action: "mask" as const }],
  }];

  it("profile entry matches across segment newline and extra spaces", () => {
    expect(detectCustomProfileEntries("Maria\nGarcia", profile as never)).toHaveLength(1);
    expect(detectCustomProfileEntries("Maria   Garcia", profile as never)).toHaveLength(1);
    expect(detectCustomProfileEntries("Maria Garcia", profile as never)).toHaveLength(1);
  });

  it("false-positive guard: intervening words or longer names never match", () => {
    expect(detectCustomProfileEntries("Maria X Garcia", profile as never)).toHaveLength(0);
    expect(detectCustomProfileEntries("Mariana Garcia", profile as never)).toHaveLength(0);
    expect(detectCustomProfileEntries("Maria Garcias", profile as never)).toHaveLength(0);
    expect(detectCustomProfileEntries("Garcia, Maria", profile as never)).toHaveLength(0);
  });

  it("table-label pass reads a split-span cell under a header", () => {
    document.body.innerHTML =
      "<table><tr><th>Patient\nName</th><th>Status</th></tr>" +
      "<tr><td><span>Maria</span>\n<span>Garcia</span></td><td>Active</td></tr></table>";
    const hits = detectTableLabeledNames(document);
    expect(hits.map((h) => h.value)).toContain("Maria Garcia");
    document.body.innerHTML = "";
  });
});
