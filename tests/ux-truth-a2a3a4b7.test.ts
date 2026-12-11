// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ALL_CATEGORIES, normalizeSettings } from "../src/shared/settings.js";
import { authoritativeFindingCount, leftVisibleLabelKey, maskTruth } from "../src/shared/scanTruth.js";
import { validateMessage } from "../src/shared/messages.js";
import type { Finding } from "../src/shared/types.js";

/**
 * A2+A3+A4+B7 UX-truth pass.
 * A2: scan completion paints masks — no hunting for "Apply selected masks"
 *     under a "Scan Complete / Action: BLOCK" claim over a readable page.
 * A3: a finding left visible (single name, review-only, …) carries its reason.
 * A4: counts come from the current findings, never a stale totalFindings.
 * B7: hash/back navigation rescan re-detects AND re-masks automatically.
 */

interface Env {
  sent: Array<Record<string, unknown>>;
  shadows: Map<Element, ShadowRoot>;
  dispatch: (msg: unknown) => Promise<unknown>;
  restore: () => void;
}

function setupEnv(): Env {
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
    storage: { local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) } },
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

function scanResult(env: Env): { findings: Finding[] } {
  const res = env.sent.filter((m) => m.type === "SCAN_RESULT").at(-1);
  if (!res) throw new Error("missing SCAN_RESULT");
  return res as unknown as { findings: Finding[] };
}

describe("A2/A3/B7 content-script UX truth", () => {
  let env: Env | null = null;
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.resetModules();
  });
  afterEach(() => {
    env?.restore();
    env = null;
    document.body.innerHTML = "";
  });

  it("A2: masks are painted on scan completion with no APPLY_MASKS click", async () => {
    document.body.innerHTML = "<p>Contact test.user@example.test or SSN 219-09-9999 today.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-a2", sessionId: "sess-a2", mode: "local", settings: settings(),
    });
    const labels = maskLabels(env);
    expect(labels.some((l) => l.startsWith("email:"))).toBe(true);
    expect(labels.some((l) => l.startsWith("ssn:"))).toBe(true);
    // Every selected finding is hidden; nothing selected is left readable.
    const truth = maskTruth(scanResult(env).findings);
    expect(truth.hidden).toBeGreaterThan(0);
    expect(labels.length).toBeGreaterThanOrEqual(truth.hidden);
  });

  it("A3: single name left visible carries single-name-review; full name is hidden", async () => {
    document.body.innerHTML = "<main><p>Patient: Maria</p><p>Patient: Maria Gonzalez</p></main>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-a3", sessionId: "sess-a3", mode: "local",
      settings: settings({ autoMaskSingleNames: false }),
    });
    const names = scanResult(env).findings.filter((f) => f.category === "possible_name");
    expect(names.length).toBe(2);
    const single = names.find((f) => !f.selected);
    const full = names.find((f) => f.selected);
    expect(single?.leftVisibleReason).toBe("single-name-review");
    expect(leftVisibleLabelKey(single as Finding)).toBe("left_visible_single_name");
    expect(full).toBeDefined();
    expect(leftVisibleLabelKey(full as Finding)).toBeNull();
    // The reason survives the message boundary to the popup.
    const validated = validateMessage({
      type: "SCAN_RESULT", requestId: "req-a3", sessionId: "sess-a3",
      findings: scanResult(env).findings,
      stats: { visibleChars: 50, truncated: false },
    });
    expect(validated.ok).toBe(true);
    if (validated.ok && validated.message.type === "SCAN_RESULT") {
      const carried = validated.message.findings.find((f) => !f.selected);
      expect(carried?.leftVisibleReason).toBe("single-name-review");
    }
  });

  // Order matters: earlier content-module instances keep their window
  // listeners, so the rescan-off case must run before any rescan-on scan.
  it("B7: popstate with rescanOnNavigation off clears masks (no stale protected state)", async () => {
    document.body.innerHTML = "<p>SSN 219-09-9999 on this page.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-b7-off", sessionId: "sess-b7-off", mode: "local",
      settings: settings({ rescanOnNavigation: false }),
    });
    expect(maskLabels(env).length).toBeGreaterThan(0);
    window.dispatchEvent(new Event("popstate"));
    await new Promise((r) => setTimeout(r, 300));
    expect(maskLabels(env)).toEqual([]);
  });
  it("B7: hash navigation with rescanOnNavigation re-detects and re-masks automatically", async () => {
    document.body.innerHTML = "<p>First page, routine status only.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-b7", sessionId: "sess-b7", mode: "local",
      settings: settings({ rescanOnNavigation: true }),
    });
    expect(maskLabels(env)).toEqual([]);
    env.sent.length = 0;

    // SPA hash navigation swaps the content, then fires hashchange.
    document.body.innerHTML = "<p>Second page SSN 219-09-7777 visible.</p>";
    window.dispatchEvent(new Event("hashchange"));
    await new Promise((r) => setTimeout(r, 700));

    const nav = env.sent.find(
      (m) => m.type === "SCAN_RESULT" && String(m.requestId).startsWith("navigation_")
    );
    expect(nav).toBeDefined();
    // Re-masked with no manual rescan and no Apply click.
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
  });

  // The default install/profile: rescan-on-navigation comes from the
  // untouched defaults (on), so back/hash/pushState navigation re-masks
  // without the user ever finding a toggle.
  const defaultRescan = normalizeSettings({}).rescanOnNavigation;

  it("default: popstate (back) clears stale masks immediately, then re-masks", async () => {
    expect(defaultRescan).toBe(true);
    document.body.innerHTML = "<p>First page SSN 219-09-1111 here.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-nav-default", sessionId: "sess-nav-default", mode: "local",
      settings: settings({ rescanOnNavigation: defaultRescan }),
    });
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
    env.sent.length = 0;

    document.body.innerHTML = "<p>Back page SSN 219-09-2222 visible.</p>";
    window.dispatchEvent(new Event("popstate"));
    // Stale masks never stand over the new content, even before the rescan.
    expect(maskLabels(env)).toEqual([]);
    await new Promise((r) => setTimeout(r, 700));
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
    const nav = env.sent.find(
      (m) => m.type === "SCAN_RESULT" && String(m.requestId).startsWith("navigation_")
    );
    expect(nav).toBeDefined();
    expect(scanResult(env).findings.some((f) => f.category === "ssn" && f.selected)).toBe(true);
  });

  it("default: pushState and replaceState re-detect and re-mask", async () => {
    document.body.innerHTML = "<p>Routine status only.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-push", sessionId: "sess-push", mode: "local",
      settings: settings({ rescanOnNavigation: defaultRescan }),
    });
    expect(maskLabels(env)).toEqual([]);

    document.body.innerHTML = "<p>Pushed page SSN 219-09-3333 visible.</p>";
    history.pushState({}, "", "#pushed");
    await new Promise((r) => setTimeout(r, 700));
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);

    document.body.innerHTML = "<p>Replaced page SSN 219-09-4444 visible.</p>";
    history.replaceState({}, "", "#replaced");
    await new Promise((r) => setTimeout(r, 700));
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
  });

  it("worker NAVIGATION_RESCAN nudge rescans once and dedupes repeats for the same URL", async () => {
    document.body.innerHTML = "<p>Routine status only.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-nudge", sessionId: "sess-nudge", mode: "local",
      settings: settings({ rescanOnNavigation: defaultRescan }),
    });
    env.sent.length = 0;

    // Page-world pushState swapped content; only the worker saw the URL.
    document.body.innerHTML = "<p>Nudged page SSN 219-09-5555 visible.</p>";
    const nudge = {
      type: "NAVIGATION_RESCAN",
      requestId: "navigation_nudge",
      mode: "local",
      url: window.location.href,
      settings: settings({ rescanOnNavigation: defaultRescan }),
    };
    const first = (await env.dispatch(nudge)) as { ok: boolean; started?: boolean };
    expect(first.ok).toBe(true);
    expect(first.started).toBe(true);
    const second = (await env.dispatch(nudge)) as { ok: boolean; deduped?: boolean };
    expect(second.deduped).toBe(true);

    await new Promise((r) => setTimeout(r, 700));
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
    const navResults = env.sent.filter(
      (m) => m.type === "SCAN_RESULT" && String(m.requestId).startsWith("navigation_")
    );
    expect(navResults.length).toBe(1);
  });

  it("manual rescan after navigation applies masks with no Apply step", async () => {
    document.body.innerHTML = "<p>Manual page SSN 219-09-6666 visible.</p>";
    env = setupEnv();
    await import("../src/content/content.js");
    await env.dispatch({
      type: "SCAN_PAGE", requestId: "req-manual", sessionId: "sess-manual", mode: "local",
      settings: settings({ rescanOnNavigation: false }),
    });
    // Scan completion itself paints masks (no 0-mask-until-Apply confusion).
    expect(maskLabels(env).some((l) => l.startsWith("ssn:"))).toBe(true);
  });

});

describe("A4 count truth", () => {
  it("stale totalFindings never resurrects a count beside zero findings", () => {
    expect(authoritativeFindingCount([], 7, false)).toBe(0);
    expect(authoritativeFindingCount([], 7, undefined)).toBe(0);
    expect(authoritativeFindingCount([1, 2], 7, false)).toBe(2);
  });

  it("truncated chunk delivery keeps the honest larger total", () => {
    expect(authoritativeFindingCount([1, 2], 7, true)).toBe(7);
    expect(authoritativeFindingCount([1, 2], undefined, true)).toBe(2);
  });

  it("maskTruth separates hidden, left-visible and report-only", () => {
    const base = {
      category: "email", confidence: 1, preview: "t***@example.test", nodeId: "n1",
      startOffset: 0, endOffset: 1, rects: [],
    } as const;
    const findings = [
      { ...base, id: "a", source: "local-rules", selected: true },
      { ...base, id: "b", source: "local-rules", selected: false, leftVisibleReason: "review-only" },
      { ...base, id: "c", source: "attr", selected: false, leftVisibleReason: "report-only-attribute" },
    ] as unknown as Finding[];
    expect(maskTruth(findings)).toEqual({ hidden: 1, leftVisible: 1, reportOnly: 1 });
    expect(leftVisibleLabelKey(findings[1])).toBe("left_visible_review_only");
    expect(leftVisibleLabelKey({ ...findings[1], leftVisibleReason: undefined })).toBe(
      "left_visible_deselected"
    );
  });
});
