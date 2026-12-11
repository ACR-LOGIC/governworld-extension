// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUTOFILL_ANIMATION_NAME,
  LOGIN_ALLOWANCE_STORAGE_KEY,
  LOGIN_INDICATOR_HOST_ID,
  classifyLoginForm,
  initPasteGuard,
} from "../src/content/pasteGuard.js";
import {
  LOGIN_MODE_BADGE_TEXT,
  LOGIN_MODE_INDICATOR_TEXT,
  loginModeSessionKey,
} from "../src/shared/loginMode.js";
import { UI_TRANSLATIONS, SUPPORTED_LANGUAGES } from "../src/shared/i18n.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Items 3 & 7: Login-aware input guard & three-layer autofill detection", () => {
  let localStore: Record<string, unknown>;
  let sentMessages: Array<Record<string, unknown>>;
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    localStore = {
      settings: {
        protectionMode: "this-tab",
        enabledCategories: ["email", "ssn", "credit_card", "phone"],
      },
    };
    sentMessages = [];
    document.body.innerHTML = "";
    document.head.innerHTML = "";

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
          sentMessages.push(msg);
          return { ok: true };
        }),
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string | string[]) => {
            if (typeof key === "string") return { [key]: localStore[key] };
            if (Array.isArray(key)) {
              const out: Record<string, unknown> = {};
              for (const k of key) out[k] = localStore[k];
              return out;
            }
            return { ...localStore };
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    });
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.unstubAllGlobals();
  });

  function createLoginForm(): { form: HTMLFormElement; email: HTMLInputElement; password: HTMLInputElement } {
    document.body.innerHTML = `
      <form action="/signin" id="login-form">
        <h2>Sign in</h2>
        <input id="email" name="email" type="email" autocomplete="username" />
        <input id="password" name="password" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>
    `;
    return {
      form: document.getElementById("login-form") as HTMLFormElement,
      email: document.getElementById("email") as HTMLInputElement,
      password: document.getElementById("password") as HTMLInputElement,
    };
  }

  it("classifies standard login forms and rejects signup, password-reset, and URL-only pages", () => {
    const { form } = createLoginForm();
    const loginCls = classifyLoginForm(form, document);
    expect(loginCls.isLogin).toBe(true);
    expect(loginCls.hasVisiblePassword).toBe(true);
    expect(loginCls.score).toBeGreaterThanOrEqual(5);

    // Signup form with autocomplete="new-password" MUST be excluded
    document.body.innerHTML = `
      <form action="/auth" id="signup-form">
        <h2>Create account</h2>
        <input type="email" autocomplete="username" />
        <input type="password" autocomplete="new-password" />
        <button type="submit">Sign up</button>
      </form>
    `;
    const signupCls = classifyLoginForm(document.getElementById("signup-form") as HTMLFormElement, document);
    expect(signupCls.isLogin).toBe(false);
    expect(signupCls.excludedReason).toBe("new_password_autocomplete");

    // Two visible password fields (password + confirm) MUST be excluded
    document.body.innerHTML = `
      <form action="/login" id="reset-form">
        <input type="email" />
        <input type="password" name="p1" />
        <input type="password" name="p2" />
        <button type="submit">Reset password</button>
      </form>
    `;
    expect(classifyLoginForm(document.getElementById("reset-form") as HTMLFormElement, document).isLogin).toBe(false);

    // No password field at all (even on /login URL) MUST NOT classify as login
    document.body.innerHTML = `
      <form action="/login" id="marketing-form">
        <input type="email" />
        <button type="submit">Sign in</button>
      </form>
    `;
    expect(classifyLoginForm(document.getElementById("marketing-form") as HTMLFormElement, document).isLogin).toBe(false);
  });

  it("allows a lone email paste & submit on a login form, shows visible indicator, and logs count+origin only (never the email)", async () => {
    const { form, email, password } = createLoginForm();
    cleanup = initPasteGuard(document);

    // Paste lone email into login username field
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: { getData: () => "alice@example.com" },
    });
    email.dispatchEvent(pasteEvent);

    // Allowed through without blocking or modal dialog
    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(document.getElementById("__governworld-paste-guard-host")).toBeNull();
    // Visible inline indicator & badge notification
    expect(document.getElementById(LOGIN_INDICATOR_HOST_ID)).not.toBeNull();
    // B2: the visible indicator states the allowance in plain language.
    expect(document.getElementById(LOGIN_INDICATOR_HOST_ID)?.getAttribute("aria-label")).toBe(
      "Sign-in page — your email is allowed here. Other sensitive data is still blocked."
    );
    expect(sentMessages.some((m) => m.type === "CONTENT_LOGIN_MODE_STATE" && m.active === true)).toBe(true);

    // Wait a tick for local audit write; verify email value is NEVER stored
    await new Promise((r) => setTimeout(r, 10));
    const logged = JSON.stringify(localStore[LOGIN_ALLOWANCE_STORAGE_KEY] ?? {});
    expect(logged).not.toContain("alice@example.com");

    // Submit login form with autofilled email + password: MUST NOT block or clear password
    email.value = "alice@example.com";
    password.value = "Sup3rS3cret!";
    const submitEvent = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(submitEvent);
    expect(submitEvent.defaultPrevented).toBe(false);
    expect(password.value).toBe("Sup3rS3cret!");
  });

  it("still blocks SSN pasted into a login form (does not whitelist the whole form)", () => {
    const { email } = createLoginForm();
    cleanup = initPasteGuard(document);

    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: { getData: () => "123-45-6789" },
    });
    email.dispatchEvent(pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });

  it("Item 7 Layer 1: detects browser autofill via :autofill animationstart on non-login forms without breaking login autofill", () => {
    document.body.innerHTML = `
      <form action="/checkout" id="checkout-form">
        <input id="ssn-field" name="ssn" type="text" />
        <button type="submit">Pay</button>
      </form>
    `;
    const ssnField = document.getElementById("ssn-field") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    // No-op CSS animation stylesheet injected
    expect(document.getElementById("gw-autofill-detect-style")).not.toBeNull();

    // Simulate browser autofill painting an SSN without firing paste
    ssnField.value = "123-45-6789";
    const animEvent = new Event("animationstart", { bubbles: true }) as AnimationEvent;
    Object.defineProperty(animEvent, "animationName", { value: AUTOFILL_ANIMATION_NAME });
    ssnField.dispatchEvent(animEvent);

    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });

  it("Item 7 Layer 2 & Layer 3: catches password-manager setter autofill on input/focus and blocks un-cleared autofill on submit", () => {
    document.body.innerHTML = `
      <form action="/support" id="support-form">
        <input id="contact-email" name="email" type="email" />
        <input id="tax-id" name="tax" type="text" />
        <button type="submit">Submit</button>
      </form>
    `;
    const taxInput = document.getElementById("tax-id") as HTMLInputElement;
    const form = document.getElementById("support-form") as HTMLFormElement;
    cleanup = initPasteGuard(document);

    // Simulate Chrome pre-fill on load where value appears with zero keystrokes and user submits directly (Layer 3 zero-escape gate)
    taxInput.value = "123-45-6789";
    const submitEvent = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(submitEvent);

    expect(submitEvent.defaultPrevented).toBe(true);
    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });

  it("Item 7 Layer 2: catches extension password manager programmatic fill via input event with no prior keystroke", () => {
    document.body.innerHTML = `
      <form action="/profile" id="profile-form">
        <input id="notes" type="text" />
      </form>
    `;
    const notes = document.getElementById("notes") as HTMLInputElement;
    cleanup = initPasteGuard(document);

    // Programmatic setter fill + synthetic input event (no prior keydown)
    notes.value = "123-45-6789";
    notes.dispatchEvent(new Event("input", { bubbles: true }));

    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });
});

describe("B2: login-aware badge and popup banner", () => {
  it("badge is a check mark with the plain sentence as title/banner, never \"LOG\"", () => {
    expect(LOGIN_MODE_BADGE_TEXT).toBe("✓");
    expect(LOGIN_MODE_INDICATOR_TEXT).toContain("your email is allowed here");
    expect(loginModeSessionKey(42)).toBe("loginMode:42");

    const sw = readFileSync(join(extRoot, "src/service-worker/index.ts"), "utf8");
    expect(sw).not.toContain('text: "LOG"');
    expect(sw).toContain("LOGIN_MODE_BADGE_TEXT");
    expect(sw).toContain('t(settings?.language ?? "en", "login_mode_indicator")');
    expect(sw).toContain("chrome.action?.setTitle");
    expect(sw).toContain("loginModeSessionKey(tabId)");

    for (const page of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, page), "utf8");
      expect(html, page).toContain('id="login-mode-banner"');
      expect(html, page).toContain(
        "Sign-in page — your email is allowed here. Other sensitive data is still blocked."
      );
    }
    const popup = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
    expect(popup).toContain("refreshLoginModeBanner");
    expect(popup).toContain("loginModeSessionKey(initialTab.id)");
  });

  it("login indicator string exists in every locale", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      expect(UI_TRANSLATIONS[code].login_mode_indicator, code).toBeTruthy();
    }
    expect(UI_TRANSLATIONS.en.login_mode_indicator).toBe(LOGIN_MODE_INDICATOR_TEXT);
  });
});
