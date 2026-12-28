// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMessage, chunkFindingsByByteBudget as chunkFromMessages, DEFAULT_FINDINGS_CHUNK_BYTES as DEFAULT_FROM_MESSAGES } from "../src/shared/messages.js";
import { validateContentMessage } from "../src/content/messageValidation.js";
import { chunkFindingsByByteBudget, DEFAULT_FINDINGS_CHUNK_BYTES } from "../src/shared/messageValidationCore.js";
import type { Finding, ManualRedactLabels } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const SETTINGS = {
  enabledCategories: ["email", "ssn"],
  maxVisibleChars: 100_000,
  maxNodeChars: 5_000,
  maskPlaceholders: true,
  sessionTimeoutMs: 900_000,
};

const LABELS: ManualRedactLabels = {
  title: "Cover sections",
  instructions: "Drag to draw a cover. Nothing is saved.",
  apply: "Apply covers",
  cancel: "Cancel",
  coverSelection: "Cover selection",
  removeCover: "Remove cover",
  coverCount: "{count} cover(s)",
  noSelection: "Select text first.",
  addText: "Add text",
  textPlaceholder: "Optional text",
  fontSize: "Font size",
  alignment: "Alignment",
  alignCenter: "Center",
  alignSide: "Side",
};

function sampleFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "f1",
    category: "email",
    confidence: 0.92,
    source: "local-rules",
    preview: "j***@example.com",
    nodeId: "seg_0",
    startOffset: 0,
    endOffset: 16,
    rects: [{ x: 0, y: 0, width: 100, height: 20 }],
    selected: true,
    ...overrides,
  };
}

/** Every payload here must produce a byte-identical result from both validators. */
const EQUIVALENT_PAYLOADS: Array<[string, unknown]> = [
  // SCAN_PAGE
  ["SCAN_PAGE valid", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: SETTINGS }],
  ["SCAN_PAGE cloud + profiles", { type: "SCAN_PAGE", requestId: "r1", mode: "cloud", sessionId: "s1", settings: SETTINGS, selectedProfileIds: ["p1", "p2"] }],
  ["SCAN_PAGE profiles truncated to 50", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: SETTINGS, selectedProfileIds: Array.from({ length: 80 }, (_, i) => `p${i}`) }],
  ["SCAN_PAGE bad mode", { type: "SCAN_PAGE", requestId: "r1", mode: "sideways", sessionId: "s1", settings: SETTINGS }],
  ["SCAN_PAGE missing sessionId", { type: "SCAN_PAGE", requestId: "r1", mode: "local", settings: SETTINGS }],
  ["SCAN_PAGE empty sessionId", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "", settings: SETTINGS }],
  ["SCAN_PAGE settings missing maskPlaceholders", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { enabledCategories: ["email"], maxVisibleChars: 1, maxNodeChars: 1, sessionTimeoutMs: 0 } }],
  ["SCAN_PAGE settings bad category", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, enabledCategories: ["not-a-category"] } }],
  ["SCAN_PAGE settings bad clinicMode", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, clinicMode: "dermatology" } }],
  ["SCAN_PAGE settings good clinicMode + thresholds", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, clinicMode: "pediatrics", confidenceThresholds: { email: 0.5 } } }],
  ["SCAN_PAGE settings threshold out of range", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, confidenceThresholds: { email: 1.5 } } }],
  ["SCAN_PAGE settings priorityItems valid", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, priorityItemsEnabled: true, priorityItems: [{ id: "a", label: "Mine", value: "123-45-6789", enabled: true, matchMode: "exact", action: "mask" }] } }],
  ["SCAN_PAGE settings priorityItems malformed", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, priorityItems: [{ id: "a", label: "Mine", value: "x", enabled: true, matchMode: "fuzzy", action: "mask" }] } }],
  ["SCAN_PAGE settings windowChars too small", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: { ...SETTINGS, windowChars: 50 } }],
  ["SCAN_PAGE selectedProfileIds not strings", { type: "SCAN_PAGE", requestId: "r1", mode: "local", sessionId: "s1", settings: SETTINGS, selectedProfileIds: [1, 2] }],
  // NAVIGATION_RESCAN
  ["NAVIGATION_RESCAN valid", { type: "NAVIGATION_RESCAN", requestId: "r1", mode: "local", url: "https://example.com/a", settings: SETTINGS }],
  ["NAVIGATION_RESCAN url too long", { type: "NAVIGATION_RESCAN", requestId: "r1", mode: "local", url: `https://example.com/${"a".repeat(2048)}`, settings: SETTINGS }],
  ["NAVIGATION_RESCAN empty url", { type: "NAVIGATION_RESCAN", requestId: "r1", mode: "local", url: "", settings: SETTINGS }],
  ["NAVIGATION_RESCAN bad settings", { type: "NAVIGATION_RESCAN", requestId: "r1", mode: "local", url: "https://example.com/", settings: null }],
  // NAVIGATION_CLEAR
  ["NAVIGATION_CLEAR valid", { type: "NAVIGATION_CLEAR", requestId: "r1", url: "https://example.com/a" }],
  ["NAVIGATION_CLEAR empty url", { type: "NAVIGATION_CLEAR", requestId: "r1", url: "" }],
  ["NAVIGATION_CLEAR url too long", { type: "NAVIGATION_CLEAR", requestId: "r1", url: `https://example.com/${"a".repeat(2048)}` }],
  ["NAVIGATION_CLEAR missing url", { type: "NAVIGATION_CLEAR", requestId: "r1" }],
  // APPLY_MASKS / COPY_REDACTED_TEXT / REMOVE_MASKS
  ["APPLY_MASKS valid", { type: "APPLY_MASKS", requestId: "r1", sessionId: "s1", findingIds: ["f1", "f2"] }],
  ["APPLY_MASKS findingIds not array", { type: "APPLY_MASKS", requestId: "r1", sessionId: "s1", findingIds: "f1" }],
  ["COPY_REDACTED_TEXT valid", { type: "COPY_REDACTED_TEXT", requestId: "r1", sessionId: "s1", findingIds: [] }],
  ["COPY_REDACTED_TEXT missing sessionId", { type: "COPY_REDACTED_TEXT", requestId: "r1", findingIds: [] }],
  ["REMOVE_MASKS valid", { type: "REMOVE_MASKS", requestId: "r1", sessionId: "s1" }],
  ["REMOVE_MASKS sessionId wrong type", { type: "REMOVE_MASKS", requestId: "r1", sessionId: 42 }],
  // CONTEXT_REDACT_SELECTION / CONTEXT_MASK_SELECTION
  ["CONTEXT_REDACT_SELECTION bare", { type: "CONTEXT_REDACT_SELECTION", requestId: "r1" }],
  ["CONTEXT_REDACT_SELECTION with text+settings", { type: "CONTEXT_REDACT_SELECTION", requestId: "r1", selectionText: "hello", settings: SETTINGS }],
  ["CONTEXT_REDACT_SELECTION selectionText wrong type", { type: "CONTEXT_REDACT_SELECTION", requestId: "r1", selectionText: 7 }],
  ["CONTEXT_MASK_SELECTION bad settings", { type: "CONTEXT_MASK_SELECTION", requestId: "r1", settings: { enabledCategories: "email" } }],
  ["CONTEXT_MASK_SELECTION valid", { type: "CONTEXT_MASK_SELECTION", requestId: "r1", settings: SETTINGS }],
  // MANUAL_REDACT_START
  ["MANUAL_REDACT_START valid", { type: "MANUAL_REDACT_START", requestId: "r1", labels: LABELS }],
  ["MANUAL_REDACT_START partial labels", { type: "MANUAL_REDACT_START", requestId: "r1", labels: { title: "x" } }],
  ["MANUAL_REDACT_START label too long", { type: "MANUAL_REDACT_START", requestId: "r1", labels: { ...LABELS, title: "x".repeat(301) } }],
  ["MANUAL_REDACT_START labels missing", { type: "MANUAL_REDACT_START", requestId: "r1" }],
  // CONTENT_SHOW_TOAST
  ["CONTENT_SHOW_TOAST minimal", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There" }],
  ["CONTENT_SHOW_TOAST full", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There", level: "warning", durationMs: 5000, actionLabel: "Undo" }],
  ["CONTENT_SHOW_TOAST empty title", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "", message: "There" }],
  ["CONTENT_SHOW_TOAST title too long", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "x".repeat(201), message: "There" }],
  ["CONTENT_SHOW_TOAST message too long", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "x".repeat(501) }],
  ["CONTENT_SHOW_TOAST bad level", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There", level: "fatal" }],
  ["CONTENT_SHOW_TOAST duration too short", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There", durationMs: 100 }],
  ["CONTENT_SHOW_TOAST duration NaN", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There", durationMs: Number.NaN }],
  ["CONTENT_SHOW_TOAST actionLabel too long", { type: "CONTENT_SHOW_TOAST", requestId: "r1", title: "Hi", message: "There", actionLabel: "x".repeat(51) }],
  // SCAN_PAGE_VISUAL_RESULT
  ["SCAN_PAGE_VISUAL_RESULT valid", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: [sampleFinding()] }],
  ["SCAN_PAGE_VISUAL_RESULT empty findings", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: [] }],
  ["SCAN_PAGE_VISUAL_RESULT extra finding fields stripped", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: [sampleFinding({ rawValue: "jane.doe@example.com", evil: true })] }],
  ["SCAN_PAGE_VISUAL_RESULT unmasked preview rejected", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: [sampleFinding({ preview: "jane.doe@example.com" })] }],
  ["SCAN_PAGE_VISUAL_RESULT bad category", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: [sampleFinding({ category: "not-a-category" })] }],
  ["SCAN_PAGE_VISUAL_RESULT findings not array", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", sourceId: "img1", findings: {} }],
  ["SCAN_PAGE_VISUAL_RESULT missing sourceId", { type: "SCAN_PAGE_VISUAL_RESULT", requestId: "r1", sessionId: "s1", findings: [] }],
  // Shared pre-checks
  ["missing requestId", { type: "REMOVE_MASKS", sessionId: "s1" }],
  ["requestId with illegal chars", { type: "REMOVE_MASKS", requestId: "r 1!", sessionId: "s1" }],
  ["requestId too long", { type: "REMOVE_MASKS", requestId: "r".repeat(65), sessionId: "s1" }],
  ["oversized message", { type: "CONTEXT_REDACT_SELECTION", requestId: "r1", selectionText: "x".repeat(70 * 1024) }],
];

describe("validateContentMessage equivalence with validateMessage", () => {
  it.each(EQUIVALENT_PAYLOADS)("%s: identical result", (_name, payload) => {
    expect(validateContentMessage(payload)).toEqual(validateMessage(payload));
  });

  it("rejects non-objects identically", () => {
    for (const raw of [null, undefined, 42, "SCAN_PAGE", [], true]) {
      expect(validateContentMessage(raw)).toEqual(validateMessage(raw));
      expect(validateContentMessage(raw).ok).toBe(false);
    }
  });

  it("rejects unknown types with the same error as the full validator", () => {
    for (const raw of [
      { type: "TOTALLY_MADE_UP", requestId: "r1" },
      { type: 42, requestId: "r1" },
      { requestId: "r1" },
    ]) {
      expect(validateContentMessage(raw)).toEqual(validateMessage(raw));
      expect(validateContentMessage(raw).ok).toBe(false);
    }
  });

  it("fails closed on known types the content script does not receive", () => {
    // Valid for the full validator (or intercepted pre-validation in
    // content.ts), but the content subset must never accept them: before
    // this split they reached the switch default ("Unsupported content
    // message"); now they are rejected at validation. Either way, fail closed.
    for (const type of [
      "POPUP_SCAN",
      "SCAN_RESULT",
      "SCAN_RESULT_CHUNK",
      "COPY_REDACTED_TEXT_RESULT",
      "CONTENT_GET_MEDICAL_PACKS",
      "POPUP_STATE",
      "PING",
      "FINDING_ACTION_VALUE",
      "SCAN_FOR_NAMES_PASS",
      "PRIORITY_ITEMS_SESSION_CHANGED",
    ]) {
      const result = validateContentMessage({ type, requestId: "r1" });
      expect(result.ok, type).toBe(false);
      if (!result.ok) expect(result.error).toBe(`Unknown message type: ${type}`);
    }
  });

  it("covers exactly the types in the content.ts onMessage switch", () => {
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    const validator = readFileSync(join(extRoot, "src/content/messageValidation.ts"), "utf8");
    const switchCases = new Set([...content.matchAll(/case "([A-Z_]+)":/g)].map((m) => m[1]));
    const subsetBlock = validator.slice(validator.indexOf("CONTENT_MESSAGE_TYPES"));
    const subsetTypes = new Set(
      [...subsetBlock.slice(0, subsetBlock.indexOf("]);")).matchAll(/"([A-Z_]+)"/g)].map((m) => m[1])
    );
    expect(subsetTypes).toEqual(switchCases);
    expect(subsetTypes.size).toBe(11);
  });

  it("content script no longer imports the full validator module", () => {
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    expect(content).not.toContain("shared/messages");
    expect(content).toContain("validateContentMessage");
  });

  it("chunking helpers are the same implementation via both import paths", () => {
    expect(DEFAULT_FINDINGS_CHUNK_BYTES).toBe(DEFAULT_FROM_MESSAGES);
    const findings = Array.from({ length: 40 }, (_, i) =>
      sampleFinding({ id: `f${i}`, contextPreview: "*".repeat(400) })
    ) as unknown as Finding[];
    expect(chunkFindingsByByteBudget(findings)).toEqual(chunkFromMessages(findings));
    expect(chunkFindingsByByteBudget(findings, 1024)).toEqual(chunkFromMessages(findings, 1024));
    expect(chunkFindingsByByteBudget([])).toEqual([[]].slice(0, 1).map(() => []));
  });
});
