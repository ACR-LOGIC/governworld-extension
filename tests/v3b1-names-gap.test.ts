// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
// V3+B1 — Names gap: labelled full names, bare document names, auto-mask
// single names in documents, and profile run-mode UI/persistence.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import { detectNames } from "../src/content/detectors/names.js";
import {
  detectTableLabeledNames,
  detectTextTableNames,
  detectTieredBareNames,
} from "../src/content/detectors/nameScanner.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";
import {
  loadCustomNameProfiles,
  upsertCustomNameProfile,
  type CustomNameProfile,
  type ProfileRunMode,
} from "../src/shared/nameProfiles.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function ocrPage(text: string): OcrPageResult {
  const tokens: OcrToken[] = [];
  text.split("\n").forEach((line, li) => {
    line.split(" ").filter(Boolean).forEach((w, wi) => {
      tokens.push({
        text: w,
        confidence: 96,
        lineIndex: li,
        bbox: { x: 20 + wi * 60, y: 20 + li * 20, width: Math.max(12, w.length * 7), height: 14 },
      });
    });
  });
  return { pageIndex: 0, widthPx: 800, heightPx: 600, tokens, fullText: text };
}

const norm = (v: string) => v.replace(/\s+/g, " ").trim();

describe("V3+B1 names gap", () => {
  let localStore: Record<string, unknown>;

  beforeEach(() => {
    localStore = {};
    resetNameDictionariesForTests(false);
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: vi.fn(async () => ({ ok: false })) },
      storage: {
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
        },
      },
    });
  });

  afterEach(() => {
    resetNameDictionariesForTests(false);
    vi.unstubAllGlobals();
  });

  it("V3: labelled full names are caught as the full name, not the first name alone", () => {
    const cases = [
      "Name: Carlos Torres",
      "Name: Carlos\nTorres",
      "Patient name\nCarlos Torres",
      "Name\nCarlos\nTorres",
      "Name    Carlos Torres",
      "Name: Torres, Carlos",
      "Client name: Carlos Torres",
      "Legal name: Carlos Torres",
      "Signed by: Carlos Torres",
      "Author: Carlos Torres",
      "Name = Carlos Torres",
    ];
    for (const text of cases) {
      const hits = detectNames(text).filter((h) => h.category === "possible_name");
      expect(hits.map((h) => norm(h.value)), text).toContain(
        text.includes("Torres, Carlos") ? "Torres, Carlos" : "Carlos Torres"
      );
      // Never the single first name alone when the full name is present.
      expect(hits.map((h) => norm(h.value)), text).not.toContain("Carlos");
    }
  });

  it("V3: labelled path does not claim the next field label or generic values (false-positive guards)", () => {
    const wrapped = detectNames("Name: Carlos Torres\nStatus: Active");
    expect(wrapped.map((h) => norm(h.value))).toEqual(["Carlos Torres"]);

    expect(detectNames("Client name: General Hospital")).toEqual([]);
    expect(detectNames("Name: Unknown")).toEqual([]);
    expect(detectNames("Name: Unknown\nGeneral Hospital opens today")).toEqual([]);
    // Single-space prose after a label word is not a labelled field.
    expect(detectNames("Patient Maria arrived early.")).toEqual([]);
    // Blank line between label cell and value cell still resolves.
    expect(detectNames("Patient name\n\nJane Doe").map((h) => h.value)).toContain("Jane Doe");
    // The next field line is never claimed as part of the name.
    expect(detectNames("First Name: John Doe\nLast Name: Smith")[0].value).toBe("John Doe");
    expect(detectNames("Name: Qwertyuiop\nDr. José Hernández").map((h) => h.value)).toContain("Qwertyuiop");
  });

  it("V3: DOM table label + full-name value, and text-table document rows", () => {
    document.body.innerHTML = `
      <table>
        <tr><td>Full Name</td><td>Carlos Torres</td></tr>
        <tr><td>Legal Name</td><td>Elena Torres</td></tr>
      </table>`;
    const domHits = detectTableLabeledNames(document);
    expect(domHits.map((h) => h.value)).toEqual(["Carlos Torres", "Elena Torres"]);
    expect(domHits.every((h) => !h.isSingleToken && !h.reviewOnly)).toBe(true);

    const columnar = detectTextTableNames("Name | Status\nCarlos Torres | Active\nElena Torres | Pending");
    expect(columnar.map((h) => h.value)).toEqual(["Carlos Torres", "Elena Torres"]);
    expect(columnar.every((h) => h.tier === 1 && !h.reviewOnly)).toBe(true);

    const roster = detectTextTableNames("Name\nCarlos Torres\nElena Torres\n\nThe clinic opens at nine");
    expect(roster.map((h) => h.value)).toEqual(["Carlos Torres", "Elena Torres"]);
  });

  it("B1: bare document name with dictionary surname is Tier 1 and auto-selected; wrapped across lines too", () => {
    setNameDictionariesFromPayload("ELENA\nCARLOS", "TORRES\nGONZALEZ");
    for (const text of ["Elena Torres arrived for intake.", "Elena\nTorres arrived for intake."]) {
      const findings = findingsFromOcrPages([ocrPage(text)], ["possible_name"]);
      const hit = findings.find((f) => f.category === "possible_name");
      expect(hit, text).toBeDefined();
      expect(norm(text.slice(hit!.startOffset, hit!.endOffset))).toBe("Elena Torres");
      expect(hit!.selected).toBe(true);
      expect(hit!.leftVisibleReason).toBeUndefined();
    }
    // Inverted roster form.
    const inverted = detectTieredBareNames("Torres, Carlos was listed first.", {});
    expect(inverted.map((h) => h.value)).toContain("Torres, Carlos");
    expect(inverted[0].tier).toBe(1);
  });

  it("B1: bare document name with unknown surname surfaces as Tier-2 review, never auto-masked, with leftVisibleReason", () => {
    // TORRES deliberately absent from the surname payload.
    setNameDictionariesFromPayload("ELENA\nCARLOS\nSOPHIA", "GONZALEZ\nHERNANDEZ");
    const text = "Elena Torres arrived for intake.";
    const findings = findingsFromOcrPages([ocrPage(text)], ["possible_name"], undefined, {
      autoMaskSingleNames: true,
    });
    const hit = findings.find((f) => f.category === "possible_name");
    expect(hit).toBeDefined();
    expect(text.slice(hit!.startOffset, hit!.endOffset)).toBe("Elena Torres");
    expect(hit!.selected).toBe(false);
    expect(hit!.leftVisibleReason).toBe("review-only");

    // Page/default path is unchanged: unknown-surname review is document-only.
    expect(detectTieredBareNames(text, {}).map((h) => h.value)).not.toContain("Elena Torres");
    const docTier = detectTieredBareNames(text, { unknownSurnameReview: true });
    expect(docTier).toHaveLength(1);
    expect(docTier[0]).toMatchObject({ tier: 2, reviewOnly: true, value: "Elena Torres" });

    // False-positive guards: common capitalized words after a first name.
    for (const prose of [
      "Elena Arrived early today.",
      "Sophia Signed the form.",
      "Elena General Hospital was the site.",
    ]) {
      const hits = detectTieredBareNames(prose, { unknownSurnameReview: true });
      expect(hits.filter((h) => h.reviewOnly && /\s/.test(h.value)), prose).toEqual([]);
    }
  });

  it("B1: autoMaskSingleNames is honored in the document path for Tier-2 and table single names", () => {
    setNameDictionariesFromPayload("ELENA\nMATEO", "GONZALEZ");
    const cued = "Signed by Elena yesterday.";
    const off = findingsFromOcrPages([ocrPage(cued)], ["possible_name"], undefined, {
      autoMaskSingleNames: false,
    }).find((f) => f.category === "possible_name");
    expect(off).toBeDefined();
    expect(off!.selected).toBe(false);
    expect(off!.leftVisibleReason).toBe("review-only");

    const on = findingsFromOcrPages([ocrPage(cued)], ["possible_name"], undefined, {
      autoMaskSingleNames: true,
    }).find((f) => f.category === "possible_name");
    expect(on).toBeDefined();
    expect(on!.selected).toBe(true);
    expect(on!.leftVisibleReason).toBeUndefined();

    const table = "Patient | Status\nMateo | Active";
    const tableOn = findingsFromOcrPages([ocrPage(table)], ["possible_name"], undefined, {
      autoMaskSingleNames: true,
    }).find((f) => f.category === "possible_name");
    expect(tableOn).toBeDefined();
    expect(table.slice(tableOn!.startOffset, tableOn!.endOffset)).toBe("Mateo");
    expect(tableOn!.selected).toBe(true);
  });

  it("B1: autoMaskSingleNames never overrides an explicit profile review action", () => {
    setNameDictionariesFromPayload("ELENA", "GONZALEZ");
    const profile: CustomNameProfile = {
      id: "p-review",
      name: "Review List",
      mode: "always",
      schedule: null,
      entries: [{ value: "Elena", type: "person", action: "review" }],
      enabled: true,
    };
    const findings = findingsFromOcrPages([ocrPage("Elena arrived.")], ["possible_name"], undefined, {
      customNameProfiles: [profile],
      autoMaskSingleNames: true,
    });
    const hit = findings.find((f) => f.category === "possible_name");
    expect(hit).toBeDefined();
    expect(hit!.selected).toBe(false);
    expect(hit!.leftVisibleReason).toBe("review-only");
  });

  it("B1: labelled full name in a document replaces the contained single name", () => {
    setNameDictionariesFromPayload("CARLOS", "GONZALEZ");
    const text = "Name | Status\nCarlos Torres | Active";
    const findings = findingsFromOcrPages([ocrPage(text)], ["possible_name"]);
    const names = findings.filter((f) => f.category === "possible_name");
    expect(names.map((f) => text.slice(f.startOffset, f.endOffset))).toContain("Carlos Torres");
    expect(names.map((f) => text.slice(f.startOffset, f.endOffset))).not.toContain("Carlos");
    expect(names.find((f) => text.slice(f.startOffset, f.endOffset) === "Carlos Torres")!.selected).toBe(true);
  });

  it("B1: run-mode setting is exposed in profile UI (all four modes) and persists", async () => {
    for (const rel of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, rel), "utf8");
      expect(html, rel).toContain('id="np-mode-select"');
      for (const mode of ["always", "first", "when-applicable", "only-if-selected"]) {
        expect(html, `${rel} ${mode}`).toContain(`value="${mode}"`);
      }
    }
    const modes: ProfileRunMode[] = ["always", "first", "when-applicable", "only-if-selected"];
    for (const mode of modes) {
      await upsertCustomNameProfile({
        id: `p-${mode}`,
        name: `Profile ${mode}`,
        mode,
        schedule: null,
        entries: [{ value: "Elena Torres", type: "person", action: "mask" }],
        enabled: true,
      });
    }
    const loaded = await loadCustomNameProfiles();
    expect(loaded.map((p) => p.mode).sort()).toEqual([...modes].sort());
    // Editing a profile's run mode persists through the same upsert the UI uses.
    await upsertCustomNameProfile({ ...loaded[0], mode: "only-if-selected" });
    const reloaded = await loadCustomNameProfiles();
    expect(reloaded.find((p) => p.id === loaded[0].id)!.mode).toBe("only-if-selected");
  });
});
