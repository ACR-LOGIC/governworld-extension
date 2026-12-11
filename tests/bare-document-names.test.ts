// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Bare document names: a bare full name ("Elena Torres", no label/cue) must
// be caught in documents on the first pass and via document Scan for Names.
//
// Root cause pinned here: documents run in the offscreen document, an
// extension page with no sender.tab. The service worker only authorized
// CONTENT_GET_NAME_DICTIONARIES from content scripts (sender.tab + http(s)
// URL), so the offscreen dictionary load was rejected as "Unauthorized
// sender", the tiered bare-name detector returned [] (dictionary not
// loaded), and bare names were missed while labelled names (which do not
// need the dictionary) still worked.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import {
  detectTieredBareNames,
  runFocusedNameScanPass,
} from "../src/content/detectors/nameScanner.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import { assembleOcrText } from "../src/document-pipeline/offsets.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

type MessageListener = (
  raw: unknown,
  sender: Record<string, unknown>,
  sendResponse: (response: unknown) => void
) => boolean | void;

const messageListeners: MessageListener[] = [];
const sessionStore = new Map<string, unknown>();

const chromeMock = {
  runtime: {
    id: "test",
    onMessage: { addListener: (fn: MessageListener) => messageListeners.push(fn) },
    onConnect: { addListener: () => undefined },
    sendMessage: () => Promise.resolve(),
    connect: () => ({
      onMessage: { addListener: () => undefined },
      onDisconnect: { addListener: () => undefined },
      postMessage: () => undefined,
    }),
    getURL: (path: string) => `chrome-extension://test/${path}`,
  },
  storage: {
    session: {
      get: async (key: string | string[]) => {
        const keys = Array.isArray(key) ? key : [key];
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = sessionStore.get(k);
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
      },
      remove: async (key: string | string[]) => {
        for (const k of Array.isArray(key) ? key : [key]) sessionStore.delete(k);
      },
    },
    local: {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    },
  },
  tabs: {
    query: async () => [],
    get: async () => ({ id: 42, url: "https://example.com" }),
    sendMessage: async () => undefined,
    onRemoved: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
  },
  scripting: { executeScript: async () => undefined },
  commands: { onCommand: { addListener: () => undefined } },
  offscreen: {
    closeDocument: async () => undefined,
    createDocument: async () => undefined,
  },
  downloads: { download: async () => undefined },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
  },
};

async function invoke(raw: unknown, sender: Record<string, unknown>): Promise<unknown> {
  const listener = messageListeners[0];
  if (!listener) throw new Error("service worker onMessage listener was never registered");
  return new Promise((resolve) => {
    const syncResponse = listener(raw, sender, (response) => resolve(response));
    if (syncResponse !== true) resolve(undefined);
  });
}

/** Word tokens per line, the DOCX/OCR shape. */
function wordPage(text: string): OcrPageResult {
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
  return { pageIndex: 0, widthPx: 800, heightPx: 600, tokens, fullText: assembleOcrText(tokens) };
}

/** One token per PDF text-layer item (whole line / split items), PDF shape. */
function pdfItemPage(items: Array<{ text: string; eol?: boolean }>): OcrPageResult {
  let lineIndex = 0;
  const tokens: OcrToken[] = items.map((item, i) => {
    const token: OcrToken = {
      text: item.text,
      confidence: 100,
      lineIndex,
      bbox: { x: 20, y: 20 + lineIndex * 20, width: Math.max(12, item.text.length * 7), height: 14 },
    };
    if (item.eol) lineIndex += 1;
    void i;
    return token;
  });
  return { pageIndex: 0, widthPx: 800, heightPx: 600, tokens, fullText: assembleOcrText(tokens) };
}

function loadRealDictionaries(): void {
  const raw = JSON.parse(readFileSync(join(extRoot, "vendor/name-dictionaries.json"), "utf8")) as {
    first: string;
    last: string;
  };
  setNameDictionariesFromPayload(raw.first, raw.last);
}

const norm = (v: string) => v.replace(/\s+/g, " ").trim();

describe("bare document names (Elena Torres)", () => {
  beforeAll(async () => {
    vi.stubGlobal("chrome", chromeMock);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ first: "ELENA\nCARLOS", last: "TORRES\nGONZALEZ" }),
      }))
    );
    await import("../src/service-worker/index.js");
  });

  afterEach(() => {
    resetNameDictionariesForTests(false);
  });

  it("service worker serves the name dictionary to the offscreen document (extension page, no tab)", async () => {
    const response = (await invoke(
      { type: "CONTENT_GET_NAME_DICTIONARIES", requestId: "req-offscreen" },
      { id: "test", url: "chrome-extension://test/offscreen.html" }
    )) as { ok?: boolean; first?: string; last?: string };
    expect(response.ok).toBe(true);
    expect(response.first).toContain("ELENA");
    expect(response.last).toContain("TORRES");
  });

  it("dictionary payload is still denied to untrusted senders", async () => {
    for (const sender of [
      { id: "other-extension", url: "chrome-extension://other-extension/offscreen.html" },
      { id: "test", url: "https://example.com/page" },
      { url: "chrome-extension://test/offscreen.html" },
    ]) {
      const response = await invoke(
        { type: "CONTENT_GET_NAME_DICTIONARIES", requestId: "req-untrusted" },
        sender
      );
      expect(response, JSON.stringify(sender)).toEqual({ ok: false, error: "Unauthorized sender" });
    }
  });

  it("without the dictionary loaded the bare name is missed; labelled name still works (the reported symptom)", () => {
    resetNameDictionariesForTests(true);
    const bare = findingsFromOcrPages([wordPage("Elena Torres arrived for intake.")], ["possible_name"]);
    expect(bare.filter((f) => f.category === "possible_name")).toEqual([]);
    const labelled = findingsFromOcrPages([wordPage("Name: Carlos Torres")], ["possible_name"]);
    expect(labelled.some((f) => f.category === "possible_name")).toBe(true);
    resetNameDictionariesForTests(false);
  });

  it("bare full name is detected, selected and rect-covered in documents (prose variants, real dictionary)", () => {
    loadRealDictionaries();
    const variants = [
      "Elena Torres arrived for intake.",
      "The intake form was completed by Elena Torres yesterday.",
      "Notes (Elena Torres) were filed.",
      '"Elena Torres," the note said.',
      "Elena Torres, Carlos Torres and staff attended.",
      "Elena\nTorres arrived for intake.",
    ];
    for (const text of variants) {
      const page = wordPage(text);
      const findings = findingsFromOcrPages([page], ["possible_name"]);
      const hit = findings.find(
        (f) => f.category === "possible_name" && norm(page.fullText.slice(f.startOffset, f.endOffset)) === "Elena Torres"
      );
      expect(hit, text).toBeDefined();
      expect(hit!.selected, text).toBe(true);
      expect(hit!.rects.length, text).toBeGreaterThanOrEqual(1);
      expect(hit!.preview, text).not.toContain("Elena");
      expect(hit!.preview, text).not.toContain("Torres");
    }
  });

  it("bare full name survives PDF text-layer token shapes", () => {
    loadRealDictionaries();
    const shapes = [
      pdfItemPage([{ text: "Elena Torres arrived for intake.", eol: true }]),
      pdfItemPage([{ text: "Elena" }, { text: "Torres arrived for intake.", eol: true }]),
      pdfItemPage([{ text: "Elena", eol: true }, { text: "Torres arrived for intake.", eol: true }]),
    ];
    for (const page of shapes) {
      const findings = findingsFromOcrPages([page], ["possible_name"]);
      const hit = findings.find(
        (f) => f.category === "possible_name" && norm(page.fullText.slice(f.startOffset, f.endOffset)) === "Elena Torres"
      );
      expect(hit, page.fullText).toBeDefined();
      expect(hit!.selected, page.fullText).toBe(true);
      expect(hit!.rects.length, page.fullText).toBeGreaterThanOrEqual(1);
    }
  });

  it("document Scan for Names catches the bare name and does not duplicate a first-pass hit", () => {
    loadRealDictionaries();
    const text = "Elena Torres arrived for intake.";
    // Focused pass on its own (second-pass wiring).
    const focused = runFocusedNameScanPass(text, [], { unknownSurnameReview: true });
    expect(focused.dictionaryReady).toBe(true);
    expect(focused.newCandidates.map((c) => c.value)).toContain("Elena Torres");

    // Full document pipeline with focusedNameScan: exactly one Elena Torres
    // finding, still selected (first pass already caught it).
    const page = wordPage(text);
    const findings = findingsFromOcrPages([page], ["possible_name"], undefined, {
      focusedNameScan: true,
    });
    const hits = findings.filter(
      (f) => f.category === "possible_name" && norm(page.fullText.slice(f.startOffset, f.endOffset)) === "Elena Torres"
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].selected).toBe(true);
  });

  it("page bare names and labelled document names do not regress", () => {
    loadRealDictionaries();
    expect(detectTieredBareNames("Elena Torres arrived.", {}).map((h) => h.value)).toContain("Elena Torres");
    const page = wordPage("Name: Carlos Torres");
    const findings = findingsFromOcrPages([page], ["possible_name"]);
    const hit = findings.find(
      (f) => f.category === "possible_name" && norm(page.fullText.slice(f.startOffset, f.endOffset)) === "Carlos Torres"
    );
    expect(hit).toBeDefined();
    expect(hit!.selected).toBe(true);
  });

  it("precision: ordinary capitalized phrases in documents do not flood name findings", () => {
    loadRealDictionaries();
    const prose = [
      "General Hospital opened the Medical Center in January.",
      "The Privacy Policy and Terms of Service were updated.",
      "United States Census Bureau published the Annual Report.",
      "Please Review The Document Before Signing.",
      "New York City Council met on Monday Morning.",
    ].join("\n");
    const page = wordPage(prose);
    const findings = findingsFromOcrPages([page], ["possible_name"]);
    const selected = findings.filter((f) => f.category === "possible_name" && f.selected);
    expect(selected.map((f) => page.fullText.slice(f.startOffset, f.endOffset))).toEqual([]);
  });
});
