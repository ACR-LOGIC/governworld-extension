// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createManualRedaction } from "../src/content/manualRedaction.js";
import { validateMessage } from "../src/shared/messages.js";
import type { ManualRedactLabels } from "../src/shared/types.js";
import { shellSurfaces } from "./helpers/shell-html.js";
import { SUPPORTED_LANGUAGES, UI_TRANSLATIONS, t } from "../src/shared/i18n.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const LABELS: ManualRedactLabels = {
  title: "Cover sections",
  instructions: "Drag to draw a cover. Nothing is saved.",
  apply: "Apply covers",
  cancel: "Cancel",
  coverSelection: "Cover selection",
  removeCover: "Remove cover",
  coverCount: "{count} cover(s)",
  noSelection: "Select text first.",
  addText: "Add text",
  textPlaceholder: "Optional text",
  fontSize: "Font size",
  alignment: "Alignment",
  alignCenter: "Center",
  alignSide: "Side",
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

  it("draw + Apply renders an unlabelled solid cover; cancel discards drafts", () => {
    const onChange = vi.fn();
    const mr = createManualRedaction(document, onChange);
    mr.start(LABELS);
    expect(mr.isEditing()).toBe(true);
    const host = document.querySelector("[data-gw-manual-redact]");
    expect(host).not.toBeNull();
    const layer = host?.shadowRoot?.querySelector(".mr-layer");
    expect(layer).not.toBeNull();
    layer?.dispatchEvent(pointer("pointerdown", 10, 10));
    layer?.dispatchEvent(pointer("pointermove", 110, 90));
    layer?.dispatchEvent(pointer("pointerup", 110, 90));
    // Draft only: nothing applied yet. Toolbar: Cover sections + Apply
    // covers + Add text controls (center alignment by default).
    expect(mr.getCovers()).toHaveLength(0);
    expect(host?.shadowRoot?.querySelectorAll(".mr-cover")).toHaveLength(1);
    const shadow = host?.shadowRoot;
    expect(shadow?.querySelector(".mr-toolbar strong")?.textContent).toBe("Cover sections");
    expect(shadow?.querySelector(".mr-hint")?.textContent).toContain("cover");
    const textInput = shadow?.querySelector<HTMLInputElement>('input[aria-label="Add text"]');
    expect(textInput?.value).toBe("");
    expect(textInput?.placeholder).toBe("Optional text");
    expect(shadow?.querySelector<HTMLSelectElement>('select[aria-label="Font size"]')?.value).toBe("14");
    expect(shadow?.querySelector<HTMLSelectElement>('select[aria-label="Alignment"]')?.value).toBe("center");
    // Empty text: no label element on the draft cover at all.
    expect(shadow?.querySelector(".mr-cover span")).toBeNull();
    expect(shadow?.querySelector(".mr-cover")?.textContent).toBe("×");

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
      label: "",
      x: 10,
      y: 10,
      width: 100,
      height: 80,
    });
    // No default label/placeholder/text on a custom cover.
    expect(rects[0]).not.toHaveProperty("placeholder");
    expect(rects[0]).not.toHaveProperty("text");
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
    const removeBtns = host?.shadowRoot?.querySelectorAll(".mr-remove");
    expect(removeBtns).toHaveLength(2);
    expect(removeBtns?.[0]?.getAttribute("aria-label")).toBe("Remove cover 1");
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

  it("user text renders centered by default at any box size, side + font size when chosen, in draft and applied overlay", () => {
    const mr = createManualRedaction(document, vi.fn());
    mr.start(LABELS);
    // A large box and a small box, drawn before typing: text applies live.
    mr.addDraftCoverFromClientRect({ x: 0, y: 0, width: 300, height: 200 });
    mr.addDraftCoverFromClientRect({ x: 320, y: 0, width: 40, height: 24 });
    const shadow = document.querySelector("[data-gw-manual-redact]")?.shadowRoot;
    const input = shadow?.querySelector<HTMLInputElement>('input[aria-label="Add text"]');
    if (!input) throw new Error("add-text input missing");
    input.value = "  Private  ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    let spans = shadow?.querySelectorAll<HTMLElement>(".mr-cover span");
    expect(spans).toHaveLength(2);
    expect([...(spans ?? [])].map((el) => el.textContent)).toEqual(["Private", "Private"]);
    expect(spans?.[0]?.style.fontSize).toBe("14px");
    // Centered is the default alignment on every cover, any size.
    expect(
      [...(shadow?.querySelectorAll(".mr-cover") ?? [])].map((el) =>
        el.getAttribute("data-align")
      )
    ).toEqual(["center", "center"]);

    const fontSelect = shadow?.querySelector<HTMLSelectElement>('select[aria-label="Font size"]');
    const alignSelect = shadow?.querySelector<HTMLSelectElement>('select[aria-label="Alignment"]');
    if (!fontSelect || !alignSelect) throw new Error("font/align controls missing");
    fontSelect.value = "24";
    fontSelect.dispatchEvent(new Event("change", { bubbles: true }));
    alignSelect.value = "side";
    alignSelect.dispatchEvent(new Event("change", { bubbles: true }));
    spans = shadow?.querySelectorAll<HTMLElement>(".mr-cover span");
    expect(spans?.[0]?.style.fontSize).toBe("24px");
    expect(shadow?.querySelector(".mr-cover")?.getAttribute("data-align")).toBe("side");

    mr.applyDraft();
    const rects = mr.getOverlayRects();
    expect(rects).toHaveLength(2);
    for (const rect of rects) {
      expect(rect).toMatchObject({
        kind: "mask",
        label: "Private",
        text: "Private",
        fontSize: 24,
        textAlign: "side",
      });
      expect(rect).not.toHaveProperty("placeholder");
    }

    // Reopening restores the text settings; clearing + Cancel keeps the
    // applied text (cancel discards text edits too).
    mr.start(LABELS);
    const shadow2 = document.querySelector("[data-gw-manual-redact]")?.shadowRoot;
    const input2 = shadow2?.querySelector<HTMLInputElement>('input[aria-label="Add text"]');
    expect(input2?.value).toBe("Private");
    expect(shadow2?.querySelector<HTMLSelectElement>('select[aria-label="Alignment"]')?.value).toBe("side");
    if (!input2) throw new Error("add-text input missing on reopen");
    input2.value = "   ";
    input2.dispatchEvent(new Event("input", { bubbles: true }));
    // Whitespace-only is empty: solid cover, no label element.
    expect(shadow2?.querySelector(".mr-cover span")).toBeNull();
    mr.cancelDraft();
    expect(mr.getOverlayRects()[0]).toMatchObject({ text: "Private", textAlign: "side" });
    mr.destroy();
  });

  it("context mask selection carries no default label, even with placeholders on", () => {
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    const start = content.indexOf('case "CONTEXT_MASK_SELECTION"');
    const block = content.slice(start, content.indexOf('case "MANUAL_REDACT_START"', start));
    expect(block).not.toContain("[REDACTED]");
    expect(block).not.toContain("Manual cover");
    expect(block).not.toContain("placeholder:");
    const manual = readFileSync(join(extRoot, "src/content/manualRedaction.ts"), "utf8");
    expect(manual).not.toContain("[MANUAL]");
    expect(manual).not.toContain("Manual cover");
    // Scan placeholders are a separate path and stay wired.
    expect(content).toContain("placeholdersEnabled ? placeholderLabelFor(finding.category)");
  });

  it("cover-sections + add-text strings exist EN/ES, every locale, with EN fallback", () => {
    expect(t("en", "manual_redact_title")).toBe("Cover sections");
    expect(t("en", "manual_redact_apply")).toBe("Apply covers");
    expect(t("en", "manual_redact_add_text")).toBe("Add text");
    expect(t("es", "manual_redact_title")).toBe("Cubrir secciones");
    expect(t("es", "manual_redact_add_text")).toBe("Añadir texto");
    expect(t("es", "manual_redact_align_center")).toBe("Centro");
    expect(t("es", "manual_redact_align_side")).toBe("Lado");
    const keys = [
      "manual_redact_title",
      "manual_redact_instructions",
      "manual_redact_add_text",
      "manual_redact_text_placeholder",
      "manual_redact_font_size",
      "manual_redact_alignment",
      "manual_redact_align_center",
      "manual_redact_align_side",
    ];
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const key of keys) {
        expect(UI_TRANSLATIONS[code][key]?.trim().length, `${code}.${key}`).toBeGreaterThan(0);
        expect(t(code, key)).not.toBe(key);
      }
    }
    // Fallback: a locale missing a key resolves to English, never the key.
    const fr = UI_TRANSLATIONS.fr as Record<string, string>;
    const saved = fr.manual_redact_add_text;
    delete fr.manual_redact_add_text;
    try {
      expect(t("fr", "manual_redact_add_text")).toBe("Add text");
    } finally {
      fr.manual_redact_add_text = saved;
    }
  });

  it("popup and sidepanel expose the named custom-editing control", () => {
    for (const [page, html] of shellSurfaces()) {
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
