// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
/**
 * Item 4 — locked-vault Proceed anyway + benign interception scope.
 *
 * Regressions covered (none of these pressed Proceed before):
 * a) Locked-paste Proceed inserted nothing and toasted "Pasted as-is":
 *    the tracker was marked with only the pasted text, so the insert's
 *    own input event looked like a fresh fill whenever pre-existing
 *    text was present; the guard quarantined (cleared) the whole field
 *    and re-showed the dialog. Contenteditable insert also returned
 *    true unconditionally when execCommand/selection failed.
 * b) Benign pastes are intercepted while locked (by design — no silent
 *    Priority pass), but the editor-mediated beforeinput path returned
 *    silently with no locked check, and focusing a pre-filled benign
 *    field cleared its value.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROCEED_STRINGS,
  initPasteGuard,
  insertTextIntoElement,
} from "../src/content/pasteGuard.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";
import type { Settings } from "../src/shared/settings.js";
import { UI_TRANSLATIONS } from "../src/shared/i18n.js";

const SSN = "219-09-9999";

const lockedSettings = () =>
  normalizeSettings({ ...DEFAULT_SETTINGS, priorityItemsEnabled: true });
const ssnOffSettings = (priority: boolean) =>
  normalizeSettings({
    ...DEFAULT_SETTINGS,
    priorityItemsEnabled: priority,
    enabledCategories: DEFAULT_SETTINGS.enabledCategories.filter((c) => c !== "ssn"),
  });

describe("Item 4: locked-vault Proceed anyway actually inserts, once", () => {
  let teardown: (() => void) | null = null;
  let shadows: Array<{ host: Element; shadow: ShadowRoot }> = [];
  // Toast host/shadow persist across tests (manager singleton re-attaches
  // its host), so toast lookup searches every shadow ever captured.
  const allShadows: Array<{ host: Element; shadow: ShadowRoot }> = [];

  const captureShadows = () => {
    shadows = [];
    const original = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit
    ) {
      const shadow = original.call(this, init);
      shadows.push({ host: this, shadow });
      allShadows.push({ host: this, shadow });
      return shadow;
    });
  };
  const dialogShown = () =>
    Boolean(document.getElementById("__governworld-paste-guard-host"));
  const dialogText = () =>
    shadows
      .filter((s) => s.host.id === "__governworld-paste-guard-host" && s.host.isConnected)
      .map((s) => s.shadow.textContent ?? "")
      .join("\n");
  const toastText = () => {
    // Latest toast only: earlier toasts may still be fading in the stack.
    const entry = [...allShadows]
      .reverse()
      .find((s) => s.host.hasAttribute("data-gw-toast-host") && s.host.isConnected);
    const toasts = entry?.shadow.querySelectorAll(".gw-toast");
    return toasts && toasts.length > 0 ? (toasts[toasts.length - 1].textContent ?? "") : "";
  };
  const press = (id: string) => {
    const entry = [...shadows]
      .reverse()
      .find((s) => s.host.id === "__governworld-paste-guard-host" && s.host.isConnected);
    const btn = entry?.shadow.getElementById(id) as HTMLButtonElement | null;
    expect(btn, `dialog button ${id}`).toBeTruthy();
    btn!.click();
  };
  const makePaste = (target: Element, text: string): Event => {
    const event = new window.Event("paste", { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: { getData: (t: string) => string };
    };
    event.clipboardData = { getData: (type: string) => (type.startsWith("text") ? text : "") };
    target.dispatchEvent(event);
    return event;
  };
  const init = (settings: Settings, state: "locked" | "disabled" = "locked") => {
    vi.stubGlobal("chrome", {
      runtime: {
        id: "test-extension-id",
        sendMessage: vi.fn(async () => ({ ok: true, state, items: [] })),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
        getURL: (p: string) => `chrome-extension://test/${p}`,
      },
      storage: {
        local: { get: vi.fn(async () => ({ settings })) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
    teardown = initPasteGuard(document, {
      initialSettings: settings,
      initialPriorityState: state,
    });
  };

  afterEach(() => {
    teardown?.();
    teardown = null;
    document.body.innerHTML = "";
    document.head.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("benign paste locked, empty input: disclosure, Proceed inserts exactly once", () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    document.body.appendChild(input);

    const event = makePaste(input, "buy milk tomorrow");
    expect(event.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Priority Items locked");
    expect(input.value).toBe("");

    press("gw-btn-raw"); // Proceed anyway
    expect(input.value).toBe("buy milk tomorrow");
    expect(dialogShown()).toBe(false); // no second dialog from our own insert
    expect(toastText()).toContain("Pasted as-is (Priority Items locked).");
  });

  it("Proceed with pre-existing input text at a mid-field caret keeps it and inserts once", () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    input.value = "Hello world";
    document.body.appendChild(input);
    input.focus(); // focus disclosure for the pre-existing text
    expect(dialogShown()).toBe(true);
    expect(input.value).toBe("Hello world");
    press("gw-btn-cancel");
    input.setSelectionRange(5, 5);

    makePaste(input, " brave");
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(input.value).toBe("Hello brave world");
    expect(dialogShown()).toBe(false);
  });

  it("Proceed with pre-existing textarea text keeps it and inserts once", () => {
    captureShadows();
    init(lockedSettings());
    const area = document.createElement("textarea");
    area.value = "Dear team, ";
    document.body.appendChild(area);
    area.setSelectionRange(area.value.length, area.value.length);

    makePaste(area, "see you at noon");
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(area.value).toBe("Dear team, see you at noon");
    expect(dialogShown()).toBe(false);
  });

  it("Proceed into contenteditable restores the saved caret after dialog focus steal", () => {
    captureShadows();
    init(lockedSettings());
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "Hello world";
    document.body.appendChild(editor);
    const range = document.createRange();
    range.setStart(editor.firstChild!, 5);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    makePaste(editor, " brave");
    expect(dialogShown()).toBe(true);
    // The dialog steals focus/selection before the user chooses.
    sel.removeAllRanges();
    press("gw-btn-raw");
    expect(editor.textContent).toBe("Hello brave world");
    expect(dialogShown()).toBe(false);
    expect(toastText()).toContain("Pasted as-is (Priority Items locked).");
  });

  it("forced insert failure: toast says it did not go in, field and clipboard text preserved", () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    input.value = "Hello ";
    document.body.appendChild(input);
    input.setSelectionRange(6, 6);

    makePaste(input, "world123");
    expect(dialogShown()).toBe(true);
    input.readOnly = true; // insertion will now fail
    press("gw-btn-raw");
    expect(input.value).toBe("Hello "); // pre-existing text untouched
    expect(dialogShown()).toBe(false);
    expect(toastText()).toContain("did not go in");
    expect(toastText()).toContain("still on the clipboard");
    expect(toastText()).not.toContain("Pasted as-is");

    // The text is still available: paste again once writable, Proceed works.
    input.readOnly = false;
    input.setSelectionRange(6, 6);
    makePaste(input, "world123");
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(input.value).toBe("Hello world123");
    expect(dialogShown()).toBe(false);
  });

  it("contenteditable insert failure is reported, not toasted as success", () => {
    captureShadows();
    init(lockedSettings());
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "Hello ";
    document.body.appendChild(editor);

    makePaste(editor, "world123");
    expect(dialogShown()).toBe(true);
    editor.remove(); // target gone before Proceed
    press("gw-btn-raw");
    expect(editor.textContent).toBe("Hello ");
    expect(toastText()).toContain("did not go in");
    expect(toastText()).not.toContain("Pasted as-is");
  });

  it("category-off Proceed with pre-existing text inserts once; toast names the real cause", () => {
    captureShadows();
    init(ssnOffSettings(false), "disabled");
    const input = document.createElement("input");
    input.value = "Note: ";
    document.body.appendChild(input);
    input.setSelectionRange(6, 6);

    makePaste(input, `ssn ${SSN}`);
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Category turned off");
    press("gw-btn-raw");
    expect(input.value).toBe(`Note: ssn ${SSN}`);
    expect(dialogShown()).toBe(false);
    expect(toastText()).toContain("category turned off; not checked");
    expect(toastText()).not.toContain("Priority Items locked");
  });

  it("locked + category-off Proceed toast discloses both", () => {
    captureShadows();
    init(ssnOffSettings(true));
    const input = document.createElement("input");
    document.body.appendChild(input);

    makePaste(input, `ssn ${SSN}`);
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(input.value).toBe(`ssn ${SSN}`);
    expect(dialogShown()).toBe(false);
    expect(toastText()).toContain("Priority Items locked; category turned off");
  });

  it("Sanitize with pre-existing text inserts once, no re-quarantine", () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    input.value = "Hello ";
    document.body.appendChild(input);
    input.setSelectionRange(6, 6);

    makePaste(input, "contact jane@example.com");
    expect(dialogShown()).toBe(true);
    press("gw-btn-sanitize");
    expect(input.value).toContain("Hello ");
    expect(input.value).not.toContain("jane@example.com");
    expect(dialogShown()).toBe(false);
    expect(toastText()).toContain("Sanitized text pasted safely.");
  });

  it("editor-mediated beforeinput paste locked: disclosure, Proceed inserts diff once", async () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    input.value = "Hello ";
    document.body.appendChild(input);
    input.setSelectionRange(6, 6);

    const before = new window.Event("beforeinput", {
      bubbles: true,
      cancelable: true,
    }) as Event & { inputType?: string; dataTransfer?: unknown };
    before.inputType = "insertFromPaste";
    before.dataTransfer = null; // Chromium/editor-mediated: no payload
    input.dispatchEvent(before);
    // The editor inserts and fires input before the microtask runs.
    input.value = "Hello world123";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    // Disclosed, with pre-existing text restored while deciding.
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Priority Items locked");
    expect(input.value).toBe("Hello ");

    press("gw-btn-raw");
    expect(input.value).toBe("Hello world123");
    expect(dialogShown()).toBe(false);
  });

  it("focusing a pre-filled benign field locked: disclosed in place, value intact", () => {
    captureShadows();
    init(lockedSettings());
    const area = document.createElement("textarea");
    area.value = "buy milk tomorrow";
    document.body.appendChild(area);

    area.dispatchEvent(new window.Event("focus", { bubbles: true }));
    expect(area.value).toBe("buy milk tomorrow"); // not cleared
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("Priority Items locked");
    expect(dialogText()).toContain("left in place");

    press("gw-btn-cancel");
    expect(area.value).toBe("buy milk tomorrow");
    expect(dialogShown()).toBe(false);
    // Blur afterwards neither clears nor re-dialogs the same value.
    area.dispatchEvent(new window.Event("blur", { bubbles: true }));
    expect(area.value).toBe("buy milk tomorrow");
    expect(dialogShown()).toBe(false);
  });

  it("focusing a pre-filled contenteditable locked: value intact, Proceed keeps it", () => {
    captureShadows();
    init(lockedSettings());
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "meeting notes here";
    document.body.appendChild(editor);

    editor.dispatchEvent(new window.Event("focus", { bubbles: true }));
    expect(editor.textContent).toBe("meeting notes here");
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(editor.textContent).toBe("meeting notes here");
    expect(dialogShown()).toBe(false);
  });

  it("focusing a pre-filled sensitive field discloses without destroying it", () => {
    captureShadows();
    init(normalizeSettings({ ...DEFAULT_SETTINGS }), "disabled");
    const input = document.createElement("input");
    input.value = `SSN ${SSN}`;
    document.body.appendChild(input);

    input.dispatchEvent(new window.Event("focus", { bubbles: true }));
    expect(input.value).toBe(`SSN ${SSN}`); // left in place while deciding
    expect(dialogShown()).toBe(true);
    expect(dialogText()).toContain("left in place");
    press("gw-btn-cancel");
    expect(input.value).toBe(`SSN ${SSN}`);
    expect(dialogShown()).toBe(false);
  });

  it("autofill appended to known pre-existing text quarantines only the fill", () => {
    captureShadows();
    init(normalizeSettings({ ...DEFAULT_SETTINGS }), "disabled");
    const input = document.createElement("input");
    input.value = "Hello ";
    document.body.appendChild(input);
    // Focus inspects the benign pre-existing text (no dialog, unlocked).
    input.dispatchEvent(new window.Event("focus", { bubbles: true }));
    expect(dialogShown()).toBe(false);

    input.value = `Hello ${SSN}`;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(dialogShown()).toBe(true);
    expect(input.value).toBe("Hello "); // pre-existing kept, fill removed
    press("gw-btn-cancel");
    expect(input.value).toBe("Hello ");
    expect(dialogShown()).toBe(false);
  });

  it("locked autofill Proceed restores the held value once, no second dialog", () => {
    captureShadows();
    init(lockedSettings());
    const input = document.createElement("input");
    document.body.appendChild(input);

    input.value = "00123456789";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    expect(dialogShown()).toBe(true);
    expect(input.value).toBe(""); // quarantined while deciding
    press("gw-btn-raw"); // Proceed anyway
    expect(input.value).toBe("00123456789");
    expect(dialogShown()).toBe(false);
  });

  it("locked submit Proceed releases one submission; the next discloses again", async () => {
    captureShadows();
    init(lockedSettings());
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "text";
    input.value = "buy milk tomorrow";
    form.appendChild(input);
    document.body.appendChild(form);
    const requestSubmit = vi.fn(() => {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    form.requestSubmit = requestSubmit;

    const first = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    press("gw-btn-raw");
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(dialogShown()).toBe(false);

    await new Promise((r) => setTimeout(r, 0));
    const second = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true); // not a silent pass
  });

  it("insertTextIntoElement returns honest results", () => {
    const readOnly = document.createElement("input");
    readOnly.value = "Hello ";
    readOnly.readOnly = true;
    document.body.appendChild(readOnly);
    expect(insertTextIntoElement(readOnly, "world")).toBe(false);
    expect(readOnly.value).toBe("Hello ");

    const disabled = document.createElement("input");
    disabled.disabled = true;
    document.body.appendChild(disabled);
    expect(insertTextIntoElement(disabled, "world")).toBe(false);
    expect(disabled.value).toBe("");

    // Contenteditable with no selection anywhere: caret goes to the end
    // and the text verifiably lands instead of vanishing.
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "Hello ";
    document.body.appendChild(editor);
    window.getSelection()?.removeAllRanges();
    expect(insertTextIntoElement(editor, "world")).toBe(true);
    expect(editor.textContent).toBe("Hello world");

    const detached = document.createElement("div");
    detached.setAttribute("contenteditable", "true");
    detached.textContent = "Hello ";
    expect(insertTextIntoElement(detached, "world")).toBe(false);
    expect(detached.textContent).toBe("Hello ");
  });

  it("proceed copy exists in all 7 locales and matches i18n.ts", () => {
    const keyMap = {
      pastedAsIsLocked: "locked_proceed_pasted_as_is",
      pastedAsIsCategoryOff: "locked_proceed_pasted_as_is_category_off",
      pastedAsIsLockedCategoryOff: "locked_proceed_pasted_as_is_locked_category_off",
      insertFailed: "locked_proceed_insert_failed",
      insertFailedSanitized: "locked_proceed_insert_failed_sanitized",
      existingTextKept: "locked_proceed_existing_text_kept",
      autofillExistingKept: "locked_proceed_autofill_existing_kept",
      autofillNewValueRemoved: "locked_proceed_autofill_new_value_removed",
    } as const;
    for (const lang of ["en", "es", "fr", "de", "ja", "pt", "zh"] as const) {
      const strings = PROCEED_STRINGS[lang];
      expect(strings, lang).toBeDefined();
      for (const [field, key] of Object.entries(keyMap)) {
        expect(strings[field as keyof typeof strings], `${lang}.${field}`).toBe(
          UI_TRANSLATIONS[lang][key]
        );
        expect(strings[field as keyof typeof strings].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
