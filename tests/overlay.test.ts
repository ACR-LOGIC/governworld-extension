// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOverlay } from "../src/content/overlay.js";
import type { OverlayRect } from "../src/content/overlay.js";

describe("OverlayController", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("injects a fixed viewport overlay host inside document.body", () => {
    const overlay = createOverlay(document);
    const host = document.querySelector("div[data-gw-scan-overlay]");
    expect(host).not.toBeNull();
    expect(host?.getAttribute("style")).toContain("position: fixed");
    expect(host?.getAttribute("aria-hidden")).toBe("true");
    overlay.destroy();
    expect(document.querySelector("div[data-gw-scan-overlay]")).toBeNull();
  });

  it("renders multiple mask and highlight items", () => {
    const overlay = createOverlay(document);
    const items: OverlayRect[] = [
      { kind: "mask", label: "email: user@test.com", x: 20, y: 30, width: 100, height: 20, placeholder: "[EMAIL]" },
      { kind: "highlight", label: "phone: 555-0100", x: 40, y: 80, width: 90, height: 25 },
    ];
    overlay.render(items);

    const host = document.querySelector("div[data-gw-scan-overlay]");
    expect(host).not.toBeNull();
    overlay.destroy();
  });

  it("paints custom-cover user text (center/side/font) and unlabelled solid covers; scan placeholders unchanged", () => {
    // Capture the closed shadow root the way the parity tests do.
    let shadow: ShadowRoot | undefined;
    const original = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      shadow = original.call(this, init);
      return shadow;
    };
    let overlay: ReturnType<typeof createOverlay>;
    try {
      overlay = createOverlay(document);
    } finally {
      Element.prototype.attachShadow = original;
    }
    overlay.render([
      // Custom cover with user text, centered default, any box size.
      { kind: "mask", label: "Private", text: "Private", fontSize: 24, textAlign: "center", x: 0, y: 0, width: 300, height: 200 },
      { kind: "mask", label: "Private", text: "Private", fontSize: 10, textAlign: "side", x: 320, y: 0, width: 40, height: 24 },
      // Empty custom cover: solid black, no label/placeholder/text.
      { kind: "mask", label: "", x: 0, y: 220, width: 80, height: 40 },
      // Scan mask placeholder path is untouched.
      { kind: "mask", label: "ssn", placeholder: "[SSN]", x: 100, y: 220, width: 80, height: 20 },
    ]);
    expect(overlay.getRenderedCount?.()).toBe(4);
    const rects = [...(shadow?.querySelectorAll<HTMLElement>(".ov-rect") ?? [])];
    expect(rects).toHaveLength(4);
    const [centered, side, empty, scan] = rects;
    expect(centered?.textContent).toBe("Private");
    expect(centered?.getAttribute("data-has-text")).toBe("true");
    expect(centered?.style.fontSize).toBe("24px");
    expect(centered?.style.justifyContent).toBe("center");
    expect(centered?.style.textAlign).toBe("center");
    // No placeholder max-width expansion on custom text.
    expect(centered?.style.maxWidth).toBe("");
    expect(side?.textContent).toBe("Private");
    expect(side?.style.fontSize).toBe("10px");
    expect(side?.style.justifyContent).toBe("flex-start");
    expect(side?.style.textAlign).toBe("left");
    expect(empty?.textContent).toBe("");
    expect(empty?.hasAttribute("data-has-text")).toBe(false);
    expect(empty?.hasAttribute("data-has-placeholder")).toBe(false);
    expect(scan?.textContent).toBe("[SSN]");
    expect(scan?.getAttribute("data-has-placeholder")).toBe("true");
    overlay.destroy();

    // Vertical centering + no uppercasing of user text live in the CSS.
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "src/content/overlay.ts"),
      "utf8"
    );
    expect(src).toContain("align-items: center");
    expect(src).toContain("text-transform: none");
  });

  it("triggers recalculator callback and re-evaluates coordinates on scroll and resize", () => {
    let callCount = 0;
    const dynamicItems: OverlayRect[] = [
      { kind: "mask", label: "ssn", x: 10, y: 10, width: 80, height: 20 },
    ];

    const recalculate = vi.fn(() => {
      callCount++;
      return [
        { kind: "mask" as const, label: "ssn", x: 10, y: 10 + callCount * 10, width: 80, height: 20 },
      ];
    });

    const overlay = createOverlay(document, recalculate);
    overlay.render(dynamicItems);

    window.dispatchEvent(new Event("scroll"));
    expect(recalculate).toHaveBeenCalled();

    window.dispatchEvent(new Event("resize"));
    expect(recalculate.mock.calls.length).toBeGreaterThanOrEqual(2);

    overlay.destroy();
  });

  it("supports dynamic setRecalculator assignment", () => {
    const overlay = createOverlay(document);
    overlay.render([{ kind: "mask", label: "card", x: 50, y: 50, width: 120, height: 25 }]);

    const recalculator = vi.fn(() => [
      { kind: "mask" as const, label: "card", x: 50, y: 150, width: 120, height: 25 },
    ]);
    overlay.setRecalculator?.(recalculator);

    window.dispatchEvent(new Event("scroll"));
    expect(recalculator).toHaveBeenCalled();

    overlay.destroy();
  });

  it("clear empties rects and cancels pending animation frame", () => {
    const overlay = createOverlay(document);
    overlay.render([{ kind: "mask", label: "test", x: 10, y: 10, width: 50, height: 20 }]);
    overlay.clear();
    const host = document.querySelector("div[data-gw-scan-overlay]");
    expect(host).not.toBeNull();
    overlay.destroy();
  });

  it("destroy detaches scroll and resize listeners cleanly", () => {
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const overlay = createOverlay(document);
    overlay.destroy();

    const events = removeSpy.mock.calls.map((c) => c[0]);
    expect(events).toContain("scroll");
    expect(events).toContain("resize");
  });
});
