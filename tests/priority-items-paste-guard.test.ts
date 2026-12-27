// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
/**
 * Priority Items in the paste/submit guard + full document coverage.
 *
 * Regressions covered:
 * - A priority name pasted into a page landed raw: the guard never received
 *   the decrypted session items (they only travelled with page-scan settings
 *   and document previews).
 * - A labelled account Priority Item in a document only partially redacted:
 *   a base detector matched a sub-span (e.g. last four digits) and the full
 *   priority span was discarded for overlapping it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectPasteFindings,
  getFindingDisplayName,
  initPasteGuard,
  sanitizePastedText,
} from "../src/content/pasteGuard.js";
import { detectPriorityItems } from "../src/shared/priorityItems.js";
import type { PriorityItem } from "../src/shared/priorityItems.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";
import { ALL_CATEGORIES, DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";
import { validateMessage } from "../src/shared/messages.js";
import { renderPopupHtml } from "./helpers/shell-html.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8").replace(/\r\n/g, "\n");

const JOSE: PriorityItem = {
  id: "p-jose", label: "Name", value: "Jose", enabled: true, matchMode: "exact", action: "mask",
};
const ACCOUNT: PriorityItem = {
  id: "p-acct", label: "Primary account", value: "00123456789",
  enabled: true, matchMode: "exact", action: "mask",
};

function pageFromText(text: string): OcrPageResult {
  const tokens: OcrToken[] = [];
  let x = 0;
  for (const word of text.split(" ")) {
    tokens.push({ text: word, confidence: 98, lineIndex: 0, bbox: { x, y: 0, width: Math.max(10, word.length * 8), height: 16 } });
    x += Math.max(10, word.length * 8) + 6;
  }
  return { pageIndex: 0, widthPx: 1600, heightPx: 1000, tokens, fullText: text };
}

function makePaste(target: Element, text: string): Event {
  const view = target.ownerDocument!.defaultView!;
  const event = new view.Event("paste", { bubbles: true, cancelable: true }) as Event & {
    clipboardData?: { getData: (t: string) => string };
  };
  event.clipboardData = { getData: (type: string) => (type.startsWith("text") ? text : "") };
  return event;
}

const dialogShown = () => Boolean(document.getElementById("__governworld-paste-guard-host"));
const enabledSettings = () =>
  normalizeSettings({ ...DEFAULT_SETTINGS, priorityItemsEnabled: true });

describe("Priority Items feed paste detection", () => {
  it("detects a pasted priority name like other sensitive findings", () => {
    const matches = detectPasteFindings("Please ask Jose about it", ALL_CATEGORIES, [], {
      priorityItems: [JOSE],
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].entityType).toBe("priority_item");
    expect(getFindingDisplayName(matches[0].category, matches[0].value, matches[0].entityType))
      .toBe("Priority Item");
    expect(sanitizePastedText("Please ask Jose about it", matches))
      .toBe("Please ask [REDACTED] about it");
  });

  it("allows non-priority text, disabled items, and boundary violations", () => {
    expect(detectPasteFindings("buy milk tomorrow", ALL_CATEGORIES, [], { priorityItems: [JOSE] }))
      .toEqual([]);
    expect(detectPasteFindings("Jose", ALL_CATEGORIES, [], {
      priorityItems: [{ ...JOSE, enabled: false }],
    })).toEqual([]);
    // Exact matching is boundary-safe: a longer name containing the value is not a hit.
    expect(detectPasteFindings("Josefina called", ALL_CATEGORIES, [], { priorityItems: [JOSE] }))
      .toEqual([]);
    // No items supplied (locked/disabled) means no priority detection.
    expect(detectPasteFindings("Jose", ALL_CATEGORIES, [], {})).toEqual([]);
  });

  it("honors partial mode and NFKC normalization", () => {
    const partial = { ...JOSE, value: "Jos", matchMode: "partial" as const, action: "review" as const };
    expect(detectPasteFindings("ask Jos-2", ALL_CATEGORIES, [], { priorityItems: [partial] }))
      .toHaveLength(1);
    expect(detectPasteFindings("ask XJos", ALL_CATEGORIES, [], { priorityItems: [partial] }))
      .toEqual([]);
    // Fullwidth text normalizes to the stored value.
    expect(detectPriorityItems("ask Ｊｏｓｅ now", [JOSE])).toHaveLength(1);
  });

  it("matches account values across space/dash/dot grouping, boundary-safe", () => {
    const grouped = { ...ACCOUNT, value: "1234 5678 9012" };
    for (const text of [
      "Account: 1234 5678 9012",
      "Account: 1234-5678-9012",
      "Account: 1234.5678.9012",
      "Account: 123456789012",
    ]) {
      const hits = detectPriorityItems(text, [grouped]);
      expect(hits, text).toHaveLength(1);
      expect(text.slice(hits[0].start, hits[0].end)).toBe(text.slice("Account: ".length));
    }
    // A longer digit sequence containing the value is not the same account.
    expect(detectPriorityItems("Account: 1234 5678 9012 34", [grouped])).toEqual([]);
    expect(detectPriorityItems("Account: 99 1234 5678 9012", [grouped])).toEqual([]);
    // Ungrouped stored value matches grouped text.
    expect(detectPriorityItems("Account: 0012 3456 789", [ACCOUNT])).toHaveLength(1);
  });

  it("unions with a detector sub-span instead of shrinking coverage", () => {
    const text = "Account: 00123456789";
    const matches = detectPasteFindings(text, ALL_CATEGORIES, [], { priorityItems: [ACCOUNT] });
    const covering = matches.filter((m) => m.start <= 9 && m.end >= text.length);
    expect(covering).toHaveLength(1);
    expect(sanitizePastedText(text, matches)).toBe("Account: [REDACTED]");
  });
});

describe("paste/submit guard enforcement with Priority Items", () => {
  let teardown: (() => void) | null = null;
  afterEach(() => {
    teardown?.();
    teardown = null;
    document.body.innerHTML = "";
    delete (globalThis as Record<string, unknown>).chrome;
    vi.restoreAllMocks();
  });

  it("intercepts a paste containing a priority value; safe paste passes", () => {
    teardown = initPasteGuard(document, {
      initialSettings: enabledSettings(),
      initialPriorityItems: [JOSE],
    });
    const input = document.createElement("input");
    document.body.appendChild(input);

    const safe = makePaste(input, "buy milk tomorrow");
    input.dispatchEvent(safe);
    expect(safe.defaultPrevented).toBe(false);
    expect(dialogShown()).toBe(false);

    const event = makePaste(input, "ask Jose about it");
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    expect(input.value).toBe("");
  });

  it("intercepts form submit containing a priority value", () => {
    teardown = initPasteGuard(document, {
      initialSettings: enabledSettings(),
      initialPriorityItems: [JOSE],
    });
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "text";
    input.value = "Jose";
    form.appendChild(input);
    document.body.appendChild(form);

    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
  });

  it("does not check Priority Items when disabled or locked", () => {
    teardown = initPasteGuard(document, {
      initialSettings: normalizeSettings({ ...DEFAULT_SETTINGS, priorityItemsEnabled: false }),
      initialPriorityItems: [JOSE],
      initialPriorityState: "unlocked",
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    const disabledPaste = makePaste(input, "Jose");
    input.dispatchEvent(disabledPaste);
    expect(disabledPaste.defaultPrevented).toBe(false);
    teardown();
    teardown = null;
    document.body.innerHTML = "";

    teardown = initPasteGuard(document, {
      initialSettings: enabledSettings(),
      initialPriorityItems: [JOSE],
      initialPriorityState: "locked",
    });
    const input2 = document.createElement("input");
    document.body.appendChild(input2);
    const lockedPaste = makePaste(input2, "Jose");
    input2.dispatchEvent(lockedPaste);
    // Locked vault: a Priority value must not pass silently. The guard
    // intercepts the paste and discloses with an Unlock / proceed-anyway dialog.
    expect(lockedPaste.defaultPrevented).toBe(true);
    expect(dialogShown()).toBe(true);
    teardown();
    teardown = null;
    document.body.innerHTML = "";
  });

  it("fetches the session from the worker and clears it on a lock ping", async () => {
    let sessionState: "unlocked" | "locked" = "unlocked";
    const messageListeners: Array<(msg: unknown, sender: unknown) => void> = [];
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: "test-extension-id",
        sendMessage: vi.fn(async (msg: { type: string }) =>
          msg.type === "CONTENT_GET_PRIORITY_ITEMS_SESSION"
            ? { ok: true, state: sessionState, items: sessionState === "unlocked" ? [JOSE] : [] }
            : { ok: true }
        ),
        onMessage: {
          addListener: (fn: (msg: unknown, sender: unknown) => void) => messageListeners.push(fn),
          removeListener: () => undefined,
        },
      },
      storage: {
        local: { get: vi.fn(async () => ({ settings: enabledSettings() })) },
        onChanged: { addListener: () => undefined, removeListener: () => undefined },
      },
    };
    teardown = initPasteGuard(document, { initialSettings: enabledSettings() });
    const input = document.createElement("input");
    document.body.appendChild(input);
    await vi.waitFor(() => {
      const probe = makePaste(input, "Jose");
      input.dispatchEvent(probe);
      expect(probe.defaultPrevented).toBe(true);
    });
    expect(dialogShown()).toBe(true);
    document.getElementById("__governworld-paste-guard-host")?.remove();

    // Vault locks in the popup: worker pings (no values), guard re-fetches,
    // gets "locked", and must stop checking rather than keep a stale copy.
    sessionState = "locked";
    for (const fn of messageListeners) {
      fn(
        { type: "PRIORITY_ITEMS_SESSION_CHANGED", requestId: "pg-test" },
        { id: "test-extension-id" }
      );
    }
    await vi.waitFor(() => {
      // After the lock, a Priority paste must be intercepted by the locked
      // vault disclosure dialog rather than pass through raw.
      document.getElementById("__governworld-paste-guard-host")?.remove();
      const probe = makePaste(input, "Jose");
      input.dispatchEvent(probe);
      expect(probe.defaultPrevented).toBe(true);
      expect(dialogShown()).toBe(true);
    });
  });

  it("locked state is surfaced plainly in popup and guard dialog copy", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain("Priority Items are not checked until you unlock again");
    expect(popup).toContain("While locked, Priority Items are not checked");
    expect(renderPopupHtml()).toContain("While it is locked, they are not checked");
    expect(read("src/content/pasteGuard.ts")).toContain(
      "Priority Items are locked and were not checked."
    );
  });

  it("session messages validate and the worker gates them to content senders", () => {
    expect(validateMessage({ type: "CONTENT_GET_PRIORITY_ITEMS_SESSION", requestId: "r1" }).ok)
      .toBe(true);
    expect(validateMessage({ type: "PRIORITY_ITEMS_SESSION_CHANGED", requestId: "r1" }).ok)
      .toBe(true);
    const worker = read("src/service-worker/index.ts");
    // The fetch type is a content message (trusted content sender only), the
    // lock ping carries no items, and state distinguishes locked from empty.
    expect(worker).toContain('"CONTENT_GET_PRIORITY_ITEMS_SESSION",\n  "CONTENT_GET_MEDICAL_DICTIONARY"');
    expect(worker).toContain('state: "locked"');
    expect(worker).toContain("priorityItemsSessionUnlocked");
    const ping = worker.slice(
      worker.indexOf("async function notifyPriorityItemsSessionChanged"),
      worker.indexOf("function buildScanSettingsMessage")
    );
    expect(ping).not.toContain("activePriorityItemsSession");
    expect(ping).not.toContain("items");
  });
});

describe("document redaction fully covers labelled Priority Items", () => {
  it.each([
    ["Account: 00123456789", ACCOUNT],
    ["Account: 1234.5678.9012", { ...ACCOUNT, value: "1234.5678.9012" }],
    ["Account: 1234 5678 9012 3456 78", { ...ACCOUNT, value: "1234 5678 9012 3456 78" }],
    ["Account: ACME 123-45-6789", { ...ACCOUNT, value: "ACME 123-45-6789" }],
    ["Account: 1234-5678-9012", { ...ACCOUNT, value: "1234 5678 9012" }],
  ])("covers the entire value in %s", (text, item) => {
    const findings = findingsFromOcrPages([pageFromText(text)], ALL_CATEGORIES, undefined, {
      priorityItems: [item],
    });
    const valueStart = text.indexOf(": ") + 2;
    const covering = findings.filter(
      (f) => f.selected && f.startOffset <= valueStart && f.endOffset >= text.length
    );
    expect(covering).toHaveLength(1);
    expect(covering[0].entityType).toBe("priority_item");
    expect(covering[0].policyAction).toBe("redact");
    // Rects span every token of the value, first through last.
    const rects = covering[0].rects;
    const tokens = pageFromText(text).tokens;
    const valueTokens = tokens.filter((t) => text.indexOf(t.text) >= valueStart - 1);
    const lastToken = tokens[tokens.length - 1];
    expect(Math.min(...rects.map((r) => r.x))).toBeLessThanOrEqual(valueTokens[0].bbox.x + 1);
    expect(Math.max(...rects.map((r) => r.x + r.width)))
      .toBeGreaterThanOrEqual(lastToken.bbox.x + lastToken.bbox.width - 1);
    // No plaintext value in the finding preview.
    expect(covering[0].preview).not.toContain(item.value.replace(/\D/g, "").slice(0, 6));
  });

  it("review-action priority items stay review-only in documents", () => {
    const text = "Account: 00123456789";
    const findings = findingsFromOcrPages([pageFromText(text)], [], undefined, {
      priorityItems: [{ ...ACCOUNT, action: "review" }],
    });
      const priority = findings.find((f) => f.entityType === "priority_item");
      expect(priority).toBeDefined();
      expect(priority?.selected).toBe(false);
      expect(priority?.policyAction).toBe("review");
      expect(priority?.startOffset).toBe(9);
      expect(priority?.endOffset).toBe(text.length);
    });
  });

  describe("paste-path Priority Items: digit regrouping and accents", () => {
    const paste = (text: string, item: PriorityItem) =>
      detectPasteFindings(text, ALL_CATEGORIES, [], { priorityItems: [item] });
    const onlyPriority = (hits: ReturnType<typeof detectPasteFindings>) =>
      hits.filter((h) => h.entityType === "priority_item");

    it("regroups digit account values across spaces, dashes, and dots", () => {
      const stored = { ...ACCOUNT, value: "1234 5678 9012" };
      for (const input of ["Account: 1234-5678-9012", "Account: 1234.5678.9012", "Account: 1234 5678 9012"]) {
        const hits = onlyPriority(paste(input, stored));
        expect(hits).toHaveLength(1);
        expect(hits[0].entityType).toBe("priority_item");
        expect(hits[0].value.replace(/\D/g, "")).toBe("123456789012");
      }
    });

    it("matches accented Priority values regardless of case or accent form", () => {
      const stored = { ...JOSE, value: "José" };
      for (const input of ["Patient José here", "Patient JOSE here", "Patient josé here", "Patient JOSÉ here"]) {
        const hits = onlyPriority(paste(input, stored));
        expect(hits).toHaveLength(1);
        expect(hits[0].entityType).toBe("priority_item");
        expect(hits[0].value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()).toBe("JOSE");
      }
    });

    it("does not match a Priority value when a digit boundary continues the sequence", () => {
      const stored = { ...ACCOUNT, value: "1234567890" };
      expect(onlyPriority(paste("Account: 12345678901", stored))).toEqual([]);
      expect(onlyPriority(paste("Account: 1234567890", stored))).toHaveLength(1);
    });
  });
