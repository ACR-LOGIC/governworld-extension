// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
//
// Shared findings-list building blocks for every surface that lists
// findings: popup, side panel (same popup entry), document studio, and
// full-screen review. One implementation so badge, circled-i, eyeball
// reveal, ordering, and button affordance cannot drift between surfaces.
// No colors/theme here: styling stays in shared.css / review.css.

import type { Finding } from "../shared/types.js";
import { t, type LanguageCode } from "../shared/i18n.js";

export type MismatchInfo = NonNullable<Finding["mismatch"]>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Button affordance structure (no color/theme): a real <button type=button>,
 * explicitly marked as an action so it never reads as a status dot, with an
 * accessible name. Callers keep their existing visual classes.
 */
export function markActionButton(btn: HTMLButtonElement, ariaLabel: string): HTMLButtonElement {
  btn.type = "button";
  btn.dataset.affordance = "button";
  btn.setAttribute("aria-label", ariaLabel);
  return btn;
}

/** Mismatches lead the list, stable within each group. */
export function sortMismatchesFirst<T extends object & { mismatch?: unknown }>(findings: readonly T[]): T[] {
  return [...findings.filter((f) => f.mismatch), ...findings.filter((f) => !f.mismatch)];
}

export function mismatchBadgeText(declaredLabel: string, detectedLabel?: string | null, lang: LanguageCode = "en"): string {
  return detectedLabel
    ? t(lang, "mismatch_badge_detected", { declared: declaredLabel, detected: detectedLabel })
    : t(lang, "mismatch_badge", { declared: declaredLabel });
}

export function createMismatchBadge(declaredLabel: string, detectedLabel?: string | null, lang: LanguageCode = "en"): HTMLSpanElement {
  return el("span", "finding__badge-mismatch", mismatchBadgeText(declaredLabel, detectedLabel, lang));
}

export function mismatchNoteText(declaredLabel: string, detectedLabel?: string | null, lang: LanguageCode = "en"): string {
  const fit = detectedLabel ? t(lang, "mismatch_fit_detected", { detected: detectedLabel }) : t(lang, "mismatch_fit_none");
  return t(lang, "mismatch_note", { declared: declaredLabel, fit });
}

/** Circled-i with hover/focus/click explanation. Note is a sibling, never stored raw value. */
export function createMismatchInfo(declaredLabel: string, detectedLabel?: string | null, lang: LanguageCode = "en"): HTMLElement {
  const text = mismatchNoteText(declaredLabel, detectedLabel, lang);
  const wrap = el("span", "finding__info-wrap");
  const btn = markActionButton(el("button", "finding__info", "i"), `${t(lang, "mismatch_why")} ${text}`);
  btn.title = text;
  btn.setAttribute("aria-expanded", "false");
  const note = el("span", "finding__mismatch-note", text);
  note.hidden = true;
  const show = (): void => { note.hidden = false; btn.setAttribute("aria-expanded", "true"); };
  const hideNote = (): void => { note.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  btn.addEventListener("mouseenter", show);
  btn.addEventListener("mouseleave", hideNote);
  btn.addEventListener("focus", show);
  btn.addEventListener("blur", hideNote);
  btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (note.hidden) show(); else hideNote();
  });
  wrap.append(btn, note);
  return wrap;
}

/**
 * Press-and-hold eyeball reveal. Raw value fetched transiently only while
 * held, shown in place of masked preview, cleared on release/leave/cancel/
 * blur/keyup. One reveal at a time across all surfaces using this module.
 * Unresolvable span fails closed (preview stays masked); release before the
 * fetch resolves discards the value.
 */
let activeRevealHide: (() => void) | null = null;

export function createRevealButton(
  preview: HTMLElement,
  masked: string,
  fetchValue: () => Promise<string | null>
): HTMLButtonElement {
  const btn = markActionButton(el("button", "finding__reveal", "👁"), "Press and hold to reveal value");
  btn.title = "Press and hold to reveal";
  let held = false;
  const hide = (): void => {
    held = false; preview.textContent = masked;
    if (activeRevealHide === hide) activeRevealHide = null;
  };
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (activeRevealHide && activeRevealHide !== hide) activeRevealHide();
    activeRevealHide = hide;
    held = true;
    void (async () => {
      try {
        const value = await fetchValue();
        if (held && value) preview.textContent = value;
      } catch { /* fail closed: stays masked */ }
    })();
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel", "blur"]) {
    btn.addEventListener(ev, hide);
  }
  btn.addEventListener("click", (e) => e.stopPropagation());
  btn.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) btn.dispatchEvent(new PointerEvent("pointerdown"));
    }
  });
  btn.addEventListener("keyup", hide);
  return btn;
}
