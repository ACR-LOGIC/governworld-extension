// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
/**
 * B8 (medical half): dictionary findings were mislabelled as Medical Record
 * Numbers on surfaces that label by category alone, duplicated spans the
 * labelled-diagnosis detector already found on pages, and never merged into
 * iframe text. A8 already fixed the document merge filter/types and the
 * page-level Scan for Medical Terms button; this covers what remained.
 * The 014 phone rule is deliberately untouched (decision conflict pending).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CATEGORY_TRANSLATIONS,
  SUPPORTED_LANGUAGES,
  getCategoryLabel,
  getDisplayCategoryLabel,
} from "../src/shared/i18n.js";
import { getFindingDisplayName } from "../src/content/paste-guard/constants.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";
import { ensureMedicalDictionaryLoaded } from "../src/content/detectors/medicalDictionary.js";
import { isMedicalEntityType, type WorkerMessage } from "../src/shared/types.js";
import { ALL_CATEGORIES } from "../src/shared/settings.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8").replace(/\r\n/g, "\n");

describe("B8: medical findings are labelled by entity type, in every locale", () => {
  it("display label is never the MRN label for dictionary entity types", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      const mrn = getCategoryLabel(code, "medical_record_number");
      for (const entityType of [
        "medical_condition",
        "diagnosis",
        "medication",
        "prescription",
        "medication:metformin",
        "medical_procedure",
        "medical_term",
        "medical_abbrev:HTN",
      ]) {
        const label = getDisplayCategoryLabel(code, "medical_record_number", entityType);
        expect(label, `${code} ${entityType}`).toBeTruthy();
        expect(label, `${code} ${entityType}`).not.toBe(mrn);
      }
      // A real MRN keeps the MRN label.
      expect(getDisplayCategoryLabel(code, "medical_record_number", "mrn")).toBe(mrn);
      // Label keys exist in the locale itself, not an English fallback.
      for (const key of ["medical_condition", "medication", "medical_procedure", "medical_term"]) {
        // eslint-disable-next-line security/detect-object-injection
        expect(CATEGORY_TRANSLATIONS[code][key], `${code} ${key}`).toBeTruthy();
      }
    }
    expect(getDisplayCategoryLabel("es", "medical_record_number", "prescription")).toBe("Medicamento");
    expect(getDisplayCategoryLabel("en", "medical_record_number", "medical_condition")).toBe("Medical Condition");
  });

  it("paste/autofill shield dialog labels medical findings by entity type", () => {
    expect(getFindingDisplayName("medical_record_number", "metformin", "prescription")).toBe("Medication");
    expect(getFindingDisplayName("medical_record_number", "type 2 diabetes", "medical_condition")).toBe("Medical Condition");
    expect(getFindingDisplayName("medical_record_number", "HTN", "medical_abbrev:hypertension")).toBe("Medical Term");
    expect(getFindingDisplayName("medical_record_number", "123456", "mrn")).toContain("MRN");
    expect(read("src/content/pasteGuard.ts")).toContain(
      "getFindingDisplayName(match.category, match.value, match.entityType)"
    );
  });

  it("popup finding aria-labels use the display label, not the raw category", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).not.toContain("getCategoryLabel(currentLang, finding.category)");
    expect(popup).toContain("getDisplayCategoryLabel(currentLang, finding.category, finding.entityType)");
  });
});

function pageFromText(text: string): OcrPageResult {
  const tokens: OcrToken[] = [];
  let x = 0;
  for (const word of text.split(" ")) {
    tokens.push({ text: word, confidence: 98, lineIndex: 0, bbox: { x, y: 0, width: Math.max(10, word.length * 8), height: 16 } });
    x += Math.max(10, word.length * 8) + 6;
  }
  return { pageIndex: 0, widthPx: 1200, heightPx: 1000, tokens, fullText: text };
}

describe("B8: medical merge + toggle in documents", () => {
  it("merged findings carry entity types that label correctly; toggle off merges none", async () => {
    await ensureMedicalDictionaryLoaded("general");
    const page = pageFromText("Patient prescribed metformin 500mg BID for type 2 diabetes");
    const on = findingsFromOcrPages([page], [...ALL_CATEGORIES], undefined, {
      medicalDictionaryEnabled: true,
      clinicMode: "general",
    });
    const medical = on.filter((f) => isMedicalEntityType(f.entityType));
    expect(medical.length).toBeGreaterThan(0);
    for (const f of medical) {
      expect(getDisplayCategoryLabel("en", f.category, f.entityType)).not.toContain("MRN");
    }
    const off = findingsFromOcrPages([page], [...ALL_CATEGORIES], undefined, {
      medicalDictionaryEnabled: false,
    });
    expect(off.some((f) => isMedicalEntityType(f.entityType))).toBe(false);
  });
});

describe("B8: medical merge + toggle on pages", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  async function scanPage(medicalDictionaryEnabled: boolean) {
    delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    type Listener = (msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => boolean | void;
    const listeners: Listener[] = [];
    const sent: WorkerMessage[] = [];
    const prevChrome = (globalThis as Record<string, unknown>).chrome;
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: "test-extension-id",
        onMessage: {
          addListener(fn: Listener) { listeners.push(fn); },
          removeListener(fn: Listener) {
            const idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          },
        },
        sendMessage(msg: WorkerMessage) {
          sent.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
      storage: {
        local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      },
    };
    cleanup = () => {
      (globalThis as Record<string, unknown>).chrome = prevChrome;
      delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    };
    document.body.innerHTML = `<p>Diagnosis: type 2 diabetes</p><p>Patient prescribed metformin 500mg BID.</p>`;
    vi.resetModules();
    await import("../src/content/content.js");
    const handler = listeners[listeners.length - 1];
    await new Promise((resolve) => {
      handler(
        {
          type: "SCAN_PAGE",
          requestId: "req-b8-1",
          sessionId: "sess-b8-1",
          mode: "local",
          settings: {
            enabledCategories: [...ALL_CATEGORIES],
            maxVisibleChars: 250_000,
            maxNodeChars: 20_000,
            maskPlaceholders: false,
            sessionTimeoutMs: 900_000,
            medicalDictionaryEnabled,
            clinicMode: "general",
          },
        },
        { id: "test-extension-id" },
        resolve
      );
    });
    type ScanResultMessage = Extract<WorkerMessage, { type: "SCAN_RESULT" }>;
    const results = sent.filter((m): m is ScanResultMessage => m.type === "SCAN_RESULT");
    return results[results.length - 1];
  }

  it("toggle on: medical findings merged once, labelled as condition/medication, no duplicate spans", async () => {
    const result = await scanPage(true);
    expect(result).toBeDefined();
    const medical = result.findings.filter((f) => isMedicalEntityType(f.entityType));
    expect(medical.some((f) => f.entityType === "prescription")).toBe(true);
    // "type 2 diabetes" is found by the labelled-diagnosis detector first, so
    // the dictionary condition hit merges into that span instead of doubling
    // it — either way the finding labels as a condition, never an MRN.
    expect(
      result.findings.some(
        (f) => getDisplayCategoryLabel("en", f.category, f.entityType) === "Medical Condition"
      )
    ).toBe(true);
    for (const f of medical) {
      expect(getDisplayCategoryLabel("en", f.category, f.entityType)).not.toContain("MRN");
    }
    // No two findings cover the same span: the labelled-diagnosis hit and the
    // dictionary condition hit for "type 2 diabetes" must merge to one.
    const spans = result.findings
      .filter((f) => f.endOffset > f.startOffset)
      .map((f) => `${f.startOffset}:${f.endOffset}`);
    expect(new Set(spans).size).toBe(spans.length);
  });

  it("toggle off: no dictionary findings on the page", async () => {
    const result = await scanPage(false);
    expect(result).toBeDefined();
    expect(result.findings.some((f) => isMedicalEntityType(f.entityType))).toBe(false);
  });

  it("iframe text merge and entityType preservation are wired in content", () => {
    const content = read("src/content/content.ts");
    // Frame text runs the same layered merge as the top document (medical
    // dictionary gated on the same toggle inside the shared helper).
    expect(content).toContain("layerNameAndUserMatches(\n        frameCombined,");
    expect(content).toContain("detectMedicalDictionaryTerms(text, mode)");
    // SVG / caption / attribute findings keep their entity type for labelling.
    expect(content.match(/entityType: match\.entityType,/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
