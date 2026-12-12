// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_CATEGORIES } from "../src/shared/settings.js";
import { applyCategoryFilter, renderState } from "../src/popup/popup.js";
import type { PopupState } from "../src/shared/types.js";

/**
 * Milestone 6, Items 5+6.
 *
 * Item 5: page-world pushState under a deliberate rescan-on-navigation
 * opt-out was ignored twice — the mutation layer kept re-detecting,
 * repainting, and emitting rescan_* results (which the worker dropped,
 * having cleared its session), while the popup showed honest 0/0 over
 * painted masks. Opt-out navigation must now produce ONE consistent
 * state everywhere: no repaint, no emit, no masks, popup 0/0.
 *
 * Item 6: the shared second-pass panel (names/medical) survived session
 * changes with stale Add & Mask offsets that could mask the wrong text.
 * The panel clears on cleared/scanning/session-change/toggle, and
 * candidates are bound to their sessionId at promote time.
 */

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Captured before the content script patches history.pushState in its
// isolated world: calling the prototype method simulates a page-world
// pushState, which the patch cannot see.
const pageWorldPushState = History.prototype.pushState;

const sent: Array<Record<string, unknown>> = [];
const shadows = new Map<Element, ShadowRoot>();
const listeners: Array<(m: unknown, s: unknown, r: (v?: unknown) => void) => boolean | void> = [];
let origAttach: typeof Element.prototype.attachShadow;
let origRects: typeof Range.prototype.getClientRects;
let prevChrome: unknown;

function dispatch(msg: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    listeners[listeners.length - 1]?.(msg, { id: "test-extension-id" }, resolve);
  });
}

function settings(extra: Record<string, unknown> = {}) {
  return {
    enabledCategories: [...ALL_CATEGORIES],
    maxVisibleChars: 250_000,
    maxNodeChars: 20_000,
    maskPlaceholders: false,
    sessionTimeoutMs: 900_000,
    ...extra,
  };
}

function maskLabels(): string[] {
  const host = document.querySelector("[data-gw-scan-overlay]");
  if (!host) return [];
  const shadow = shadows.get(host);
  if (!shadow) return [];
  return Array.from(shadow.querySelectorAll('[data-kind="mask"]')).map(
    (el) => el.getAttribute("data-label") || ""
  );
}

function rescanEmits(): Array<Record<string, unknown>> {
  return sent.filter(
    (m) => m.type === "SCAN_RESULT" && String(m.requestId).startsWith("rescan_")
  );
}

beforeAll(async () => {
  delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
  origAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
    const root = origAttach.call(this, init);
    shadows.set(this, root);
    return root;
  };
  origRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = function (): DOMRectList {
    const rect = { x: 10, y: 10, width: 120, height: 18, top: 10, left: 10, right: 130, bottom: 28, toJSON: () => ({}) } as DOMRect;
    const list = [rect] as unknown as DOMRectList & { item: (i: number) => DOMRect | null };
    list.item = (i: number) => (i === 0 ? rect : null);
    return list;
  };
  prevChrome = (globalThis as Record<string, unknown>).chrome;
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
    storage: { local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) } },
  };
  document.body.innerHTML = "<p>First page SSN 219-09-1111 here.</p>";
  await import("../src/content/content.js");
});

afterAll(() => {
  Element.prototype.attachShadow = origAttach;
  Range.prototype.getClientRects = origRects;
  (globalThis as Record<string, unknown>).chrome = prevChrome;
  delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
});

describe("Item 5: opt-out pushState navigation state sync (content)", () => {
  it("pushState swap x2 under opt-out: no repaint, no emit, no masks", async () => {
    await dispatch({
      type: "SCAN_PAGE", requestId: "req-optout-1", sessionId: "sess-optout-1", mode: "local",
      settings: settings({ rescanOnNavigation: false }),
    });
    expect(maskLabels().some((l) => l.startsWith("ssn:"))).toBe(true);
    sent.length = 0;

    // Page-world pushState + SPA DOM swap (no hash/popstate for content).
    pageWorldPushState.call(history, {}, "", "#second");
    document.body.innerHTML = "<p>Second page SSN 219-09-2222 visible.</p>";
    await wait(900);
    expect(maskLabels()).toEqual([]);
    expect(rescanEmits()).toEqual([]);
    expect(sent.filter((m) => m.type === "SCAN_RESULT")).toEqual([]);

    // The worker's NAVIGATION_CLEAR for that URL is a harmless no-op now.
    const cleared = (await dispatch({
      type: "NAVIGATION_CLEAR", requestId: "navigation_clear_1", url: window.location.href,
    })) as { ok?: boolean };
    expect(cleared.ok).toBe(true);
    expect(maskLabels()).toEqual([]);

    // Second swap: still nothing repainted or emitted.
    pageWorldPushState.call(history, {}, "", "#third");
    document.body.innerHTML = "<p>Third page SSN 219-09-3333 visible.</p>";
    await wait(900);
    expect(maskLabels()).toEqual([]);
    expect(sent.filter((m) => m.type === "SCAN_RESULT")).toEqual([]);
  });

  it("manual scan after opt-out navigation works; stale NAVIGATION_CLEAR cannot wipe it", async () => {
    document.body.innerHTML =
      "<p>Patient prescribed metformin 500mg BID for type 2 diabetes. SSN 219-09-3333.</p>";
    await dispatch({
      type: "SCAN_PAGE", requestId: "req-optout-2", sessionId: "sess-optout-2", mode: "local",
      settings: settings({ rescanOnNavigation: false, medicalDictionaryEnabled: false, clinicMode: "general" }),
    });
    expect(maskLabels().some((l) => l.startsWith("ssn:"))).toBe(true);

    // A late clear for the URL we already left must not clear this scan.
    const stale = (await dispatch({
      type: "NAVIGATION_CLEAR", requestId: "navigation_clear_stale",
      url: `${window.location.href.split("#")[0]}#second`,
    })) as { ok?: boolean; deduped?: boolean };
    expect(stale.deduped).toBe(true);
    expect(maskLabels().some((l) => l.startsWith("ssn:"))).toBe(true);
  });

  it("rescan-on pushState still rescans via the worker nudge", async () => {
    document.body.innerHTML = "<p>Routine status only.</p>";
    await dispatch({
      type: "SCAN_PAGE", requestId: "req-rescan-on", sessionId: "sess-rescan-on", mode: "local",
      settings: settings({ rescanOnNavigation: true }),
    });
    expect(maskLabels()).toEqual([]);
    sent.length = 0;

    pageWorldPushState.call(history, {}, "", "#rescan-on");
    document.body.innerHTML = "<p>Pushed page SSN 219-09-4444 visible.</p>";
    const nudge = (await dispatch({
      type: "NAVIGATION_RESCAN", requestId: "navigation_nudge_m6", mode: "local",
      url: window.location.href,
      settings: settings({ rescanOnNavigation: true }),
    })) as { ok?: boolean; started?: boolean };
    expect(nudge.started).toBe(true);
    await wait(900);
    expect(maskLabels().some((l) => l.startsWith("ssn:"))).toBe(true);
  });
});

describe("Item 6: stale second-pass candidates (content)", () => {
  it("promote is bound to its session: stale rejected, current works", async () => {
    document.body.innerHTML =
      "<p>Patient prescribed metformin 500mg BID for type 2 diabetes.</p>";
    await dispatch({
      type: "SCAN_PAGE", requestId: "req-med-1", sessionId: "sess-med-1", mode: "local",
      settings: settings({ rescanOnNavigation: false, medicalDictionaryEnabled: false, clinicMode: "general" }),
    });
    const resp = (await dispatch({ type: "SCAN_FOR_MEDICAL_TERMS_PASS" })) as {
      ok?: boolean;
      sessionId?: string;
      candidates?: Array<{ entityType?: string; start: number; end: number; confidence: number }>;
    };
    expect(resp.ok).toBe(true);
    expect(resp.sessionId).toBe("sess-med-1");
    const cand = (resp.candidates ?? [])[0];
    expect(cand).toBeDefined();

    // Wrong / missing session: rejected before any masking.
    for (const bad of ["sess-other", undefined]) {
      const rejected = (await dispatch({
        type: "PROMOTE_MEDICAL_TERM_CANDIDATE", sessionId: bad,
        start: cand.start, end: cand.end, confidence: cand.confidence, entityType: cand.entityType,
      })) as { ok?: boolean };
      expect(rejected.ok).toBe(false);
    }
    const spanRejected = (await dispatch({
      type: "FINDING_ACTION_SPAN_VALUE", sessionId: "sess-other", start: cand.start, end: cand.end,
    })) as { ok?: boolean };
    expect(spanRejected.ok).toBe(false);

    // Current session: works.
    const promoted = (await dispatch({
      type: "PROMOTE_MEDICAL_TERM_CANDIDATE", sessionId: resp.sessionId,
      start: cand.start, end: cand.end, confidence: cand.confidence, entityType: cand.entityType,
    })) as { ok?: boolean };
    expect(promoted.ok).toBe(true);

    // After a rescan (new session, different text at the same offsets),
    // the old panel's promote must not mask whatever sits there now.
    document.body.innerHTML = "<p>Routine quarterly status report for the whole team.</p>";
    await dispatch({
      type: "SCAN_PAGE", requestId: "req-med-2", sessionId: "sess-med-2", mode: "local",
      settings: settings({ rescanOnNavigation: false, medicalDictionaryEnabled: false, clinicMode: "general" }),
    });
    const stalePromote = (await dispatch({
      type: "PROMOTE_MEDICAL_TERM_CANDIDATE", sessionId: resp.sessionId,
      start: cand.start, end: cand.end, confidence: cand.confidence, entityType: cand.entityType,
    })) as { ok?: boolean };
    expect(stalePromote.ok).toBe(false);
    const staleName = (await dispatch({
      type: "PROMOTE_NAME_CANDIDATE", sessionId: resp.sessionId,
      start: cand.start, end: cand.end, confidence: cand.confidence,
    })) as { ok?: boolean };
    expect(staleName.ok).toBe(false);
  });
});

describe("Item 6: second-pass panel clearing (popup)", () => {
  const baseState: PopupState = {
    mode: "local",
    scanning: false,
    scanned: true,
    truncated: false,
    visibleChars: 500,
    findings: [],
    consentRequired: false,
    sessionId: "sess-panel-1",
  };

  function populatePanel(sessionId: string): void {
    document.body.innerHTML = `
      <div id="scan-for-names-results" data-session-id="${sessionId}">
        <ul id="scan-for-names-list"><li>stale candidate <button>Add &amp; Mask</button></li></ul>
      </div>
      <div id="protection-compact-stats"></div>
      <div id="protection-compact-coverage"></div>`;
  }

  function panelCleared(): boolean {
    const panel = document.getElementById("scan-for-names-results") as HTMLElement | null;
    const list = document.getElementById("scan-for-names-list");
    return Boolean(panel?.hidden) && (list?.childElementCount ?? -1) === 0;
  }

  it("panel survives a same-session state, clears on navigation-cleared state", () => {
    populatePanel("sess-panel-1");
    renderState(baseState);
    expect(panelCleared()).toBe(false);

    // Navigation opt-out: worker clears the session, popup unscanned 0/0.
    renderState({ ...baseState, scanned: false, sessionId: undefined, visibleChars: 0 });
    expect(panelCleared()).toBe(true);
  });

  it("panel clears on a new scan (scanning) and on session change", () => {
    populatePanel("sess-panel-1");
    renderState({ ...baseState, scanning: true, scanned: true, sessionId: "sess-panel-2" });
    expect(panelCleared()).toBe(true);

    populatePanel("sess-panel-1");
    renderState({ ...baseState, sessionId: "sess-panel-2" });
    expect(panelCleared()).toBe(true);
  });

  it("panel clears on a category toggle", async () => {
    populatePanel("sess-panel-1");
    await applyCategoryFilter([...ALL_CATEGORIES]);
    expect(panelCleared()).toBe(true);
  });

  it("medical/clinic toggles and doc-studio status clearing are wired", () => {
    const popup = read("src/popup/popup.ts");
    // Each relevant toggle clears the panel (and the doc second-pass status).
    for (const marker of [
      "medicalDictionaryEnabled: medicalDictionaryToggle.checked",
      "alwaysScanMedicalTerms: alwaysScanMedicalTermsToggle.checked",
      "clinicMode: clinicModeSelect.value",
    ]) {
      const idx = popup.indexOf(marker);
      expect(idx).toBeGreaterThan(-1);
      expect(popup.slice(idx, idx + 220)).toContain("clearSecondPassPanel()");
      expect(popup.slice(idx, idx + 220)).toContain("clearDocSecondPassStatus()");
    }
    // Document-studio medical status is bound to its document and cleared
    // with the document UI / a new document session.
    expect(popup).toContain("docSecondPassStatusDocId = message.docId");
    const clearDocUi = popup.slice(popup.indexOf("function clearDocUi"));
    expect(clearDocUi.slice(0, 1400)).toContain('setDocStatus("", false)');
    // Promotes carry the candidate session and the popup refuses stale clicks.
    expect(popup).toContain("sessionId: candidateSessionId");
    expect(popup).toContain("secondPassSessionId !== candidateSessionId");
  });
});
