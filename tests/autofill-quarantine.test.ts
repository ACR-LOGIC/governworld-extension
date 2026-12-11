// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
/**
 * Sensitive autofill must be quarantined like paste, not warn-only.
 *
 * Regression: a manager/browser fill of an SSN opened the Autofill Shield
 * dialog but left the raw value sitting in the field while the dialog was
 * pending — readable by page script, submittable via form.submit() (which
 * fires no submit event), and visible on screen. Detection must remove the
 * raw value from the field immediately; it may only come back through the
 * explicit "Keep Unchanged" choice, and sanitize/cancel never restore it.
 *
 * Honest scope: fills are simulated the way managers write fields (native
 * value setter + synthetic input/change). No real password-manager binary
 * was run; that live measurement remains outstanding.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOFILL_ANIMATION_NAME, initPasteGuard } from "../src/content/pasteGuard.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";
import type { PriorityItem } from "../src/shared/priorityItems.js";

const SSN = "123-45-6789";
const CARD = "4111 1111 1111 1111";

describe("autofill quarantine (block/redact, never warn-only)", () => {
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = "";
    document.head.innerHTML = "";
    const localStore: Record<string, unknown> = {
      settings: {
        protectionMode: "this-tab",
        enabledCategories: ["email", "ssn", "payment_card", "phone"],
      },
    };
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
      storage: {
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => Object.assign(localStore, obj)),
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.unstubAllGlobals();
  });

  const shield = () => document.getElementById("__governworld-paste-guard-host");

  function nativeSet(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto =
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function managerFill(
    el: HTMLInputElement | HTMLTextAreaElement,
    value: string,
    events: Array<"input" | "change"> = ["input", "change"]
  ): void {
    nativeSet(el, value);
    for (const type of events) el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  function pressKey(key: string, shiftKey = false): void {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })
    );
  }

  it("manager SSN fill: raw value leaves the field immediately, submit cannot leak it", () => {
    document.body.innerHTML = `
      <form action="/apply" id="apply-form">
        <input id="ssn" name="ssn" type="text" autocomplete="off" />
        <button type="submit">Apply</button>
      </form>`;
    const form = document.getElementById("apply-form") as HTMLFormElement;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(ssn, SSN);

    expect(shield()).not.toBeNull();
    // The raw SSN is NOT left in the field while the user decides.
    expect(ssn.value).toBe("");
    expect(new FormData(form).get("ssn")).toBe("");

    // Submit while the dialog is pending is blocked and carries nothing raw.
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    expect(ssn.value).toBe("");
  });

  it("sanitize choice puts only the redacted value back", () => {
    document.body.innerHTML = `<form><input id="ssn" name="ssn" type="text" /></form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(ssn, SSN);
    expect(ssn.value).toBe("");
    pressKey("Enter"); // primary action: Sanitize Field

    expect(shield()).toBeNull();
    expect(ssn.value).toContain("[REDACTED]");
    expect(ssn.value).not.toContain(SSN);
  });

  it("cancel (Escape) leaves the field cleared, raw never returns", () => {
    document.body.innerHTML = `<form><input id="ssn" name="ssn" type="text" /></form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(ssn, SSN);
    pressKey("Escape");

    expect(shield()).toBeNull();
    expect(ssn.value).toBe("");
    // Blurring afterwards does not resurrect or re-dialog the cleared value.
    ssn.dispatchEvent(new Event("blur", { bubbles: true }));
    expect(shield()).toBeNull();
    expect(ssn.value).toBe("");
  });

  it("raw value returns only via explicit Keep Unchanged (Tab to it, Enter)", async () => {
    document.body.innerHTML = `<form><input id="ssn" name="ssn" type="text" /></form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(ssn, SSN);
    expect(ssn.value).toBe("");
    // Let the dialog focus its primary button, then Tab to Keep Unchanged.
    await new Promise((r) => setTimeout(r, 5));
    pressKey("Tab");
    pressKey("Enter");

    expect(shield()).toBeNull();
    expect(ssn.value).toBe(SSN);
  });

  it("browser autofill animationstart path also quarantines", () => {
    document.body.innerHTML = `<form action="/checkout"><input id="ssn" type="text" /></form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    ssn.value = SSN;
    const anim = new Event("animationstart", { bubbles: true }) as AnimationEvent;
    Object.defineProperty(anim, "animationName", { value: AUTOFILL_ANIMATION_NAME });
    ssn.dispatchEvent(anim);

    expect(shield()).not.toBeNull();
    expect(ssn.value).toBe("");
  });

  it("textarea manager fill is quarantined the same way", () => {
    document.body.innerHTML = `<form><textarea id="notes" name="notes"></textarea></form>`;
    const notes = document.getElementById("notes") as HTMLTextAreaElement;
    cleanup = initPasteGuard(document);

    managerFill(notes, `SSN ${SSN}`);
    expect(shield()).not.toBeNull();
    expect(notes.value).toBe("");
    pressKey("Enter");
    expect(notes.value).toContain("[REDACTED]");
    expect(notes.value).not.toContain(SSN);
  });

  it("contenteditable programmatic fill is quarantined", () => {
    document.body.innerHTML = `<div id="editor" contenteditable="true"></div>`;
    const editor = document.getElementById("editor") as HTMLDivElement;
    cleanup = initPasteGuard(document);

    editor.textContent = SSN;
    editor.dispatchEvent(new Event("input", { bubbles: true }));

    expect(shield()).not.toBeNull();
    expect(editor.textContent).toBe("");
    pressKey("Escape");
    expect(editor.textContent).toBe("");
  });

  it("second sensitive fill while a dialog is open is cleared at once and queued", () => {
    document.body.innerHTML = `
      <form action="/checkout">
        <input id="ssn" name="ssn" type="text" />
        <input id="cc" name="cc" type="text" autocomplete="cc-number" />
      </form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    const cc = document.getElementById("cc") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(ssn, SSN);
    expect(shield()).not.toBeNull();
    expect(ssn.value).toBe("");

    // Manager fills the card field while the first dialog is still pending.
    managerFill(cc, CARD);
    expect(cc.value).toBe(""); // cleared immediately, not left raw

    // Resolve the first dialog; the queued card fill gets its own dialog.
    pressKey("Escape");
    expect(shield()).not.toBeNull();
    expect(cc.value).toBe("");

    pressKey("Enter"); // sanitize the card
    expect(shield()).toBeNull();
    expect(cc.value).toContain("[REDACTED]");
    expect(cc.value).not.toContain("4111");
  });

  it("framework-controlled input: page state never receives the raw fill", () => {
    document.body.innerHTML = `<form><input id="ssn" name="ssn" type="text" /></form>`;
    const ssn = document.getElementById("ssn") as HTMLInputElement;

    // Simulate React-style value tracking: an own `value` descriptor whose
    // setter records the last value the framework has seen. The framework's
    // input handler only syncs state when the DOM value differs from the
    // tracked value.
    const protoDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    let tracked = "";
    Object.defineProperty(ssn, "value", {
      configurable: true,
      get() {
        return protoDesc.get!.call(this);
      },
      set(v: string) {
        tracked = v;
        protoDesc.set!.call(this, v);
      },
    });
    let frameworkState = "";
    ssn.addEventListener("input", () => {
      const current = protoDesc.get!.call(ssn) as string;
      if (current !== tracked) {
        tracked = current;
        frameworkState = current;
      }
    });

    cleanup = initPasteGuard(document);
    managerFill(ssn, SSN);

    expect(shield()).not.toBeNull();
    expect(ssn.value).toBe("");
    // The framework synced the quarantined (empty) value, never the raw SSN,
    // so a state-driven submit has nothing raw to send.
    expect(frameworkState).toBe("");

    pressKey("Enter"); // sanitize
    expect(ssn.value).toContain("[REDACTED]");
    expect(frameworkState).toContain("[REDACTED]");
    expect(frameworkState).not.toContain(SSN);
  });

  it("safe autofill (name/address) and login email stay intact", () => {
    document.body.innerHTML = `
      <form action="/profile" id="profile">
        <input id="name" name="name" type="text" autocomplete="name" />
        <input id="street" name="street" type="text" autocomplete="street-address" />
      </form>
      <form action="/signin" id="login-form">
        <h2>Sign in</h2>
        <input id="email" name="email" type="email" autocomplete="username" />
        <input id="password" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`;
    cleanup = initPasteGuard(document);

    managerFill(document.getElementById("name") as HTMLInputElement, "Jane Smith");
    managerFill(document.getElementById("street") as HTMLInputElement, "123 Main Street");
    managerFill(document.getElementById("email") as HTMLInputElement, "alice@example.com");
    managerFill(document.getElementById("password") as HTMLInputElement, "Sup3rS3cret!");

    expect(shield()).toBeNull();
    expect((document.getElementById("name") as HTMLInputElement).value).toBe("Jane Smith");
    expect((document.getElementById("street") as HTMLInputElement).value).toBe("123 Main Street");
    expect((document.getElementById("email") as HTMLInputElement).value).toBe("alice@example.com");
    expect((document.getElementById("password") as HTMLInputElement).value).toBe("Sup3rS3cret!");
  });

  it("SSN autofilled into a login form is still quarantined", () => {
    document.body.innerHTML = `
      <form action="/signin" id="login-form">
        <h2>Sign in</h2>
        <input id="email" name="email" type="email" autocomplete="username" />
        <input id="password" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`;
    const email = document.getElementById("email") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    managerFill(email, SSN);
    expect(shield()).not.toBeNull();
    expect(email.value).toBe("");
  });

  it("Priority Item autofill is quarantined and sanitized", () => {
    const account: PriorityItem = {
      id: "p-acct",
      label: "Primary account",
      value: "00123456789",
      enabled: true,
      matchMode: "exact",
      action: "mask",
    };
    document.body.innerHTML = `<form><input id="acct" name="acct" type="text" /></form>`;
    const acct = document.getElementById("acct") as HTMLInputElement;
    cleanup = initPasteGuard(document, {
      initialSettings: normalizeSettings({ ...DEFAULT_SETTINGS, priorityItemsEnabled: true }),
      initialPriorityItems: [account],
    });

    managerFill(acct, "00123456789");
    expect(shield()).not.toBeNull();
    expect(acct.value).toBe("");
    pressKey("Enter");
    expect(acct.value).toBe("[REDACTED]");
  });

  it("locked vault: autofill with no detector match is quarantined and disclosed, not silent", () => {
    document.body.innerHTML = `<form><input id="acct" name="acct" type="text" /></form>`;
    const acct = document.getElementById("acct") as HTMLInputElement;
    cleanup = initPasteGuard(document, {
      initialSettings: normalizeSettings({ ...DEFAULT_SETTINGS, priorityItemsEnabled: true }),
      initialPriorityState: "locked",
    });

    managerFill(acct, "00123456789");
    // Priority Items could not be checked: value leaves the field and a
    // disclosure dialog appears instead of the fill passing silently.
    expect(shield()).not.toBeNull();
    expect(acct.value).toBe("");
  });

  it("silent fill caught on submit: field cleared, sanitize resubmits clean", () => {
    document.body.innerHTML = `
      <form action="/apply" id="apply-form">
        <input id="ssn" name="ssn" type="text" />
        <button type="submit">Apply</button>
      </form>`;
    const form = document.getElementById("apply-form") as HTMLFormElement;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    const submittedValues: string[] = [];
    form.addEventListener("submit", () => submittedValues.push(ssn.value));
    cleanup = initPasteGuard(document);

    // Silent fill: no input/change/animation events at all.
    nativeSet(ssn, SSN);
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);

    expect(submit.defaultPrevented).toBe(true);
    expect(shield()).not.toBeNull();
    expect(ssn.value).toBe(""); // quarantined, form.submit() could not leak it

    pressKey("Enter"); // Sanitize & Submit
    expect(shield()).toBeNull();
    expect(ssn.value).toContain("[REDACTED]");
    // The approved resubmit reached the page carrying only the redacted value.
    expect(submittedValues[submittedValues.length - 1]).toContain("[REDACTED]");
    expect(submittedValues.join(" ")).not.toContain(SSN);
  });

  it("silent fill on submit: explicit Submit Unchanged resubmits once, no dialog loop", async () => {
    document.body.innerHTML = `
      <form action="/apply" id="apply-form">
        <input id="ssn" name="ssn" type="text" />
        <button type="submit">Apply</button>
      </form>`;
    const form = document.getElementById("apply-form") as HTMLFormElement;
    const ssn = document.getElementById("ssn") as HTMLInputElement;
    const submittedValues: string[] = [];
    form.addEventListener("submit", (e) => {
      submittedValues.push(ssn.value);
      e.preventDefault(); // keep jsdom from navigating
    });
    cleanup = initPasteGuard(document);

    nativeSet(ssn, SSN);
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(shield()).not.toBeNull();
    expect(ssn.value).toBe("");

    await new Promise((r) => setTimeout(r, 5));
    pressKey("Tab"); // focus Submit Unchanged
    pressKey("Enter");

    expect(shield()).toBeNull();
    expect(ssn.value).toBe(SSN); // restored only by the explicit choice
    expect(submittedValues).toContain(SSN); // and actually submitted, once approved
  });
});
