// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createManualRedaction } from "../src/content/manualRedaction.js";
import { validateMessage } from "../src/shared/messages.js";
import type { ManualRedactLabels } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const LABELS: ManualRedactLabels = {
  title: "Custom editing",
  instructions: "Drag to draw a cover. Nothing is saved.",
  apply: "Apply covers",
  cancel: "Cancel",
  coverSelection: "Cover selection",
  removeCover: "Remove manual cover",
  coverLabel: "Manual cover",
  coverCount: "{count} manual cover(s)",
  noSelection: "Select text first.",
};

function pointer(type: string, x: number, y: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  return event;
}

describe("manual live redaction (custom editing)", () => {
  beforeEach(() => {
    document.body.innerHTML = '<img id="photo" alt="A picture" />';
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("draw + Apply renders a labelled manual cover; cancel discards drafts", () => {
    const onChange = vi.fn();
    const mr = createManualRedaction(document, onChange);
    mr.start(LABELS);
    expect(mr.isEditing()).toBe(true);
    const host = document.querySelector("[data-gw-manual-redact]");
    expect(host).not.toBeNull();
    const layer = host?.shadowRoot?.querySelector(".gw-mr-layer");
    expect(layer).not.toBeNull();
    layer?.dispatchEvent(pointer("pointerdown", 10, 10));
    layer?.dispatchEvent(pointer("pointermove", 110, 90));
    layer?.dispatchEvent(pointer("pointerup", 110, 90));
    // Draft only: nothing applied yet.
    expect(mr.getCovers()).toHaveLength(0);
    expect(host?.shadowRoot?.querySelectorAll(".gw-mr-cover")).toHaveLength(1);

    const applyBtn = [...(host?.shadowRoot?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Apply covers"
    );
    applyBtn?.click();
    expect(mr.isEditing()).toBe(false);
    expect(document.querySelector("[data-gw-manual-redact]")).toBeNull();
    expect(mr.getCovers()).toHaveLength(1);
    const rects = mr.getOverlayRects();
    expect(rects).toHaveLength(1);
    expect(rects[0]).toMatchObject({
      kind: "mask",
      label: "Manual cover",
      placeholder: "[MANUAL]",
      x: 10,
      y: 10,
      width: 100,
      height: 80,
    });
    expect(onChange).toHaveBeenCalled();

    // Cancel discards a new draft and keeps the applied cover.
    mr.start(LABELS);
    expect(mr.addDraftCoverFromClientRect({ x: 200, y: 200, width: 50, height: 50 })).toBe(true);
    mr.cancelDraft();
    expect(mr.getCovers()).toHaveLength(1);
    mr.destroy();
  });

  it("Escape cancels editing without applying", () => {
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 0, y: 0, width: 40, height: 40 });
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    expect(mr.isEditing()).toBe(false);
    expect(mr.getCovers()).toHaveLength(0);
    mr.destroy();
  });

  it("removes an individual cover from the draft via its remove button", () => {
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 0, y: 0, width: 40, height: 40 });
    mr.addDraftCoverFromClientRect({ x: 100, y: 0, width: 40, height: 40 });
    const host = document.querySelector("[data-gw-manual-redact]");
    const removeBtns = host?.shadowRoot?.querySelectorAll(".gw-mr-remove");
    expect(removeBtns).toHaveLength(2);
    expect(removeBtns?.[0]?.getAttribute("aria-label")).toBe("Remove manual cover 1");
    (removeBtns?.[0] as HTMLButtonElement).click();
    mr.applyDraft();
    expect(mr.getCovers()).toHaveLength(1);
    expect(mr.getOverlayRects()[0]?.x).toBe(100);
    mr.destroy();
  });

  it("cover follows scroll: document-anchored rect recomputes against scroll", () => {
    document.elementsFromPoint = () => [];
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 30, y: 300, width: 60, height: 40 });
    mr.applyDraft();
    expect(mr.getOverlayRects()[0]).toMatchObject({ x: 30, y: 300 });
    // Simulate the page scrolling down 120px: the same document position
    // now renders 120px higher in the viewport.
    Object.defineProperty(window, "scrollY", { value: 120, configurable: true });
    try {
      expect(mr.getOverlayRects()[0]).toMatchObject({ x: 30, y: 180, width: 60, height: 40 });
    } finally {
      Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    }
    mr.destroy();
  });

  it("cover tracks its anchor element through layout shifts (resize/reflow)", () => {
    const img = document.getElementById("photo") as HTMLElement;
    let imgRect = { x: 0, y: 0, width: 200, height: 200, top: 0, left: 0, right: 200, bottom: 200 };
    img.getBoundingClientRect = () => imgRect as DOMRect;
    document.elementsFromPoint = () => [img];
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 20, y: 20, width: 80, height: 80 });
    mr.applyDraft();
    expect(mr.getOverlayRects()[0]).toMatchObject({ x: 20, y: 20 });
    // Layout shift: the picture moves down/right; the cover follows it.
    imgRect = { ...imgRect, x: 50, y: 140, top: 140, left: 50 };
    expect(mr.getOverlayRects()[0]).toMatchObject({ x: 70, y: 160, width: 80, height: 80 });
    mr.destroy();
  });

  it("reload/new document clears: a fresh controller has no covers, pagehide drops them", () => {
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 0, y: 0, width: 40, height: 40 });
    mr.applyDraft();
    expect(mr.getCovers()).toHaveLength(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(mr.getCovers()).toHaveLength(0);
    expect(mr.getOverlayRects()).toHaveLength(0);
    mr.destroy();
    // A new document constructs a new controller with empty state — there
    // is no storage to restore covers from.
    const fresh = createManualRedaction(document, vi.fn());
    expect(fresh.getCovers()).toHaveLength(0);
    fresh.destroy();
  });

  it("writes nothing to storage and carries no cover data in messages", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    mr.addDraftCoverFromClientRect({ x: 0, y: 0, width: 40, height: 40 });
    mr.applyDraft();
    mr.start(LABELS);
    mr.cancelDraft();
    mr.clear();
    expect(setItem).not.toHaveBeenCalled();
    mr.destroy();

    // The module itself must not reference any persistence/audit surface.
    const src = readFileSync(join(extRoot, "src/content/manualRedaction.ts"), "utf8");
    for (const forbidden of [
      "chrome.storage",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "recordAudit",
      "sendMessage",
      "fetch(",
    ]) {
      expect(src, `manualRedaction must not use ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("validates manual-redact messages and rejects malformed labels", () => {
    expect(
      validateMessage({ type: "POPUP_MANUAL_REDACT_START", requestId: "r1", labels: LABELS }).ok
    ).toBe(true);
    expect(validateMessage({ type: "MANUAL_REDACT_START", requestId: "r1", labels: LABELS }).ok).toBe(
      true
    );
    expect(
      validateMessage({ type: "MANUAL_REDACT_START", requestId: "r1", labels: { title: "x" } }).ok
    ).toBe(false);
    expect(
      validateMessage({
        type: "POPUP_MANUAL_REDACT_START",
        requestId: "r1",
        labels: { ...LABELS, title: "x".repeat(301) },
      }).ok
    ).toBe(false);
  });

  it("popup and sidepanel expose the named custom-editing control", () => {
    for (const page of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, page), "utf8");
      expect(html).toContain('id="manual-redact-btn"');
      expect(html).toContain('data-i18n="manual_redact_btn"');
    }
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    // Manual covers merge into the shared overlay (coexist with scan
    // masks) and are not findings.
    expect(content).toContain("manualRedaction.getOverlayRects()");
    expect(content).toContain('case "MANUAL_REDACT_START"');
  });
});
