// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
/**
 * Item 2 — category-off disclosure + leak paths.
 *
 * Regressions covered:
 * a) The named category_off coverage warning never rendered: content pushed
 *    {cause:"category_off",detail:"ssn"} and the popup had a renderer, but
 *    the COVERAGE_WARNING_CAUSES allowlist in shared/messages.ts omitted
 *    "category_off", so validation stripped it at SCAN_RESULT and
 *    POPUP_STATE. An over-long detail also dropped the whole warning.
 * b) The popup claimed Full before a rescan: toggling a category off only
 *    saved settings and the stored verdict was replayed verbatim.
 * c) An SSN pasted raw, or typed and submitted into a GET form URL, escaped
 *    silently when the ssn category was disabled.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMessage } from "../src/shared/messages.js";
import {
  ALL_CATEGORIES,
  DEFAULT_SETTINGS,
  downgradeCoverageForReducedChecking,
  normalizeSettings,
} from "../src/shared/settings.js";
import { UI_TRANSLATIONS } from "../src/shared/i18n.js";
import {
  CATEGORY_OFF_DISCLOSURE_STRINGS,
  initPasteGuard,
} from "../src/content/pasteGuard.js";
import { refreshCoverageAfterSettingsChange, renderState } from "../src/popup/popup.js";
import type { PopupState } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");

const SSN = "219-09-9999";
const ssnOffSettings = () =>
  normalizeSettings({
    ...DEFAULT_SETTINGS,
    enabledCategories: DEFAULT_SETTINGS.enabledCategories.filter((c) => c !== "ssn"),
  });

describe("a) category_off warning survives validation end to end", () => {
  it("survives SCAN_RESULT validation with its detail", () => {
    const result = validateMessage({
      type: "SCAN_RESULT",
      requestId: "r1",
      sessionId: "s1",
      findings: [],
      stats: {
        visibleChars: 100,
        truncated: false,
        coverageStatus: "PARTIALLY_SCANNED",
        coverageWarnings: [{ cause: "category_off", count: 1, detail: "ssn" }],
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "SCAN_RESULT") {
      expect(result.message.stats.coverageWarnings).toEqual([
        { cause: "category_off", count: 1, detail: "ssn" },
      ]);
    }
  });

  it("survives POPUP_STATE validation with its detail", () => {
    const result = validateMessage({
      type: "POPUP_STATE",
      requestId: "r1",
      state: {
        mode: "local",
        scanning: false,
        scanned: true,
        truncated: false,
        visibleChars: 100,
        findings: [],
        consentRequired: false,
        coverageStatus: "PARTIALLY_SCANNED",
        coverageWarnings: [{ cause: "category_off", count: 1, detail: "ssn" }],
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "POPUP_STATE") {
      expect(result.message.state.coverageWarnings).toEqual([
        { cause: "category_off", count: 1, detail: "ssn" },
      ]);
    }
  });

  it("truncates an over-long detail instead of dropping the warning", () => {
    const result = validateMessage({
      type: "SCAN_RESULT",
      requestId: "r1",
      sessionId: "s1",
      findings: [],
      stats: {
        visibleChars: 100,
        truncated: false,
        coverageStatus: "PARTIALLY_SCANNED",
        coverageWarnings: [{ cause: "category_off", count: 3, detail: "x".repeat(900) }],
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === "SCAN_RESULT") {
      expect(result.message.stats.coverageWarnings).toHaveLength(1);
      expect(result.message.stats.coverageWarnings?.[0].detail).toHaveLength(512);
    }
  });
});

describe("b) toggle-off downgrades stored Full to Partial without a rescan", () => {
  it("downgrades FULLY_SCANNED and NO_SENSITIVE_DATA_DETECTED, naming the category", () => {
    for (const status of ["FULLY_SCANNED", "NO_SENSITIVE_DATA_DETECTED"] as const) {
      const out = downgradeCoverageForReducedChecking(status, undefined, ssnOffSettings());
      expect(out.coverageStatus).toBe("PARTIALLY_SCANNED");
      expect(out.coverageWarnings).toEqual([
        { cause: "category_off", count: 1, detail: "ssn" },
      ]);
    }
  });

  it("downgrades on a raised threshold and refreshes a stale warning", () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      confidenceThresholds: { ...DEFAULT_SETTINGS.confidenceThresholds, ssn: 0.9 },
    });
    const out = downgradeCoverageForReducedChecking(
      "PARTIALLY_SCANNED",
      [
        { cause: "category_off", count: 1, detail: "email" },
        { cause: "truncated", count: 1 },
      ],
      settings
    );
    expect(out.coverageStatus).toBe("PARTIALLY_SCANNED");
    expect(out.coverageWarnings).toContainEqual({ cause: "truncated", count: 1 });
    expect(out.coverageWarnings).toContainEqual({
      cause: "category_off",
      count: 1,
      detail: "ssn",
    });
  });

  it("leaves the verdict untouched when checking is not reduced", () => {
    const warnings = [{ cause: "category_off" as const, count: 1, detail: "ssn" }];
    const out = downgradeCoverageForReducedChecking(
      "PARTIALLY_SCANNED",
      warnings,
      normalizeSettings({ ...DEFAULT_SETTINGS })
    );
    // A scan that ran with ssn off stays Partial after re-enabling.
    expect(out.coverageStatus).toBe("PARTIALLY_SCANNED");
    expect(out.coverageWarnings).toEqual(warnings);
    const full = downgradeCoverageForReducedChecking(
      "FULLY_SCANNED",
      undefined,
      normalizeSettings({ ...DEFAULT_SETTINGS })
    );
    expect(full.coverageStatus).toBe("FULLY_SCANNED");
    expect(full.coverageWarnings).toBeUndefined();
  });

  it("worker re-judges the stored verdict and pushes fresh state on category/threshold change", () => {
    const sw = read("src/service-worker/index.ts");
    expect(sw).toContain("downgradeCoverageForReducedChecking(");
    expect(sw).toContain("settings-coverage-updated");
  });

  it("popup renders the named warning and never Full while a category is off", async () => {
    document.body.innerHTML = `
      <p id="coverage-status"></p>
      <p id="coverage-deferred"></p>
      <p id="scan-coverage-statement"></p>
      <p id="coverage-windows-detail"></p>
      <div id="coverage-warnings-banner"><span id="coverage-warnings-findings-count"></span>
        <ul id="coverage-warnings-list"></ul></div>
      <div id="protection-compact-stats"></div>
      <div id="protection-compact-coverage"></div>
      <div id="excepted-count-note"></div>
      <div id="skipped-profiles-summary"></div>`;
    const state: PopupState = {
      mode: "local",
      scanning: false,
      scanned: true,
      truncated: false,
      visibleChars: 500,
      findings: [],
      consentRequired: false,
      coverageStatus: "FULLY_SCANNED",
      frameCoverage: {
        framesFound: 2,
        framesScanned: 2,
        framesSkippedCount: 0,
        complete: true,
        summaryLine: "All frames scanned (2 of 2).",
      },
    };
    renderState(state);
    // The renderState call above also seeds lastState for the toggle below.
    expect(document.getElementById("coverage-status")?.textContent).toContain("Fully");

    refreshCoverageAfterSettingsChange(ssnOffSettings());
    const verdict = document.getElementById("coverage-status");
    expect(verdict?.textContent).toContain("Partial");
    expect(verdict?.getAttribute("data-tone")).toBe("warn");
    const warning = document.querySelector(
      '#coverage-warnings-list li[data-cause="category_off"]'
    );
    expect(warning?.textContent).toContain("ssn");
    expect(warning?.textContent).toContain("not checked");
    // Compact bar must not claim all-frames as a full-coverage verdict.
    await vi.waitFor(() => {
      expect(document.getElementById("protection-compact-coverage")?.textContent).toBe(
        "Coverage: Partial — see Details"
      );
    });
  });
});

describe("c) paste/submit of a disabled-category value discloses, never silent", () => {
  let teardown: (() => void) | null = null;
  let shadow: ShadowRoot | null = null;

  const captureShadow = () => {
    shadow = null;
    const original = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit
    ) {
      shadow = original.call(this, init);
      return shadow;
    });
  };
  const dialogText = () => shadow?.textContent ?? "";
  const press = (id: string) => {
    const btn = shadow?.getElementById(id) as HTMLButtonElement | null;
    expect(btn, `dialog button ${id}`).toBeTruthy();
    btn!.click();
  };
  const dialogShown = () => Boolean(document.getElementById("__governworld-paste-guard-host"));
  const makePaste = (target: Element, text: string): Event => {
    const view = target.ownerDocument!.defaultView!;
    const event = new view.Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: { getData: (t: string) => string };
    };
    event.clipboardData = { getData: (type: string) => (type.startsWith("text") ? text : "") };
    return event;
  };

  afterEach(() => {
    teardown?.();
    teardown = null;
    document.body.innerHTML = "";
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  it("paste SSN with ssn off: disclosure, proceed inserts, cancel does not", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const input = document.createElement("input");
    document.body.appendChild(input);

    const cancelPaste = makePaste(input, `my ssn is ${SSN}`);
    input.dispatchEvent(cancelPaste);
    expect(cancelPaste.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Category turned off");
    expect(dialogText()).toContain("SSN");
    expect(dialogText()).toContain("did not check or protect");
    expect(dialogText()).toContain("Proceed anyway");
    expect(dialogText()).toContain("Open Settings to re-enable");
    // The raw value is not shown back in the dialog.
    expect(dialogText()).not.toContain(SSN);
    press("gw-btn-cancel");
    expect(input.value).toBe("");
    expect(dialogShown()).toBe(false);

    const proceedPaste = makePaste(input, `my ssn is ${SSN}`);
    input.dispatchEvent(proceedPaste);
    expect(proceedPaste.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(input.value).toContain(SSN);
  });

  it("benign paste and enabled-category behavior are unchanged", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const input = document.createElement("input");
    document.body.appendChild(input);

    const benign = makePaste(input, "buy milk tomorrow");
    input.dispatchEvent(benign);
    expect(benign.defaultPrevented).toBe(false);
    expect(dialogShown()).toBe(false);

    // Email is still enabled: the normal shield dialog, not category-off.
    const emailPaste = makePaste(input, "contact jane@example.com please");
    input.dispatchEvent(emailPaste);
    expect(emailPaste.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).not.toContain("Category turned off");
    press("gw-btn-cancel");
    expect(input.value).toBe("");
  });

  it("mixed paste discloses the disabled part and Sanitize redacts it too", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const input = document.createElement("input");
    document.body.appendChild(input);

    const event = makePaste(input, `jane@example.com ssn ${SSN}`);
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Also found SSN");
    expect(dialogText()).toContain("was not checked or protected");
    press("gw-btn-sanitize");
    expect(input.value).not.toContain(SSN);
    expect(input.value).not.toContain("jane@example.com");
  });

  it("typed SSN in a GET form: intercepted before navigation, cancel submits nothing", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/search";
    const input = document.createElement("input");
    input.type = "text";
    input.name = "q";
    input.value = SSN;
    form.appendChild(input);
    document.body.appendChild(form);
    const requestSubmit = vi.fn();
    form.requestSubmit = requestSubmit;

    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    // preventDefault is what stops the GET navigation that would put the
    // SSN in the URL.
    expect(event.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Category turned off");
    expect(dialogText()).toContain("fields were cleared");
    // Quarantined while the choice is pending: no raw value to leak.
    expect(input.value).toBe("");
    press("gw-btn-cancel");
    expect(requestSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("typed SSN GET submit: proceed anyway restores and submits once, explicitly", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const form = document.createElement("form");
    form.method = "get";
    const input = document.createElement("input");
    input.type = "text";
    input.name = "q";
    input.value = SSN;
    form.appendChild(input);
    document.body.appendChild(form);
    const requestSubmit = vi.fn();
    form.requestSubmit = requestSubmit;

    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    press("gw-btn-raw");
    expect(input.value).toBe(SSN);
    expect(requestSubmit).toHaveBeenCalledTimes(1);
  });

  it("benign form submit is untouched", () => {
    captureShadow();
    teardown = initPasteGuard(document, { initialSettings: ssnOffSettings() });
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "text";
    input.value = "buy milk tomorrow";
    form.appendChild(input);
    document.body.appendChild(form);

    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(dialogShown()).toBe(false);
    expect(input.value).toBe("buy milk tomorrow");
  });

  it("disclosure copy exists in all 7 locales and matches i18n.ts", () => {
    const keyMap = {
      title: "category_off_disclosure_title",
      subtitle: "category_off_disclosure_subtitle",
      openSettings: "category_off_disclosure_open_settings",
      proceed: "category_off_disclosure_proceed",
      cancel: "category_off_disclosure_cancel",
      mixedNote: "category_off_disclosure_mixed_note",
      badge: "category_off_disclosure_badge",
      fieldsCleared: "category_off_disclosure_fields_cleared",
    } as const;
    for (const lang of ["en", "es", "fr", "de", "ja", "pt", "zh"] as const) {
      const strings = CATEGORY_OFF_DISCLOSURE_STRINGS[lang];
      expect(strings, lang).toBeDefined();
      for (const [field, key] of Object.entries(keyMap)) {
        expect(
          strings[field as keyof typeof strings],
          `${lang}.${field} must match i18n ${key}`
        ).toBe(UI_TRANSLATIONS[lang][key]);
        expect(strings[field as keyof typeof strings].trim().length).toBeGreaterThan(0);
      }
    }
    // Sanity: ALL_CATEGORIES really contains the category under test.
    expect(ALL_CATEGORIES).toContain("ssn");
  });
});
