// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";
import { applyTheme, isThemePreference, resolveTheme } from "../src/ui/theme.js";
import { t, SUPPORTED_LANGUAGES } from "../src/shared/i18n.js";
import { renderPopupHtml, renderSidepanelHtml } from "./helpers/shell-html.js";

const sharedCss = readFileSync("src/ui/shared.css", "utf8");
const reviewCss = readFileSync("src/popup/review.css", "utf8");
const popupHtml = renderPopupHtml();
const sidepanelHtml = renderSidepanelHtml();

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function lightVar(css: string, name: string): string {
  const block = css.match(/html\[data-theme-resolved="light"\] \{([^}]*)\}/)?.[1] ?? "";
  return block.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? "";
}

describe("theme preference", () => {
  it("defaults to system and survives normalize round-trip", () => {
    expect(DEFAULT_SETTINGS.theme).toBe("system");
    expect(normalizeSettings({}).theme).toBe("system");
    for (const theme of ["system", "light", "dark"] as const) {
      expect(normalizeSettings({ ...DEFAULT_SETTINGS, theme }).theme).toBe(theme);
    }
  });
  it("invalid stored values fall back to system, never garbage", () => {
    for (const bad of ["auto", "", 1, null, true, {}]) {
      expect(normalizeSettings({ theme: bad }).theme).toBe("system");
    }
    expect(isThemePreference("light")).toBe(true);
    expect(isThemePreference("auto")).toBe(false);
  });
  it("resolves explicit preference over OS, system follows OS", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
  it("applyTheme stamps preference + resolved scheme and follows OS flips in system mode", () => {
    const listenerRef: { fn: (() => void) | null } = { fn: null };
    const mq = {
      matches: false,
      addEventListener: vi.fn((_e: string, fn: () => void) => { listenerRef.fn = fn; }),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => mq));
    expect(applyTheme("system")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("system");
    expect(document.documentElement.getAttribute("data-theme-resolved")).toBe("light");
    mq.matches = true;
    listenerRef.fn?.();
    expect(document.documentElement.getAttribute("data-theme-resolved")).toBe("dark");
    // Explicit choice is not overridden by OS flips.
    expect(applyTheme("light")).toBe("light");
    listenerRef.fn?.();
    expect(document.documentElement.getAttribute("data-theme-resolved")).toBe("light");
    vi.unstubAllGlobals();
  });
});

describe("theme surfaces", () => {
  it("popup and sidepanel both offer system/light/dark in Appearance", () => {
    for (const html of [popupHtml, sidepanelHtml]) {
      expect(html).toContain('id="theme-select"');
      for (const v of ["system", "light", "dark"]) {
        expect(html).toContain(`<option value="${v}" data-i18n="theme_${v}">`);
      }
    }
  });
  it("theme strings exist in every supported language", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const key of ["theme_label", "theme_system", "theme_light", "theme_dark"]) {
        expect(t(code, key), `${code}:${key}`).not.toBe(key);
        expect(t(code, key).length).toBeGreaterThan(0);
      }
    }
  });
  it("light palette is contrast-safe for text, muted, accent, status", () => {
    const bg = lightVar(sharedCss, "--bg");
    expect(bg).toBe("#f4f6fb");
    for (const name of ["--text", "--text-muted", "--accent", "--ok", "--warning", "--danger"]) {
      expect(contrast(lightVar(sharedCss, name), bg), name).toBeGreaterThanOrEqual(4.5);
      expect(contrast(lightVar(sharedCss, name), "#ffffff"), `${name} on white`).toBeGreaterThanOrEqual(4.5);
    }
    // Mismatch note/badge amber on pale-yellow row.
    expect(contrast("#854d0e", "#fef9c3")).toBeGreaterThanOrEqual(4.5);
    expect(sharedCss).toContain('html[data-theme-resolved="light"]:not([data-high-contrast="true"]) .finding--mismatch');
    expect(sharedCss).toContain("background: #fef9c3");
    // D1: light tab strip is not the hard-coded dark bar; inactive muted and
    // active blue labels pass 4.5:1 on their light backgrounds.
    expect(sharedCss).toContain('html[data-theme-resolved="light"]:not([data-high-contrast="true"]) .tab-nav');
    expect(contrast(lightVar(sharedCss, "--text-muted"), "#e8edf5")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#1d4ed8", "#dbeafe")).toBeGreaterThanOrEqual(4.5);
  });
  it("review surface has light parity and high-contrast override", () => {
    expect(lightVar(reviewCss, "--bg")).toBe("#f4f6fb");
    expect(reviewCss).toContain(".finding--mismatch");
    expect(reviewCss).toContain("background: #fef9c3");
    expect(reviewCss).toContain('html[data-high-contrast="true"]');
    // Dark mismatch yellow is untouched in both sheets.
    expect(sharedCss).toContain("background: rgba(250, 204, 21, 0.08)");
    expect(reviewCss).toContain("rgba(250,204,21,.08)");
  });
});

describe("static pages theme (legal/privacy/redact)", () => {
  const legalHtml = readFileSync("src/popup/legal.html", "utf8");
  const privacyHtml = readFileSync("src/popup/privacy.html", "utf8");
  const redactHtml = readFileSync("src/popup/redact.html", "utf8");
  const redactTs = readFileSync("src/popup/redact.ts", "utf8");

  it("legal and privacy load the theme bootstrap and carry light + HC palettes", () => {
    for (const html of [legalHtml, privacyHtml]) {
      expect(html).toContain('<script src="static-theme.js"></script>');
      expect(lightVar(html, "--bg")).toBe("#f4f6fb");
      expect(html).toContain('html[data-high-contrast="true"]');
      // No hardcoded dark callout rgba left outside variable definitions.
      const body = html.slice(html.indexOf("* { box-sizing"));
      expect(body).not.toMatch(/rgba\((34|52|248|251)[, ]/);
      for (const name of ["--text", "--text-muted", "--accent", "--ok", "--warning", "--danger"]) {
        expect(contrast(lightVar(html, name), "#f4f6fb"), name).toBeGreaterThanOrEqual(4.5);
        expect(contrast(lightVar(html, name), "#ffffff"), `${name} on white`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("redact applies stored theme to screen chrome, print stays white", () => {
    expect(redactTs).toContain("applyThemeFromStorage()");
    expect(redactHtml).toContain("@media print");
    expect(redactHtml).toContain("background: #fff");
  });

  it("applyThemeFromStorage honors stored preference + high contrast, garbage falls back", async () => {
    const { applyThemeFromStorage } = await import("../src/ui/theme.js");
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn() })));
    vi.stubGlobal("chrome", {
      storage: { local: { get: vi.fn(async () => ({ settings: { theme: "light", highContrast: true } })) } },
    });
    expect(await applyThemeFromStorage()).toBe("light");
    expect(document.documentElement.getAttribute("data-theme-resolved")).toBe("light");
    expect(document.documentElement.getAttribute("data-high-contrast")).toBe("true");
    vi.stubGlobal("chrome", {
      storage: { local: { get: vi.fn(async () => ({ settings: { theme: "auto" } })) } },
    });
    document.documentElement.removeAttribute("data-high-contrast");
    expect(await applyThemeFromStorage()).toBe("dark"); // system + OS dark
    expect(document.documentElement.getAttribute("data-high-contrast")).toBeNull();
    vi.unstubAllGlobals();
  });
});
