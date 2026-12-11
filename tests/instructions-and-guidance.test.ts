// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Instructions, Tab Navigation & Contextual Guidance", () => {
  const pages = ["src/popup/index.html", "src/sidepanel/sidepanel.html"];

  it.each(pages)("%s declares the 3 primary tabs with proper roles", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    for (const tab of ["protection", "logic", "document"]) {
      expect(html, `${pagePath} missing tab button for ${tab}`).toContain(`data-tab="${tab}"`);
      expect(html, `${pagePath} missing tab panel for ${tab}`).toContain(`id="tab-${tab}"`);
    }
    // Settings is a dedicated view behind the profile menu, not a fourth tab.
    expect(html, `${pagePath} still has a Settings tab button`).not.toContain('data-tab="settings"');
    expect(html, `${pagePath} missing the settings view panel`).toContain('id="tab-settings"');
    expect(html, `${pagePath} still has a Review tab`).not.toContain('data-tab="review"');
  });

  it.each(pages)("%s contains contextual help links that resolve to valid guide cards", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    const guideLinks = [...html.matchAll(/data-guide="([^"]+)"/g)].map((m) => m[1]);
    expect(guideLinks.length).toBeGreaterThan(4);

    for (const guideId of guideLinks) {
      expect(html, `${pagePath} has broken help link for #${guideId}`).toContain(`id="${guideId}"`);
    }
  });

  it.each(pages)("%s includes all required guidance sections in the instructions tab", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    const expectedSections = [
      "guide-overview",
      "guide-local-mode",
      "guide-page-scan",
      "guide-masking",
      "guide-doc-redact",
      "guide-verification",
      "guide-wizard",
      "guide-categories",
      "guide-cloud",
      "guide-privacy",
      "guide-contributions",
      "guide-paste-guard",
      "guide-context-menus",
      "guide-ocr-languages",
      "guide-redaction-styles",
      "guide-accessibility",
      "guide-languages",
      "guide-notifications",
      "guide-settings",
      "guide-shortcuts",
      "guide-troubleshooting",
    ];

    for (const sectionId of expectedSections) {
      expect(html, `${pagePath} missing guide section #${sectionId}`).toContain(`id="${sectionId}"`);
    }
  });

  it.each(pages)("%s provides Support & Contributions details with Buy Me a Coffee link", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    expect(html).toContain('id="contributions-details"');
    expect(html).toContain('href="https://buymeacoffee.com/governworld"');
  });

  it.each(pages)("%s retains locked cloud mode with API-ready gateway settings", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    expect(html).toContain('id="mode-local"');
    expect(html).toContain('id="mode-cloud"');
    expect(html).toContain('disabled');
    expect(html).toContain('id="gateway-origin-input"');
    expect(html).toContain('id="gateway-key-input"');
  });

  it.each(pages)("%s provides the interactive Redaction Wizard dialog", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    expect(html).toContain('id="wizard-dialog"');
    expect(html).toContain('id="wizard-pos-input"');
    expect(html).toContain('id="wizard-neg-input"');
    expect(html).toContain('id="wizard-analyze-btn"');
    expect(html).toContain('id="wizard-regex-input"');
    expect(html).toContain('id="wizard-test-sample"');
    expect(html).toContain('id="wizard-rule-name"');
    expect(html).toContain('id="wizard-save-btn"');
  });
});

describe("B3: Logic wizard entry point and help that matches the real UI", () => {
  const pages = ["src/popup/index.html", "src/sidepanel/sidepanel.html"];

  it.each(pages)("%s has a visible wizard entry beside + Create Personal Logic", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    expect(html).toContain('id="open-wizard-btn-2"');
    expect(html).toContain(">+ Create Personal Logic</button>");
    expect(html).toContain('id="open-wizard-examples-btn"');
    expect(html).toContain("Logic Wizard — learn from examples");
    // Both dialog panels exist and each can switch to the other tool.
    expect(html).toContain('id="rule-builder-panel"');
    expect(html).toContain('id="wizard-steps-panel"');
    expect(html).toContain('id="rb-open-wizard-btn"');
    expect(html).toContain('id="wizard-open-rule-builder-btn"');
  });

  it.each(pages)("%s help names both real buttons and their real next buttons", (pagePath) => {
    const html = readFileSync(join(extRoot, pagePath), "utf8");
    const guide = html.slice(html.indexOf('id="guide-wizard"'), html.indexOf('id="guide-categories"'));
    for (const label of [
      "+ Create Personal Logic",
      "Logic Wizard — learn from examples",
      "Save as Draft",
      "Save &amp; Enable",
      "Import File ↗",
      "Analyze",
      "Next",
      "Save Rule",
    ]) {
      expect(guide, `${pagePath} guide-wizard missing ${label}`).toContain(label);
      // Every button the guide tells the user to click exists in the page.
      expect(html, `${pagePath} has no button labelled ${label}`).toContain(label);
    }
  });

  it("popup wires each entry button to its panel", () => {
    const popup = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
    expect(popup).toContain('showWizardDialogMode("builder")');
    expect(popup).toContain('showWizardDialogMode("wizard")');
    expect(popup).toContain("openWizardExamplesBtn?.addEventListener");
    expect(popup).toContain("rbOpenWizardBtn?.addEventListener");
    expect(popup).toContain("wizardOpenRuleBuilderBtn?.addEventListener");
    // Managed lock covers the wizard entry as well as the builder entry.
    expect(popup).toContain('"open-wizard-examples-btn"');
  });

  it("button labels and help agree in every locale", async () => {
    const { UI_TRANSLATIONS, SUPPORTED_LANGUAGES } = await import("../src/shared/i18n.js");
    for (const { code } of SUPPORTED_LANGUAGES) {
      const dict = UI_TRANSLATIONS[code];
      expect(dict.open_wizard_examples_btn, code).toBeTruthy();
      expect(dict.create_custom_rule, code).toMatch(/^\+ /);
      // Help must name the exact buttons the user sees in that language.
      expect(dict.howto_logic_step1_desc, code).toContain(dict.create_custom_rule);
      expect(dict.howto_logic_step1_desc, code).toContain(dict.open_wizard_examples_btn);
      expect(dict.howto_logic_step1, code).toContain(dict.create_custom_rule);
      expect(dict.howto_logic_step1, code).toContain(dict.open_wizard_examples_btn);
    }
    expect(UI_TRANSLATIONS.en.create_custom_rule).toBe("+ Create Personal Logic");
  });
});
