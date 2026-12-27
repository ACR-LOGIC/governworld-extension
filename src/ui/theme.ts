// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
//
// Light / dark / system theme for the extension's own surfaces (popup,
// sidepanel, document review, legal/privacy/redact static pages). Popup-side only: nothing here is imported by
// the content script, so theming costs the content bundle nothing beyond
// the persisted `theme` setting itself.
//
// The preference ("system" | "light" | "dark") is stored in Settings; the
// resolved scheme ("light" | "dark") is what CSS keys off, via
// html[data-theme-resolved]. "system" resolves through
// prefers-color-scheme and keeps following it live while the surface is
// open. High contrast is a separate, stronger override and wins over both
// schemes in CSS (its rules come later / are more specific).

import type { ThemePreference } from "../shared/settings.js";

export type { ThemePreference };
export type ResolvedTheme = "light" | "dark";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

/** Pure resolution: explicit preference wins; "system" follows the OS. */
export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "light" || preference === "dark") return preference;
  return systemPrefersDark ? "dark" : "light";
}

let mediaQuery: MediaQueryList | null = null;
let currentPreference: ThemePreference = "system";
let listening = false;

function paint(): void {
  const resolved = resolveTheme(currentPreference, mediaQuery?.matches ?? true);
  const root = document.documentElement;
  root.setAttribute("data-theme", currentPreference);
  root.setAttribute("data-theme-resolved", resolved);
  document.body?.setAttribute("data-theme", currentPreference);
  document.body?.setAttribute("data-theme-resolved", resolved);
}

/**
 * Apply a theme preference to this surface and keep "system" live: if the
 * OS scheme flips while the popup/review is open, the surface follows.
 * Safe to call repeatedly (settings change, reset, re-init).
 */
export function applyTheme(preference: ThemePreference): ResolvedTheme {
  currentPreference = isThemePreference(preference) ? preference : "system";
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    if (!listening && typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", () => {
        if (currentPreference === "system") paint();
      });
      listening = true;
    }
  }
  paint();
  return resolveTheme(currentPreference, mediaQuery?.matches ?? true);
}

/**
 * Static pages (legal, privacy, redact) have no settings controller, so
 * they read just the theme + high-contrast fields from stored settings.
 * Deliberately not loadSettings(): that path verifies managed policy and
 * can fail closed on categories, which is irrelevant to painting a page
 * and must never block it. Invalid/missing values fall back to
 * system / no high contrast, matching normalizeSettings. Failures leave
 * the page on its default (dark CSS + system resolution below).
 */
export async function applyThemeFromStorage(): Promise<ResolvedTheme> {
  let preference: ThemePreference = "system";
  let highContrast = false;
  try {
    const raw = await chrome.storage.local.get("settings");
    const stored = raw?.settings as { theme?: unknown; highContrast?: unknown } | undefined;
    if (isThemePreference(stored?.theme)) preference = stored.theme;
    highContrast = stored?.highContrast === true;
  } catch {
    // No storage access (plain-file preview): system default still applies.
  }
  if (highContrast) {
    document.documentElement.setAttribute("data-high-contrast", "true");
    document.body?.setAttribute("data-high-contrast", "true");
  }
  return applyTheme(preference);
}
