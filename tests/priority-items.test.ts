import { describe, expect, it } from "vitest";
import { detectPriorityItems } from "../src/shared/priorityItems.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult, OcrToken } from "../src/document-pipeline/ocr.js";

describe("local Priority Items detector", () => {
  it("matches exact values with case and whitespace normalization", () => {
    const hits = detectPriorityItems("Client:   ACME-42", [{
      id: "p1", label: "Account", value: "acme-42", enabled: true, matchMode: "exact", action: "mask",
    }]);
    expect(hits).toHaveLength(1);
    expect(hits[0].value).toBe("ACME-42");
    expect(hits[0].priorityAction).toBe("mask");
  });

  it("does not match an exact value inside a larger identifier", () => {
    const hits = detectPriorityItems("ACME-420", [{
      id: "p1", label: "Account", value: "ACME-42", enabled: true, matchMode: "exact", action: "mask",
    }]);
    expect(hits).toEqual([]);
  });

  it("keeps partial matching explicit and boundary-safe", () => {
    const item = { id: "p1", label: "Reference", value: "ABC", enabled: true, matchMode: "partial" as const, action: "review" as const };
    expect(detectPriorityItems("case ABC-123", [item])).toHaveLength(1);
    expect(detectPriorityItems("XABC-123", [item])).toEqual([]);
    expect(detectPriorityItems("AB", [item])).toEqual([]);
  });

  it("ignores inactive entries", () => {
    expect(detectPriorityItems("SECRET", [{
      id: "p1", label: "Secret", value: "SECRET", enabled: false, matchMode: "exact", action: "mask",
    }])).toEqual([]);
  });

  it("runs inside the document OCR finding model and preserves the configured action", () => {
    const tokens: OcrToken[] = [
      { text: "Account", confidence: 98, lineIndex: 0, bbox: { x: 0, y: 0, width: 60, height: 16 } },
      { text: "SECRET-42", confidence: 98, lineIndex: 0, bbox: { x: 70, y: 0, width: 90, height: 16 } },
    ];
    const page: OcrPageResult = {
      pageIndex: 0,
      widthPx: 800,
      heightPx: 1000,
      tokens,
      fullText: "Account SECRET-42",
    };
    const findings = findingsFromOcrPages([page], [], undefined, {
      priorityItems: [{ id: "p1", label: "Account", value: "SECRET-42", enabled: true, matchMode: "exact", action: "mask" }],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].entityType).toBe("priority_item");
    expect(findings[0].policyAction).toBe("redact");
    expect(findings[0].selected).toBe(true);
  });
});

