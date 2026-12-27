// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  createMismatchBadge,
  createMismatchInfo,
  createRevealButton,
  markActionButton,
  sortMismatchesFirst,
} from "../src/ui/findings.js";
import { initSettingsPage } from "../src/popup/settingsPage.js";

describe("shared findings UI", () => {
  it("sorts mismatches first, stable", () => {
    const a = { id: "a", mismatch: undefined }, b = { id: "b", mismatch: {} }, c = { id: "c", mismatch: undefined }, d = { id: "d", mismatch: {} };
    expect(sortMismatchesFirst([a, b, c, d]).map((f) => f.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("badge and circled-i carry affordance, aria, hover/focus/click note", () => {
    expect(createMismatchBadge("Personal Name", "SSN").textContent)
      .toBe("Mismatch — field declared Personal Name, detected SSN");
    const wrap = createMismatchInfo("Personal Name", "SSN");
    const btn = wrap.querySelector("button")!;
    const note = wrap.querySelector(".finding__mismatch-note") as HTMLElement;
    expect(btn.type).toBe("button");
    expect(btn.dataset.affordance).toBe("button");
    expect(btn.getAttribute("aria-label")).toContain("selected by default");
    expect(note.hidden).toBe(true);
    btn.dispatchEvent(new Event("mouseenter"));
    expect(note.hidden).toBe(false);
    btn.dispatchEvent(new Event("mouseleave"));
    expect(note.hidden).toBe(true);
    btn.dispatchEvent(new Event("focus"));
    expect(note.hidden).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
  });

  it("reveal is press-and-hold, one at a time, release-before-response discards", async () => {
    const p1 = document.createElement("div"); p1.textContent = "•••1";
    const p2 = document.createElement("div"); p2.textContent = "•••2";
    let resolve1!: (v: string) => void;
    const b1 = createRevealButton(p1, "•••1", () => new Promise<string>((r) => { resolve1 = r; }));
    const b2 = createRevealButton(p2, "•••2", async () => "raw2");
    expect(b1.dataset.affordance).toBe("button");
    b1.dispatchEvent(new PointerEvent("pointerdown"));
    b1.dispatchEvent(new PointerEvent("pointerup"));
    resolve1("raw1");
    await Promise.resolve(); await Promise.resolve();
    expect(p1.textContent).toBe("•••1");
    b2.dispatchEvent(new PointerEvent("pointerdown"));
    await Promise.resolve(); await Promise.resolve();
    expect(p2.textContent).toBe("raw2");
    b2.dispatchEvent(new PointerEvent("pointerup"));
    expect(p2.textContent).toBe("•••2");
  });

  it("markActionButton sets type, affordance, label", () => {
    const b = markActionButton(document.createElement("button"), "Open settings");
    expect([b.type, b.dataset.affordance, b.getAttribute("aria-label")]).toEqual(["button", "button", "Open settings"]);
  });
});

describe("settings page module", () => {
  it("navigates sections, back and coverage callbacks", () => {
    document.body.innerHTML = `
      <button class="settings-nav-btn" data-settings-page="profile">Profile</button>
      <button class="settings-nav-btn" data-settings-page="privacy">Privacy</button>
      <section class="settings-page" data-settings-page="profile"><h3>Profile</h3></section>
      <section class="settings-page" data-settings-page="privacy"><h3>Privacy</h3></section>
      <input id="settings-search-input"><div id="settings-search-results"></div>
      <div id="settings-search-empty" hidden></div>
      <button id="settings-back-btn">Back</button>
      <button id="coverage-details-btn">Coverage</button>`;
    const onBack = vi.fn(); const onOpenSettings = vi.fn();
    const ctl = initSettingsPage({ onBack, onOpenSettings });
    const pages = document.querySelectorAll<HTMLElement>(".settings-page");
    expect(pages[0].hidden).toBe(false); expect(pages[1].hidden).toBe(true);
    ctl.switchSettingsPage("privacy");
    expect(pages[1].hidden).toBe(false);
    expect(document.querySelector('[data-settings-page="privacy"].settings-nav-btn')?.getAttribute("aria-current")).toBe("page");
    document.getElementById("settings-back-btn")!.click();
    expect(onBack).toHaveBeenCalledOnce();
    document.getElementById("coverage-details-btn")!.click();
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});
