// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { detect, maskValue, placeholderLabelFor } from "./detect.js";
import { fieldTagMatch, type FieldElementLike } from "./fieldTag.js";
import {
  detectMedicalDictionaryTerms,
  ensureMedicalDictionaryLoaded,
  isMedicalDictionaryLoaded,
} from "./detectors/medicalDictionary.js";
import type { ClinicMode } from "../shared/types.js";
import { showToast, type ToastLevel } from "./toast.js";
import type { RawMatch } from "./detect.js";
import { ALL_CATEGORIES, DEFAULT_SETTINGS, normalizeSettings, PAIRING_STATE_KEY } from "../shared/settings.js";
import type { FindingCategory, ProtectionMode, Settings } from "../shared/settings.js";
import {
  FAIL_CLOSED_ENTERPRISE_POLICY,
  loadEnterprisePolicy,
  NO_ENTERPRISE_POLICY,
  resolveEffectiveProtection,
  STORAGE_KEY_MANAGED_POLICY,
  type EnterprisePolicy,
} from "../shared/enterprisePolicy.js";
import { STORAGE_KEY_ENROLLMENT } from "../shared/managedPolicy.js";
import { applySettingsWithPolicy } from "../shared/policyOwnership.js";
import type { CustomPattern } from "../shared/customPatterns.js";
import { recordAudit, type AuditEvent } from "../shared/audit.js";
import { evaluateSitePolicies, findMatchingFullSiteBlockPolicy, matchesUrlPattern, parseSitePolicy, SITE_POLICIES_KEY, type SitePolicy } from "../shared/policyStudio.js";
import { classifyDestination } from "../shared/destinationClassifier.js";
import { evaluateComplianceScore, extractComplianceFindings } from "../shared/complianceScore.js";
import {
  detectPriorityItems,
  mergePriorityMatches,
  type PriorityItem,
} from "../shared/priorityItems.js";
import {
  addFindingException,
  buildFindingExceptionRule,
  justificationRequiresPage,
  loadFindingExceptions,
  pageScopeKeyForUrl,
  partitionByExceptions,
  EXCEPTION_JUSTIFICATIONS,
  FINDING_EXCEPTIONS_KEY,
  type ExceptionJustification,
  type FindingExceptionRule,
} from "../shared/findingExceptions.js";
import {
  addValueToProfile,
  loadCustomNameProfiles,
  saveCustomNameProfiles,
} from "../shared/nameProfiles.js";
import {
  AUTOFILL_ANIMATION_NAME,
  AutofillValueTracker,
  classifyLoginForm,
  isLoginUsernameField,
  ensureAutofillDetectionStyle,
  evaluateLoneLoginEmailAllowance,
  recordLoginModeAllowance,
  removeAutofillDetectionStyle,
  removeLoginModeIndicator,
  showLoginModeIndicator,
} from "./paste-guard/loginAndAutofill.js";

export {
  classifyLoginForm,
  evaluateLoneLoginEmailAllowance,
  isUsernameOrEmailInput,
  isLoginUsernameField,
  AutofillValueTracker,
  AUTOFILL_ANIMATION_NAME,
  LOGIN_INDICATOR_HOST_ID,
  LOGIN_ALLOWANCE_STORAGE_KEY,
} from "./paste-guard/loginAndAutofill.js";

/**
 * Feature Area 2: Proactive 'Paste & Prompt' Shield / Chat & LLM Guard.
 *
 * Intercepts clipboard paste and beforeinput events on input, textarea,
 * and contenteditable elements (optimized for ChatGPT, Claude, Slack, Jira, forms).
 * When sensitive data (API keys, SSNs, credit cards, PHI, etc.) is detected,
 * it intercepts the paste and presents a floating Shadow DOM dialog with
 * masked previews and 3 actions: [Sanitize & Paste], [Paste Unchanged], and [Cancel].
 */

export { CATEGORY_LABELS, getFindingDisplayName } from "./paste-guard/constants.js";
import { CATEGORY_LABELS, getFindingDisplayName } from "./paste-guard/constants.js";
import { categoryOffDisclosureStrings } from "./paste-guard/categoryOffStrings.js";
export { CATEGORY_OFF_DISCLOSURE_STRINGS, categoryOffDisclosureStrings } from "./paste-guard/categoryOffStrings.js";
import { proceedStrings } from "./paste-guard/proceedStrings.js";
import { getAccessibleShadowRoot, isRecordedClosedShadowHost } from "./normalization/shadow.js";
export { PROCEED_STRINGS, proceedStrings } from "./paste-guard/proceedStrings.js";

/** Pure detector helper for paste inspection */
export interface PasteFindingOptions {
  /** User Never block rules; matching findings are excepted, not blocked. */
  exceptionRules?: readonly FindingExceptionRule[];
  /** Current page URL, for page-scoped Never block rules. */
  pageUrl?: string;
  /** Administrator-enforced categories a user rule never excepts. */
  protectedCategories?: ReadonlySet<string>;
  medicalDictionaryEnabled?: boolean;
  clinicMode?: ClinicMode;
  /**
   * Decrypted Priority Items for this session, supplied only while the
   * feature is enabled and the local vault is unlocked. Held in memory by
   * the guard; never stored, logged, or sent anywhere by this module.
   */
  priorityItems?: readonly PriorityItem[];
  /** Target field: a high-confidence declared-category mismatch intercepts. */
  field?: FieldElementLike;
}

export function detectPasteFindings(
  text: string,
  enabledCategories: FindingCategory[] = DEFAULT_SETTINGS.enabledCategories,
  customPatterns: CustomPattern[] = [],
  medicalOpts?: PasteFindingOptions
): RawMatch[] {
  return detectPasteFindingsWithExceptions(text, enabledCategories, customPatterns, medicalOpts)
    .matches;
}

export function detectPasteFindingsWithExceptions(
  text: string,
  enabledCategories: FindingCategory[] = DEFAULT_SETTINGS.enabledCategories,
  customPatterns: CustomPattern[] = [],
  medicalOpts?: PasteFindingOptions
): { matches: RawMatch[]; exceptedCount: number } {
  if (!text || typeof text !== "string" || text.trim().length === 0) {
    return { matches: [], exceptedCount: 0 };
  }
  let base: RawMatch[] = detect(text, enabledCategories, customPatterns);
  if (medicalOpts?.medicalDictionaryEnabled) {
    const mode = medicalOpts.clinicMode ?? "general";
    if (isMedicalDictionaryLoaded()) {
      const med = detectMedicalDictionaryTerms(text, mode).filter(
        (m) => !base.some((b) => m.start < b.end && m.end > b.start)
      );
      base.push(...med);
    } else {
      void ensureMedicalDictionaryLoaded(mode);
    }
  }
  if (medicalOpts?.priorityItems && medicalOpts.priorityItems.length > 0) {
    base = mergePriorityMatches(text, base, detectPriorityItems(text, medicalOpts.priorityItems));
  }
  // Sanitization replaces spans by offset, so the guard's finding list must
  // be non-overlapping. Union any remaining overlaps (a review-action
  // priority hit partially overlapping a detector match), keeping the
  // non-review identity so protection is never downgraded.
  const sorted = [...base].sort((a, b) => a.start - b.start || b.end - a.end);
  const unioned: RawMatch[] = [];
  for (const match of sorted) {
    const last = unioned[unioned.length - 1];
    if (last && match.start < last.end) {
      const end = Math.max(last.end, match.end);
      const identity = last.reviewOnly && !match.reviewOnly ? match : last;
      unioned[unioned.length - 1] = {
        ...identity,
        start: last.start,
        end,
        value: text.slice(last.start, end),
        confidence: Math.max(last.confidence, match.confidence),
      };
    } else {
      unioned.push(match);
    }
  }
  // Field-tag mismatch: declared category governs coverage, added alongside
  // content findings (scan-more-never-less): overlapping content findings
  // survive, so e.g. SSN+email in a Name field both report.
  if (medicalOpts?.field) {
    const ft = fieldTagMatch(medicalOpts.field, text, enabledCategories, unioned, true);
    if (ft) { unioned.push(ft); unioned.sort((a, b) => a.start - b.start); }
  }
  // Never block rules run last, over the final non-overlapping list, so an
  // excepted span cannot leave a partial overlap behind to be sanitized.
  if (medicalOpts?.exceptionRules && medicalOpts.exceptionRules.length > 0) {
    const partition = partitionByExceptions(
      unioned,
      medicalOpts.exceptionRules,
      pageScopeKeyForUrl(medicalOpts.pageUrl),
      medicalOpts.protectedCategories
    );
    return { matches: partition.kept, exceptedCount: partition.excepted.length };
  }
  return { matches: unioned, exceptedCount: 0 };
}

/** Pure sanitization helper replacing detected spans with [REDACTED] placeholders */
export function sanitizePastedText(
  text: string,
  matches: RawMatch[],
  placeholder = "[REDACTED]"
): string {
  if (!matches || matches.length === 0) return text;
  // Sort descending by start to safely slice from end to beginning
  const sorted = matches.toSorted((a, b) => b.start - a.start);
  let result = text;
  for (const match of sorted) {
    result = result.slice(0, match.start) + placeholder + result.slice(match.end);
  }
  return result;
}

function isHtmlElement(node: unknown): node is HTMLElement {
  if (!node || typeof node !== "object") return false;
  if (typeof HTMLElement !== "undefined") return node instanceof HTMLElement;
  return (node as any).nodeType === 1;
}

function isInputElement(node: unknown): node is HTMLInputElement {
  if (!node || typeof node !== "object") return false;
  if (typeof HTMLInputElement !== "undefined") return node instanceof HTMLInputElement;
  return isHtmlElement(node) && (node as any).tagName === "INPUT";
}

function isTextAreaElement(node: unknown): node is HTMLTextAreaElement {
  if (!node || typeof node !== "object") return false;
  if (typeof HTMLTextAreaElement !== "undefined") return node instanceof HTMLTextAreaElement;
  return isHtmlElement(node) && (node as any).tagName === "TEXTAREA";
}

const CE_SELECTOR =
  "[contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only']";

/**
 * A text selection captured before a dialog steals focus, so a later
 * Proceed/Sanitize inserts where the user actually pasted — not wherever
 * the caret ended up after the dialog. Input/textarea selections are
 * offsets; contenteditable selections are a cloned Range.
 */
export interface SavedTextSelection {
  start?: number;
  end?: number;
  range?: Range;
}

function resolveEditable(target: HTMLElement): HTMLElement | null {
  if (target.isContentEditable) return target;
  try {
    return (target.closest?.(CE_SELECTOR) as HTMLElement | null) ?? null;
  } catch {
    return null;
  }
}

/** Capture the target's current selection/caret, if it has one. */
export function captureTextSelection(target: HTMLElement): SavedTextSelection | null {
  try {
    if (isInputElement(target) || isTextAreaElement(target)) {
      const el = target as HTMLInputElement | HTMLTextAreaElement;
      if (typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
        return { start: el.selectionStart, end: el.selectionEnd };
      }
      return null;
    }
    const editable = resolveEditable(target);
    const sel = editable?.ownerDocument?.defaultView?.getSelection?.();
    if (editable && sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (editable.contains(range.commonAncestorContainer)) {
        return { range: range.cloneRange() };
      }
    }
  } catch {
    // Minimal DOM shims: insert falls back to the field end.
  }
  return null;
}

/** Plain-text offset of a (node, offset) position inside a root element. */
function textOffsetWithin(root: Node, node: Node, offset: number): number {
  let total = 0;
  const doc = root.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") return -1;
  // NodeFilter.SHOW_TEXT === 4; numeric so minimal shims need no global.
  const walker = doc.createTreeWalker(root, 4);
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (current === node) return total + offset;
    total += current.textContent?.length ?? 0;
  }
  if (node === root) {
    // Element offset: text length of the children before it.
    let sum = 0;
    for (const child of Array.from(root.childNodes).slice(0, offset)) {
      sum += child.textContent?.length ?? 0;
    }
    return sum;
  }
  return -1;
}

/**
 * The full field value an insert of `text` at `saved` would produce.
 * The autofill tracker is marked with this BEFORE inserting: marking only
 * the inserted text made the insert's own input event look like a fresh
 * non-user fill whenever pre-existing text was present, so the guard
 * quarantined (cleared) the whole field and re-showed the dialog.
 */
export function resultingFieldValue(
  target: HTMLElement,
  text: string,
  saved?: SavedTextSelection | null
): string {
  if (isInputElement(target) || isTextAreaElement(target)) {
    const el = target as HTMLInputElement | HTMLTextAreaElement;
    const value = el.value ?? "";
    const start = Math.min(saved?.start ?? el.selectionStart ?? value.length, value.length);
    const end = Math.min(saved?.end ?? el.selectionEnd ?? value.length, value.length);
    return value.slice(0, Math.min(start, end)) + text + value.slice(Math.max(start, end));
  }
  const editable = resolveEditable(target);
  if (editable && saved?.range) {
    const before = editable.textContent ?? "";
    const start = textOffsetWithin(editable, saved.range.startContainer, saved.range.startOffset);
    const end = textOffsetWithin(editable, saved.range.endContainer, saved.range.endOffset);
    if (start >= 0 && end >= start) {
      return before.slice(0, start) + text + before.slice(end);
    }
  }
  return getElementText(target) + text;
}

/**
 * Insert text into an input, textarea, or contenteditable target.
 *
 * Returns an HONEST result: true only when the insertion is verified in
 * the field afterwards. The old contenteditable branch returned true
 * unconditionally — when execCommand failed or the dialog had stolen the
 * selection, nothing was inserted and the caller still toasted success.
 * A saved selection (captured before the dialog) is restored first; with
 * no usable selection the caret goes to the end rather than nowhere.
 */
export function insertTextIntoElement(
  target: HTMLElement,
  text: string,
  saved?: SavedTextSelection | null
): boolean {
  // A detached field cannot receive a paste the user can see or submit.
  if ((target as { isConnected?: boolean }).isConnected === false) return false;

  // 1. Text input or textarea
  if (isInputElement(target) || isTextAreaElement(target)) {
    const el = target as HTMLInputElement | HTMLTextAreaElement;
    if (el.disabled || el.readOnly) return false;
    const before = el.value ?? "";
    const rawStart = saved?.start ?? el.selectionStart ?? before.length;
    const rawEnd = saved?.end ?? el.selectionEnd ?? before.length;
    const start = Math.max(0, Math.min(Math.min(rawStart, rawEnd), before.length));
    const end = Math.max(0, Math.min(Math.max(rawStart, rawEnd), before.length));
    const expected = before.slice(0, start) + text + before.slice(end);
    try {
      el.focus?.();
      if (typeof el.setSelectionRange === "function") el.setSelectionRange(start, end);
    } catch {
      // Some input types reject selection APIs; the value write below
      // still lands at the saved offsets.
    }

    let inserted = false;
    try {
      const doc = el.ownerDocument;
      if (doc && typeof doc.execCommand === "function") {
        inserted = doc.execCommand("insertText", false, text);
      }
    } catch {
      inserted = false;
    }
    if (inserted && el.value === expected) return true;
    // execCommand claimed success but the value is not the expected one
    // (truncation, page handler rewrite): do not insert a second copy.
    if (el.value !== before) return el.value === expected;

    try {
      if (typeof el.setRangeText === "function") {
        el.setRangeText(text, start, end, "end");
      } else {
        el.value = expected;
      }
    } catch {
      try {
        el.value = expected;
      } catch {
        return false;
      }
    }
    if (typeof Event !== "undefined") {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return el.value === expected;
  }

  // 2. Contenteditable element or child of contenteditable
  const editable = resolveEditable(target);
  if (!editable || editable.isContentEditable === false) return false;
  if ((editable as { isConnected?: boolean }).isConnected === false) return false;
  const doc = editable.ownerDocument;
  const win = doc?.defaultView;
  const before = editable.textContent ?? "";
  // Decide the range BEFORE focusing: focus() itself plants a caret at
  // the start in some engines, which would masquerade as a user
  // selection and land the text at the wrong end.
  let range: Range | null = null;
  try {
    const sel = win?.getSelection?.();
    if (saved?.range && editable.contains(saved.range.commonAncestorContainer)) {
      range = saved.range.cloneRange();
    } else if (sel && sel.rangeCount > 0 && editable.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      range = sel.getRangeAt(0).cloneRange();
    } else if (doc && typeof doc.createRange === "function") {
      // Selection lost (dialog focus steal): caret at the end, so the
      // approved text still lands in the field instead of vanishing.
      range = doc.createRange();
      range.setStart(editable, editable.childNodes.length);
      range.collapse(true);
    }
    try {
      editable.focus?.();
    } catch {
      // Focus is best-effort; the range restore below is what matters.
    }
    if (sel && range) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } catch {
    range = null;
  }
  if (!range) return false;
  const selectedText = range.toString();

  let inserted = false;
  try {
    if (doc && typeof doc.execCommand === "function") {
      inserted = doc.execCommand("insertText", false, text);
    }
  } catch {
    inserted = false;
  }
  const afterExec = editable.textContent ?? "";
  if (inserted && (afterExec !== before || selectedText === text) && afterExec.includes(text)) {
    return true;
  }
  if (afterExec !== before) {
    // Something changed but not verifiably our text; never double-insert.
    return afterExec.includes(text) && afterExec.length >= before.length - selectedText.length + text.length;
  }

  try {
    range.deleteContents();
    const textNode = (doc ?? document).createTextNode(text);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.setEndAfter(textNode);
    const sel = win?.getSelection?.();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } catch {
    return false;
  }
  if (typeof Event !== "undefined") {
    editable.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const after = editable.textContent ?? "";
  return after.includes(text) && after.length === before.length - selectedText.length + text.length;
}


/** Get the current plain text content of an input, textarea, or contenteditable */
export function getElementText(target: HTMLElement): string {
  if (isInputElement(target) || isTextAreaElement(target)) {
    return (target as HTMLInputElement | HTMLTextAreaElement).value ?? "";
  }
  const editable = target.isContentEditable
    ? target
    : (target.closest?.(CE_SELECTOR) as HTMLElement | null);
  if (editable) {
    return editable.innerText ?? editable.textContent ?? "";
  }
  // role=textbox custom editors (no contenteditable): text is the content.
  const textbox = (target.getAttribute?.("role") || "").toLowerCase() === "textbox"
    ? target
    : (target.closest?.("[role='textbox']") as HTMLElement | null);
  if (textbox) return textbox.innerText ?? textbox.textContent ?? "";
  return "";
}

/**
 * Replace the entire text content of an input, textarea, or contenteditable.
 *
 * Inputs/textareas are written through the NATIVE prototype value setter,
 * not `el.value = ...`: framework-controlled fields (React-style value
 * tracking) install an own `value` descriptor that records every direct
 * assignment as "already seen", so the input event that follows is ignored
 * and framework state keeps the old — possibly raw sensitive — value for a
 * state-driven submit. The native setter bypasses that tracking, so the
 * dispatched input/change events sync framework state to the new value.
 */
export function replaceElementText(
  target: HTMLElement,
  text: string,
  opts?: { focus?: boolean }
): boolean {
  if (opts?.focus !== false) target.focus?.();
  if (isInputElement(target) || isTextAreaElement(target)) {
    const el = target as HTMLInputElement | HTMLTextAreaElement;
    try {
      // The element's own prototype carries the native setter (also the
      // correct realm for iframe fields); a framework's tracking
      // descriptor lives on the instance and is bypassed.
      const setter = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(el),
        "value"
      )?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
    } catch {
      el.value = text;
    }
    if (typeof Event !== "undefined") {
      try {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } catch {
        // ignore
      }
    }
    return true;
  }
  const editable = target.isContentEditable
    ? target
    : (target.closest?.(CE_SELECTOR) as HTMLElement | null) ??
      ((target.getAttribute?.("role") || "").toLowerCase() === "textbox"
        ? target
        : (target.closest?.("[role='textbox']") as HTMLElement | null));
  if (editable) {
    if (typeof editable.innerText === "string") {
      editable.innerText = text;
    } else {
      editable.textContent = text;
    }
    if (typeof Event !== "undefined") {
      try {
        editable.dispatchEvent(new Event("input", { bubbles: true }));
      } catch {
        // ignore
      }
    }
    return true;
  }
  return false;
}

/** Check if an editable element is a prompt input or sendable single-line field */
export function isPromptOrSendableInput(target: unknown): target is HTMLElement {
  if (!isHtmlElement(target)) return false;
  const tag = (target as any).tagName?.toUpperCase() || "";
  if (tag === "INPUT") {
    const type = ((target as any).type || "").toLowerCase();
    return ["text", "search", "url", "email", "tel", "number", ""].includes(type);
  }
  if (tag === "TEXTAREA") {
    const el = target as any;
    const hint = (el.getAttribute?.("enterkeyhint") || "").toLowerCase();
    if (hint === "send" || hint === "done" || hint === "go") return true;
    const ph = (el.placeholder || el.getAttribute?.("placeholder") || "").toLowerCase();
    const aria = (el.getAttribute?.("aria-label") || "").toLowerCase();
    const idOrClass = ((el.id || "") + " " + (el.className || "")).toLowerCase();
    if (/(?:prompt|message|chat|ask|question|query|composer)/.test(ph + " " + aria + " " + idOrClass)) return true;
    if (typeof el.closest === "function" && el.closest("form, [data-testid*='chat'], [class*='chat'], [class*='prompt'], [class*='composer']")) return true;
    return false;
  }
  if ((target as any).isContentEditable) {
    const role = ((target as any).getAttribute?.("role") || "").toLowerCase();
    const aria = ((target as any).getAttribute?.("aria-label") || "").toLowerCase();
    const ph = ((target as any).getAttribute?.("data-placeholder") || (target as any).getAttribute?.("placeholder") || (target as any).placeholder || "").toLowerCase();
    if (role === "textbox") return true;
    if (/(?:prompt|message|chat|ask|composer)/.test(aria + " " + ph)) return true;
    if (typeof (target as any).closest === "function" && (target as any).closest("[data-testid*='chat'], [class*='chat'], [class*='prompt'], [class*='composer']")) return true;
    // Fail-closed: any contenteditable element may be a chat/composer input.
    // Better to over-intercept (user can dismiss) than miss PII.
    return true;
  }
  return false;
}

export interface PasteGuardDialogCallbacks {
  onSanitize: () => void;
  /** UI language for the finding menu (en/es in the content bundle). */
  lang?: string;
  /** Current page URL, for page-scoped Never block rules from the menu. */
  pageUrl?: string;
  /** Findings already excepted by Never block rules, disclosed in the dialog. */
  exceptedCount?: number;
  onRaw?: () => void;
  onCancel: () => void;
  title?: string;
  subtitle?: string;
  sanitizeLabel?: string;
  rawLabel?: string;
  cancelLabel?: string;
  badgeLabel?: string;
  policyBlocked?: boolean;
  complianceScore?: number;
  complianceBand?: string;
  complianceReason?: string;
}

export interface ActiveDialogHandle {
  host: HTMLElement;
  close: () => void;
  /**
   * Invoke a dialog action by its stable id (`gw-btn-sanitize`, `gw-btn-raw`,
   * `gw-btn-cancel`).
   *
   * Exists because the shadow root is CLOSED. The tests need to drive the
   * dialog the way a user does — clicking a real button — and they used to do it
   * by walking `host.shadowRoot`, which is exactly the reachability that let
   * page JavaScript read the dialog and force "Paste Unchanged". This exposes the
   * three outcomes deliberately instead of the whole tree, so the tests keep
   * testing real behaviour while page script cannot reach them.
   *
   * Returns false when the action is unknown, so a renamed button fails the
   * test rather than silently passing.
   */
  press: (buttonId: "gw-btn-sanitize" | "gw-btn-raw" | "gw-btn-cancel") => boolean;
}

/** Stylesheet for the isolated Shadow DOM modal */
const auditPolicyEnforced = (host: string | undefined, extra: Omit<AuditEvent, "ts" | "action" | "host">): void => {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    void recordAudit({ ts: new Date().toISOString(), action: "policy_enforced", host, ...extra }).catch(() => {});
  }
};
const MODAL_STYLES = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  font-family: system-ui,sans-serif;
  font-size: 13px;
  line-height: 1.4;
  color: #e2e8f0;
  pointer-events: auto;
}

*, *::before, *::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

.gw-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(2px);
  z-index: 1;
}

.gw-dialog {
  position: fixed;
  z-index: 2;
  width: 380px;
  max-width: calc(100vw - 32px);
  background: #111a2b;
  border: 1px solid #2e405c;
  border-radius: 12px;
  box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(34, 211, 238, 0.18);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  animation: gw-pop-in 0.15s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes gw-pop-in {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(4px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

.gw-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.gw-shield-icon {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
}

.gw-header-text {
  flex: 1;
  min-width: 0;
}

.gw-title {
  font-size: 14px;
  font-weight: 600;
  color: #f8fafc;
  display: flex;
  align-items: center;
  gap: 6px;
}

.gw-badge {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.gw-subtitle {
  font-size: 11px;
  color: #94a3b8;
}

.gw-content {
  background: #0d1424;
  border: 1px solid #1e2b40;
  border-radius: 8px;
  padding: 10px;
  max-height: 160px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gw-finding-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(51, 65, 85, 0.5);
}

.gw-finding-item:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.gw-finding-label {
  font-size: 11px;
  font-weight: 600;
  color: #38bdf8;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.gw-finding-preview {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  color: #f1f5f9;
  word-break: break-all;
  background: rgba(15, 23, 42, 0.6);
  padding: 2px 6px;
  border-radius: 4px;
}

.gw-menu-btn {border: 1px solid #334155;background: transparent;color: #e2e8f0;border-radius: 6px;width: 26px;height: 20px;line-height: 1;cursor: pointer;font-size: 13px;padding: 0;flex: none;} .gw-menu-btn:hover, .gw-menu-btn:focus-visible {border-color: #38bdf8;outline: none;} .gw-menu-panel {display: flex;flex-direction: column;gap: 4px;margin-top: 4px;padding: 8px;border: 1px solid #334155;border-radius: 8px;background: #0b1220;} .gw-menu-panel[hidden] {display: none;} .gw-menu-item, .gw-menu-save {text-align: left;border: 1px solid transparent;background: transparent;color: #e2e8f0;border-radius: 6px;padding: 5px 7px;font-size: 12px;cursor: pointer;width: 100%;} .gw-menu-item:hover, .gw-menu-item:focus-visible {border-color: #334155;outline: none;} .gw-menu-save {background: #0ea5e9;color: #04121d;font-weight: 600;text-align: center;} .gw-menu-note, .gw-menu-status {font-size: 11px;color: #94a3b8;} .gw-menu-radio {display: flex;gap: 6px;align-items: flex-start;font-size: 12px;color: #e2e8f0;cursor: pointer;} .gw-menu-field {display: flex;flex-direction: column;gap: 2px;font-size: 11px;color: #94a3b8;} .gw-menu-select, .gw-menu-input {width: 100%;font-size: 12px;color: #e2e8f0;background: #0d1424;border: 1px solid #334155;border-radius: 6px;padding: 5px 6px;} .gw-excepted-note {font-size: 11px;color: #fbbf24;} 
.gw-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gw-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: all 0.12s ease;
  outline: none;
}

.gw-btn:focus-visible {
  box-shadow: 0 0 0 2px #0f172a, 0 0 0 4px #38bdf8;
}

.gw-btn-primary {
  background: linear-gradient(135deg, #0ea5e9 0%, #06b6d4 100%);
  color: #04121d;
  border-color: #0ea5e9;
  font-weight: 600;
}

.gw-btn-primary:hover {
  background: linear-gradient(135deg, #38bdf8 0%, #22d3ee 100%);
}

.gw-btn-ghost {
  background: transparent;
  color: #cbd5e1;
  border-color: #475569;
}

.gw-btn-ghost:hover {
  background: rgba(51, 65, 85, 0.4);
  color: #f8fafc;
}

.gw-btn-danger {
  background: transparent;
  color: #94a3b8;
  border-color: transparent;
}

.gw-btn-danger:hover {
  background: rgba(239, 68, 68, 0.1);
  color: #f87171;
}

.gw-kbd {
  font-size: 10px;
  font-family: inherit;
  opacity: 0.75;
  background: rgba(0, 0, 0, 0.2);
  padding: 1px 4px;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.15);
}
`;

/** Create and show the floating Shadow DOM dialog */
export function showPasteGuardDialog(
  doc: Document,
  target: HTMLElement,
  matches: RawMatch[],
  callbacks: PasteGuardDialogCallbacks
): ActiveDialogHandle {
  // Clean up any existing instance first
  const existingHost = doc.getElementById("__governworld-paste-guard-host");
  if (existingHost) {
    existingHost.remove();
  }

    const host = doc.createElement("div");
  host.id = "__governworld-paste-guard-host";
  // CLOSED, not open. With an open root, page JavaScript could reach the dialog,
  // read the match count and masked previews, and — the real risk — dispatch a
  // click on `#gw-btn-raw` to choose "Paste Unchanged" on the user's behalf,
  // bypassing the guard entirely without them ever seeing it.
  //
  // Nothing here needs the root to be reachable: the handlers below close over
  // `btnSanitize`/`btnRaw`/`btnCancel` directly, and `shadow.activeElement` is
  // read from the retained `shadow` reference rather than from the host.
  const shadow = host.attachShadow({ mode: "closed" });

  const styleEl = doc.createElement("style");
  styleEl.textContent = MODAL_STYLES;
  shadow.appendChild(styleEl);

  const backdrop = doc.createElement("div");
  backdrop.className = "gw-backdrop";

  const dialog = doc.createElement("div");
  dialog.className = "gw-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "gw-pg-title");

  // Position calculation
  const targetRect = target.getBoundingClientRect();
  const viewportWidth = (doc.defaultView?.innerWidth) ?? 1024;
  const viewportHeight = (doc.defaultView?.innerHeight) ?? 768;
  const dialogWidth = 380;
  const approxDialogHeight = 260;

  let left = targetRect.left;
  if (left + dialogWidth > viewportWidth - 16) {
    left = Math.max(16, viewportWidth - dialogWidth - 16);
  }
  if (left < 16) left = 16;

  let top = targetRect.bottom + 8;
  if (top + approxDialogHeight > viewportHeight - 16) {
    // If overflowing viewport bottom, position above the target if space permits
    if (targetRect.top - approxDialogHeight - 8 >= 16) {
      top = targetRect.top - approxDialogHeight - 8;
    } else {
      top = Math.max(16, viewportHeight - approxDialogHeight - 16);
    }
  }

  dialog.style.left = `${Math.round(left)}px`;
  dialog.style.top = `${Math.round(top)}px`;

  // Header - constructed safely via DOM API (no innerHTML)
  const header = doc.createElement("div");
  header.className = "gw-header";

  const svgNS = "http://www.w3.org/2000/svg";
  const createSvg = (tag: string) =>
    typeof doc.createElementNS === "function" ? doc.createElementNS(svgNS, tag) : doc.createElement(tag);

  const svg = createSvg("svg");
  svg.setAttribute("class", "gw-shield-icon");
  svg.setAttribute("viewBox", "0 0 48 48");

  const defs = createSvg("defs");
  const grad = createSvg("linearGradient");
  grad.setAttribute("id", "gw-shield-grad");
  grad.setAttribute("x1", "0");
  grad.setAttribute("y1", "0");
  grad.setAttribute("x2", "0");
  grad.setAttribute("y2", "1");

  const stop1 = createSvg("stop");
  stop1.setAttribute("offset", "0");
  stop1.setAttribute("stop-color", "#22d3ee");

  const stop2 = createSvg("stop");
  stop2.setAttribute("offset", "1");
  stop2.setAttribute("stop-color", "#0ea5e9");

  grad.append(stop1, stop2);
  defs.appendChild(grad);

  const path1 = createSvg("path");
  path1.setAttribute("d", "M24 4 L41 10 V23 C41 35 34 42 24 46 C14 42 7 35 7 23 V10 Z");
  path1.setAttribute("fill", "#0f172a");
  path1.setAttribute("stroke", "url(#gw-shield-grad)");
  path1.setAttribute("stroke-width", "2.6");

  const path2 = createSvg("path");
  path2.setAttribute("d", "M24 11 L35 14.6 V23 C35 31 30.6 36.4 24 39 C17.4 36.4 13 31 13 23 V14.6 Z");
  path2.setAttribute("fill", "none");
  path2.setAttribute("stroke", "#22d3ee");
  path2.setAttribute("stroke-width", "1.6");
  path2.setAttribute("opacity", "0.85");

  const rect = createSvg("rect");
  rect.setAttribute("x", "16");
  rect.setAttribute("y", "24");
  rect.setAttribute("width", "16");
  rect.setAttribute("height", "4.4");
  rect.setAttribute("rx", "2.2");
  rect.setAttribute("fill", "#ef4444");

  const circle = createSvg("circle");
  circle.setAttribute("cx", "24");
  circle.setAttribute("cy", "32.4");
  circle.setAttribute("r", "1.8");
  circle.setAttribute("fill", "#34d399");

  svg.append(defs, path1, path2, rect, circle);

  const headerText = doc.createElement("div");
  headerText.className = "gw-header-text";

  const titleDiv = doc.createElement("div");
  titleDiv.className = "gw-title";
  titleDiv.id = "gw-pg-title";
  titleDiv.append(doc.createTextNode(callbacks.title ? (callbacks.title + " ") : "GovernWorld Paste Shield "));

  if (typeof callbacks.complianceScore === "number") {
    const riskBadge = doc.createElement("span");
    riskBadge.className = "gw-badge gw-badge-risk";
    const band = callbacks.complianceBand ?? "RISK";
    riskBadge.textContent = `${band} (${callbacks.complianceScore}/100)`;
    if (callbacks.complianceScore >= 90) {
      riskBadge.style.background = "rgba(239, 68, 68, 0.25)";
      riskBadge.style.color = "#f87171";
      riskBadge.style.borderColor = "rgba(239, 68, 68, 0.5)";
    } else if (callbacks.complianceScore >= 70) {
      riskBadge.style.background = "rgba(249, 115, 22, 0.25)";
      riskBadge.style.color = "#fb923c";
      riskBadge.style.borderColor = "rgba(249, 115, 22, 0.5)";
    } else if (callbacks.complianceScore >= 50) {
      riskBadge.style.background = "rgba(234, 179, 8, 0.25)";
      riskBadge.style.color = "#facc15";
      riskBadge.style.borderColor = "rgba(234, 179, 8, 0.5)";
    } else {
      riskBadge.style.background = "rgba(59, 130, 246, 0.25)";
      riskBadge.style.color = "#60a5fa";
      riskBadge.style.borderColor = "rgba(59, 130, 246, 0.5)";
    }
    titleDiv.appendChild(riskBadge);
  }
  const badgeSpan = doc.createElement("span");
  badgeSpan.className = "gw-badge";
  badgeSpan.textContent =
    callbacks.badgeLabel ?? `${matches.length} Sensitive ${matches.length === 1 ? "Item" : "Items"}`;
  titleDiv.appendChild(badgeSpan);

  const subtitleDiv = doc.createElement("div");
  subtitleDiv.className = "gw-subtitle";
  subtitleDiv.textContent = callbacks.complianceReason ?? callbacks.subtitle ?? "On-device privacy check intercepted sensitive data";

  headerText.append(titleDiv, subtitleDiv);
  header.append(svg, headerText);
  const es = (callbacks.lang ?? "en").startsWith("es");
  const L = es
    ? {
        menu: "Acciones del hallazgo",
        addProfile: "Añadir a un perfil",
        neverBlock: "Nunca bloquear",
        noProfiles: "Aún no hay perfiles. Crea uno en el popup de GovernWorld (Lógica → Perfiles) primero.",
        openPopup: "Abrir GovernWorld",
        added: (n: string) => `Añadido a «${n}».`,
        already: (n: string) => `Ya está en «${n}».`,
        scopePage: "Solo en esta página",
        scopeGeneral: "En general",
        matchValue: (v: string) => `Solo este valor (${v})`,
        matchCatPage: (c: string) => `Cualquier ${c} en esta página`,
        matchCatGeneral: (c: string) => `Cualquier ${c} en todas partes`,
        justification: "Justificación",
        just: ["Falso negativo", "Datos de entrenamiento", "Inicio de sesión con correo", "Página segura"],
        note: "Nota (opcional)",
        save: "Guardar regla",
        cancel: "Cancelar",
        saved: "Regla guardada. Este hallazgo ya no se bloqueará ni se enmascarará. Elimínala en Ajustes → Protección.",
        savedExisting: "Ya existe esa regla.",
        allExcepted: "Todos exceptuados. «Sanitize & Paste» pegará el texto original.",
        excepted: (n: number) =>
          `${n} hallazgo(s) sin bloquear ni enmascarar (tus reglas). No cuentan como protegidos.`,
      }
    : {
        menu: "Finding actions",
        addProfile: "Add to profile",
        neverBlock: "Never block",
        noProfiles:
          "No custom profiles yet. Create one in the GovernWorld popup (Logic → Custom Name Profiles) first.",
        openPopup: "Open GovernWorld",
        added: (n: string) => `Added to profile “${n}”.`,
        already: (n: string) => `Already in profile “${n}”.`,
        scopePage: "For this page only",
        scopeGeneral: "In general",
        matchValue: (v: string) => `Just this value (${v})`,
        matchCatPage: (c: string) => `Any ${c} on this page`,
        matchCatGeneral: (c: string) => `Any ${c} everywhere`,
        justification: "Justification",
        just: ["False negative", "Training data", "Email login page", "Safe page"],
        note: "Note (optional)",
        save: "Save rule",
        cancel: "Cancel",
        saved:
          "Rule saved. This finding will no longer be blocked or masked. Remove it in Settings → Protection.",
        savedExisting: "A matching rule already exists.",
        allExcepted:
          "All findings excepted. Sanitize & Paste will paste the original text.",
        excepted: (n: number) =>
          `${n} finding(s) not blocked or masked (your Never block rules). Not counted as protected.`,
      };
  const menuStatus = doc.createElement("div");
  menuStatus.className = "gw-menu-status";
  menuStatus.setAttribute("role", "status");
  if (callbacks.exceptedCount && callbacks.exceptedCount > 0) {
    const note = doc.createElement("div");
    note.className = "gw-excepted-note";
    note.textContent = L.excepted(callbacks.exceptedCount);
    headerText.append(note);
  }

  // Findings list
  const content = doc.createElement("div");
  content.className = "gw-content";

  for (const match of matches) {
    const item = doc.createElement("div");
    item.className = "gw-finding-item";
    const displayName = getFindingDisplayName(match.category, match.value, match.entityType) +
      (match.mismatch ? ` (mismatch: this field is for ${getFindingDisplayName(match.mismatch.declaredCategory)})` : "");
    const masked = maskValue(match.category, match.value);

    // Page-derived values are rendered as text, never parsed as HTML: a
    // hostile page could otherwise inject markup into this dialog through a
    // crafted match value (e.g. an email domain or a secret's head character).
    const label = doc.createElement("div");
    label.className = "gw-finding-label";
    const nameSpan = doc.createElement("span");
    nameSpan.textContent = displayName;
    const confSpan = doc.createElement("span");
    confSpan.style.fontSize = "10px";
    confSpan.style.color = "#94a3b8";
    confSpan.textContent = `${Math.round(match.confidence * 100)}%`;
    label.append(nameSpan, confSpan);
    const preview = doc.createElement("div");
    preview.className = "gw-finding-preview";
    preview.textContent = masked;
    // Three-dot menu: add this value to a profile, or save a Never block rule.
    const menuBtn = doc.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "gw-menu-btn";
    menuBtn.textContent = "\u22ef";
    menuBtn.setAttribute("aria-label", L.menu);
    menuBtn.setAttribute("aria-haspopup", "true");
    menuBtn.setAttribute("aria-expanded", "false");
    const panel = doc.createElement("div");
    panel.className = "gw-menu-panel";
    panel.hidden = true;
    const closePanel = (): void => {
      panel.hidden = true;
      menuBtn.setAttribute("aria-expanded", "false");
    };
    const menuItem = (label: string, onClick: () => void): HTMLButtonElement => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "gw-menu-item";
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };
    const showTopLevel = (): void => {
      panel.replaceChildren(
        menuItem(L.addProfile, () => void showProfiles()),
        menuItem(L.neverBlock, () => showNeverBlock())
      );
    };
    const showProfiles = async (): Promise<void> => {
      const profiles = await loadCustomNameProfiles().catch(() => []);
      if (profiles.length === 0) {
        const note = doc.createElement("div");
        note.className = "gw-menu-note";
        note.textContent = L.noProfiles;
        panel.replaceChildren(
          note,
          menuItem(L.openPopup, () => {
            try {
              window.open(chrome.runtime.getURL("popup.html"));
            } catch {
              menuStatus.textContent = L.noProfiles;
            }
          })
        );
        return;
      }
      panel.replaceChildren(
        ...profiles.map((profile) =>
          menuItem(`${profile.name} (${profile.mode})${profile.enabled ? "" : " · off"}`, () => {
            void (async () => {
              try {
                const result = addValueToProfile(profiles, profile.id, match.value, match.category);
                if (result.added) await saveCustomNameProfiles(result.profiles);
                menuStatus.textContent = result.added
                  ? L.added(result.profileName)
                  : L.already(result.profileName);
                closePanel();
              } catch (error) {
                menuStatus.textContent = error instanceof Error ? error.message : String(error);
              }
            })();
          })
        )
      );
    };
    const showNeverBlock = (): void => {
      const scopeKey = pageScopeKeyForUrl(callbacks.pageUrl);
      const radio = (
        name: string,
        value: string,
        label: string,
        checked: boolean
      ): { row: HTMLLabelElement; input: HTMLInputElement; text: Text } => {
        const row = doc.createElement("label");
        row.className = "gw-menu-radio";
        const input = doc.createElement("input");
        input.type = "radio";
        input.name = `${name}-${matches.indexOf(match)}`;
        input.value = value;
        input.checked = checked;
        const text = doc.createTextNode(label);
        row.append(input, text);
        return { row, input, text };
      };
      const scopePage = radio("gw-nb-scope", "page", L.scopePage, scopeKey !== null);
      scopePage.input.disabled = scopeKey === null;
      const scopeGeneral = radio("gw-nb-scope", "general", L.scopeGeneral, scopeKey === null);
      const matchValue = radio("gw-nb-match", "value", L.matchValue(maskValue(match.category, match.value)), true);
      const matchCat = radio("gw-nb-match", "category", L.matchCatPage(match.category), false);
      const syncMatchLabel = (): void => {
        matchCat.text.textContent = scopePage.input.checked
          ? L.matchCatPage(match.category)
          : L.matchCatGeneral(match.category);
      };
      scopePage.input.addEventListener("change", syncMatchLabel);
      scopeGeneral.input.addEventListener("change", syncMatchLabel);
      const justField = doc.createElement("label");
      justField.className = "gw-menu-field";
      justField.textContent = L.justification;
      const justSelect = doc.createElement("select");
      justSelect.className = "gw-menu-select";
      EXCEPTION_JUSTIFICATIONS.forEach((j, i) => {
        const opt = doc.createElement("option");
        opt.value = j;
        // eslint-disable-next-line security/detect-object-injection
        opt.textContent = L.just[i];
        justSelect.append(opt);
      });
      justSelect.addEventListener("change", () => {
        if (justificationRequiresPage(justSelect.value as ExceptionJustification) && scopeKey) {
          scopePage.input.checked = true;
          scopeGeneral.input.disabled = true;
          syncMatchLabel();
        } else {
          scopeGeneral.input.disabled = false;
        }
      });
      justField.append(justSelect);
      const noteField = doc.createElement("label");
      noteField.className = "gw-menu-field";
      noteField.textContent = L.note;
      const noteInput = doc.createElement("input");
      noteInput.type = "text";
      noteInput.className = "gw-menu-input";
      noteInput.maxLength = 200;
      noteField.append(noteInput);
      const saveBtn = doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "gw-menu-save";
      saveBtn.textContent = L.save;
      saveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void (async () => {
          try {
            const rule = buildFindingExceptionRule({
              scope: scopePage.input.checked ? "page" : "general",
              scopeKey: scopeKey ?? undefined,
              category: match.category,
              match: matchValue.input.checked ? "value" : "category",
              value: match.value,
              valuePreview: maskValue(match.category, match.value),
              justification: justSelect.value as ExceptionJustification,
              note: noteInput.value,
            });
            const result = await addFindingException(rule);
            // This finding is excepted now: drop it from the dialog and from
            // the matches Sanitize would redact (same array reference).
            const idx = matches.indexOf(match);
            if (idx >= 0) matches.splice(idx, 1);
            item.remove();
            badgeSpan.textContent = `${matches.length} Sensitive ${matches.length === 1 ? "Item" : "Items"}`;
            menuStatus.textContent =
              (result.added ? L.saved : L.savedExisting) +
              (matches.length === 0 ? ` ${L.allExcepted}` : "");
          } catch (error) {
            menuStatus.textContent = error instanceof Error ? error.message : String(error);
          }
        })();
      });
      panel.replaceChildren(
        scopePage.row,
        scopeGeneral.row,
        matchValue.row,
        matchCat.row,
        justField,
        noteField,
        saveBtn,
        menuItem(L.cancel, closePanel)
      );
      syncMatchLabel();
    };
    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const opening = panel.hidden;
      for (const other of Array.from(dialog.querySelectorAll(".gw-menu-panel"))) {
        (other as HTMLElement).hidden = true;
      }
      if (opening) {
        showTopLevel();
        panel.hidden = false;
        menuBtn.setAttribute("aria-expanded", "true");
        (panel.querySelector("button") as HTMLButtonElement | null)?.focus();
      } else {
        closePanel();
      }
    });
    label.append(menuBtn);
    item.append(label, preview, panel);
    content.appendChild(item);
  }
  content.append(menuStatus);

  // Action buttons
  const actions = doc.createElement("div");
  actions.className = "gw-actions";

  const btnSanitize = doc.createElement("button");
  btnSanitize.className = "gw-btn gw-btn-primary";
  btnSanitize.id = "gw-btn-sanitize";
  const kbdSanitize = doc.createElement("span");
  kbdSanitize.className = "gw-kbd";
  kbdSanitize.textContent = "↵ Enter";
  btnSanitize.append(doc.createTextNode((callbacks.sanitizeLabel ?? "Sanitize & Paste") + " "), kbdSanitize);

  const btnRaw = doc.createElement("button");
  btnRaw.className = "gw-btn gw-btn-ghost";
  btnRaw.id = "gw-btn-raw";
  btnRaw.textContent = callbacks.rawLabel ?? "Paste Unchanged";

  const btnCancel = doc.createElement("button");
  btnCancel.className = "gw-btn gw-btn-danger";
  btnCancel.id = "gw-btn-cancel";
  const kbdCancel = doc.createElement("span");
  kbdCancel.className = "gw-kbd";
  kbdCancel.textContent = "Esc";
  btnCancel.append(doc.createTextNode(`${callbacks.cancelLabel ?? "Cancel"} `), kbdCancel);

  if (callbacks.policyBlocked) {
    btnCancel.textContent = "Dismiss";
    actions.append(btnCancel);
  } else {
    actions.append(btnSanitize);
    if (typeof callbacks.onRaw === "function") {
      actions.append(btnRaw);
    }
    actions.append(btnCancel);
  }
  dialog.append(header, content, actions);
  shadow.append(backdrop, dialog);

  (doc.body || doc.documentElement).appendChild(host);

  let isClosed = false;
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    doc.removeEventListener("keydown", handleKeydown, true);
    backdrop.removeEventListener("click", handleBackdropClick);
    host.remove();
  };

  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      // aria-modal focus trap: Tab cycles the dialog's own actions instead
      // of escaping into the page behind the backdrop.
      e.preventDefault();
      e.stopPropagation();
      // Only appended buttons are in the dialog (raw/blocked variants).
      const buttons = Array.from(
        dialog.querySelectorAll<HTMLElement>("button, select, input")
      ).filter((b) => b.parentNode && !b.closest("[hidden]") && !(b as HTMLButtonElement).disabled);
      if (buttons.length === 0) return;
      const idx = buttons.indexOf(shadow.activeElement as HTMLElement);
      const next = e.shiftKey
        ? buttons[(idx <= 0 ? buttons.length : idx) - 1]
        : buttons[(idx + 1) % buttons.length];
      next.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      const openPanel = dialog.querySelector(".gw-menu-panel:not([hidden])") as HTMLElement | null;
      if (openPanel) {
        openPanel.hidden = true;
        const owner = openPanel
          .closest(".gw-finding-item")
          ?.querySelector(".gw-menu-btn") as HTMLButtonElement | null;
        owner?.setAttribute("aria-expanded", "false");
        owner?.focus();
        return;
      }
      close();
      callbacks.onCancel();
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.isComposing || e.keyCode === 229) {
        return;
      }
      const activeMenuEl = shadow.activeElement as HTMLElement | null;
      if (
        activeMenuEl &&
        (activeMenuEl.closest(".gw-menu-panel") || activeMenuEl.classList.contains("gw-menu-btn"))
      ) {
        e.stopPropagation();
        return;
      }
      if (callbacks.policyBlocked) {
        e.preventDefault();
        e.stopPropagation();
        close();
        callbacks.onCancel();
        return;
      }
      // If focus is specifically on btnRaw or btnCancel, activate that button
      const activeEl = shadow.activeElement;
      if (callbacks.onRaw && activeEl === btnRaw) {
        e.preventDefault();
        e.stopPropagation();
        close();
        callbacks.onRaw();
      } else if (activeEl === btnCancel) {
        e.preventDefault();
        e.stopPropagation();
        close();
        callbacks.onCancel();
      } else {
        e.preventDefault();
        e.stopPropagation();
        close();
        callbacks.onSanitize();
      }
    }
  };

  const handleBackdropClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    close();
    callbacks.onCancel();
  };

  btnSanitize.addEventListener("click", () => {
    close();
    callbacks.onSanitize();
  });

  btnRaw.addEventListener("click", () => {
    close();
    callbacks.onRaw?.();
  });

  btnCancel.addEventListener("click", () => {
    close();
    callbacks.onCancel();
  });

  // The single place a dialog action is dispatched, so `press` below and the real
  // click handlers cannot drift apart.
  const ACTIONS = {
    "gw-btn-sanitize": btnSanitize,
    "gw-btn-raw": btnRaw,
    "gw-btn-cancel": btnCancel,
  } as const;

  const press = (buttonId: keyof typeof ACTIONS): boolean => {
    // eslint-disable-next-line security/detect-object-injection
    const button = ACTIONS[buttonId];
    if (!button || !button.parentNode) return false;
    button.click();
    return true;
  };

  backdrop.addEventListener("click", handleBackdropClick);
  doc.addEventListener("keydown", handleKeydown, true);

  // Focus primary button for fast Enter response
  setTimeout(() => {
    try {
      if (callbacks.policyBlocked) {
        btnCancel.focus();
      } else {
        btnSanitize.focus();
      }
    } catch {
      // ignore
    }
  }, 0);

  return { host, close, press };
}

/** Check if an element is an editable target */
export const FULL_SITE_BLOCK_HOST_ID = "__governworld-full-site-block-shield";

export function renderFullSiteBlockShield(doc: Document, policy: SitePolicy): HTMLElement | null {
  try {
    const existing = doc.getElementById(FULL_SITE_BLOCK_HOST_ID);
    if (existing) return existing;

    const host = doc.createElement("div");
    host.id = FULL_SITE_BLOCK_HOST_ID;
    host.setAttribute("data-gw-site-block", "1");
    const shadow = host.attachShadow({ mode: "closed" });

    const styleEl = doc.createElement("style");
    styleEl.textContent = `
      :host {
        all: initial !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        z-index: 2147483647 !important;
        background: radial-gradient(circle at 50% 20%, #161b2b 0%, #060911 100%) !important;
        color: #f1f5f9 !important;
        display: flex !important;
        flex-direction: column !important;
        align-items: center !important;
        justify-content: center !important;
        font-family: system-ui,sans-serif !important;
        padding: 24px !important;
        box-sizing: border-box !important;
        text-align: center !important;
        user-select: none !important;
        pointer-events: auto !important;
      }
      .shield-card {
        background: rgba(16, 24, 39, 0.94);
        border: 1px solid rgba(248, 113, 113, 0.45);
        border-radius: 16px;
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.75), 0 0 32px rgba(239, 68, 68, 0.15);
        padding: 32px 28px;
        max-width: 460px;
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
        backdrop-filter: blur(12px);
      }
      .icon-wrap {
        width: 64px;
        height: 64px;
        border-radius: 50%;
        background: rgba(239, 68, 68, 0.12);
        border: 2px solid rgba(239, 68, 68, 0.4);
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 0 20px rgba(239, 68, 68, 0.25);
      }
      .icon-wrap svg {
        width: 34px;
        height: 34px;
        fill: #f87171;
      }
      .title {
        font-size: 20px;
        font-weight: 700;
        letter-spacing: -0.02em;
        color: #ffffff;
        margin: 0;
      }
      .desc {
        font-size: 13px;
        color: #94a3b8;
        line-height: 1.55;
        margin: 0;
      }
      .policy-badge {
        font-family: monospace;
        font-size: 12px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 6px;
        padding: 6px 12px;
        color: #38bdf8;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .notes {
        font-size: 11px;
        font-style: italic;
        color: #cbd5e1;
        margin: 0;
      }
      .btn-back {
        background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
        color: #ffffff;
        border: none;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 600;
        padding: 10px 24px;
        cursor: pointer;
        transition: transform 0.15s ease, box-shadow 0.15s ease;
        box-shadow: 0 4px 14px rgba(239, 68, 68, 0.4);
        margin-top: 4px;
      }
      .btn-back:hover {
        transform: translateY(-1px);
        box-shadow: 0 6px 18px rgba(239, 68, 68, 0.55);
      }
      .footer-hint {
        font-size: 11px;
        color: #64748b;
        margin-top: 8px;
      }
    `;
    shadow.appendChild(styleEl);

    const card = doc.createElement("div");
    card.className = "shield-card";

    const iconWrap = doc.createElement("div");
    iconWrap.className = "icon-wrap";
    const svg = (typeof doc.createElementNS === "function" ? doc.createElementNS("http://www.w3.org/2000/svg", "svg") : doc.createElement("svg")) as any;
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = (typeof doc.createElementNS === "function" ? doc.createElementNS("http://www.w3.org/2000/svg", "path") : doc.createElement("path")) as any;
    path.setAttribute("d", "M12 2L3 7v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-9-5zm0 4a3 3 0 013 3v2h1v6H8v-6h1V9a3 3 0 013-3zm0 2a1 1 0 00-1 1v2h2V9a1 1 0 00-1-1z");
    svg.appendChild(path);
    iconWrap.appendChild(svg);

    const title = doc.createElement("h2");
    title.className = "title";
    title.textContent = "Website Access Blocked";

    const desc = doc.createElement("p");
    desc.className = "desc";
    const hostname = doc.defaultView?.location?.hostname || "this domain";
    desc.textContent = `Access to ${hostname} is restricted by your GovernWorld Policy Studio security rules.`;

    const badge = doc.createElement("div");
    badge.className = "policy-badge";
    badge.textContent = `Policy: ${policy.name} [${policy.urlPattern}]`;

    card.append(iconWrap, title, desc, badge);

    if (policy.notes) {
      const notesEl = doc.createElement("p");
      notesEl.className = "notes";
      notesEl.textContent = `Note: ${policy.notes}`;
      card.appendChild(notesEl);
    }

    const btnBack = doc.createElement("button");
    btnBack.className = "btn-back";
    btnBack.textContent = "Go Back";
    btnBack.addEventListener("click", () => {
      try {
        if (doc.defaultView && doc.defaultView.history && doc.defaultView.history.length > 1) {
          doc.defaultView.history.back();
        } else if (doc.defaultView) {
          doc.defaultView.location.href = "about:blank";
        }
      } catch {
        // ignore
      }
    });
    card.appendChild(btnBack);

    const footer = doc.createElement("div");
    footer.className = "footer-hint";
    footer.textContent = "To manage or disable this rule, open the GovernWorld Extension popup.";
    card.appendChild(footer);

    shadow.appendChild(card);
    (doc.body || doc.documentElement).appendChild(host);

    auditPolicyEnforced(doc.defaultView?.location?.hostname, { policyId: policy.id, policyAction: "block_site", outcome: "denied", });

    return host;
  } catch {
    return null;
  }
}

export function removeFullSiteBlockShield(doc: Document): void {
  try {
    const existing = doc.getElementById(FULL_SITE_BLOCK_HOST_ID);
    if (existing) existing.remove();
  } catch {
    // ignore
  }
}

function stripHtmlTagsLinear(html: string): string {
  let out = "";
  let inTag = false;
  for (let i = 0; i < html.length; i++) {
    const ch = html.charAt(i);
    if (ch === "<") {
      inTag = true;
    } else if (ch === ">") {
      if (inTag) {
        inTag = false;
        out += " ";
      }
    } else if (!inTag) {
      out += ch;
    }
  }
  return out;
}

export function extractClipboardText(data: DataTransfer | null | undefined): string {
  if (!data || typeof data.getData !== "function") return "";
  const plain = data.getData("text/plain") || data.getData("text") || "";
  if (plain) return plain;
  const html = data.getData("text/html") || "";
  if (!html) return "";
  if (typeof DOMParser !== "undefined") {
    try {
      const parsed = new DOMParser().parseFromString(html, "text/html");
      return parsed.body?.textContent ?? "";
    } catch {
      // fall through to linear tag stripping
    }
  }
  return stripHtmlTagsLinear(html);
}

export function isEditableElement(el: unknown): el is HTMLElement {
  if (!isHtmlElement(el)) return false;
  if (isInputElement(el)) {
    const type = (el.type || "").toLowerCase();
    return !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(type);
  }
  if (isTextAreaElement(el)) return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute?.("contenteditable") === "plaintext-only") return true;
  if (typeof el.closest === "function" && el.closest(CE_SELECTOR)) return true;
  if ((el.getAttribute?.("role") || "").toLowerCase() === "textbox") return true;
  if (typeof el.closest === "function" && el.closest("[role='textbox']")) return true;
  if (el.ownerDocument && el.ownerDocument.designMode === "on") return true;
  return false;
}

/**
 * Initialize Paste Guard on a given Document context.
 *
 * Enforcement model: listeners run in the capture phase and call
 * preventDefault() synchronously after local detection, so a BLOCK/SANITIZE
 * decision lands BEFORE the destination receives the data. There is no
 * "paste, then clean up" path: once the event is cancelled the bytes never
 * enter the input.
 *
 * Coverage: the host document plus every reachable same-document surface —
 * open shadow roots and same-origin iframes, including ones created after
 * init (MutationObserver) and across SPA navigation (the script persists, the
 * observer keeps watching). Cross-origin iframes are unreachable by design;
 * that limitation is documented, not silently absorbed.
 *
 * Fail-closed: any dialog/handler fault inserts NOTHING. A previous revision
 * inserted the raw text on error, which turned a UI fault into a data leak.
 *
 * Returns a teardown function for clean cleanup in tests or page lifecycle.
 */
export type PriorityGuardState = "disabled" | "locked" | "unlocked" | "unknown";

export interface InitPasteGuardOptions {
  /** Seed settings (normalized) instead of defaults; storage still overrides. */
  initialSettings?: Settings;
  /** Seed site policies instead of empty; storage still overrides. */
  initialSitePolicies?: SitePolicy[];
  /** Seed decrypted Priority Items (tests); the worker session still overrides. */
  initialPriorityItems?: PriorityItem[];
  /** Seed the Priority Items vault state (tests). */
  initialPriorityState?: PriorityGuardState;
}

export function initPasteGuard(doc: Document = document, opts?: InitPasteGuardOptions): () => void {
  let cachedSettings: Settings = opts?.initialSettings
    ? normalizeSettings(opts.initialSettings)
    : { ...DEFAULT_SETTINGS };
  let effectiveSettings: Settings = cachedSettings;
  let cachedCustomPatterns: CustomPattern[] = [];
  let cachedSitePolicies: SitePolicy[] = opts?.initialSitePolicies ? [...opts.initialSitePolicies] : [];
  let cachedExceptionRules: FindingExceptionRule[] = [];
  // Findings excepted by Never block rules since the last dialog/toast, so
  // the exception is disclosed instead of silently passing.
  let pendingExceptedCount = 0;
  let cachedPolicy: EnterprisePolicy = { ...NO_ENTERPRISE_POLICY };
  let cachedMode: ProtectionMode = cachedSettings.protectionMode;
  let cachedSendGate = cachedSettings.sendGateEnabled !== false;
  let cachedEnabledCategories: FindingCategory[] = [...cachedSettings.enabledCategories];
  let cachedMedicalDictionaryEnabled = cachedSettings.medicalDictionaryEnabled === true;
  let cachedClinicMode: ClinicMode = cachedSettings.clinicMode ?? "general";
  // Priority Items: decrypted values live only in this closure while the
  // feature is enabled and the vault session is unlocked. They are fetched
  // from the service worker's in-memory session (never from storage, where
  // only the encrypted vault exists) and cleared on lock/disable.
  let cachedPriorityItems: PriorityItem[] = opts?.initialPriorityItems
    ? opts.initialPriorityItems.map((item) => ({ ...item }))
    : [];
  let cachedPriorityState: PriorityGuardState =
    opts?.initialPriorityState ??
    (cachedPriorityItems.length > 0
      ? "unlocked"
      : cachedSettings.priorityItemsEnabled
        ? "unknown"
        : "disabled");
  const detectGuardFindings = (text: string, field?: HTMLElement): RawMatch[] => {
    const result = detectPasteFindingsWithExceptions(
      text,
      cachedEnabledCategories,
      cachedCustomPatterns,
      {
        medicalDictionaryEnabled: cachedMedicalDictionaryEnabled,
        clinicMode: cachedClinicMode,
        priorityItems:
          cachedSettings.priorityItemsEnabled && cachedPriorityState === "unlocked"
            ? cachedPriorityItems
            : undefined,
        exceptionRules: cachedExceptionRules,
        pageUrl: pageUrl(),
        protectedCategories: cachedPolicy.managed
          ? new Set<string>(cachedPolicy.enforcedCategories)
          : undefined,
        // Login username/email field excluded: lone-email allowance governs.
        field:
          field && !isLoginUsernameField(field, doc)
            ? (field as FieldElementLike)
            : undefined,
      }
    );
    pendingExceptedCount += result.exceptedCount;
    return result.matches;
  };
  // Locked OR unknown both mean Priority Items were not checked; neither
  // may pass silently. (A refresh transport failure flips locked to
  // unknown, which must not become a silent-pass state.)
  const priorityUnchecked = (): boolean =>
    cachedSettings.priorityItemsEnabled &&
    (cachedPriorityState === "locked" || cachedPriorityState === "unknown");
  const priorityUncheckedNote = (): string | null => {
    if (!cachedSettings.priorityItemsEnabled) return null;
    if (cachedPriorityState === "locked") return "Priority Items are locked and were not checked.";
    if (cachedPriorityState === "unknown") return "Priority Items could not be checked (vault state unknown).";
    return null;
  };
  const pageUrl = (): string =>
    doc.defaultView?.location?.href || (typeof location !== "undefined" ? location.href : "");
  const pageOrigin = (): string =>
    doc.defaultView?.location?.origin || (typeof location !== "undefined" ? location.origin : "");
  const pageHostname = (): string | undefined => doc.defaultView?.location?.hostname;
  let activeDialog: ActiveDialogHandle | null = null;
  // Sensitive autofills detected while a dialog is already open: the raw
  // value is quarantined out of the field immediately and the choice dialog
  // is queued here, drained when the current dialog closes. Held values
  // live only in this closure, never back in the page.
  const pendingAutofillQueue: Array<{
    target: HTMLElement;
    trigger: "animationstart" | "input" | "change" | "focus" | "blur";
    value: string;
    /** Pre-existing text kept in the field while this value is held. */
    baseline: string;
  }> = [];
  let drainPendingAutofill: () => void = () => {};
  const autofillTracker = new AutofillValueTracker();
  // Targets whose input/change events right now come from OUR approved
  // insert (Proceed/Sanitize/raw). The autofill handler must not treat
  // that synchronous event as a fresh non-user fill and quarantine the
  // value the user just approved.
  const approvedInsertTargets = new WeakSet<HTMLElement>();
  // Editor-mediated pastes (beforeinput with no dataTransfer) whose
  // post-insert diff is about to be inspected on a microtask. The input
  // event the editor fires in between must not quarantine first — the
  // microtask disclosure is the authority for that paste.
  const pendingEditorPastes = new WeakMap<HTMLElement, { preText: string }>();

  /**
   * Insert text the user explicitly approved (Proceed anyway / Sanitize /
   * Paste Unchanged) at the selection captured before the dialog.
   * The tracker is marked with the FULL resulting field value before the
   * insert — marking only the inserted text made the insert's own input
   * event look like a non-user fill whenever pre-existing text was
   * present, quarantining the whole field and re-showing the dialog
   * after a toast already claimed success. Returns verified success.
   */
  const insertApproved = (
    target: HTMLElement,
    text: string,
    saved?: SavedTextSelection | null
  ): boolean => {
    // The autofill handler resolves events to the contenteditable
    // ancestor, so tracker/approved marks key on that element too —
    // a paste target can be a child node inside the editor.
    const key = resolveEditable(target) ?? target;
    autofillTracker.markInspected(key, resultingFieldValue(target, text, saved));
    approvedInsertTargets.add(target);
    approvedInsertTargets.add(key);
    let ok = false;
    try {
      ok = insertTextIntoElement(target, text, saved);
    } catch {
      ok = false;
    } finally {
      approvedInsertTargets.delete(target);
      approvedInsertTargets.delete(key);
    }
    // Re-mark with the actual field text (contenteditable innerText
    // normalization, editor rewrites) so focus/blur do not re-dialog
    // the value the user just approved.
    autofillTracker.markInspected(key, getElementText(key));
    return ok;
  };

  const toastIf = (title: string, message: string, level: ToastLevel, durationMs = 4000): void => {
    if (effectiveSettings.notificationPrefs?.toastEnabled) showToast({ title, message, level, durationMs });
  };
  /** Plain failure toast: never claim a paste landed when it did not. */
  const toastInsertFailure = (sanitized: boolean): void => {
    if (!effectiveSettings.notificationPrefs?.toastEnabled) return;
    const strings = proceedStrings(cachedSettings.language);
    showToast({
      title: "GovernWorld — Paste Shield",
      message: sanitized ? strings.insertFailedSanitized : strings.insertFailed,
      level: "danger",
      durationMs: 5000,
    });
  };

  /**
   * Pre-existing text a quarantine must keep: the longest previously
   * seen/inspected value that is a proper prefix of the new field value
   * (a fill appended to existing text). Unknown split means no prefix
   * is claimed — the intercepted value alone is quarantined.
   */
  const prefixBaseline = (
    seen: { lastValue: string; lastInspectedValue: string } | undefined,
    val: string
  ): string => {
    if (!seen) return "";
    const candidates = [seen.lastInspectedValue, seen.lastValue].filter(
      (c) => c.length > 0 && c.length < val.length && val.startsWith(c)
    );
    return candidates.sort((a, b) => b.length - a.length)[0] ?? "";
  };
  const attachedRoots = new WeakSet<Document | ShadowRoot>();
  const attachedList: Array<Document | ShadowRoot> = [];
  let observer: MutationObserver | null = null;

  const isDialogActive = (): boolean => {
    if (!activeDialog) return false;
    const host = activeDialog.host as HTMLElement & {
      parentNode?: { children?: unknown[] } | null;
    };
    const connected =
      typeof host.isConnected === "boolean"
        ? host.isConnected
        : Array.isArray(host.parentNode?.children)
          ? host.parentNode.children.includes(host)
          : Boolean(host.parentNode);
    if (!connected) {
      try {
        activeDialog.close();
      } catch {
        // ignore stale dialog close errors
      }
      activeDialog = null;
      return false;
    }
    return true;
  };

  const openDialog = (
    anchor: HTMLElement,
    matches: RawMatch[],
    callbacks: PasteGuardDialogCallbacks,
  ): void => {
    const note = priorityUncheckedNote();
    const notedCallbacks: PasteGuardDialogCallbacks = note
      ? {
          ...callbacks,
          complianceReason: callbacks.complianceReason
            ? `${callbacks.complianceReason} ${note}`
            : callbacks.complianceReason,
          subtitle: callbacks.complianceReason
            ? callbacks.subtitle
            : callbacks.subtitle
              ? `${callbacks.subtitle} ${note}`
              : note,
        }
      : callbacks;
    const exceptedCount = pendingExceptedCount;
    pendingExceptedCount = 0;
    const wrappedCallbacks: PasteGuardDialogCallbacks = {
      ...notedCallbacks,
      lang: notedCallbacks.lang ?? cachedSettings.language,
      pageUrl: notedCallbacks.pageUrl ?? pageUrl(),
      exceptedCount: notedCallbacks.exceptedCount ?? exceptedCount,
      onSanitize: () => {
        activeDialog = null;
        notedCallbacks.onSanitize();
        drainPendingAutofill();
      },
      onRaw:
        typeof notedCallbacks.onRaw === "function"
          ? () => {
              activeDialog = null;
              notedCallbacks.onRaw?.();
              drainPendingAutofill();
            }
          : undefined,
      onCancel: () => {
        activeDialog = null;
        notedCallbacks.onCancel();
        drainPendingAutofill();
      },
    };
    try {
      activeDialog = showPasteGuardDialog(doc, anchor, matches, wrappedCallbacks);
    } catch (err) {
      activeDialog = null;
      throw err;
    }
  };

  const checkFullSiteBlock = (): boolean => {
    const currentUrl = pageUrl();
    const matchingBlockPolicy = findMatchingFullSiteBlockPolicy(cachedSitePolicies, currentUrl);
    if (matchingBlockPolicy) {
      renderFullSiteBlockShield(doc, matchingBlockPolicy);
      return true;
    } else {
      removeFullSiteBlockShield(doc);
      return false;
    }
  };

  const recompute = (): void => {
    const enforced = cachedPolicy.managed
      ? applySettingsWithPolicy(cachedSettings, {}, cachedPolicy).settings
      : cachedSettings;
    effectiveSettings = enforced;
    const eff = resolveEffectiveProtection(enforced, cachedPolicy);
    cachedMode = eff.mode;
    cachedSendGate = enforced.sendGateEnabled !== false;
    cachedEnabledCategories = eff.enabledCategories;
    cachedMedicalDictionaryEnabled = enforced.medicalDictionaryEnabled === true;
    cachedClinicMode = enforced.clinicMode ?? "general";
    if (cachedMode === "off" && !cachedSendGate) {
      // Both off: do not keep decrypted values in memory.
      cachedPriorityItems = [];
      if (cachedPriorityState === "unlocked") cachedPriorityState = "unknown";
    }
    if (cachedMedicalDictionaryEnabled && !isMedicalDictionaryLoaded()) {
      void ensureMedicalDictionaryLoaded(cachedClinicMode);
    }
  };

  const refreshPolicy = async (): Promise<void> => {
    try {
      if (typeof chrome !== "undefined" && (chrome.storage?.managed || chrome.storage?.local)) {
        if (!globalThis.crypto?.subtle && chrome.storage?.local) {
          const rawLocal = await chrome.storage.local.get([
            STORAGE_KEY_MANAGED_POLICY,
          ]);
          if (
            // eslint-disable-next-line security/detect-object-injection
            rawLocal[STORAGE_KEY_MANAGED_POLICY] !== undefined
          ) {
            cachedPolicy = { ...FAIL_CLOSED_ENTERPRISE_POLICY };
            recompute();
            return;
          }
        }
        cachedPolicy = await loadEnterprisePolicy();
        recompute();
      }
    } catch {
      // Storage unreadable: keep the last resolved policy rather than
      // flapping enforcement on a transient storage fault.
    }
  };


  /**
   * Pull the decrypted Priority Items session from the service worker.
   * Paste/submit handling is synchronous, so the guard caches the items in
   * memory ahead of time and refreshes on: init, settings change, a worker
   * ping when the vault session is set/cleared (unlock/lock in the popup),
   * and page focus/visibility (covers a missed ping). A locked or disabled
   * answer clears the cache immediately — protection must not keep claiming
   * to check values it no longer holds, and held values must not outlive a
   * lock. A transport failure keeps the last known state marked "unknown"
   * rather than silently dropping or inventing protection.
   */
  const refreshPriorityItems = async (): Promise<void> => {
    if (cachedMode === "off" && !cachedSendGate) {
      cachedPriorityItems = [];
      return;
    }
    if (!cachedSettings.priorityItemsEnabled) {
      cachedPriorityItems = [];
      cachedPriorityState = "disabled";
      return;
    }
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        cachedPriorityState = cachedPriorityItems.length > 0 ? cachedPriorityState : "unknown";
        return;
      }
      const response = (await chrome.runtime.sendMessage({
        type: "CONTENT_GET_PRIORITY_ITEMS_SESSION",
        requestId: `pg_${Date.now().toString(36)}`,
      })) as { ok?: unknown; state?: unknown; items?: unknown } | undefined;
      if (!response || response.ok !== true) {
        cachedPriorityState = "unknown";
        return;
      }
      if (response.state === "disabled" || response.state === "locked") {
        cachedPriorityItems = [];
        cachedPriorityState = response.state;
        return;
      }
      if (response.state === "unlocked" && Array.isArray(response.items)) {
        const items: PriorityItem[] = [];
        for (const item of response.items.slice(0, 100)) {
          if (
            item && typeof item === "object" &&
            typeof (item as PriorityItem).id === "string" &&
            typeof (item as PriorityItem).label === "string" &&
            typeof (item as PriorityItem).value === "string" &&
            typeof (item as PriorityItem).enabled === "boolean" &&
            ((item as PriorityItem).matchMode === "exact" || (item as PriorityItem).matchMode === "partial") &&
            ((item as PriorityItem).action === "mask" || (item as PriorityItem).action === "review")
          ) {
            items.push({ ...(item as PriorityItem) });
          }
        }
        cachedPriorityItems = items;
        cachedPriorityState = "unlocked";
        return;
      }
      cachedPriorityState = "unknown";
    } catch {
      cachedPriorityState = "unknown";
    }
  };

  const prioritySessionListener = (message: unknown, sender: { id?: string }): void => {
    if (!message || typeof message !== "object") return;
    if ((message as { type?: unknown }).type !== "PRIORITY_ITEMS_SESSION_CHANGED") return;
    // Only the extension's own worker may trigger a refresh; the ping itself
    // carries no values, the guard re-fetches through the authorized channel.
    try {
      if (typeof chrome !== "undefined" && chrome.runtime?.id && sender?.id !== chrome.runtime.id) return;
    } catch {
      return;
    }
    void refreshPriorityItems();
  };
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener(prioritySessionListener);
  }
  const priorityFocusListener = (): void => {
    if (cachedSettings.priorityItemsEnabled) void refreshPriorityItems();
  };
  const priorityVisibilityListener = (): void => {
    if (doc.visibilityState === "visible") priorityFocusListener();
  };
  try {
    doc.defaultView?.addEventListener?.("focus", priorityFocusListener);
    doc.addEventListener?.("visibilitychange", priorityVisibilityListener);
  } catch {
    // Minimal DOM shims: init/settings/ping refresh still apply.
  }

  // Load settings, custom patterns, and verified enterprise policy before recomputing
  const loadStored = async () => {
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const stored = await chrome.storage.local.get([
          "settings",
          "customPatterns",
          SITE_POLICIES_KEY,
          FINDING_EXCEPTIONS_KEY,
        ]);
        cachedExceptionRules = await loadFindingExceptions();
        if (stored.settings) {
          cachedSettings = normalizeSettings(stored.settings);
        }
        if (Array.isArray(stored.customPatterns)) {
          cachedCustomPatterns = stored.customPatterns;
        }
        // eslint-disable-next-line security/detect-object-injection
        if (Array.isArray(stored[SITE_POLICIES_KEY])) {
          const valid: SitePolicy[] = [];
          // eslint-disable-next-line security/detect-object-injection
          for (const item of stored[SITE_POLICIES_KEY]) {
            const res = parseSitePolicy(item);
            if (res.ok) valid.push(res.policy);
          }
          cachedSitePolicies = valid;
        }
      }
    } catch {
      // Fall back to defaults
    }
    await refreshPolicy();
    recompute();
    checkFullSiteBlock();
    await refreshPriorityItems();
  };

  void loadStored();

  // Listen for real-time settings and policy changes
  const storageListener = (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
    if (areaName === "local") {
      if (changes.settings) {
        cachedSettings = normalizeSettings(changes.settings.newValue);
        recompute();
        void refreshPriorityItems();
      }
      if (changes.customPatterns && Array.isArray(changes.customPatterns.newValue)) {
        cachedCustomPatterns = changes.customPatterns.newValue;
      }
      // eslint-disable-next-line security/detect-object-injection
      if (changes[FINDING_EXCEPTIONS_KEY]) {
        void (async () => {
          cachedExceptionRules = await loadFindingExceptions();
        })();
      }
      // eslint-disable-next-line security/detect-object-injection
      if (changes[SITE_POLICIES_KEY] && Array.isArray(changes[SITE_POLICIES_KEY].newValue)) {
        const valid: SitePolicy[] = [];
        // eslint-disable-next-line security/detect-object-injection
        for (const item of changes[SITE_POLICIES_KEY].newValue) {
          const res = parseSitePolicy(item);
          if (res.ok) valid.push(res.policy);
        }
        cachedSitePolicies = valid;
        checkFullSiteBlock();
      }
      if (
        // eslint-disable-next-line security/detect-object-injection
        changes[STORAGE_KEY_MANAGED_POLICY] ||
        // eslint-disable-next-line security/detect-object-injection
        changes[STORAGE_KEY_ENROLLMENT] ||
        // eslint-disable-next-line security/detect-object-injection
        changes[PAIRING_STATE_KEY]
      ) {
        void refreshPolicy();
      }
    } else if (areaName === "managed") {
      void refreshPolicy();
    }
  };

  if (typeof chrome !== "undefined" && chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener(storageListener);
  }

  const recentlyInterceptedTargets = new WeakMap<HTMLElement, number>();

  /**
   * Fail-closed disclosure for the Priority Items vault: when Priority Items
   * are enabled and the vault is locked, Priority Items cannot be checked, so
   * no text operation may pass silently. Shows a plain disclosure dialog with
   * Open Settings (unlock), Proceed anyway, and Cancel. `onProceed` is the
   * path-specific action taken when the user explicitly chooses to proceed
   * anyway (it is never silent). Returns void; the caller decides whether to
   * continue with its own flow after the dialog is shown.
   */
  const showLockedVaultDialog = (
    target: HTMLElement,
    onProceed: () => void,
    opts?: { onCancel?: () => void; existingTextKept?: boolean }
  ): void => {
    const priorityLocked = priorityUnchecked();
    if (!priorityLocked) return;
    try {
      openDialog(target, [], {
        title: "GovernWorld — Priority Items locked",
        subtitle:
          `${priorityUncheckedNote() ?? "Priority Items were not checked."} Unlock the vault in Settings → Protection, or proceed anyway.` +
          (opts?.existingTextKept
            ? ` ${proceedStrings(cachedSettings.language).existingTextKept}`
            : ""),
        sanitizeLabel: "Open Settings",
        rawLabel: "Proceed anyway",
        onSanitize: () => {
          try {
            window.open(chrome.runtime.getURL("popup.html"));
          } catch {
            // best effort
          }
        },
        onRaw: onProceed,
        onCancel: opts?.onCancel ?? (() => {}),
      });
    } catch {
      // Fail closed: dialog fault leaves the operation blocked.
    }
  };

  /**
   * Category-off disclosure: a value in a category the user turned off was
   * not checked or protected, so paste/send/submit of such a value must not
   * pass silently (an SSN pasted raw, or typed into a GET form and leaked
   * into the URL). Detection scans the disabled categories solely to warn —
   * no masking or blocking beyond disclosure plus an explicit
   * proceed-anyway / cancel choice, because the user turned the category
   * off deliberately. Never block rules still except, disclosed by toast.
   * "custom" is excluded: it is the user's own patterns, off by default,
   * and its absence is not reduced checking.
   */
  const detectDisabledCategoryFindings = (
    text: string,
    enabledMatches: RawMatch[] = []
  ): RawMatch[] => {
    const disabled = ALL_CATEGORIES.filter(
      (c) => c !== "custom" && !cachedEnabledCategories.includes(c)
    );
    if (disabled.length === 0 || !text || text.trim().length === 0) return [];
    const result = detectPasteFindingsWithExceptions(text, disabled, [], {
      exceptionRules: cachedExceptionRules,
      pageUrl: pageUrl(),
      protectedCategories: cachedPolicy.managed
        ? new Set<string>(cachedPolicy.enforcedCategories)
        : undefined,
    });
    pendingExceptedCount += result.exceptedCount;
    // A span already intercepted as an enabled-category finding needs no
    // second disclosure for the same characters.
    return result.matches.filter(
      (m) => !enabledMatches.some((e) => m.start < e.end && m.end > e.start)
    );
  };

  const findingsOf = (text: string, field?: HTMLElement): [RawMatch[], RawMatch[]] => {
    const matches = detectGuardFindings(text, field);
    return [matches, detectDisabledCategoryFindings(text, matches)];
  };
  const loginAllowed = (target: HTMLElement, matches: RawMatch[], disabledCount: number,
    combined?: string, track = true): boolean => {
    const allowance = disabledCount > 0 ? { allowed: false as const }
      : evaluateLoneLoginEmailAllowance(target, matches, doc,
          (v) => detectGuardFindings(v), combined);
    if (!allowance.allowed) return false;
    if (track && allowance.form && isInputElement(target)) {
      trackAllowedLoginField(allowance.form, target as HTMLInputElement);
    }
    showLoginModeIndicator(doc);
    notifyLoginModeBadge(true);
    void recordLoginModeAllowance(pageOrigin());
    return true;
  };
  const policyCompliance = (text: string, matches: RawMatch[], kind: "paste" | "share" | "upload") => {
    const url = pageUrl();
    const destination = classifyDestination(url);
    const policyEval = evaluateSitePolicies(cachedSitePolicies, url, matches);
    const complianceEval = evaluateComplianceScore(
      extractComplianceFindings(text, matches), destination, kind);
    return {
      destination, policyEval, complianceEval,
      isPolicyBlocked: policyEval.hasMatch && policyEval.action === "block",
      isComplianceBlocked: complianceEval.decision === "BLOCK",
      isRedactOnly: policyEval.hasMatch && policyEval.action === "redact",
      isWarnOnly: policyEval.hasMatch && policyEval.action === "warn",
    };
  };
  const auditBlocked = (pc: ReturnType<typeof policyCompliance>): void =>
    auditPolicyEnforced(pageHostname(), { policyId: pc.policyEval.matchedPolicy?.id, policyAction: pc.isPolicyBlocked ? "block" : "compliance_block", complianceScore: pc.complianceEval.riskScore, complianceBand: pc.complianceEval.riskBand, complianceReason: pc.complianceEval.reason, destinationCategory: pc.destination.category, complianceAction: "BLOCK", outcome: "denied", });

  const auditOk = (pc: ReturnType<typeof policyCompliance>): void =>
    auditPolicyEnforced(pageHostname(), { policyId: pc.policyEval.matchedPolicy?.id, policyAction: pc.policyEval.action, outcome: "ok", });
  const blockedDialog = (target: HTMLElement, matches: RawMatch[],
    pc: ReturnType<typeof policyCompliance>, subtitle: string, toastMsg: string,
    title?: string, complianceReason?: string): void => {
    auditBlocked(pc);
    const t = title || (pc.isPolicyBlocked
      ? "GovernWorld — Policy Blocked" : "GovernWorld — Compliance Blocked");
    try {
      openDialog(target, matches, {
        title: t, subtitle,
        complianceScore: pc.complianceEval.riskScore,
        complianceBand: pc.complianceEval.riskBand,
        complianceReason: complianceReason ?? pc.complianceEval.reason,
        policyBlocked: true, onSanitize: () => {}, onCancel: () => {},
      });
      toastIf(t, toastMsg, "danger");
    } catch { /* fail closed */ }
  };

  const categoryOffLabels = (matches: RawMatch[]): string =>
    [...new Set(matches.map((m) => CATEGORY_LABELS[m.category] ?? m.category))].join(", ");

  /** Note appended to a mixed enabled+disabled dialog so the disabled part is disclosed, never silent. */
  const categoryOffMixedNote = (disabledMatches: RawMatch[]): string =>
    disabledMatches.length === 0
      ? ""
      : ` ${categoryOffDisclosureStrings(cachedSettings.language).mixedNote.replace(
          "{categories}",
          categoryOffLabels(disabledMatches)
        )}`;

  const showCategoryOffDialog = (
    target: HTMLElement,
    disabledMatches: RawMatch[],
    onProceed: () => void,
    opts?: { fieldsCleared?: boolean; onCancel?: () => void }
  ): void => {
    const strings = categoryOffDisclosureStrings(cachedSettings.language);
    try {
      openDialog(target, disabledMatches, {
        title: strings.title,
        subtitle:
          strings.subtitle.replace("{categories}", categoryOffLabels(disabledMatches)) +
          (opts?.fieldsCleared ? ` ${strings.fieldsCleared}` : ""),
        sanitizeLabel: strings.openSettings,
        rawLabel: strings.proceed,
        cancelLabel: strings.cancel,
        badgeLabel: strings.badge.replace("{count}", String(disabledMatches.length)),
        onSanitize: () => {
          try {
            window.open(chrome.runtime.getURL("popup.html"));
          } catch {
            // best effort
          }
        },
        onRaw: onProceed,
        onCancel: opts?.onCancel ?? (() => {}),
      });
    } catch {
      // Fail closed: dialog fault leaves the operation blocked.
    }
  };

  const handlePastedContent = (
    text: string,
    target: HTMLElement,
    originalEvent: Event,
    savedSelection?: SavedTextSelection | null
  ) => {
    // OFF means off: no interception, normal paste proceeds untouched.
    if (cachedMode === "off") return;
    if (!text || text.trim().length === 0) return;
    // Capture where the paste belongs BEFORE any dialog steals focus;
    // Proceed/Sanitize restore this selection when they insert.
    const saved = savedSelection ?? captureTextSelection(target);

    const [matches, disabledMatches] = findingsOf(text, target);
    // A locked vault means Priority Items cannot be checked. Even when no
    // detector match is found, a paste must not pass silently: intercept and
    // disclose, offering an explicit proceed-anyway or unlock path. The same
    // holds for a value in a turned-off category: it was not checked.
    const priorityLocked = priorityUnchecked();
    if (matches.length === 0 && disabledMatches.length === 0 && !priorityLocked) {
      // Everything was excepted by the user's own Never block rules: the
      // paste proceeds, and the exception is disclosed, never silent.
      if (pendingExceptedCount > 0) {
        const excepted = pendingExceptedCount;
        pendingExceptedCount = 0;
        showToast({
          title: "GovernWorld — Paste Shield",
          message: `${excepted} item(s) allowed by your Never block rules — not counted as protected.`,
          level: "warning",
          durationMs: 4000,
        });
      }
      return;
    }
    if (matches.length === 0 && (priorityLocked || disabledMatches.length > 0)) {
      originalEvent.preventDefault();
      if (typeof originalEvent.stopImmediatePropagation === "function") {
        originalEvent.stopImmediatePropagation();
      }
      const proceedPaste = () => {
        // Insert exactly once, at the saved selection, marked with the
        // full resulting value so our own input event is not mistaken
        // for a fresh fill. Success is toasted only when verified.
        if (!insertApproved(target, text, saved)) {
          toastInsertFailure(false);
          return;
        }
        if (
          effectiveSettings.notificationPrefs?.toastEnabled &&
          effectiveSettings.notificationPrefs?.notifyPasteInterception
        ) {
          const strings = proceedStrings(cachedSettings.language);
          showToast({
            title: "GovernWorld — Paste Shield",
            message:
              priorityLocked && disabledMatches.length > 0
                ? strings.pastedAsIsLockedCategoryOff
                : priorityLocked
                  ? strings.pastedAsIsLocked
                  : strings.pastedAsIsCategoryOff,
            level: "warning",
            durationMs: 3500,
          });
        }
      };
      if (disabledMatches.length > 0) {
        // Category-off disclosure (the locked-vault note, if any, is
        // appended by openDialog). Proceed inserts the text unchanged.
        showCategoryOffDialog(target, disabledMatches, proceedPaste);
      } else {
        showLockedVaultDialog(target, proceedPaste);
      }
      return;
    }

    // Item 3: Login-aware input guard — allow a lone email ONLY in the primary username/email
    // field of an active login-classified form, checking the post-paste combined value too.
    let combinedResultValue: string | undefined;
    if (isInputElement(target) || isTextAreaElement(target)) {
      const el = target as HTMLInputElement | HTMLTextAreaElement;
      const existingVal = el.value || "";
      if (existingVal.length > 0) {
        const s = saved?.start ?? (typeof el.selectionStart === "number" ? el.selectionStart : existingVal.length);
        const e = saved?.end ?? (typeof el.selectionEnd === "number" ? el.selectionEnd : existingVal.length);
        combinedResultValue = existingVal.slice(0, s) + text + existingVal.slice(e);
      }
    }
    if (loginAllowed(target, matches, disabledMatches.length, combinedResultValue)) return;

    recentlyInterceptedTargets.set(target, Date.now());

    // Intercept event
    originalEvent.preventDefault();
    if (typeof originalEvent.stopImmediatePropagation === "function") {
      originalEvent.stopImmediatePropagation();
    } else {
      originalEvent.stopPropagation();
    }

    const pc = policyCompliance(text, matches, "paste");
    const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly, isWarnOnly } = pc;

    // Mixed paste: enabled findings drive policy/compliance, but a
    // disabled-category value in the same paste is listed and disclosed,
    // and Sanitize redacts it too — never left raw in "sanitized" text.
    const allMatches = [...matches, ...disabledMatches];
    const mixedNote = categoryOffMixedNote(disabledMatches);

    if (isPolicyBlocked || isComplianceBlocked) {
      blockedDialog(target, allMatches, pc,
        (isPolicyBlocked
          ? `Policy "${policyEval.matchedPolicy?.name}" strictly prohibits pasting ${policyEval.matchedCategories.join(", ")} on this site.`
          : complianceEval.reason) + mixedNote,
        isPolicyBlocked ? `Pasting blocked by policy "${policyEval.matchedPolicy?.name}".` : complianceEval.reason,
        undefined, complianceEval.reason + mixedNote);
      return;
    }


    if (policyEval.hasMatch && (isRedactOnly || isWarnOnly)) {
      auditOk(pc);
    }

    try {
      openDialog(target, allMatches, {
        subtitle:
          (isRedactOnly
            ? `Policy "${policyEval.matchedPolicy?.name}" enforces redaction of ${policyEval.matchedCategories.join(", ")}.`
            : isWarnOnly
              ? `Policy notice: "${policyEval.matchedPolicy?.name}" flagged sensitive data`
              : complianceEval.reason) + mixedNote,
        complianceScore: complianceEval.riskScore,
        complianceBand: complianceEval.riskBand,
        complianceReason: complianceEval.reason + mixedNote,
        onSanitize: () => {
          const sanitized = sanitizePastedText(text, allMatches, effectiveSettings.defaultStampText);
          // Approved insert at the saved selection, marked with the full
          // resulting value; success is claimed only when verified.
          if (!insertApproved(target, sanitized, saved)) {
            toastInsertFailure(true);
            return;
          }
          if (effectiveSettings.notificationPrefs?.toastEnabled && effectiveSettings.notificationPrefs?.notifyPasteInterception) {
            showToast({
              title: "GovernWorld — Paste Shield",
              message: "Sanitized text pasted safely.",
              level: "success",
              durationMs: 3500,
            });
          }
        },
        onRaw: (isRedactOnly || complianceEval.decision === "MASK") ? undefined : () => {
          // "Paste Unchanged": approved insert at the saved selection.
          if (!insertApproved(target, text, saved)) {
            toastInsertFailure(false);
          }
        },
        onCancel: () => {},
      });
      if (effectiveSettings.notificationPrefs?.toastEnabled && effectiveSettings.notificationPrefs?.notifyPasteInterception) {
        showToast({
          title: "GovernWorld — Paste Shield",
          message: `${allMatches.length} sensitive item${allMatches.length === 1 ? "" : "s"} intercepted from clipboard.`,
          level: "warning",
          durationMs: 4000,
        });
      }
    } catch {
      // Fail closed: a dialog fault must never become a raw-text insertion.
      // The paste stays cancelled and nothing reaches the destination.
    }
  };

  const stopEventPropagation = (e: Event): void => {
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    else if (typeof e.stopPropagation === "function") e.stopPropagation();
  };
  const blockEvent = (e: Event): void => { e.preventDefault(); stopEventPropagation(e); };
  const dialogBlock = (e: Event): boolean => {
    if (!isDialogActive()) return false;
    blockEvent(e);
    return true;
  };

  const approvedSyntheticEvents = new WeakSet<Event>();
  const approvedSendForms = new WeakSet<HTMLFormElement>();

  const isInspectableTextFile = (file: { name?: string; type?: string }): boolean =>
    (file.type || "").startsWith("text/") ||
    /\.(txt|csv|json|md|tsv|log|env|xml|yaml|yml)$/i.test(file.name || "");

  const isBinaryDocumentFile = (file: { name?: string; type?: string }): boolean =>
    file.type === "application/pdf" ||
    (file.type || "").startsWith("image/") ||
    /\.(pdf|docx?|xlsx?|pptx?|rtf|eml|zip|png|jpe?g|webp|tiff?)$/i.test(file.name || "");

  const shouldInspectFileTransfer = (currentUrl: string) => {
    const dest = classifyDestination(currentUrl);
    const matchingPolicies = cachedSitePolicies.filter(
      (p) => p.enabled && matchesUrlPattern(p.urlPattern, currentUrl)
    );
    return {
      inspect:
        dest.category === "EXTERNAL_AI" ||
        dest.category === "PERSONAL_STORAGE" ||
        matchingPolicies.length > 0,
      dest,
      matchingPolicies,
    };
  };

  const replayApprovedChange = (target: HTMLInputElement): void => {
    const ev =
      typeof Event === "function"
        ? new Event("change", { bubbles: true })
        : ({ type: "change", bubbles: true } as Event);
    approvedSyntheticEvents.add(ev);
    try {
      target.dispatchEvent(ev);
    } catch {
      // ignore synthetic dispatch failures
    }
  };

  const extractInsertedDiff = (preText: string, postText: string): string => {
    let prefixLen = 0;
    const minLen = Math.min(preText.length, postText.length);
    while (prefixLen < minLen && preText.charCodeAt(prefixLen) === postText.charCodeAt(prefixLen)) {
      prefixLen += 1;
    }
    let preEnd = preText.length;
    let postEnd = postText.length;
    while (
      preEnd > prefixLen &&
      postEnd > prefixLen &&
      preText.charCodeAt(preEnd - 1) === postText.charCodeAt(postEnd - 1)
    ) {
      preEnd -= 1;
      postEnd -= 1;
    }
    return postText.slice(prefixLen, postEnd);
  };

  // Paste/drop into a closed root retargets to the host, but the
  // clipboard text itself is readable: scan it. Accessible root
  // (Chromium): hand the inner editable to the normal paste flow so
  // Sanitize inserts inside. Inaccessible: block with an honest dialog
  // — sanitized text cannot be inserted into a root we cannot reach,
  // and Proceed replays the event on the host, which may not land.
  // Clean paste passes and timestamps the host so the following
  // beforeinput insertFromPaste (often dataTransfer-null) is not
  // re-blocked as unscannable. Paste Shield Off passes untouched
  // (Send Gate still gates the send); the paste itself is editor
  // evidence for that gate either way.
  const closedPaste = (host: HTMLElement, text: string, e: Event, unscannable = false): boolean => {
    editorHosts.add(host);
    if (dialogBlock(e)) return true;
    if (cachedMode === "off") return false;
    if (!unscannable && !text.trim()) return false;
    const [matches, disabled] = unscannable ? [[], []] as [RawMatch[], RawMatch[]] : findingsOf(text, host);
    if (!unscannable && !matches.length && !disabled.length && !priorityUnchecked()) {
      cleanPasteAt.set(host, Date.now());
      return false;
    }
    blockEvent(e);
    const root = getAccessibleShadowRoot(host);
    if (root && !unscannable) {
      const inner = editablesIn(root);
      let active: Element | null = root.activeElement;
      while (active && getAccessibleShadowRoot(active)?.activeElement) {
        active = getAccessibleShadowRoot(active)!.activeElement;
      }
      const target = (active && inner.includes(active as HTMLElement) ? active : inner[0]) as HTMLElement | undefined;
      if (target) { handlePastedContent(text, target, e); return true; }
    }
    const pc = policyCompliance(text, matches, "paste");
    const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly, isWarnOnly } = pc;
    const blocked = (policyEval.hasMatch && policyEval.action === "block") ||
      complianceEval.decision === "BLOCK";
    try {
      openDialog(host, [...matches, ...disabled], {
        title: "GovernWorld — Paste into closed component",
        subtitle: unscannable
          ? "Paste into a closed component; clipboard text could not be read or scanned. Keep blocked, or proceed anyway (replay may not reach the inner composer)."
          : "Sensitive paste intercepted, but sanitized text cannot be inserted into this closed component. Keep blocked, or proceed anyway (replay may not reach the inner composer; turn Paste Shield off in the popup to paste here regularly).",
        sanitizeLabel: "Keep blocked",
        rawLabel: blocked ? undefined : "Proceed anyway",
        onSanitize: () => {},
        onRaw: () => {
          approvedSyntheticEvents.add(e);
          try { host.dispatchEvent(e); } catch { /* replay is best-effort */ }
        },
        onCancel: () => {},
      });
    } catch { /* fail closed: paste stays blocked */ }
    return true;
  };
  const closedHostOf = (e: Event): HTMLElement | null => {
    const host = eventEls(e)[0];
    return host && isHtmlElement(host) && (host.tagName || "").includes("-") && !host.shadowRoot
      ? host : null;
  };
  const editableOf = (e: Event): HTMLElement | null => {
    for (const el of eventEls(e)) {
      const target = resolveEditableTarget(el);
      if (target && isEditableElement(target)) return target;
    }
    return null;
  };

  const onPaste = (e: ClipboardEvent) => {
    if (approvedSyntheticEvents.has(e)) return;
    const target = editableOf(e);
    if (!target) {
      const host = closedHostOf(e);
      if (host) closedPaste(host, extractClipboardText(e.clipboardData), e);
      return;
    }
    if (dialogBlock(e)) return;
    const text = extractClipboardText(e.clipboardData);
    if (text) handlePastedContent(text, target, e);
  };

  const onBeforeInput = (e: InputEvent) => {
    if (e.inputType !== "insertFromPaste" && e.inputType !== "insertFromDrop") return;
    const target = editableOf(e);
    if (!target) {
      const host = closedHostOf(e);
      if (host) {
        const text = extractClipboardText(e.dataTransfer);
        if (text) closedPaste(host, text, e);
        else if (cachedMode !== "off" && Date.now() - (cleanPasteAt.get(host) || 0) > 1000) {
          closedPaste(host, "", e, true);
        } else editorHosts.add(host);
      }
      return;
    }
    if (dialogBlock(e)) return;
    if (cachedMode === "off") return;

    const text = extractClipboardText(e.dataTransfer);
    if (text) {
      handlePastedContent(text, target, e);
      return;
    }

    // Chromium and editor-mediated pastes often expose null dataTransfer on beforeinput.
    // Capture pre-input text and selection, then inspect the post-input
    // diff on a microtask. The editor's own input event in between is
    // held off (pendingEditorPastes) so it cannot quarantine the whole
    // field before this disclosure runs.
    const preText = getElementText(target);
    const saved = captureTextSelection(target);
    const scheduledAt = Date.now();
    const key = resolveEditable(target) ?? target;
    pendingEditorPastes.set(key, { preText });
    queueMicrotask(() => {
      pendingEditorPastes.delete(key);
      if (cachedMode === "off") return;
      if ((recentlyInterceptedTargets.get(target) ?? 0) >= scheduledAt) return;
      const postText = getElementText(target);
      if (postText === preText || !postText.trim()) return;

      const diff = extractInsertedDiff(preText, postText);
      if (!diff) return;

      const [diffMatches, diffDisabled] = findingsOf(diff, target);
      const candidateText =
        diffMatches.length > 0 || diffDisabled.length > 0 ? diff : postText;
      const matches =
        diffMatches.length > 0 ? diffMatches : detectGuardFindings(postText, target);
      const disabledMatches =
        diffDisabled.length > 0
          ? diffDisabled
          : detectDisabledCategoryFindings(postText, matches);
      // A locked vault means Priority Items were not checked in this
      // paste either: a benign diff must disclose, never pass silently
      // just because the editor hid the clipboard payload.
      const priorityLocked = priorityUnchecked();
      if (matches.length === 0 && disabledMatches.length === 0 && !priorityLocked) {
        autofillTracker.markInspected(key, postText);
        return;
      }

      if (matches.length && loginAllowed(target, matches, disabledMatches.length, postText)) {
        autofillTracker.markInspected(key, postText);
        return;
      }

      if (isDialogActive()) {
        // Another dialog is pending: take the pasted value back out
        // (pre-existing text stays) and queue the disclosure.
        autofillTracker.markInspected(key, preText);
        replaceElementText(target, preText, { focus: false });
        pendingAutofillQueue.push({
          target: key,
          trigger: "input",
          value: postText,
          baseline: preText,
        });
        return;
      }

      // Revert to the pre-paste text while the user decides: the
      // intercepted diff leaves, pre-existing text is never cleared.
      // When the finding only exists in the combined value, the whole
      // post-paste value is the candidate and Proceed replaces the
      // pre-existing text with it (input/textarea offsets); cancel
      // simply leaves the pre-existing text in place.
      // Locked-benign: the diff alone is the candidate (Proceed inserts
      // it into the restored pre-existing text exactly once).
      const effectiveCandidate =
        matches.length === 0 && disabledMatches.length === 0 ? diff : candidateText;
      const combinedCandidate = effectiveCandidate === postText && diff !== postText;
      const isField = isInputElement(target) || isTextAreaElement(target);
      const revertValue = combinedCandidate && !isField ? "" : preText;
      const candidateSaved: SavedTextSelection | null =
        combinedCandidate && isField ? { start: 0, end: preText.length } : saved;
      autofillTracker.markInspected(key, revertValue);
      replaceElementText(target, revertValue, { focus: false });

      const syntheticEvent = {
        preventDefault: () => {},
        stopPropagation: () => {},
        stopImmediatePropagation: () => {},
      } as unknown as Event;
      handlePastedContent(effectiveCandidate, target, syntheticEvent, candidateSaved);
    });
  };

  const inspectBinaryAttachment = (
    file: File,
    anchor: HTMLElement,
    matchingPolicies: SitePolicy[],
    destCategory: string,
    onAllow: (() => void) | undefined,
    onReject: () => void
  ): void => {
    const blockingPolicy = matchingPolicies.find((p) => p.action === "block");
    if (blockingPolicy) {
      onReject();
      auditPolicyEnforced(pageHostname(), { policyId: blockingPolicy.id, policyAction: "block", destinationCategory: destCategory as any, complianceAction: "BLOCK", outcome: "denied", });
      try {
        openDialog(anchor, [], {
          title: "GovernWorld — Upload Blocked",
          subtitle: `Policy "${blockingPolicy.name}" blocks unscanned binary attachments on this site. Redact "${file.name}" locally in Document Studio first.`,
          policyBlocked: true,
          onSanitize: () => {},
          onCancel: () => {},
        });
        toastIf("GovernWorld — Upload Blocked", `Blocked "${file.name}" under policy "${blockingPolicy.name}".`, "danger");
      } catch {
        // fail closed
      }
      return;
    }

    const canReplayUpload = typeof onAllow === "function";
    try {
      openDialog(anchor, [], {
        title: "GovernWorld — Unscanned File Attachment",
        subtitle: canReplayUpload
          ? `"${file.name}" may contain hidden PII/PHI or metadata. Redact it locally in Document Studio first, or allow upload explicitly.`
          : `"${file.name}" may contain hidden PII/PHI or metadata. Drag-and-drop upload was blocked; redact it locally in Document Studio first.`,
        sanitizeLabel: "Cancel & Keep Local",
        rawLabel: canReplayUpload ? "Allow Upload" : undefined,
        onSanitize: () => {
          onReject();
        },
        onRaw: canReplayUpload
          ? () => {
              onAllow();
            }
          : undefined,
        onCancel: () => {
          onReject();
        },
      });
    } catch {
      onReject();
    }
  };

  const onDrop = async (e: DragEvent) => {
    markEditor(e);
    const rawTarget = e.target;
    const editable = isEditableElement(rawTarget) || !!editableOf(e);
    // Text dropped into a closed root: scan the payload like a paste.
    if (!editable) {
      const host = closedHostOf(e);
      const text = host ? extractClipboardText(e.dataTransfer) : "";
      if (host && text) { closedPaste(host, text, e); return; }
    }
    if (cachedMode === "off") return;
    const files = e.dataTransfer?.files;
    const hasFiles = Boolean(files && files.length > 0);
    const currentUrl = pageUrl();
    const { inspect, dest, matchingPolicies } = shouldInspectFileTransfer(currentUrl);
    if (isDialogActive()) {
      if (editable || (hasFiles && inspect)) {
        blockEvent(e);
      }
      return;
    }

    if (!editable) {
      // Non-editable drop zones (e.g., full-page AI upload overlays) are only
      // intercepted when actual files are dropped on a guarded destination.
      // Plain text dropped onto non-editable DOM remains untouched.
      if (!hasFiles || !inspect || !files) return;
      blockEvent(e);
      const anchor = isHtmlElement(rawTarget) ? rawTarget : (doc.body || doc.documentElement);
      for (const file of Array.from(files)) {
        if (isInspectableTextFile(file) && typeof file.text === "function") {
          try {
            const fileText = await file.text();
            if (fileText) {
              const matches = detectGuardFindings(fileText);
              if (matches.length > 0) {
                const pc = policyCompliance(fileText, matches, "upload");
                const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly } = pc;
                const blocked =
                  complianceEval.decision === "BLOCK" || (policyEval.hasMatch && policyEval.action === "block");
                try {
                  openDialog(anchor, matches, {
                    title: blocked ? "GovernWorld — Drop Blocked" : "GovernWorld — Sensitive File Drop",
                    subtitle: blocked
                      ? complianceEval.reason
                      : `${matches.length} sensitive item${matches.length === 1 ? "" : "s"} found in dropped file "${file.name}".`,
                    complianceScore: complianceEval.riskScore,
                    complianceBand: complianceEval.riskBand,
                    complianceReason: complianceEval.reason,
                    policyBlocked: blocked,
                    sanitizeLabel: blocked ? undefined : "Cancel & Keep Local",
                    rawLabel: undefined,
                    onSanitize: () => {},
                    onCancel: () => {},
                  });
                } catch {
                  // fail closed
                }
                return;
              }
            }
          } catch {
            // File read failure
          }
        } else if (isBinaryDocumentFile(file)) {
          inspectBinaryAttachment(
            file,
            anchor,
            matchingPolicies,
            dest.category,
            undefined,
            () => {}
          );
          return;
        }
      }
      // No detector match, but a locked vault means Priority Items were not
      // checked. The drop is already blocked; disclose why instead of
      // silently swallowing it. Proceed-anyway cannot replay a drop, so the
      // file stays local either way until the user unlocks and re-drops.
      if (priorityUnchecked()) {
        showLockedVaultDialog(anchor, () => {});
      }
      return;
    }

    const target = (editableOf(e) ?? rawTarget) as HTMLElement;
    // Synchronous preventDefault to block the drop before any async work
    blockEvent(e);

    const text = extractClipboardText(e.dataTransfer);
    if (text) {
      handlePastedContent(text, target, e);
      return;
    }

    // Inspect dropped text/code/csv/json or binary files
    if (files && files.length > 0) {
      for (const file of Array.from(files)) {
        if (isInspectableTextFile(file)) {
          try {
            if (typeof file.text === "function") {
              const fileText = await file.text();
              if (fileText) {
                handlePastedContent(fileText, target, e);
              }
              return;
            }
          } catch {
            // File read failure
          }
        } else if (inspect && isBinaryDocumentFile(file)) {
          inspectBinaryAttachment(
            file,
            target,
            matchingPolicies,
            dest.category,
            undefined,
            () => {}
          );
          return;
        }
      }
    }
  };

  const handleDropEvent = (e: Event): void => {
    void onDrop(e as DragEvent);
  };

  const isDisabledButton = (btn: HTMLElement): boolean =>
    Boolean((btn as HTMLButtonElement).disabled) || btn.getAttribute?.("aria-disabled") === "true";

  const matchesSendButtonSelector = (el: HTMLElement): boolean => {
    const tag = el.tagName?.toUpperCase() || "";
    const attrType = (el.getAttribute?.("type") || "").toLowerCase();
    if ((tag === "BUTTON" || tag === "INPUT") && (attrType === "submit" || attrType === "image")) return true;
    // A container wrapping the composer is not a send control, however it
    // is labelled ("Send a message" region): clicking into it must pass.
    // Editable elements themselves are gated on Enter/submit, not as buttons.
    // A wrapper whose only light text is "Send" (the composer sits in a
    // closed root, invisible to textContent) must not swallow the event
    // as a send button either: a real control inside it is the control.
    if (tag === "BODY" || tag === "HTML") return false;
    try {
      if (el.querySelector?.("textarea,[contenteditable],[role='textbox'],button,[role='button'],input[type='submit']")) return false;
    } catch { /* mock DOM */ }
    const labelledBy = (el.getAttribute?.("aria-labelledby") || "")
      .split(/\s+/).filter(Boolean)
      .map((id) => { try { return el.ownerDocument?.getElementById(id)?.textContent || ""; } catch { return ""; } })
      .join(" ");
    const attrLabel = ["data-testid", "data-action", "name", "aria-label", "alt", "title", "value"]
      .map((a) => el.getAttribute?.(a) || "").concat(labelledBy).join(" ").toLowerCase();
    const attrLabelled = /\b(send|submit)\b/.test(attrLabel) || attrLabel.includes("send-") || attrLabel.includes("send_");
    // Non-button send controls (div/span/li/p with a Send label or short
    // Send text) are as much a send path as <button>: gate them too.
    // Text must be short and lead with send/submit, so prose mentioning
    // sending ("please send the report", "Sender info") does not match.
    const text = (el.textContent || "").trim().toLowerCase().replace(/\s+/g, " ");
    const textLabelled = text.length <= 32 && /^(send|submit)\b/.test(text);
    if (attrLabelled || textLabelled) return true;
    // Implicit submit: <button> missing/invalid type defaults to submit
    // when form-associated. FP guard: chat toolbars forget type="button"
    // (Cancel/Attach/Model/menu toggles) — a labelled non-send or toggle
    // default button passes the click gate; a real submission is still
    // caught by the submit-event gate. Unlabelled/icon (↑) stays gated.
    if (tag === "BUTTON" && !["button", "reset", "submit"].includes(attrType) &&
        (el.closest?.("form") || el.getAttribute?.("form"))) {
      if (el.hasAttribute?.("aria-haspopup") || el.hasAttribute?.("aria-expanded") || el.hasAttribute?.("aria-pressed")) return false;
      const label = `${attrLabel} ${text}`;
      return !(/[a-z]{2,}/.test(label) &&
        !/\b(send|submit|reply|publish|post|share|save|ask|generate|go|continue|confirm|apply|search|login|sign|join|create|start|run|done|finish|complete|checkout|pay|book|order|register|verify|approve|accept|comment|next|ok|yes)\b/.test(label));
    }
    // Icon-only controls identified only by class/id (send-icon, icon-send,
    // submitBtn, #sendButton): exact send/submit token, so sender/sending/
    // unsend do not match. Gate only blocks when composer holds findings.
    const ident = `${el.id || ""} ${el.getAttribute?.("class") || ""}`
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/);
    return ident.includes("send") || ident.includes("submit");
  };

  const resolveSendButtonFromTarget = (rawTarget: unknown): HTMLElement | null => {
    const start = rawTarget as Element | null;
    if (!start || typeof start !== "object") return null;
    if ((start as HTMLElement).id?.startsWith("gw-btn-")) return null;
    try {
      if ((start as HTMLElement).closest?.("[id^='gw-'], [id^='__governworld']")) return null;
    } catch { /* mock DOM */ }
    // Icon/svg/path children: walk up through every element ancestor,
    // including a labelled <svg> itself, to the actionable control.
    let node: Element | null = start;
    for (let depth = 0; node && depth < 64; depth++) {
      if (matchesSendButtonSelector(node as HTMLElement)) {
        return isDisabledButton(node as HTMLElement) ? null : (node as HTMLElement);
      }
      node = node.parentElement;
    }
    return null;
  };

  // Composed events from shadow DOM retarget e.target to the host at the
  // document listener; composedPath() still names the real inner nodes.
  const eventEls = (e: Event): Element[] => {
    try {
      const path = e.composedPath?.() || [];
      const els = path.filter((n) => n && (n as Node).nodeType === 1) as Element[];
      if (els.length) return els;
    } catch { /* mock DOM */ }
    return e.target && (e.target as Node).nodeType === 1 ? [e.target as Element] : [];
  };
  // querySelectorAll piercing open shadow roots (clean light fields must
  // not shadow a sensitive shadow composer, and vice versa).
  const deepAll = (root: ParentNode, selector: string, out: Element[] = []): Element[] => {
    try { out.push(...Array.from(root.querySelectorAll(selector))); } catch { /* mock */ }
    try {
      for (const el of Array.from(root.querySelectorAll("*"))) {
        // chrome.dom pierces closed roots in Chromium: scannable, not blocked.
        const sh = getAccessibleShadowRoot(el);
        if (sh) deepAll(sh, selector, out);
      }
    } catch { /* mock */ }
    return out;
  };

  // Closed-host editor evidence: a recorded/marked/intent host the user
  // has actually typed/pasted into (events retarget to the host), or that
  // holds focus inside its root. Mere closed-root existence is NOT
  // evidence — innocuous widgets (datepicker, video player) have closed
  // roots too and must pass. Firefox residual: a generic-named closed
  // composer, pre-filled, with no intent/typing/focus evidence, clicked
  // via its send control or a light-DOM Send, cannot be told apart from
  // such a widget where chrome.dom is unavailable (Firefox/Safari) and
  // passes; Enter/submit/insertParagraph/paste still gate on event shape,
  // focus, or the clipboard text itself.
  const editorHosts = new WeakSet<Element>();
  const cleanPasteAt = new WeakMap<Element, number>();
  const pairedBtns = new WeakSet<Element>();
  const composerIntent = (el: HTMLElement): boolean =>
    /(^|[^a-z])(chat|composer|prompt|textbox)([^a-z]|$)/.test(
      `${el.tagName} ${el.id} ${el.getAttribute?.("class") || ""} ${el.getAttribute?.("aria-label") || ""} ${el.getAttribute?.("role") || ""} ${el.getAttribute?.("title") || ""}`.toLowerCase());
  const focusEvidence = (el: Element): boolean => {
    let a: Element | null = doc.activeElement;
    while (a) {
      if (a === el) return !el.hasAttribute?.("tabindex") && el.getAttribute?.("contenteditable") !== "true";
      a = (a as HTMLElement).shadowRoot?.activeElement || null;
    }
    return false;
  };
  const closedEvidence = (el: Element): boolean =>
    isRecordedClosedShadowHost(el) || !!el.hasAttribute?.("data-gw-closed-shadow") ||
    composerIntent(el as HTMLElement) || editorHosts.has(el) || focusEvidence(el);
  const markEditor = (e: Event): void => {
    const el = eventEls(e)[0];
    if (el && (el.tagName || "").includes("-") && !getAccessibleShadowRoot(el) && closedEvidence(el)) {
      editorHosts.add(el);
    }
  };
  const editablesIn = (root: ParentNode): HTMLElement[] =>
    deepAll(root, "textarea,[contenteditable],[role='textbox'],input")
      .filter((c): c is HTMLElement => isHtmlElement(c) && isEditableElement(c) &&
        ((c as HTMLInputElement).type || "").toLowerCase() !== "password");
  const allSends = (root: ParentNode): HTMLElement[] =>
    deepAll(root, "button,[role='button'],input,div,span,li,p,a,img,svg")
      .filter((el): el is HTMLElement => isHtmlElement(el) && !isDisabledButton(el) && matchesSendButtonSelector(el));
  // Two-send pairing: when every composer has its own send control, the
  // clicked send belongs to the nearest preceding composer (else nearest
  // following), so a clean composer is not FP-blocked by a sensitive one
  // elsewhere. Fewer sends than composers stays fail-closed (sensitive
  // preference in the caller).
  const nearestInOrder = (el: Element, list: HTMLElement[], root: ParentNode, before: boolean): HTMLElement | null => {
    // Composed-tree order: shadow contents sit at their host's position,
    // so nested composers/sends pair with their neighbours, not by the
    // breadth-first order a piercing querySelectorAll would give.
    const order = new Map<Element, number>();
    let next = 0;
    const walk = (n: ParentNode): void => {
      for (const child of Array.from(n.children || [])) {
        order.set(child, next++);
        const sh = getAccessibleShadowRoot(child);
        if (sh) walk(sh);
        walk(child);
      }
    };
    walk(root);
    const at = order.get(el);
    if (at === undefined) return null;
    const sorted = [...list].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    const rev = [...sorted].reverse();
    const near = (l: HTMLElement[], lt: boolean) =>
      l.find((c) => lt ? (order.get(c) ?? 0) < at : (order.get(c) ?? 0) > at);
    return near(before ? rev : sorted, before) || near(before ? sorted : rev, !before) || null;
  };
  const pairComposer = (btn: HTMLElement, list: HTMLElement[], sends: HTMLElement[], root: ParentNode): HTMLElement | null =>
    list.length > 1 && sends.length >= list.length ? nearestInOrder(btn, list, root, true) : null;

  const findSendButton = (target: HTMLElement): HTMLElement | null => {
    // Approved-send replay must press THIS composer's send, not the
    // first send on the page, when several composers each have one.
    const sends = allSends(doc);
    return sends.length > 1 ? nearestInOrder(target, sends, doc, false) || sends[0] : sends[0] || null;
  };

  const findComposerInputForSendButton = (btn: HTMLElement): HTMLElement | null => {
    pairedBtns.delete(btn); // re-earned below only if pairing applies now
    // Climb to body (crossing shadow hosts), collecting editables piercing
    // shadow roots. A clean field must not shadow a sensitive one: prefer
    // the first field with findings, else first non-empty, else first.
    const seen = new Set<Element>();
    let candidates: HTMLElement[] = [];
    const collect = (root: ParentNode) => {
      for (const c of editablesIn(root)) {
        if (!seen.has(c)) { seen.add(c); candidates.push(c); }
      }
    };
    // Form-associated button submits only its form: scope to that form so
    // a sensitive composer elsewhere cannot FP-block an unrelated form.
    // No editable in the form -> fall through to the climb (SPA composer).
    const formId = btn.getAttribute?.("form");
    const form = btn.closest?.("form") || (formId ? doc.getElementById(formId) : null);
    if (form) {
      collect(form);
      if (formId) collect(doc);
      // collect(doc) above would widen; keep only form-associated fields.
      if (formId) {
        candidates = candidates.filter(
          (c) => form.contains(c) || c.getAttribute?.("form") === formId
        );
      }
    }
    if (!candidates.length) {
      let node: Element | null = btn;
      for (let depth = 0; node && depth < 64; depth++) {
        collect(node);
        if (node === doc.body || node === doc.documentElement) break;
        node = node.parentElement ||
          ((node.getRootNode?.() as ShadowRoot | undefined)?.host as Element | undefined) || null;
      }
    }
    if (candidates.length > 1) {
      const paired = pairComposer(btn, candidates, allSends(doc), doc);
      if (paired) { pairedBtns.add(btn); return paired; }
    }
    let firstNonEmpty: HTMLElement | null = null;
    for (const c of candidates) {
      const text = getElementText(c);
      if (!text.trim()) continue;
      if (!firstNonEmpty) firstNonEmpty = c;
      const [matches, disabled] = findingsOf(text, c);
      if (disabled.length) return c;
      if (matches.length) {
        // A lone login email must not shadow a real finding elsewhere.
        const login = evaluateLoneLoginEmailAllowance(c, matches, doc, (v) => detectGuardFindings(v));
        if (!login.allowed) return c;
      } else if (priorityUnchecked()) return c;
    }
    return firstNonEmpty || candidates[0] || null;
  };

  const dispatchApprovedSend = (target: HTMLElement, explicitBtn?: HTMLElement | null, activationType?: string): void => {
    try {
      const form = target.closest?.("form") as HTMLFormElement | null;
      if (form) {
        approvedSendForms.add(form);
        queueMicrotask(() => {
          approvedSendForms.delete(form);
        });
      }
    } catch {
      // ignore
    }

    const btn = explicitBtn && !isDisabledButton(explicitBtn) ? explicitBtn : findSendButton(target);
    if (btn) {
      // Replay the activation the site actually sends on: a pointerdown/
      // mousedown sender never sees a synthetic click, and re-pressing
      // would loop the dialog on unchanged text.
      const replay = activationType && ["click", "dblclick", "beforeinput", "pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend"].includes(activationType)
        ? activationType : "click";
      const clickEv =
        replay === "beforeinput" && typeof InputEvent === "function"
          ? new InputEvent(replay, { inputType: "insertParagraph", bubbles: true, composed: true, cancelable: true })
          : typeof MouseEvent === "function"
          ? new MouseEvent(replay, { bubbles: true, composed: true, cancelable: true })
          : typeof Event === "function"
            ? new Event(replay, { bubbles: true, cancelable: true })
            : ({ type: replay, bubbles: true, cancelable: true } as Event);
      approvedSyntheticEvents.add(clickEv);
      try {
        btn.dispatchEvent(clickEv);
      } catch {
        // ignore synthetic dispatch failures
      }
      return;
    }

    const keyEv =
      typeof KeyboardEvent === "function"
        ? new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })
        : typeof Event === "function"
          ? new Event("keydown", { bubbles: true, cancelable: true })
          : ({ type: "keydown", key: "Enter", bubbles: true, cancelable: true } as unknown as Event);
    approvedSyntheticEvents.add(keyEv);
    try {
      target.dispatchEvent(keyEv);
    } catch {
      // ignore synthetic dispatch failures
    }
  };

  const handlePromptSubmission = (
    target: HTMLElement,
    originalEvent: Event,
    explicitBtn?: HTMLElement | null
  ): void => {
    if (!isEditableElement(target)) return;
    if (((target as HTMLInputElement).type || "").toLowerCase() === "password") return;

    const text = getElementText(target);
    if (!text || text.trim().length === 0) return;

    const [matches, disabledMatches] = findingsOf(text, target);
    // A locked vault means Priority Items cannot be checked. Even when no
    // detector match is found, a prompt submission must not pass silently:
    // intercept and disclose, offering an explicit proceed-anyway or unlock.
    // Same for a typed value in a turned-off category: not checked.
    const priorityLocked = priorityUnchecked();
    if (matches.length === 0 && disabledMatches.length === 0 && !priorityLocked) return;
    if (matches.length === 0 && (priorityLocked || disabledMatches.length > 0)) {
      blockEvent(originalEvent);
      if (disabledMatches.length > 0) {
        showCategoryOffDialog(target, disabledMatches, () => {
          dispatchApprovedSend(target, explicitBtn, originalEvent.type);
        });
        return;
      }
      showLockedVaultDialog(target, () => {
        // Explicit proceed-anyway: release this one submission so the page's
        // native send handler runs; this guard will not re-intercept it.
        approvedSyntheticEvents.add(originalEvent);
        try {
          target.dispatchEvent(originalEvent);
        } catch {
          // best effort
        }
      });
      return;
    }

    // Item 3: Login-aware input guard — allow a lone email ONLY in the primary username/email
    // field of an active login-classified form (text is already the full field value on Enter/Send).
    if (loginAllowed(target, matches, disabledMatches.length)) return;

    blockEvent(originalEvent);

    const pc = policyCompliance(text, matches, "paste");
    const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly, isWarnOnly } = pc;

    const allMatches = [...matches, ...disabledMatches];
    const mixedNote = categoryOffMixedNote(disabledMatches);

    if (isPolicyBlocked || isComplianceBlocked) {
      blockedDialog(target, allMatches, pc,
        `Policy "${policyEval.matchedPolicy?.name}" strictly prohibits prompts containing ${policyEval.matchedCategories.join(", ")} on this site.` + mixedNote,
        `Prompt blocked by policy "${policyEval.matchedPolicy?.name}".`);
      return;
    }


    if (policyEval.hasMatch && (isRedactOnly || isWarnOnly)) {
      auditOk(pc);
    }

    try {
      openDialog(target, allMatches, {
        title: "GovernWorld Prompt Shield",
        subtitle:
          (isRedactOnly
            ? `Policy "${policyEval.matchedPolicy?.name}" enforces sanitization of ${policyEval.matchedCategories.join(", ")}.`
            : isWarnOnly
              ? `Policy notice: "${policyEval.matchedPolicy?.name}" flagged sensitive data in prompt`
              : `${allMatches.length} sensitive item${allMatches.length === 1 ? "" : "s"} intercepted before prompt submission`) +
          mixedNote,
        sanitizeLabel: "Sanitize & Send",
        rawLabel: "Send Unchanged",
        onSanitize: () => {
          const sanitized = sanitizePastedText(text, allMatches, effectiveSettings.defaultStampText);
          replaceElementText(target, sanitized);
          toastIf("GovernWorld — Prompt Shield", "Prompt sanitized safely before submission.", "success", 3500);
          dispatchApprovedSend(target, explicitBtn, originalEvent.type);
        },
        onRaw: (isRedactOnly || complianceEval.decision === "MASK") ? undefined : () => {
          dispatchApprovedSend(target, explicitBtn, originalEvent.type);
        },
        onCancel: () => {},
      });
    } catch {
      // fail closed
    }
  };

  // Closed shadow roots are unscannable by platform design: shadowRoot is
  // null and composedPath() trims to the host, so a composer/send inside
  // one gives the gate no text to scan. Fail closed on the send-shaped
  // events that retarget to a custom-element host instead of passing them
  // silently. Proceed-anyway replays on the host, which may not reach the
  // inner composer; the dialog says so and names the Send Gate toggle.
  // Narrow: a hyphenated tag alone is not evidence, and neither is a
  // recorded/marked closed root by itself — innocuous widgets
  // (date-picker, video-player) have closed roots and must pass clicks,
  // Enter, and unrelated light-DOM Sends. Plausible composer = composer
  // intent in the host's naming, observed typing/pasting into it
  // (editorHosts), or focus evidence: a host that cannot itself take
  // focus yet sits in the activeElement chain has a focused element
  // inside its root. Submit/insertParagraph keep the wider
  // recorded/marked net: those event shapes only fire from a form/editor.
  // Hosts whose closed root chrome.dom can read are NOT exempt: events
  // still retarget to the host, so accessibleHostGate below scans inside
  // the root at event time instead of passing unscanned.
  const isClosedShadowHost = (el: Element | undefined, intentRequired = true): el is HTMLElement =>
    !!el && isHtmlElement(el) && !getAccessibleShadowRoot(el) &&
    (el.tagName || "").includes("-") &&
    !((el as HTMLElement).id || "").startsWith("__governworld") &&
    !(el as HTMLElement).closest?.("[id^='gw-'], [id^='__governworld']") &&
    (!intentRequired || composerIntent(el as HTMLElement) || editorHosts.has(el) || focusEvidence(el));
  const hasPlausibleClosedComposer = (scope: ParentNode = doc): boolean => {
    try {
      // deepAll pierces open roots: a closed composer nested inside an
      // open component is invisible to a light-DOM query.
      return deepAll(scope, "*").some((el) => isClosedShadowHost(el));
    } catch { return false; }
  };
  const blockUnscannableClosedShadow = (host: HTMLElement, e: Event, btn?: HTMLElement | null): void => {
    blockEvent(e);
    try {
      openDialog(host, [], {
        title: "GovernWorld — Cannot scan this composer",
        subtitle:
          "Closed shadow-DOM component: its text cannot be scanned before it leaves. Keep blocked, or proceed anyway (replay may not reach the inner composer; turn Send Gate off in the popup to send here regularly).",
        sanitizeLabel: "Keep blocked",
        rawLabel: "Proceed anyway",
        onSanitize: () => {},
        onRaw: () => dispatchApprovedSend(host, btn ?? null, e.type),
        onCancel: () => {},
      });
    } catch {
      // Fail closed: dialog fault leaves the send blocked.
    }
  };

  // Accessible closed root (Chromium chrome.dom): readable, but send-shaped
  // events still retarget to the host, so scan the inner composer here.
  // Returns true when handled (blocked with dialog, or scanned clean).
  const accessibleHostGate = (host: Element | undefined, e: Event, kind: string): boolean => {
    if (!host || !isHtmlElement(host) || host.shadowRoot) return false;
    const root = getAccessibleShadowRoot(host);
    if (!root) return false;
    if (dialogBlock(e)) return true;
    const editables = editablesIn(root);
    const pick = (list: HTMLElement[] = editables): HTMLElement | null => {
      let firstNonEmpty: HTMLElement | null = null;
      for (const c of list) {
        const text = getElementText(c);
        if (!text.trim()) continue;
        if (!firstNonEmpty) firstNonEmpty = c;
        if (detectGuardFindings(text, c).length || priorityUnchecked()) return c;
      }
      return firstNonEmpty || list[0] || null;
    };
    const sends = allSends(root);
    const active = (root as ShadowRoot).activeElement as HTMLElement | null;
    const isSpaceKey = kind === "enter" && ((e as KeyboardEvent).key === " " || (e as KeyboardEvent).code === "Space");
    if (kind === "click") {
      if (!sends.length) return false;
      // Identify the clicked send by pointer coords across ALL sends:
      // checking only the first let a second (sensitive) send escape
      // and FP-blocked the first (clean) one. Coords outside every send
      // = some other inner control (attach/model) — pass. Zero coords
      // (keyboard/synthetic) use the focused send, else fail closed.
      const me = e as MouseEvent;
      let btn: HTMLElement | null = null;
      if (me.clientX || me.clientY) {
        const rects = sends.map((b) => { try { return b.getBoundingClientRect(); } catch { return null; } });
        btn = sends[rects.findIndex((r) => !!r?.width && me.clientX >= r.left && me.clientX <= r.right &&
          me.clientY >= r.top && me.clientY <= r.bottom)] || null;
        if (!btn && rects.some((r) => r?.width)) return true;
      }
      const identified = !!btn || !!(active && sends.includes(active));
      btn = btn || (active && sends.includes(active) ? active : null) || sends[0];
      // Unidentified multi-send click (zero coords, no focus): fail
      // closed on the sensitive composer instead of pairing to the first.
      const composer = (identified ? pairComposer(btn, editables, sends, root) : null) ||
        pick() || findComposerInputForSendButton(btn);
      if (!composer) return false;
      handlePromptSubmission(composer, e, btn);
      return true;
    }
    if (active && isHtmlElement(active)) {
      // Nested closed root: focus sits in the inner component.
      if (active !== host && !active.shadowRoot && getAccessibleShadowRoot(active)) {
        return accessibleHostGate(active, e, kind);
      }
      if (isEditableElement(active)) {
        if (!isSpaceKey) {
          handlePromptSubmission(active, e,
            sends.length > 1 ? nearestInOrder(active, sends, root, false) : sends[0] || null);
        }
        return true;
      }
      if (sends.includes(active)) {
        const composer = pairComposer(active, editables, sends, root) || pick() || findComposerInputForSendButton(active);
        if (composer) handlePromptSubmission(composer, e, active);
        return true;
      }
      if (kind !== "submit") return true; // Enter/Space on another inner control
    }
    const form = kind === "submit" ? deepAll(root, "form")[0] : undefined;
    if (isSpaceKey) return editables.length > 0; // Space in a composer is typing
    const scoped = form ? editables.filter((c) => deepAll(form, "*").includes(c)) : editables;
    const composer = pick(scoped.length ? scoped : editables);
    if (composer) { handlePromptSubmission(composer, e, sends[0] || null); return true; }
    return !!form;
  };

  // Shared send-control gate (click/press/keyboard activation). A clean
  // readable composer must not shadow a plausible closed composer the
  // same Send may submit: fail closed unscannable. Paired two-send
  // buttons are exempt — their composer is identified. Form-associated
  // sends only consider closed composers inside their own form.
  const gateSend = (btn: HTMLElement, e: Event): void => {
    if (dialogBlock(e)) return;
    const formId = btn.getAttribute?.("form");
    const scope = btn.closest?.("form") || (formId ? doc.getElementById(formId) : null) || doc;
    const composer = findComposerInputForSendButton(btn);
    if (!composer) {
      if (hasPlausibleClosedComposer(scope)) blockUnscannableClosedShadow(btn, e, btn);
      return;
    }
    const text = getElementText(composer);
    const [found, disabledFound] = text.trim() ? findingsOf(text, composer) : [[], []];
    const clean = !found.length && !disabledFound.length && !priorityUnchecked();
    if (clean && !pairedBtns.has(btn) && hasPlausibleClosedComposer(scope)) {
      blockUnscannableClosedShadow(btn, e, btn);
      return;
    }
    handlePromptSubmission(composer, e, btn);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (approvedSyntheticEvents.has(e) || !cachedSendGate) return;
    const isEnter =
      e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter" ||
      e.keyCode === 13 || (e as KeyboardEvent).which === 13;
    const isSpace = e.key === " " || e.key === "Spacebar" || e.code === "Space";
    if ((!isEnter && !isSpace) || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    const els = eventEls(e);
    let target: HTMLElement | null = null;
    for (const el of els) { target = resolveEditableTarget(el); if (target) break; }
    if (!target || !isEditableElement(target)) {
      // Closed host first: Enter retargeted from inside a closed root is
      // never keyboard activation of a light-DOM ancestor that merely
      // reads "Send" in light text. Space only gates when the focused
      // inner element is the send control (accessible gate); in an
      // unscannable root Space is typing, never gated.
      if (accessibleHostGate(els[0], e, "enter")) return;
      if (isEnter && isClosedShadowHost(els[0])) {
        if (dialogBlock(e)) return;
        blockUnscannableClosedShadow(els[0], e);
        return;
      }
      // Keyboard activation of a focused (non-button) send control.
      let btn: HTMLElement | null = null;
      for (const el of els) { btn = resolveSendButtonFromTarget(el); if (btn) break; }
      if (btn) gateSend(btn, e);
      return;
    }
    if (!isEnter) return; // Space inside the composer is typing, never gated.
    if (dialogBlock(e)) return;
    handlePromptSubmission(target, e);
  };

  const onSendButtonClick = (e: Event) => {
    if (approvedSyntheticEvents.has(e) || !cachedSendGate) return;
    // Sites that send on pointerdown/mousedown/touchstart escape a
    // click-only gate; gate the press itself. Primary button only, so
    // right/middle press (context menu) passes untouched.
    if (e.type !== "click" && typeof (e as MouseEvent).button === "number" && (e as MouseEvent).button !== 0) return;
    const els = eventEls(e);
    // Closed host first (see onKeyDown): a plausible closed composer's
    // invisible send control gates before any light ancestor reading
    // "Send". Innocuous closed widgets pass through to the button search
    // (e.g. a closed icon component inside a light Send button).
    if (accessibleHostGate(els[0], e, "click")) return;
    if (isClosedShadowHost(els[0])) {
      if (dialogBlock(e)) return;
      blockUnscannableClosedShadow(els[0], e);
      return;
    }
    let btn: HTMLElement | null = null;
    for (const el of els) { btn = resolveSendButtonFromTarget(el); if (btn) break; }
    if (btn) gateSend(btn, e);
  };

  // CE editors send on beforeinput insertParagraph/insertLineBreak (the
  // Enter that never becomes a keydown the page acts on). insertText and
  // other typing pass: no mid-typing flags.
  const onBeforeInputSend = (e: InputEvent) => {
    if (approvedSyntheticEvents.has(e) || !cachedSendGate) return;
    if (e.inputType !== "insertParagraph" && e.inputType !== "insertLineBreak") return;
    let target: HTMLElement | null = null;
    const els = eventEls(e);
    for (const el of els) { target = resolveEditableTarget(el); if (target) break; }
    if (!target || !isEditableElement(target)) {
      if (accessibleHostGate(els[0], e, "beforeinput")) return;
      // insertParagraph only fires from an editor: strong evidence even
      // when the host name carries no composer intent.
      if (isClosedShadowHost(els[0], false)) {
        if (dialogBlock(e)) return;
        blockUnscannableClosedShadow(els[0], e);
      }
      return;
    }
    if (dialogBlock(e)) return;
    handlePromptSubmission(target, e);
  };

  const onSubmit = (e: Event) => {
    if (!cachedSendGate) return;
    const els = eventEls(e);
    const form = (els.find((el) => el.tagName === "FORM") || e.target) as HTMLFormElement | null;
    if (!form || form.tagName !== "FORM" || typeof form.querySelectorAll !== "function") {
      if (accessibleHostGate(els[0], e, "submit")) return;
      // Submit retargeted to a closed-shadow host: inner form unscannable.
      // Wider net than click/Enter — submit only fires from a form.
      if (isClosedShadowHost(els[0], false) && closedEvidence(els[0])) {
        if (dialogBlock(e)) return;
        blockUnscannableClosedShadow(els[0], e);
      }
      return;
    }
    if (approvedSendForms.has(form)) return;
    if (dialogBlock(e)) return;

    const inputs: HTMLElement[] = [];
    if (typeof form.querySelectorAll === "function") {
      try {
        const found = deepAll(form, "input, textarea, [contenteditable], [role='textbox']");
        if (found && found.length > 0) {
          inputs.push(...(Array.from(found) as any));
        }
      } catch {
        // ignore
      }
    }
    if (inputs.length === 0 && (form as any).children) {
      const walk = (n: any) => {
        const t = (n.tagName || "").toUpperCase();
        if (t === "INPUT" || t === "TEXTAREA" || n.getAttribute?.("contenteditable") !== null && n.getAttribute?.("contenteditable") !== undefined || n.getAttribute?.("role") === "textbox") inputs.push(n);
        for (const ch of n.children || []) walk(ch);
      };
      walk(form);
    }

    const foundMatches: RawMatch[] = [];
    const disabledFound: RawMatch[] = [];
    const sensitiveFields: Array<{
      input: HTMLElement;
      value: string;
      matches: RawMatch[];
    }> = [];
    let culpritElement: HTMLElement | null = null;

    for (const input of inputs) {
      const type = ((input as HTMLInputElement).type || "").toLowerCase();
      if (["password", "hidden", "submit", "button", "checkbox", "radio", "file"].includes(type)) continue;
      if (!isEditableElement(input)) continue;
      const val = getElementText(input);
      if (!val || val.length < 3) continue;
      const [matches, disabledMatches] = findingsOf(val, input);
      if (matches.length > 0 || disabledMatches.length > 0) {
        // Item 3 + Item 7: allow lone login email (including autofilled) without blocking login submit.
        // Never when a turned-off-category value is present: it was not checked.
        if (loginAllowed(input, matches, disabledMatches.length, undefined, false)) continue;
        foundMatches.push(...matches);
        disabledFound.push(...disabledMatches);
        // field.matches is the merged list Sanitize redacts / Unchanged restores.
        sensitiveFields.push({ input, value: val, matches: [...matches, ...disabledMatches] });
        if (!culpritElement) culpritElement = input;
      }
    }

    // Quarantine + approved-resubmit helpers, shared by the category-off
    // disclosure and the main shield below.
    const quarantineSensitiveFields = (): void => {
      for (const field of sensitiveFields) {
        autofillTracker.markInspected(field.input, "");
        replaceElementText(field.input, "", { focus: false });
      }
    };
    const resubmitApproved = (): void => {
      // The user's explicit choice approves THIS resubmission; without the
      // bypass, requestSubmit() would re-enter onSubmit, re-detect the
      // restored raw value, and loop the dialog forever.
      approvedSendForms.add(form);
      try {
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        } else {
          form.submit();
        }
      } catch {
        // ignore
      } finally {
        queueMicrotask(() => approvedSendForms.delete(form));
      }
    };

    // A locked vault means Priority Items cannot be checked. Even when no
    // detector match is found, a form submission must not pass silently:
    // intercept and disclose, offering an explicit proceed-anyway or unlock.
    // Same for a typed value in a turned-off category — unchecked, and a GET
    // form would leak it into the URL, so disclosure fires before navigation.
    const priorityLocked = priorityUnchecked();
    if (foundMatches.length === 0 && disabledFound.length === 0 && !priorityLocked) {
      // Clean readable fields must not shadow a plausible closed
      // composer inside the same form: its text would submit unscanned.
      if (hasPlausibleClosedComposer(form)) blockUnscannableClosedShadow(form, e);
      return;
    }
    if (foundMatches.length === 0 && disabledFound.length > 0) {
      blockEvent(e);
      quarantineSensitiveFields();
      showCategoryOffDialog(
        culpritElement ?? form,
        disabledFound,
        () => {
          for (const field of sensitiveFields) {
            autofillTracker.markInspected(field.input, field.value);
            replaceElementText(field.input, field.value, { focus: false });
          }
          resubmitApproved();
        },
        { fieldsCleared: true }
      );
      return;
    }
    if (foundMatches.length === 0 && priorityLocked) {
      e.preventDefault();
      if (typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      } else {
        e.stopPropagation();
      }
      showLockedVaultDialog(culpritElement ?? form, () => {
        // Explicit proceed-anyway: release this ONE submission.
        // resubmitApproved clears the approval afterwards, so a later
        // submit is disclosed again instead of passing silently.
        resubmitApproved();
      });
      return;
    }

    if (foundMatches.length === 0) return;

    e.preventDefault();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    } else {
      e.stopPropagation();
    }

    const combinedFormText = inputs.map((i) => getElementText(i)).join("\n");
    const pc = policyCompliance(combinedFormText, foundMatches, "share");
    const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly, isWarnOnly } = pc;


    // Quarantine before any dialog, same as autofill: the raw values leave
    // the fields now (held only in this closure), so a programmatic
    // form.submit() or page read during the dialog cannot leak them. The
    // lone-login-email field is not in sensitiveFields and stays intact.
    quarantineSensitiveFields();
    const allFoundMatches = [...foundMatches, ...disabledFound];
    const mixedNote = categoryOffMixedNote(disabledFound);

    if (isPolicyBlocked || isComplianceBlocked) {
      blockedDialog(culpritElement ?? form, allFoundMatches, pc,
        `Policy "${policyEval.matchedPolicy?.name}" strictly prohibits form submission containing ${policyEval.matchedCategories.join(", ")} on this site. Sensitive fields were cleared.` + mixedNote,
        `Form submission blocked by policy "${policyEval.matchedPolicy?.name}".`);
      return;
    }


    if (policyEval.hasMatch && (isRedactOnly || isWarnOnly)) {
      auditOk(pc);
    }

    try {
      openDialog(culpritElement ?? form, allFoundMatches, {
        title: "GovernWorld Form Shield",
        subtitle:
          (isRedactOnly
            ? `Policy "${policyEval.matchedPolicy?.name}" enforces sanitization of ${policyEval.matchedCategories.join(", ")}.`
            : isWarnOnly
              ? `Policy notice: "${policyEval.matchedPolicy?.name}" flagged sensitive data in form.`
              : `${allFoundMatches.length} sensitive item${allFoundMatches.length === 1 ? "" : "s"} detected before form submission.`) +
          mixedNote +
          " Sensitive fields were cleared until you choose.",
        sanitizeLabel: "Sanitize & Submit",
        rawLabel: "Submit Unchanged",
        onSanitize: () => {
          // Only the quarantined sensitive fields are rewritten (native
          // setter via replaceElementText, so framework state syncs);
          // allowed fields such as a lone login email stay untouched.
          for (const field of sensitiveFields) {
            const sanitized = sanitizePastedText(
              field.value,
              field.matches,
              effectiveSettings.defaultStampText
            );
            autofillTracker.markInspected(field.input, sanitized);
            replaceElementText(field.input, sanitized, { focus: false });
          }
          toastIf("GovernWorld — Form Shield", "Form fields sanitized safely.", "success", 3500);
          resubmitApproved();
        },
        onRaw: (isRedactOnly || complianceEval.decision === "MASK") ? undefined : () => {
          // Explicit approval: restore the raw values and submit once.
          for (const field of sensitiveFields) {
            autofillTracker.markInspected(field.input, field.value);
            replaceElementText(field.input, field.value, { focus: false });
          }
          resubmitApproved();
        },
        onCancel: () => {
          // Fields stay cleared; nothing raw is restored or submitted.
        },
      });
    } catch {
      // fail closed
    }
  };


  const onFileInputChange = async (e: Event): Promise<void> => {
    if (approvedSyntheticEvents.has(e) || cachedMode === "off") return;
    const target = e.target as HTMLInputElement | null;
    if (!target || target.tagName !== "INPUT" || target.type !== "file" || !target.files || target.files.length === 0) {
      return;
    }
    const currentUrl = pageUrl();
    const { inspect, dest, matchingPolicies } = shouldInspectFileTransfer(currentUrl);
    if (!inspect) return;

    const files = Array.from(target.files);
    const hasInspectable = files.some((file) => isInspectableTextFile(file) || isBinaryDocumentFile(file));
    if (!hasInspectable) return;
    if (dialogBlock(e)) return;

    // Stop host page upload listeners synchronously BEFORE awaiting file.text(),
    // eliminating the race where frameworks read target.files in the same turn.
    stopEventPropagation(e);

    let intercepted = false;
    for (const file of files) {
      if (isInspectableTextFile(file)) {
        try {
          if (typeof file.text === "function") {
            const fileText = await file.text();
            if (fileText) {
              const matches = detectGuardFindings(fileText);
              if (matches.length > 0) {
                intercepted = true;
                const pc = policyCompliance(fileText, matches, "upload");
                const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly } = pc;

                if (isPolicyBlocked || isComplianceBlocked) {
                  e.preventDefault();
                  target.value = "";
                  blockedDialog(target, matches, pc,
                    isPolicyBlocked
                      ? `Policy "${policyEval.matchedPolicy?.name}" blocks uploading ${policyEval.matchedCategories.join(", ")} on this site.`
                      : complianceEval.reason,
                    isPolicyBlocked ? `Upload blocked by policy "${policyEval.matchedPolicy?.name}".` : complianceEval.reason,
                    "GovernWorld — Upload Blocked");
                  return;
                }

                try {
                  openDialog(target, matches, {
                    title: "GovernWorld — Sensitive File Upload",
                    subtitle: isRedactOnly
                      ? `Policy "${policyEval.matchedPolicy?.name}" restricts uploading unredacted ${policyEval.matchedCategories.join(", ")}.`
                      : `${matches.length} sensitive item${matches.length === 1 ? "" : "s"} found in "${file.name}".`,
                    complianceScore: complianceEval.riskScore,
                    complianceBand: complianceEval.riskBand,
                    complianceReason: complianceEval.reason,
                    sanitizeLabel: "Cancel & Keep Local",
                    rawLabel: isRedactOnly || complianceEval.decision === "MASK" ? undefined : "Upload Unchanged",
                    onSanitize: () => {
                      target.value = "";
                    },
                    onRaw:
                      isRedactOnly || complianceEval.decision === "MASK"
                        ? undefined
                        : () => {
                            replayApprovedChange(target);
                          },
                    onCancel: () => {
                      target.value = "";
                    },
                  });
                } catch {
                  target.value = "";
                }
                return;
              }
            }
          }
        } catch {
          // File read error
        }
      } else if (isBinaryDocumentFile(file)) {
        intercepted = true;
        inspectBinaryAttachment(
          file,
          target,
          matchingPolicies,
          dest.category,
          () => replayApprovedChange(target),
          () => {
            target.value = "";
          }
        );
        return;
      }
    }

    if (!intercepted) {
      // Locked vault: Priority Items were not checked in this file, so the
      // upload must not proceed silently. Clear the input (a file input
      // cannot be restored programmatically) and disclose; the user
      // unlocks and re-selects, or re-selects to proceed knowingly.
      if (priorityUnchecked()) {
        target.value = "";
        showLockedVaultDialog(target, () => {});
        return;
      }
      replayApprovedChange(target);
    }
  };

  const allowedLoginFields = new Map<HTMLFormElement, Set<HTMLInputElement>>();
  let lastNotifiedLoginBadge = false;

  const trackAllowedLoginField = (form: HTMLFormElement, field: HTMLInputElement): void => {
    let set = allowedLoginFields.get(form);
    if (!set) {
      set = new Set();
      allowedLoginFields.set(form, set);
    }
    set.add(field);
  };

  const recheckAllowedLoginForms = (): void => {
    for (const [form, fields] of [...allowedLoginFields.entries()]) {
      if (!form.isConnected || !classifyLoginForm(form, doc).isLogin) {
        allowedLoginFields.delete(form);
        removeLoginModeIndicator(doc);
        notifyLoginModeBadge(false);
        for (const field of fields) {
          autofillTracker.clearInspection(field);
          if (form.isConnected && field.isConnected && (field.value || "").trim().length >= 3) {
            inspectPotentialAutofill(field, "change");
          }
        }
      }
    }
  };

  const notifyLoginModeBadge = (active: boolean): void => {
    if (active === lastNotifiedLoginBadge) return;
    lastNotifiedLoginBadge = active;
    try {
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        void chrome.runtime.sendMessage({
          type: "CONTENT_LOGIN_MODE_STATE",
          requestId: `lm_${Date.now().toString(36)}`,
          active,
        }).catch(() => undefined);
      }
    } catch {
      // Best-effort badge sync
    }
  };

  /**
   * Autofill enforcement, identical in outcome to paste: a sensitive fill
   * is QUARANTINED — removed from the field immediately, held only in this
   * closure — and comes back only as the sanitized value or through the
   * explicit "Keep Unchanged" choice. It is never left raw in the field
   * behind a warning dialog (page script could read it, form.submit()
   * could send it, and the user would see it on screen).
   *
   * `held` carries a value quarantined earlier while another dialog was
   * open (see pendingAutofillQueue); `cancelValue` is what the field held
   * just before this dialog opened, restored on cancel for queued entries.
   */
  const inspectPotentialAutofill = (
    target: HTMLElement,
    trigger: "animationstart" | "input" | "change" | "focus" | "blur",
    held?: { value: string; cancelValue: string },
    baseline?: string
  ): void => {
    if (cachedMode === "off") return;
    // If a dialog host was removed by the page, its close callback never
    // ran; drain the queue now so queued choices are not stranded.
    if (!held && pendingAutofillQueue.length > 0 && !isDialogActive()) {
      drainPendingAutofill();
    }
    if (!isEditableElement(target)) return;
    const type = ((target as HTMLInputElement).type || "").toLowerCase();
    // Never inspect or clear password fields (prevents breaking password-manager autofill).
    if (["password", "hidden", "submit", "button", "checkbox", "radio", "file"].includes(type)) return;

    const val = held ? held.value : getElementText(target);
    if (val.length < 3) return;
    if (!held && !autofillTracker.hasChangedSinceInspection(target, val)) return;

    // Quarantine keeps pre-existing text: only the intercepted value
    // leaves the field. `baseline` is what the field held before this
    // fill (for focus, the whole pre-existing value — focusing a
    // pre-filled field discloses without destroying its value).
    const quarantineValue =
      held?.cancelValue ?? baseline ?? prefixBaseline(autofillTracker.peekValues(target), val);
    const keptInPlace = quarantineValue === val;
    const quarantine = (): void => {
      autofillTracker.markInspected(target, quarantineValue);
      if (getElementText(target) !== quarantineValue) {
        replaceElementText(target, quarantineValue, { focus: false });
      }
    };
    const restore = (value: string, focus = false): void => {
      autofillTracker.markInspected(target, value);
      if (getElementText(target) !== value) {
        approvedInsertTargets.add(target);
        try {
          replaceElementText(target, value, { focus });
        } finally {
          approvedInsertTargets.delete(target);
        }
      }
    };

    const matches = detectGuardFindings(val, target);
    if (matches.length === 0) {
      // Locked vault: Priority Items could not be checked, so even a fill
      // with no detector match must not pass silently. Quarantine the
      // intercepted value (pre-existing text stays) and disclose; the
      // value returns only on the explicit proceed-anyway choice. On
      // focus the pre-existing value is disclosed in place, not cleared.
      if (priorityUnchecked()) {
        quarantine();
        if (!held && isDialogActive()) {
          pendingAutofillQueue.push({ target, trigger, value: val, baseline: quarantineValue });
          return;
        }
        showLockedVaultDialog(
          target,
          () => restore(val),
          {
            // Cancel leaves the field at the quarantine value (for
            // focus, the untouched pre-existing text). Marking it
            // inspected stops a focus/blur dialog loop; submit/send
            // still disclose again before anything leaves.
            onCancel: () => autofillTracker.markInspected(target, quarantineValue),
            existingTextKept: keptInPlace,
          }
        );
        return;
      }
      // A queued value that no longer matches (settings changed) goes back.
      restore(val);
      return;
    }

    // Item 3 + Item 7: allow lone email autofill on login-classified forms (warn-only indicator).
    if (loginAllowed(target, matches, 0)) { restore(val); return; }

    // Non-login form (or non-email sensitive PII): treat autofill
    // identically to a paste. Quarantine FIRST: the intercepted raw
    // value leaves the field now (native-setter write + input/change,
    // so framework state syncs), before any dialog — but pre-existing
    // text beyond the intercepted value is kept, never cleared. On
    // focus the whole value is pre-existing, so it is disclosed in
    // place instead of being destroyed by merely focusing the field.
    quarantine();

    if (!held && isDialogActive()) {
      // Another dialog is pending: keep the value quarantined and queue
      // this choice for when that dialog closes. Never leave it raw and
      // never silently drop the decision.
      pendingAutofillQueue.push({ target, trigger, value: val, baseline: quarantineValue });
      return;
    }

    const cancelValue = quarantineValue;
    const pc = policyCompliance(val, matches, "paste");
    const { policyEval, complianceEval, isPolicyBlocked, isComplianceBlocked, isRedactOnly } = pc;
    const strings = proceedStrings(cachedSettings.language);
    const keptSubtitle = (keptInPlace ? strings.autofillExistingKept : strings.autofillNewValueRemoved)
      .replace("{count}", String(matches.length))
      .replace("{trigger}", trigger);

    if (isPolicyBlocked || isComplianceBlocked) {
      // Already quarantined above; dismissing restores only what the field
      // held before this fill (the baseline, kept throughout).
      try {
        openDialog(target, matches, {
          title: isPolicyBlocked ? "GovernWorld — Autofill Blocked" : "GovernWorld — Compliance Blocked",
          subtitle: isPolicyBlocked
            ? `Policy "${policyEval.matchedPolicy?.name}" blocked autofilled ${policyEval.matchedCategories.join(", ")} (${trigger}). ${keptSubtitle}`
            : complianceEval.reason,
          complianceScore: complianceEval.riskScore,
          complianceBand: complianceEval.riskBand,
          complianceReason: `${complianceEval.reason} ${keptSubtitle}`,
          policyBlocked: true,
          onSanitize: () => {},
          onCancel: () => restore(cancelValue),
        });
      } catch {
        // fail closed: field stays at the quarantine value
      }
      return;
    }

    try {
      openDialog(target, matches, {
        title: "GovernWorld — Autofill Shield",
        subtitle:
          quarantineValue.length > 0 || keptInPlace
            ? keptSubtitle
            : `${matches.length} sensitive item${matches.length === 1 ? "" : "s"} detected in autofilled field (${trigger}). The field was cleared until you choose.`,
        sanitizeLabel: "Sanitize Field",
        rawLabel: isRedactOnly || complianceEval.decision === "MASK" ? undefined : "Keep Unchanged",
        complianceScore: complianceEval.riskScore,
        complianceBand: complianceEval.riskBand,
        complianceReason:
          quarantineValue.length > 0 || keptInPlace
            ? `${complianceEval.reason} ${keptSubtitle}`
            : complianceEval.reason,
        onSanitize: () => {
          const sanitized = sanitizePastedText(val, matches, effectiveSettings.defaultStampText);
          restore(sanitized, true);
        },
        onRaw: isRedactOnly || complianceEval.decision === "MASK"
          ? undefined
          : () => {
              // The ONLY path that puts the raw value back: explicit choice.
              restore(val, true);
            },
        onCancel: () => restore(cancelValue),
      });
    } catch {
      // fail closed: field stays at the quarantine value
      autofillTracker.markInspected(target, quarantineValue);
    }
  };

  drainPendingAutofill = (): void => {
    if (isDialogActive() || cachedMode === "off") return;
    const next = pendingAutofillQueue.shift();
    if (!next) return;
    if (!next.target.isConnected) {
      drainPendingAutofill();
      return;
    }
    inspectPotentialAutofill(next.target, next.trigger, {
      value: next.value,
      // The baseline kept in the field while held — not whatever the
      // page may have written into the field in the meantime.
      cancelValue: next.baseline,
    });
  };

  const onAnimationStart = (e: Event): void => {
    const animEvent = e as AnimationEvent;
    if (animEvent.animationName !== AUTOFILL_ANIMATION_NAME) return;
    if (!isHtmlElement(e.target)) return;
    inspectPotentialAutofill(e.target, "animationstart");
  };

  /** Resolve an event target to the editable it belongs to (input,
   * textarea, or the contenteditable ancestor of a child node). */
  const resolveEditableTarget = (node: EventTarget | null): HTMLElement | null => {
    if (!isHtmlElement(node)) return null;
    if (isInputElement(node) || isTextAreaElement(node)) return node;
    // Attribute selector alongside the property: some DOM implementations
    // (and plaintext-only in older engines) lack isContentEditable.
    return (node.closest?.(CE_SELECTOR) as HTMLElement | null) ??
      (node.closest?.("[role='textbox']") as HTMLElement | null) ??
      (node.isContentEditable ? node : null);
  };

  const onTrackKeystroke = (e: Event): void => {
    // Typing into a closed root retargets to the host: editor evidence
    // for the Send Gate (Enter/Space activation alone is not evidence).
    if (e.type === "beforeinput") markEditor(e);
    else {
      const key = (e as KeyboardEvent).key;
      if ((key && key.length === 1 && key !== " ") || key === "Backspace" || key === "Delete") markEditor(e);
    }
    const target = resolveEditableTarget(e.target);
    if (!target) return;
    autofillTracker.recordKeystroke(target, Date.now(), getElementText(target));
  };

  const onAutofillInputOrChange = (e: Event): void => {
    markEditor(e);
    // No dialog-active early return: a fill landing while a dialog is open
    // is quarantined and queued by inspectPotentialAutofill, never ignored.
    if (cachedMode === "off") return;
    const target = resolveEditableTarget(e.target);
    if (!target) return;
    if (((target as HTMLInputElement).type || "").toLowerCase() === "file") return;
    // Our own approved insert, or an editor paste whose diff disclosure
    // is already scheduled: neither is a fresh non-user fill.
    if (approvedInsertTargets.has(target) || pendingEditorPastes.has(target)) return;
    const val = getElementText(target);
    // Capture pre-existing text BEFORE detection absorbs the new value,
    // so quarantine keeps it instead of clearing the whole field.
    const baseline = prefixBaseline(autofillTracker.peekValues(target), val);
    if (autofillTracker.detectNonUserFill(target, val)) {
      inspectPotentialAutofill(target, e.type === "change" ? "change" : "input", undefined, baseline);
    }
  };

  const onFocusOrBlurCheck = (e: Event): void => {
    if (cachedMode === "off") return;
    if (!isHtmlElement(e.target)) return;
    const form = e.target.closest?.("form") as HTMLFormElement | null;
    if (e.type === "focus" && form && !isDialogActive()) {
      const cls = classifyLoginForm(form, doc);
      if (cls.isLogin) {
        showLoginModeIndicator(doc);
        notifyLoginModeBadge(true);
      } else {
        removeLoginModeIndicator(doc);
        notifyLoginModeBadge(false);
      }
    }
    const editable = resolveEditableTarget(e.target);
    if (editable && !approvedInsertTargets.has(editable)) {
      const val = getElementText(editable);
      if (val.length >= 3 && autofillTracker.hasChangedSinceInspection(editable, val)) {
        if (e.type === "focus") {
          // Focusing is not a fill: a pre-filled value is disclosed in
          // place (baseline = the whole value), never cleared for
          // merely receiving focus. While a dialog is open, leave the
          // field untouched; submit/send still gate the value. A value
          // the tracker has already seen arrive (typing, our own
          // sanitize/restore write) is not re-disclosed on refocus.
          const seen = autofillTracker.peekValues(editable);
          const alreadySeen =
            seen !== undefined && (seen.lastValue === val || seen.lastInspectedValue === val);
          if (!isDialogActive() && !alreadySeen) {
            inspectPotentialAutofill(editable, "focus", undefined, val);
          }
        } else {
          // Blur backstop: catches a silent fill that fired no input
          // event. Quarantine keeps any known pre-existing prefix.
          const baseline = prefixBaseline(autofillTracker.peekValues(editable), val);
          if (autofillTracker.detectNonUserFill(editable, val)) {
            inspectPotentialAutofill(editable, "blur", undefined, baseline);
          }
        }
      }
    }
  };

  const handleFileInputEvent = (e: Event): void => {
    void onFileInputChange(e);
  };

  const ROOT_LISTENERS: Array<[string, EventListener, boolean | AddEventListenerOptions]> = [
    ["paste", onPaste as EventListener, true],
    ["beforeinput", onBeforeInput as EventListener, true],
    ["beforeinput", onTrackKeystroke, true],
    ["drop", handleDropEvent, true],
    ["keydown", onTrackKeystroke, true],
    ["keydown", onKeyDown as EventListener, true],
    ["keyup", onKeyDown as EventListener, true],
    ["keypress", onKeyDown as EventListener, true],
    ["click", onSendButtonClick, true],
    ["dblclick", onSendButtonClick, true],
    ["beforeinput", onBeforeInputSend as EventListener, true],
    ["pointerdown", onSendButtonClick, true],
    ["mousedown", onSendButtonClick, true],
    ["touchstart", onSendButtonClick, { capture: true, passive: false }],
    ["pointerup", onSendButtonClick, true],
    ["mouseup", onSendButtonClick, true],
    ["touchend", onSendButtonClick, { capture: true, passive: false }],
    ["submit", onSubmit as EventListener, true],
    ["change", handleFileInputEvent, true],
    ["animationstart", onAnimationStart, true],
    ["input", onAutofillInputOrChange, true],
    ["change", onAutofillInputOrChange, true],
    ["focus", onFocusOrBlurCheck, true],
    ["blur", onFocusOrBlurCheck, true],
  ];
  const attachToRoot = (root: Document | ShadowRoot): void => {
    if (attachedRoots.has(root)) return;
    attachedRoots.add(root);
    attachedList.push(root);
    for (const [type, fn, opts] of ROOT_LISTENERS) root.addEventListener(type, fn, opts);
  };
  const detachFromRoot = (root: Document | ShadowRoot): void => {
    for (const [type, fn, opts] of ROOT_LISTENERS) root.removeEventListener(type, fn, opts as EventListenerOptions);
  };

  /** Attach to every reachable same-document surface under a scope. */
  const scanScope = (scope: Document | Element | ShadowRoot): void => {
    const elements: ArrayLike<Element> =
      scope instanceof Document || scope instanceof ShadowRoot
        ? scope.querySelectorAll("*")
        : scope.querySelectorAll("*");
    const visit = (el: Element): void => {
      const shadow = (el as unknown as { shadowRoot?: unknown }).shadowRoot;
      if (shadow && typeof (shadow as ShadowRoot).addEventListener === "function") {
        const root = shadow as ShadowRoot;
        attachToRoot(root);
        scanScope(root);
      }
      if (el.tagName === "IFRAME") {
        try {
          const frameDoc = (el as unknown as { contentDocument?: unknown }).contentDocument;
          if (frameDoc && typeof (frameDoc as Document).addEventListener === "function") {
            attachToRoot(frameDoc as Document);
          }
        } catch {
          // Cross-origin iframe: unreachable by platform design. The top-level
          // document guard still stands; the limitation is documented.
        }
      }
    };
    if (scope instanceof Element) visit(scope);
    for (const el of Array.from(elements)) visit(el);
  };

  checkFullSiteBlock();
  ensureAutofillDetectionStyle(doc);
  attachToRoot(doc);
  // Best-effort: minimal DOM shims in tests may not implement traversal.
  try {
    scanScope(doc);
  } catch {
    // Host-document listeners above are the enforcement floor.
  }

  // Keep covering editors created after init (rich-text editors, SPA views,
  // dynamically injected inputs) without polling.
  try {
    if (typeof MutationObserver !== "undefined" && doc.documentElement) {
      observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of Array.from(mutation.addedNodes)) {
            if (node && (node as Node).nodeType === 1) {
              try {
                scanScope(node as unknown as Element);
                // Re-evaluate login mode if a SPA dynamically mutates a form into signup (e.g. adds new-password)
                recheckAllowedLoginForms();
                const activeEl = doc.activeElement as HTMLElement | null;
                const activeForm = activeEl?.closest?.("form") as HTMLFormElement | null;
                if (activeForm && !classifyLoginForm(activeForm, doc).isLogin) {
                  removeLoginModeIndicator(doc);
                  notifyLoginModeBadge(false);
                }
              } catch {
                // A single unscannable subtree must not break the observer.
              }
            }
          }
        }
      });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
  } catch {
    observer = null;
  }

  return () => {
    activeDialog?.close();
    activeDialog = null;
    allowedLoginFields.clear();
    // Queued quarantined values are dropped, never restored into the page.
    pendingAutofillQueue.length = 0;
    removeFullSiteBlockShield(doc);
    removeAutofillDetectionStyle(doc);
    removeLoginModeIndicator(doc);
    notifyLoginModeBadge(false);
    try {
      observer?.disconnect();
    } catch {
      // ignore
    }
    observer = null;
    for (const root of attachedList) {
      try {
        detachFromRoot(root);
      } catch {
        // ignore
      }
    }
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged?.removeListener) {
      chrome.storage.onChanged.removeListener(storageListener);
    }
    if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.removeListener) {
      chrome.runtime.onMessage.removeListener(prioritySessionListener);
    }
    try {
      doc.defaultView?.removeEventListener?.("focus", priorityFocusListener);
      doc.removeEventListener?.("visibilitychange", priorityVisibilityListener);
    } catch {
      // ignore
    }
    cachedPriorityItems = [];
    const host = doc.getElementById("__governworld-paste-guard-host");
    if (host) host.remove();
  };
}
