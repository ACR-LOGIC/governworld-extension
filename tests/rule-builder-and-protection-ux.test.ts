// @vitest-environment jsdom
// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RULE_BUILDER_TEMPLATES,
  buildCustomPatternFromRuleSpec,
  compileRuleBuilder,
  evaluateRulePreview,
  getAllowedOperators,
  getFieldMeta,
  type RuleBuilderSpec,
} from "../src/shared/ruleBuilder.js";
import { runCustomPatterns } from "../src/content/detect.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Item 5: Plain-Language Clause-Row Rule Builder", () => {
  it("provides one-step exact-value path and field-scoped operators (correct by construction)", () => {
    expect(getFieldMeta("exact_text").oneStepExact).toBe(true);
    expect(getAllowedOperators("exact_text")).toEqual(["equals_exact"]);
    expect(getAllowedOperators("email_address")).toContain("ends_with");
    expect(getAllowedOperators("id_code")).toContain("matches_format");
    expect(RULE_BUILDER_TEMPLATES.length).toBeGreaterThanOrEqual(4);

    // Rejects invalid field/operator pairing loudly
    const bad = compileRuleBuilder({
      name: "Bad",
      action: "redact",
      join: "OR",
      clauses: [{ id: "c1", field: "exact_text", operator: "matches_format", value: "abc" }],
    });
    expect(bad.valid).toBe(false);
    expect(bad.missing[0]).toMatch(/not valid/i);
  });

  it("echoes a clear plain-language sentence and produces live will-catch / will-not-catch examples with spans", () => {
    const spec: RuleBuilderSpec = {
      name: "Acme Emails",
      action: "redact",
      join: "OR",
      clauses: [{ id: "c1", field: "email_address", operator: "ends_with", value: "@example.com" }],
    };

    const preview = evaluateRulePreview(spec, {
      customTestText: "Reach out to bob@example.com or help@other.org",
    });

    expect(preview.compiled.valid).toBe(true);
    expect(preview.compiled.sentence).toBe("Redact any email address that ends with @example.com.");
    expect(preview.willCatch.length).toBeGreaterThanOrEqual(2);
    expect(preview.willCatch[0].matchedText).toContain("@example.com");
    expect(preview.willNotCatch.length).toBeGreaterThanOrEqual(2);
    expect(preview.customTest?.matched).toBe(true);
    expect(preview.customTest?.spans[0].text).toBe("bob@example.com");
    expect(preview.canActivate).toBe(true);
  });

  it("supports explicit AND / OR boolean join without ambiguous mixed precedence", () => {
    const andSpec: RuleBuilderSpec = {
      name: "Urgent Case IDs",
      action: "block",
      join: "AND",
      clauses: [
        { id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" },
        { id: "c2", field: "custom_text", operator: "contains", value: "CONFIDENTIAL" },
      ],
    };
    const preview = evaluateRulePreview(andSpec, {
      customTestText: "CASE-12345 without keyword",
    });
    expect(preview.compiled.sentence).toContain("AND");
    expect(preview.compiled.contextCues).toEqual(["CONFIDENTIAL"]);
    expect(preview.customTest?.matched).toBe(false);

    const previewMatched = evaluateRulePreview(andSpec, {
      customTestText: "CONFIDENTIAL CASE-12345 attached",
    });
    expect(previewMatched.customTest?.matched).toBe(true);
  });

  it("reports half-built clauses clearly and flags overlaps with existing rules in plain language", () => {
    const halfBuilt = evaluateRulePreview({
      name: "Empty",
      action: "redact",
      join: "OR",
      clauses: [{ id: "c1", field: "id_code", operator: "starts_with", value: "" }],
    });
    expect(halfBuilt.compiled.valid).toBe(false);
    expect(halfBuilt.canActivate).toBe(false);
    expect(halfBuilt.compiled.missing[0]).toMatch(/enter a value/i);

    const existing = buildCustomPatternFromRuleSpec(
      {
        name: "Existing Case Rule",
        action: "redact",
        join: "OR",
        clauses: [{ id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" }],
      },
      { activate: true }
    );
    const overlap = evaluateRulePreview(
      {
        name: "Duplicate Case Rule",
        action: "redact",
        join: "OR",
        clauses: [{ id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" }],
      },
      { existingPatterns: [existing] }
    );
    expect(overlap.conflictWarnings[0]).toContain("Existing Case Rule");
  });

  it("saves new rules as disabled drafts by default so drafts never execute until activated", () => {
    const spec: RuleBuilderSpec = {
      name: "Draft Secret Tag",
      action: "redact",
      join: "OR",
      clauses: [{ id: "c1", field: "exact_text", operator: "equals_exact", value: "SECRET-TAG-42" }],
    };

    const draft = buildCustomPatternFromRuleSpec(spec, { activate: false });
    expect(draft.enabled).toBe(false);
    expect(draft.plainLanguageSummary).toContain("SECRET-TAG-42");
    expect(runCustomPatterns("Contains SECRET-TAG-42 inside.", [draft])).toHaveLength(0);

    const active = buildCustomPatternFromRuleSpec(spec, {
      activate: true,
      customTestText: "Contains SECRET-TAG-42 inside.",
    });
    expect(active.enabled).toBe(true);
    expect(runCustomPatterns("Contains SECRET-TAG-42 inside.", [active])).toHaveLength(1);
  });

  it("hides regex behind a collapsed read-only Advanced disclosure in popup & sidepanel markup", () => {
    for (const rel of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, rel), "utf8");
      expect(html).toContain('id="rule-builder-panel"');
      expect(html).toContain('id="rb-sentence-preview"');
      expect(html).toContain('id="rb-will-catch-list"');
      expect(html).toContain('id="rb-will-not-catch-list"');
      expect(html).toContain('id="rb-save-draft-btn"');
      expect(html).toContain('id="rb-save-enable-btn"');
      // Advanced pattern disclosure must NOT be open by default
      expect(html).toContain('<details id="rb-advanced-pattern" class="howto-card">');
    }
  });
});

describe("Item 4: Decluttered Protection tab (secondary panels moved to Settings)", () => {
  it("keeps secondary Protection sections moved out of #tab-protection into Settings while preserving controls and compact status", () => {
    for (const rel of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, rel), "utf8");
      const doc = new DOMParser().parseFromString(html, "text/html");
      const protectionTab = doc.getElementById("tab-protection");
      const settingsProtection = doc.getElementById("settings-page-protection");
      const settingsAbout = doc.getElementById("settings-page-about");

      expect(protectionTab).toBeTruthy();
      expect(doc.getElementById("protection-compact-summary")).toBeTruthy();
      expect(doc.getElementById("dictionary-status-warning")).toBeTruthy();
      expect(doc.getElementById("scan-for-names-btn")).toBeTruthy();

      // Secondary panels must NOT live inside #tab-protection (removed, not merely wrapped in <details>)
      expect(doc.getElementById("protection-details-stats")).toBeNull();
      expect(doc.getElementById("protection-details-tools")).toBeNull();
      expect(protectionTab?.querySelector("#tab-scan-status")).toBeNull();
      expect(protectionTab?.querySelector("#quick-tools")).toBeNull();
      expect(protectionTab?.querySelector("#protection-howto-card")).toBeNull();

      // Moved cleanly into Settings views ("move, don't delete")
      expect(settingsProtection?.querySelector("#quick-tools")).toBeTruthy();
      expect(settingsAbout?.querySelector("#tab-scan-status")).toBeTruthy();
      expect(settingsAbout?.querySelector("#protection-howto-card")).toBeTruthy();
    }
  });
});
