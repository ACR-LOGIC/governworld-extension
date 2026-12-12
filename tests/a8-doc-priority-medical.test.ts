// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
/**
 * A8 (+V4) regressions: Priority Items and medical terms were dead in
 * documents, the document Scan for Medical Terms button could never add
 * anything, 40/60/80-page previews redacted to 20 pages under a filename
 * claiming the larger window, the priority toggle was ignored in the
 * document path, and there was no page-level Scan for Medical Terms button.
 * (Vault passcode cold-unlock is covered in private-vault.test.ts.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";
import { ensureMedicalDictionaryLoaded } from "../src/content/detectors/medicalDictionary.js";
import { resolvePageWindow, windowedOutputName } from "../src/shared/docLimits.js";
import { isMedicalEntityType } from "../src/shared/types.js";
import { validateMessage } from "../src/shared/messages.js";
import { ALL_CATEGORIES } from "../src/shared/settings.js";
import type { WorkerMessage } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");

function pageFromText(text: string): OcrPageResult {
  const tokens: OcrToken[] = [];
  let x = 0;
  for (const word of text.split(" ")) {
    tokens.push({ text: word, confidence: 98, lineIndex: 0, bbox: { x, y: 0, width: Math.max(10, word.length * 8), height: 16 } });
    x += Math.max(10, word.length * 8) + 6;
  }
  return { pageIndex: 0, widthPx: 1200, heightPx: 1000, tokens, fullText: text };
}

describe("A8: offscreen boundary forwards priority + medical (source contract)", () => {
  it("offscreen preview forwards medicalDictionaryEnabled, clinicMode and priorityItems", () => {
    const offscreen = read("src/offscreen/offscreen.ts");
    // The worker (browser.ts) and the contract already carried these; the
    // offscreen handler rebuilt the preview input field-by-field and
    // dropped exactly these three, so they never reached the pipeline.
    expect(offscreen).toContain("medicalDictionaryEnabled: raw.medicalDictionaryEnabled");
    expect(offscreen).toContain("clinicMode: raw.clinicMode");
    expect(offscreen).toContain("priorityItems: raw.priorityItems");
    const browser = read("src/document-pipeline/browser.ts");
    expect(browser).toContain("medicalDictionaryEnabled: input.medicalDictionaryEnabled");
    expect(browser).toContain("priorityItems: input.priorityItems");
  });

  it("document preview honors the priority toggle and the medical merge accepts every medical entity type", () => {
    const documents = read("src/service-worker/documents.ts");
    expect(documents).toContain(
      "priorityItems: settings.priorityItemsEnabled ? priorityItems : undefined"
    );
    expect(documents).toContain("if (!isMedicalEntityType(finding.entityType)) continue;");
    expect(documents).not.toContain('finding.entityType !== "medical_term"');
  });

  it("redact carries the preview window end to end instead of hardcoding 20", () => {
    expect(read("src/document-pipeline/contract.ts")).toContain("maxPages?: number;");
    expect(read("src/document-pipeline/browser.ts")).toContain("maxPages: input.maxPages");
    const offscreen = read("src/offscreen/offscreen.ts");
    expect(offscreen).toContain("Number.isSafeInteger(raw.maxPages)");
    // The redact call must not pass the bare 20-page cap as its budget.
    expect(offscreen).not.toMatch(/raw\.boxes,\s*\n\s*MAX_DOC_PAGES,/);
  });
});

describe("A8: priority items + medical terms run inside the document finding model", () => {
  it("finds both in one document pass, with medical provenance for drugs and conditions", async () => {
    await ensureMedicalDictionaryLoaded("general");
    const page = pageFromText(
      "Account SECRET-42 Patient prescribed metformin 500mg BID for type 2 diabetes"
    );
    const findings = findingsFromOcrPages([page], [], undefined, {
      medicalDictionaryEnabled: true,
      clinicMode: "general",
      priorityItems: [
        { id: "p1", label: "Account", value: "SECRET-42", enabled: true, matchMode: "exact", action: "mask" },
      ],
    });
    const priority = findings.find((f) => f.entityType === "priority_item");
    expect(priority).toBeDefined();
    expect(priority?.selected).toBe(true);
    expect(priority?.provenance?.detectorId).toBe("priority-items");

    // Conditions and prescriptions are medical findings too: the old
    // entityType === "medical_term" filter merged both of these out.
    const medical = findings.filter((f) => isMedicalEntityType(f.entityType));
    expect(medical.map((f) => f.entityType)).toContain("prescription");
    expect(medical.map((f) => f.entityType)).toContain("medical_condition");
    expect(medical.every((f) => f.provenance?.detectorId === "medical-terms")).toBe(true);
  });

  it("produces no priority or medical findings when they are not enabled", async () => {
    await ensureMedicalDictionaryLoaded("general");
    const page = pageFromText("Account SECRET-42 prescribed metformin 500mg BID");
    const findings = findingsFromOcrPages([page], [], undefined, {
      medicalDictionaryEnabled: false,
    });
    expect(findings.some((f) => f.entityType === "priority_item")).toBe(false);
    expect(findings.some((f) => isMedicalEntityType(f.entityType))).toBe(false);
  });

  it("isMedicalEntityType covers the detector's whole vocabulary and nothing else", () => {
    for (const t of ["medical_term", "medical_condition", "medication", "prescription", "medication:metformin", "medical_abbrev:HTN"]) {
      expect(isMedicalEntityType(t), t).toBe(true);
    }
    for (const t of [undefined, "", "patient_name", "priority_item", "medical_record_number", "ssn"]) {
      expect(isMedicalEntityType(t), String(t)).toBe(false);
    }
  });
});

describe("A8: chunk preview count, redaction window and filename agree", () => {
  it("for 20/40/60/80 the window page count equals the chunk size and the filename claims exactly it", () => {
    for (const chunk of [20, 40, 60, 80]) {
      const window = resolvePageWindow(95, 1, chunk);
      expect(window.to - window.from + 1, `chunk ${chunk}`).toBe(chunk);
      expect(windowedOutputName("report-redacted.pdf", 0, 95, chunk)).toBe(
        `report-redacted-p1-${chunk}.pdf`
      );
    }
  });

  it("a later window and a final partial window are named for the pages actually output", () => {
    expect(windowedOutputName("report-redacted.pdf", 40, 95, 40)).toBe("report-redacted-p41-80.pdf");
    expect(windowedOutputName("report-redacted.pdf", 80, 95, 40)).toBe("report-redacted-p81-95.pdf");
    const last = resolvePageWindow(95, 81, 40);
    expect(last.to - last.from + 1).toBe(15);
    // Full-document pass keeps the plain name.
    expect(windowedOutputName("report-redacted.pdf", 0, 45, 45)).toBe("report-redacted.pdf");
  });
});

describe("V4: page-level Scan for Medical Terms button", () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("button exists on both surfaces next to Scan for Names and is wired in the popup", () => {
    for (const p of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = read(p);
      expect(html, p).toContain('id="scan-for-names-btn"');
      expect(html, p).toContain('id="scan-for-medical-btn"');
      expect(html, p).toContain("Scan for Medical Terms");
    }
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain('getElementById("scan-for-medical-btn")');
    expect(popup).toContain('"SCAN_FOR_MEDICAL_TERMS_PASS"');
    expect(popup).toContain('"PROMOTE_MEDICAL_TERM_CANDIDATE"');
  });

  it("second pass offers medical candidates after a scan with the dictionary toggle off, and Add & Mask persists one", async () => {
    delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    type Listener = (msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => boolean | void;
    const listeners: Listener[] = [];
    const sentMessages: WorkerMessage[] = [];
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
          sentMessages.push(msg);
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

    document.body.innerHTML = `<p>Patient prescribed metformin 500mg BID for type 2 diabetes.</p>`;
    vi.resetModules();
    await import("../src/content/content.js");
    const handler = listeners[listeners.length - 1];
    expect(handler).toBeDefined();
    const call = (msg: unknown): Promise<unknown> =>
      new Promise((resolve) => {
        handler(msg, { id: "test-extension-id" }, resolve);
      });
    type ScanResultMessage = Extract<WorkerMessage, { type: "SCAN_RESULT" }>;
    const scanResults = (): ScanResultMessage[] =>
      sentMessages.filter((m): m is ScanResultMessage => m.type === "SCAN_RESULT");

    // Before any page scan the pass refuses, like Scan for Names.
    const early = (await call({ type: "SCAN_FOR_MEDICAL_TERMS_PASS" })) as { ok?: boolean };
    expect(early.ok).toBe(false);

    await call({
      type: "SCAN_PAGE",
      requestId: "req-a8-1",
      sessionId: "sess-a8-1",
      mode: "local",
      settings: {
        enabledCategories: [...ALL_CATEGORIES],
        maxVisibleChars: 250_000,
        maxNodeChars: 20_000,
        maskPlaceholders: false,
        sessionTimeoutMs: 900_000,
        medicalDictionaryEnabled: false,
        clinicMode: "general",
      },
    });
    const initial = scanResults()[scanResults().length - 1];
    expect(initial).toBeDefined();
    expect(initial.findings.some((f) => isMedicalEntityType(f.entityType))).toBe(false);

    const resp = (await call({ type: "SCAN_FOR_MEDICAL_TERMS_PASS" })) as {
      ok?: boolean;
      sessionId?: string;
      candidates?: Array<{ entityType?: string; start: number; end: number; confidence: number }>;
    };
    expect(resp.ok).toBe(true);
    const candidates = resp.candidates ?? [];
    expect(candidates.length).toBeGreaterThan(0);
    const rx = candidates.find((c) => c.entityType === "prescription");
    expect(rx).toBeDefined();
    expect(candidates.some((c) => c.entityType === "medical_condition")).toBe(true);

    const promote = (await call({
      type: "PROMOTE_MEDICAL_TERM_CANDIDATE",
      sessionId: resp.sessionId,
      start: rx?.start,
      end: rx?.end,
      confidence: rx?.confidence,
      entityType: rx?.entityType,
    })) as { ok?: boolean };
    expect(promote.ok).toBe(true);

    const after = scanResults()[scanResults().length - 1];
    expect(validateMessage(after).ok).toBe(true);
    const promoted = after.findings.find((f) => f.entityType === "prescription");
    expect(promoted).toBeDefined();
    expect(promoted?.category).toBe("medical_record_number");
    expect(promoted?.selected).toBe(true);
    expect(promoted?.startOffset).toBe(rx?.start);

    // Re-running the pass must not re-offer the promoted span.
    const resp2 = (await call({ type: "SCAN_FOR_MEDICAL_TERMS_PASS" })) as {
      ok?: boolean;
      candidates?: Array<{ start: number; end: number }>;
    };
    expect(resp2.ok).toBe(true);
    expect((resp2.candidates ?? []).some((c) => c.start === rx?.start && c.end === rx?.end)).toBe(false);
  });
});
