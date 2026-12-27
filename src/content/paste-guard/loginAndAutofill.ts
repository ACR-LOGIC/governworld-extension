// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Items 3 & 7: Login-aware input guard & three-layer autofill detection.
//
// Invariants:
// - Login classification requires a visible input[type="password"] anchor PLUS
//   corroborating signals (autocomplete/email field, login URL/action, sign-in
//   CTA, small field count) and explicitly excludes signup/reset forms
//   (autocomplete="new-password", 2+ visible password fields, signup/register text).
// - Lone email allowance is narrowly scoped to (form, username/email field, session):
//   never whitelists the whole page/form, never persists an origin allowlist,
//   never logs the email value (only origin + count).
// - Autofill detection uses 3 layers: (1) invisible CSS :autofill animationstart,
//   (2) delegated input/change with keystroke value-diffing, and (3) capture-phase
//   re-read on focus, blur, and submit (zero-escape backstop).

import type { RawMatch } from "../detect.js";

export const AUTOFILL_ANIMATION_NAME = "gwAutofillStart";
export const AUTOFILL_STYLE_ID = "gw-autofill-detect-style";
export const LOGIN_INDICATOR_HOST_ID = "gw-login-mode-indicator";
export { LOGIN_MODE_INDICATOR_TEXT } from "../../shared/loginMode.js";
import { LOGIN_MODE_INDICATOR_TEXT } from "../../shared/loginMode.js";
export const LOGIN_ALLOWANCE_STORAGE_KEY = "loginModeAllowances";

export interface LoginFormClassification {
  isLogin: boolean;
  score: number;
  hasVisiblePassword: boolean;
  excludedReason?: string;
  signals: string[];
  usernameField: HTMLInputElement | null;
}

const LOGIN_URL_RE = /(?:^|[/?#&_-])(?:login|signin|sign-in|log-in|auth|sso|account\/login|oauth\/authorize)(?:[/?#&_-]|$)/i;
const SIGNIN_TEXT_RE = /\b(?:sign\s*in|log\s*in|login|signin)\b/i;
const SIGNUP_TEXT_RE = /\b(?:sign\s*up|signup|create\s+account|create\s+an\s+account|create\s+a\s+account|register|registration|join\s+now|reset\s+password|change\s+password|new\s+password)\b/i;
const USERNAME_HINT_RE = /(?:email|e-mail|user(?:name)?|login|account|identifier|signin)/i;

function isElementVisible(el: HTMLElement): boolean {
  const input = el as HTMLInputElement;
  if (input.type === "hidden" || el.hidden) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  const styleAttr = (el.getAttribute("style") || "").replace(/\s+/g, "").toLowerCase();
  if (styleAttr.includes("display:none") || styleAttr.includes("visibility:hidden")) return false;
  try {
    const win = el.ownerDocument?.defaultView;
    if (win && typeof win.getComputedStyle === "function") {
      const cs = win.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
    }
  } catch {
    // Ignore detached / minimal DOM shims
  }
  return true;
}

function getFormInputs(container: Element): HTMLInputElement[] {
  try {
    return Array.from(container.querySelectorAll("input")) as HTMLInputElement[];
  } catch {
    return [];
  }
}

export function isUsernameOrEmailInput(el: HTMLElement): el is HTMLInputElement {
  if (!el || (el.tagName || "").toUpperCase() !== "INPUT") return false;
  const input = el as HTMLInputElement;
  const type = (input.type || "text").toLowerCase();
  if (type === "password" || type === "hidden" || type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "file") {
    return false;
  }
  if (type === "email") return true;
  const ac = (input.getAttribute("autocomplete") || "").toLowerCase();
  if (ac.includes("username") || ac.includes("email")) return true;
  const meta = `${input.name || ""} ${input.id || ""} ${input.placeholder || ""} ${input.getAttribute("aria-label") || ""}`;
  return USERNAME_HINT_RE.test(meta);
}

/**
 * Classify whether a form (or enclosing auth container) is a login form using
 * a scored multi-signal heuristic.
 */
export function classifyLoginForm(
  form: HTMLFormElement | HTMLElement | null,
  doc: Document = document
): LoginFormClassification {
  if (!form) {
    return { isLogin: false, score: 0, hasVisiblePassword: false, signals: [], usernameField: null };
  }

  const allInputs = getFormInputs(form);
  const nonHiddenInputs = allInputs.filter((inp) => (inp.type || "text").toLowerCase() !== "hidden");
  const visiblePasswordInputs = nonHiddenInputs.filter(
    (inp) => (inp.type || "").toLowerCase() === "password" && isElementVisible(inp)
  );

  // Signal (a) — visible password field is the mandatory anchor.
  if (visiblePasswordInputs.length === 0) {
    return {
      isLogin: false,
      score: 0,
      hasVisiblePassword: false,
      excludedReason: "no_visible_password",
      signals: [],
      usernameField: null,
    };
  }

  // Hard exclusion: autocomplete="new-password" or multiple visible password fields (signup / password reset).
  const hasNewPassword = allInputs.some((inp) =>
    (inp.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/).includes("new-password")
  );
  if (hasNewPassword) {
    return {
      isLogin: false,
      score: 0,
      hasVisiblePassword: true,
      excludedReason: "new_password_autocomplete",
      signals: [],
      usernameField: null,
    };
  }
  if (visiblePasswordInputs.length >= 2) {
    return {
      isLogin: false,
      score: 0,
      hasVisiblePassword: true,
      excludedReason: "multiple_password_fields",
      signals: [],
      usernameField: null,
    };
  }

  let score = 3; // (a) anchor
  const signals: string[] = ["visible_password"];
  let corroboratingSignals = 0;

  // (b) autocomplete="username" / "current-password", or email/username field + password in same form
  const hasCurrentPasswordAc = visiblePasswordInputs.some((inp) =>
    (inp.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/).includes("current-password")
  );
  const usernameField =
    nonHiddenInputs.find((inp) => isElementVisible(inp) && isUsernameOrEmailInput(inp)) ?? null;

  if (hasCurrentPasswordAc || usernameField) {
    score += 2;
    corroboratingSignals += 1;
    if (hasCurrentPasswordAc) signals.push("autocomplete_current_password");
    if (usernameField) signals.push("username_or_email_field");
  }

  // (c) Form action or page URL indicates login/signin/auth (weak alone)
  const formAction = (form as HTMLFormElement).getAttribute?.("action") || "";
  const pageUrl = doc.defaultView?.location?.href || (typeof location !== "undefined" ? location.href : "");
  if (LOGIN_URL_RE.test(formAction) || LOGIN_URL_RE.test(pageUrl)) {
    score += 1;
    corroboratingSignals += 1;
    signals.push("login_url_or_action");
  }

  // (d) Submit button / heading text Sign in / Log in vs Sign up / Register
  let ctaText = "";
  try {
    const btns = Array.from(form.querySelectorAll("button, input[type='submit'], input[type='button'], h1, h2, h3, legend"));
    ctaText = btns
      .map((b) => ((b as HTMLInputElement).value || b.textContent || "").trim())
      .join(" ");
  } catch {
    ctaText = "";
  }
  if (SIGNUP_TEXT_RE.test(ctaText)) {
    score -= 3;
    signals.push("signup_text_penalty");
  } else if (SIGNIN_TEXT_RE.test(ctaText)) {
    score += 2;
    corroboratingSignals += 1;
    signals.push("signin_cta_text");
  }

  // (e) Field count small (<= 10 non-hidden fields)
  if (nonHiddenInputs.length <= 10) {
    score += 1;
    signals.push("compact_field_count");
  } else {
    score -= 2;
    signals.push("large_form_penalty");
  }

  // Require anchor (a) + at least one of (b)-(d) + score >= 5
  const isLogin = corroboratingSignals >= 1 && score >= 5;
  return {
    isLogin,
    score,
    hasVisiblePassword: true,
    signals,
    usernameField,
  };
}

/** Suppression scope for field-tagging: only username/email fields of a
 * form that actually classifies as login (all such fields, not just first). */
export function isLoginUsernameField(el: HTMLElement, doc: Document = document): boolean {
  const form = el.closest?.("form") as HTMLFormElement | null;
  if (!form) return false;
  const cls = classifyLoginForm(form, doc);
  return cls.isLogin && (cls.usernameField === el || isUsernameOrEmailInput(el));
}

/**
 * Narrow rule: allow ONLY a lone email in the username/email field of an
 * active login-classified form, provided no other non-password field in that
 * form already carries protected PII.
 */
export function evaluateLoneLoginEmailAllowance(
  target: HTMLElement,
  matches: RawMatch[],
  doc: Document,
  detectOtherFieldPii: (value: string) => RawMatch[],
  resultingFieldValue?: string
): { allowed: boolean; classification: LoginFormClassification; form: HTMLFormElement | null } {
  const form = (target.closest?.("form") as HTMLFormElement | null) ?? null;
  if (!form) {
    return {
      allowed: false,
      classification: { isLogin: false, score: 0, hasVisiblePassword: false, signals: [], usernameField: null },
      form: null,
    };
  }

  const classification = classifyLoginForm(form, doc);
  if (!classification.isLogin) {
    return { allowed: false, classification, form };
  }

  // Must be the SINGLE primary username/email field of this login form (never a second email field)
  if (!isUsernameOrEmailInput(target) || (classification.usernameField && target !== classification.usernameField)) {
    return { allowed: false, classification, form };
  }

  // Must be ONLY a lone email finding — never SSN, card, phone, secret, or multiple emails
  if (matches.length !== 1 || matches[0].category !== "email") {
    return { allowed: false, classification, form };
  }

  // When pasting into an already-populated field, verify the combined resulting value
  // STILL carries only a single lone email (blocks pasting a second email or PII alongside it).
  if (typeof resultingFieldValue === "string" && resultingFieldValue.trim().length > 0) {
    const combinedMatches = detectOtherFieldPii(resultingFieldValue);
    if (combinedMatches.length !== 1 || combinedMatches[0].category !== "email") {
      return { allowed: false, classification, form };
    }
  }

  // Ensure no other non-password field in the same form carries protected PII
  const otherFields = getFormInputs(form).filter((inp) => {
    if (inp === target) return false;
    const type = (inp.type || "text").toLowerCase();
    return type !== "password" && type !== "hidden" && type !== "submit" && type !== "button" && type !== "checkbox" && type !== "radio";
  });
  for (const field of otherFields) {
    const val = (field.value || "").trim();
    if (!val) continue;
    const otherMatches = detectOtherFieldPii(val);
    if (otherMatches.length > 0) {
      return { allowed: false, classification, form };
    }
  }

  return { allowed: true, classification, form };
}

/**
 * Log a login-mode allowance locally (origin + count only, NEVER the email value).
 */
export async function recordLoginModeAllowance(origin: string): Promise<void> {
  if (!origin) return;
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    const raw = await chrome.storage.local.get(LOGIN_ALLOWANCE_STORAGE_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const stored = raw[LOGIN_ALLOWANCE_STORAGE_KEY];
    const entries = new Map<string, { count: number; lastAllowedAt: string }>();
    if (stored && typeof stored === "object") {
      for (const [k, v] of Object.entries(stored as Record<string, { count: number; lastAllowedAt: string }>)) {
        if (v && typeof v.count === "number") entries.set(k, v);
      }
    }
    const prev = entries.get(origin);
    entries.set(origin, {
      count: (prev?.count ?? 0) + 1,
      lastAllowedAt: new Date().toISOString(),
    });
    await chrome.storage.local.set({ [LOGIN_ALLOWANCE_STORAGE_KEY]: Object.fromEntries(entries) });
  } catch {
    // Best-effort local audit log
  }
}

/**
 * Show a non-modal, dismissible in-page indicator when Login Mode is active.
 */
export function showLoginModeIndicator(doc: Document): void {
  try {
    if (!doc.documentElement) return;
    if (doc.getElementById(LOGIN_INDICATOR_HOST_ID)) return;

    const host = doc.createElement("div");
    host.id = LOGIN_INDICATOR_HOST_ID;
    host.setAttribute("data-governworld-ui", "login-mode-indicator");
    // The pill lives in a closed shadow root; the host carries the same
    // plain sentence for assistive tech and for tests.
    host.setAttribute("role", "status");
    host.setAttribute("aria-label", LOGIN_MODE_INDICATOR_TEXT);
    const shadow = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;

    const style = doc.createElement("style");
    style.textContent = `
      :host { all: initial; position: fixed; bottom: 14px; right: 14px; z-index: 2147483646; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .gw-login-pill { display: inline-flex; align-items: center; gap: 8px; padding: 7px 11px; border-radius: 999px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(56, 189, 248, 0.45); box-shadow: 0 8px 20px rgba(0,0,0,0.35); font-size: 12px; line-height: 1.2; }
      .gw-login-dot { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; flex-shrink: 0; }
      .gw-login-dismiss { background: transparent; border: none; color: #94a3b8; cursor: pointer; font-size: 14px; padding: 0 2px; line-height: 1; }
      .gw-login-dismiss:hover { color: #f8fafc; }
    `;

    const pill = doc.createElement("div");
    pill.className = "gw-login-pill";
    pill.setAttribute("role", "status");
    pill.setAttribute("aria-live", "polite");

    const dot = doc.createElement("span");
    dot.className = "gw-login-dot";
    dot.setAttribute("aria-hidden", "true");

    const text = doc.createElement("span");
    text.textContent = LOGIN_MODE_INDICATOR_TEXT;

    const dismiss = doc.createElement("button");
    dismiss.type = "button";
    dismiss.className = "gw-login-dismiss";
    dismiss.setAttribute("aria-label", "Dismiss sign-in page notice");
    dismiss.textContent = "×";
    dismiss.addEventListener("click", () => host.remove());

    pill.append(dot, text, dismiss);
    shadow.append(style, pill);
    (doc.body ?? doc.documentElement).appendChild(host);
  } catch {
    // Non-critical UI indicator
  }
}

export function removeLoginModeIndicator(doc: Document): void {
  try {
    doc.getElementById(LOGIN_INDICATOR_HOST_ID)?.remove();
  } catch {
    // ignore
  }
}

/**
 * Layer 1 (Item 7): Inject invisible :autofill / :-webkit-autofill keyframe CSS
 * so browsers fire `animationstart` when painting an autofilled value, without
 * altering visible host-page styles.
 */
export function ensureAutofillDetectionStyle(doc: Document): void {
  try {
    if (doc.getElementById(AUTOFILL_STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = AUTOFILL_STYLE_ID;
    style.textContent = `
@keyframes ${AUTOFILL_ANIMATION_NAME} {
  from { outline-color: inherit; }
  to { outline-color: inherit; }
}
input:autofill, input:-webkit-autofill, textarea:autofill, textarea:-webkit-autofill {
  animation-name: ${AUTOFILL_ANIMATION_NAME} !important;
  animation-duration: 0.001s !important;
}
`;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  } catch {
    // Minimal DOM shims without head/style
  }
}

export function removeAutofillDetectionStyle(doc: Document): void {
  try {
    doc.getElementById(AUTOFILL_STYLE_ID)?.remove();
  } catch {
    // ignore
  }
}

export interface KeystrokeTrackerState {
  lastValue: string;
  lastKeystrokeAt: number;
  lastInspectedValue: string;
}

/**
 * Layer 2 (Item 7): Tracks trusted keystrokes per editable element so `input` /
 * `change` events can distinguish browser/password-manager autofill or property
 * setter fills from normal user typing.
 */
export class AutofillValueTracker {
  private readonly states = new WeakMap<HTMLElement, KeystrokeTrackerState>();

  recordKeystroke(el: HTMLElement, now = Date.now(), currentValue?: string): void {
    const prev = this.states.get(el);
    // Contenteditable elements have no `value`; callers pass their text.
    const val = currentValue ?? (el as HTMLInputElement).value ?? "";
    this.states.set(el, {
      lastValue: prev?.lastValue ?? val,
      lastKeystrokeAt: now,
      lastInspectedValue: prev?.lastInspectedValue ?? "",
    });
  }

  /**
   * Returns true if the current element value looks like a non-user fill
   * (autofill, password manager setter, or pre-fill becoming readable).
   */
  detectNonUserFill(el: HTMLElement, currentValue: string, now = Date.now()): boolean {
    const prev = this.states.get(el);
    const prevVal = prev?.lastValue ?? "";
    const delta = currentValue.length - prevVal.length;
    const msSinceKey = prev ? now - prev.lastKeystrokeAt : Number.POSITIVE_INFINITY;

    this.states.set(el, {
      lastValue: currentValue,
      lastKeystrokeAt: prev?.lastKeystrokeAt ?? 0,
      lastInspectedValue: prev?.lastInspectedValue ?? "",
    });

    if (!currentValue || currentValue === prevVal) return false;
    // A >= 3-character jump in one input/change event cannot be one
    // keystroke, whatever the timing. Password managers fill this way —
    // including right after the user clicks or types in the field, and
    // some dispatch synthetic keydown/keyup around the fill to satisfy
    // frameworks. The old timing windows (> 120ms, or < 50ms burst) left
    // a 50-120ms hole a manager fill landed in, after which lastValue had
    // already absorbed the filled value so the blur backstop saw no delta
    // and only submit caught it (B6). Inspection only dialogs when the
    // jumped-in value actually carries sensitive findings, so IME commits
    // and autocomplete picks of ordinary text pass silently.
    if (delta >= 3) return true;
    // Complete value replacement with no keystroke
    if (msSinceKey > 150 && currentValue !== prevVal && currentValue.length >= 4) return true;
    return false;
  }

  /**
   * Last values seen for an element, without mutating state. Callers use
   * this BEFORE detectNonUserFill (which absorbs the new value) to learn
   * what pre-existing text a quarantine must keep instead of clearing the
   * whole field.
   */
  peekValues(el: HTMLElement): { lastValue: string; lastInspectedValue: string } | undefined {
    const prev = this.states.get(el);
    if (!prev) return undefined;
    return { lastValue: prev.lastValue, lastInspectedValue: prev.lastInspectedValue };
  }

  hasChangedSinceInspection(el: HTMLElement, currentValue: string): boolean {
    const prev = this.states.get(el);
    return currentValue.length > 0 && currentValue !== (prev?.lastInspectedValue ?? "");
  }

  markInspected(el: HTMLElement, value: string): void {
    const prev = this.states.get(el);
    this.states.set(el, {
      lastValue: value,
      lastKeystrokeAt: prev?.lastKeystrokeAt ?? 0,
      lastInspectedValue: value,
    });
  }

  clearInspection(el: HTMLElement): void {
    const prev = this.states.get(el);
    if (!prev) return;
    this.states.set(el, {
      lastValue: "",
      lastKeystrokeAt: 0,
      lastInspectedValue: "",
    });
  }
}
