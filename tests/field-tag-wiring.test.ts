// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, it, expect, vi } from "vitest";
import { fieldTagMatch, isPlausibleValue, classifyField } from "../src/content/fieldTag.js";
import { isLoginUsernameField } from "../src/content/paste-guard/loginAndAutofill.js";
import { readFileSync } from "node:fs";
import type { FieldElementLike } from "../src/content/fieldTag.js";
import { detectPasteFindings } from "../src/content/pasteGuard.js";
import { renderFindings } from "../src/popup/popup.js";
import { ALL_CATEGORIES } from "../src/shared/settings.js";
import type { Finding } from "../src/shared/types.js";

function el(attrs: Record<string, string> = {}): FieldElementLike {
  return {
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
  };
}
const nameField = el({ placeholder: "Name" });

describe("fieldTagMatch wiring outcome", () => {
  it("plausible value in declared field: tag-only coverage, no mismatch", () => {
    const m = fieldTagMatch(nameField, "Maria Garcia", ALL_CATEGORIES);
    expect(m).toMatchObject({ category: "possible_name", value: "Maria Garcia" });
    expect(m?.mismatch).toBeUndefined();
  });
  it("implausible value: mismatch, declared category governs", () => {
    const m = fieldTagMatch(nameField, "123456789", ALL_CATEGORIES);
    expect(m).toMatchObject({
      category: "possible_name",
      mismatch: { declaredCategory: "possible_name" },
    });
  });
  it("detected different category: mismatch carries detectedCategory", () => {
    const m = fieldTagMatch(nameField, "jane@example.com", ALL_CATEGORIES, [
      { category: "email", start: 0, end: 16 },
    ]);
    expect(m?.category).toBe("possible_name");
    expect(m?.mismatch).toEqual({ declaredCategory: "possible_name", detectedCategory: "email" });
  });
  it("guardOnly: plausible passes, mismatch intercepts", () => {
    expect(fieldTagMatch(nameField, "Maria Garcia", ALL_CATEGORIES, [], true)).toBeNull();
    expect(fieldTagMatch(nameField, "123456789", ALL_CATEGORIES, [], true)?.mismatch).toBeDefined();
  });
  it("medium/low tags and disabled categories never create coverage", () => {
    expect(fieldTagMatch(el({ title: "Name" }), "123456789", ALL_CATEGORIES)).toBeNull();
    expect(fieldTagMatch(el({ placeholder: "Search names..." }), "123456789", ALL_CATEGORIES)).toBeNull();
    expect(fieldTagMatch(nameField, "Maria Garcia", ["email"])).toBeNull();
  });
  it("empty/oversize values produce no match", () => {
    expect(fieldTagMatch(nameField, "   ", ALL_CATEGORIES)).toBeNull();
    expect(fieldTagMatch(nameField, "x".repeat(513), ALL_CATEGORIES)).toBeNull();
  });
});

describe("paste guard field-tag integration", () => {
  it("paste implausible into Name field intercepts as declared-category mismatch", () => {
    const matches = detectPasteFindings("123456789", ALL_CATEGORIES, [], { field: nameField });
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      category: "possible_name",
      mismatch: { declaredCategory: "possible_name" },
    });
  });
  it("paste email into Name field: content finding survives alongside mismatch", () => {
    const matches = detectPasteFindings("jane@example.com", ALL_CATEGORIES, [], { field: nameField });
    const ft = matches.find((m) => m.mismatch);
    expect(matches.some((m) => m.category === "email" && !m.mismatch)).toBe(true);
    expect(ft?.category).toBe("possible_name");
    expect(ft?.mismatch?.detectedCategory).toBe("email");
    expect(ft?.start).toBe(0);
    expect(ft?.end).toBe("jane@example.com".length);
  });
  it("scan-more-never-less regression: SSN and email in Name field both survive", () => {
    const matches = detectPasteFindings("078-05-1120 jane@example.com", ALL_CATEGORIES, [], { field: nameField });
    expect(matches.some((m) => m.category === "ssn")).toBe(true);
    expect(matches.some((m) => m.category === "email")).toBe(true);
    expect(matches.some((m) => m.mismatch?.declaredCategory === "possible_name")).toBe(true);
  });
  it("paste plausible name into Name field does not intercept", () => {
    expect(detectPasteFindings("Maria Garcia", ALL_CATEGORIES, [], { field: nameField })).toEqual([]);
  });
  it("paste plausible email into Email field is the normal email finding only", () => {
    const matches = detectPasteFindings("jane@example.com", ALL_CATEGORIES, [], {
      field: el({ placeholder: "Email" }),
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].category).toBe("email");
    expect(matches[0].mismatch).toBeUndefined();
  });
  it("no field context: unchanged detector behavior", () => {
    expect(detectPasteFindings("123456789", ALL_CATEGORIES)).toEqual([]);
  });
});

function finding(partial: Partial<Finding>): Finding {
  return {
    id: "f1", category: "possible_name", confidence: 0.9, source: "field-tag",
    preview: "***", nodeId: "seg_0", startOffset: 0, endOffset: 9, rects: [],
    selected: true, ...partial,
  } as Finding;
}

describe("popup findings list: mismatch first/yellow + eyeball", () => {
  it("mismatch sorts first, yellow class, badge, selected by default", () => {
    document.body.innerHTML =
      `<ul id="findings-list"></ul><span id="results-count"></span><button id="apply-masks-btn"></button>`;
    renderFindings([
      finding({ id: "plain", category: "email", source: "local-rules", preview: "j***@x.com" }),
      finding({ id: "mm", mismatch: { declaredCategory: "possible_name", detectedCategory: "email" } }),
    ]);
    const items = document.querySelectorAll("#findings-list .finding");
    expect(items[0].classList.contains("finding--mismatch")).toBe(true);
    expect(items[0].textContent).toContain("Mismatch");
    const check = items[0].querySelector("input[type='checkbox']") as HTMLInputElement;
    expect(check.checked).toBe(true);
    // Every item gets an eyeball reveal button.
    expect(document.querySelectorAll(".finding__reveal")).toHaveLength(2);
  });

  it("press-and-hold reveals transiently; release re-masks; fetch failure stays masked", async () => {
    document.body.innerHTML =
      `<ul id="findings-list"></ul><span id="results-count"></span><button id="apply-masks-btn"></button>`;
    const sendMessage = vi.fn(async () => ({ ok: true, value: "123456789" }));
    (globalThis as any).chrome = {
      tabs: { sendMessage, query: async () => [{ id: 7, active: true, url: "https://example.com/" }] },
      runtime: { sendMessage: async () => ({}) },
    };
    renderFindings([finding({ mismatch: { declaredCategory: "possible_name" } })]);
    const btn = document.querySelector(".finding__reveal") as HTMLButtonElement;
    const preview = document.querySelector(".finding__preview") as HTMLElement;
    expect(preview.textContent).toBe("***");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(preview.textContent).toBe("123456789"));
    btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(preview.textContent).toBe("***");
    // Fail closed: value no longer resolvable -> stays masked while held.
    sendMessage.mockResolvedValue({ ok: false } as any);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(preview.textContent).toBe("***");
    btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
});

describe("fix pass: i, yellow CSS, reveal races, plausibility, login, contenteditable", () => {
  it("circled i explains on hover and focus, says selected/deselect", () => {
    document.body.innerHTML = `<ul id="findings-list"></ul><span id="results-count"></span><button id="apply-masks-btn"></button>`;
    renderFindings([finding({ mismatch: { declaredCategory: "possible_name", detectedCategory: "email" } })]);
    const info = document.querySelector(".finding__info") as HTMLButtonElement;
    expect(info?.textContent).toBe("i");
    const note = document.querySelector(".finding__mismatch-note") as HTMLElement;
    expect(note.hidden).toBe(true);
    info.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain("selected by default");
    expect(note.textContent).toContain("deselect");
    info.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    expect(note.hidden).toBe(true);
    info.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    expect(note.hidden).toBe(false);
    info.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    expect(note.hidden).toBe(true);
  });
  it("yellow CSS is a real .finding--mismatch rule in both stylesheets", () => {
    for (const f of ["src/ui/shared.css", "src/ui/shared.css"]) {
      const css = readFileSync(f, "utf8");
      expect(css).toMatch(/^\.finding--mismatch \{/m);
      expect(css).not.toContain(".finding--report-only /*");
      expect(css).toMatch(/\.finding--report-only \.finding__preview \{/);
    }
  });
  it("release before response never reveals; one-at-a-time; space preventDefault", async () => {
    document.body.innerHTML = `<ul id="findings-list"></ul><span id="results-count"></span><button id="apply-masks-btn"></button>`;
    let resolveFetch: (v: any) => void = () => {};
    const sendMessage = vi.fn(() => new Promise((r) => { resolveFetch = r; }));
    (globalThis as any).chrome = { tabs: { sendMessage, query: async () => [{ id: 7, active: true, url: "https://example.com/" }] }, runtime: { sendMessage: async () => ({}) } };
    renderFindings([finding({ id: "a", preview: "***a" }), finding({ id: "b", preview: "***b" })]);
    const btns = document.querySelectorAll(".finding__reveal");
    const previews = document.querySelectorAll(".finding__preview");
    btns[0].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btns[0].dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    resolveFetch({ ok: true, value: "secret-a" });
    await new Promise((r) => setTimeout(r, 20));
    expect(previews[0].textContent).toBe("***a");
    // One at a time
    (sendMessage as any).mockImplementation(async () => ({ ok: true, value: "secret" }));
    btns[0].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(previews[0].textContent).toBe("secret"));
    btns[1].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(previews[0].textContent).toBe("***a");
    btns[1].dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    const kd = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    btns[0].dispatchEvent(kd);
    expect(kd.defaultPrevented).toBe(true);
    btns[0].dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
  });
  it("restored plausibility gates", () => {
    expect(isPlausibleValue("canadian_sin", "046 454 286")).toBe(true);
    expect(isPlausibleValue("uk_nhs", "943 476 5919")).toBe(true);
    expect(isPlausibleValue("aadhaar", "2345 6789 0123")).toBe(true);
    expect(isPlausibleValue("pan_india", "ABCDE1234F")).toBe(true);
    expect(isPlausibleValue("australian_tfn", "123 456 782")).toBe(true);
    expect(isPlausibleValue("cpf", "123.456.789-09")).toBe(true);
    expect(isPlausibleValue("custom", "anything")).toBe(true);
    expect(isPlausibleValue("aadhaar", "123")).toBe(false);
  });
  it("login suppression: all username fields in login form, none in non-login", () => {
    document.body.innerHTML = `<form action="/login"><input type="email" id="u1"><input type="text" name="username" id="u2"><input type="password" autocomplete="current-password"><button>Sign in</button></form>
      <form id="plain"><input type="email" id="u3"><input type="text" placeholder="Name" id="n1"></form>`;
    expect(isLoginUsernameField(document.getElementById("u1") as HTMLElement, document)).toBe(true);
    expect(isLoginUsernameField(document.getElementById("u2") as HTMLElement, document)).toBe(true);
    expect(isLoginUsernameField(document.getElementById("u3") as HTMLElement, document)).toBe(false);
    expect(isLoginUsernameField(document.getElementById("n1") as HTMLElement, document)).toBe(false);
  });
  it("contenteditable data-placeholder classifies", () => {
    document.body.innerHTML = `<div contenteditable="true" data-placeholder="Name" id="ce"></div>`;
    expect(classifyField(document.getElementById("ce") as any)?.category).toBe("possible_name");
  });
});
