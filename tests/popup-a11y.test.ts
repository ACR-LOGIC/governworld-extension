// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyI18nToDom, t } from "../src/shared/i18n.js";

const rootDir = resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(rootDir, relPath), "utf8");
}

describe("popup & sidepanel accessibility and metadata", () => {
  it("includes a non-empty meta description in both popup and sidepanel HTML", () => {
    for (const file of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readRepoFile(file);
      const doc = new DOMParser().parseFromString(html, "text/html");
      const meta = doc.querySelector('meta[name="description"]');
      expect(meta, file).not.toBeNull();
      expect((meta?.getAttribute("content") ?? "").trim().length, file).toBeGreaterThan(20);
    }
  });

  it("raises faint label and warning text contrast and enforces 24px help-link targets in CSS", () => {
    for (const file of ["src/popup/popup.css", "src/sidepanel/sidepanel.css"]) {
      const css = readRepoFile(file);

      expect(css, file).toContain("--text-faint: #94a3b8;");
      expect(css, file).not.toMatch(
        /\.pinned-target-warning__text\s*\{[^}]*color:\s*#b45309/i
      );
      expect(css, file).not.toMatch(
        /\.coverage-warning-banner__title\s*\{[^}]*color:\s*#b45309/i
      );

      expect(css, file).toMatch(
        /\.pinned-target-warning__text\s*\{[^}]*color:\s*var\(--warning\)/
      );
      expect(css, file).toMatch(
        /\.coverage-warning-banner__title\s*\{[^}]*color:\s*var\(--warning\)/
      );

      expect(css, file).toMatch(/\.help-link\s*\{[^}]*min-height:\s*24px/);
      expect(css, file).toMatch(/\.help-link--sm\s*\{[^}]*min-height:\s*24px/);
    }
  });

  it("ensures every help-link button with data-i18n-aria-label has matching static fallback aria-label", () => {
    for (const file of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readRepoFile(file);
      const doc = new DOMParser().parseFromString(html, "text/html");
      const buttons = doc.querySelectorAll<HTMLButtonElement>(
        "button.help-link[data-i18n][data-i18n-aria-label]"
      );
      expect(buttons.length, file).toBeGreaterThan(0);

      for (const btn of buttons) {
        const visibleText = (btn.textContent ?? "").replace(/[↗↘→←]/g, "").trim();
        const ariaLabel = btn.getAttribute("aria-label") ?? "";
        expect(ariaLabel.length, `${file}: ${visibleText}`).toBeGreaterThan(0);
        expect(ariaLabel.toLowerCase(), `${file}: ${visibleText}`).toContain(
          visibleText.toLowerCase()
        );
      }
    }
  });

  it("preserves visible button text in computed aria-label during applyI18nToDom", () => {
    const html = readRepoFile("src/popup/index.html");
    const doc = new DOMParser().parseFromString(html, "text/html");

    applyI18nToDom(doc, "en");

    const infoBtn = doc.querySelector<HTMLButtonElement>(
      'button.help-link[data-guide="guide-paste-guard"]'
    );
    expect(infoBtn).not.toBeNull();
    expect(infoBtn?.textContent).toContain("Info");
    expect(infoBtn?.getAttribute("aria-label")).toBe("Info: Paste Guard");

    const shortcutsBtn = doc.querySelector<HTMLButtonElement>(
      'button.help-link[data-guide="guide-shortcuts"]'
    );
    expect(shortcutsBtn).not.toBeNull();
    const expectedShortcuts = t("en", "shortcuts_guide_btn").replace(/[↗↘→←]/g, "").trim();
    expect(shortcutsBtn?.getAttribute("aria-label")).toBe(expectedShortcuts);

    // Icon-only elements without data-i18n must keep their concise aria-label.
    const avatarBtn = doc.querySelector<HTMLButtonElement>("#profile-avatar-btn");
    expect(avatarBtn?.getAttribute("aria-label")).toBe(t("en", "profile_avatar_label"));

    // Translated UI also preserves WCAG 2.5.3 Label-in-Name.
    applyI18nToDom(doc, "es");
    const visibleEs = (infoBtn?.textContent ?? "").replace(/[↗↘→←]/g, "").trim();
    const ariaEs = infoBtn?.getAttribute("aria-label") ?? "";
    expect(ariaEs.toLowerCase()).toContain(visibleEs.toLowerCase());
  });
});
