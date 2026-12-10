import { describe, expect, it } from "vitest";
import { resolvePageWindow } from "../src/shared/docLimits.js";
import { validateMessage } from "../src/shared/messages.js";

describe("configurable document page windows", () => {
  it("supports each configured part size and preserves absolute page offsets", () => {
    expect(resolvePageWindow(95, 41, 20)).toMatchObject({ from: 41, to: 60, offset: 40, windowed: true });
    expect(resolvePageWindow(95, 41, 40)).toMatchObject({ from: 41, to: 80, offset: 40, windowed: true });
    expect(resolvePageWindow(95, 41, 60)).toMatchObject({ from: 41, to: 95, offset: 40, windowed: true });
    expect(resolvePageWindow(95, 41, 80)).toMatchObject({ from: 41, to: 95, offset: 40, windowed: true });
  });

  it("handles a non-divisible final part without claiming full coverage", () => {
    expect(resolvePageWindow(45, 41, 20)).toMatchObject({ from: 41, to: 45, offset: 40, windowed: true });
    expect(resolvePageWindow(45, 1, 45)).toMatchObject({ from: 1, to: 45, offset: 0, windowed: false });
  });

  it("validates the page budget at the message boundary", () => {
    const valid = validateMessage({
      type: "POPUP_DOC_PREVIEW",
      requestId: "req-1",
      fileKey: "doc-1",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      pageOffset: 40,
      totalPages: 95,
      pageChunkSize: 40,
    });
    expect(valid.ok).toBe(true);

    const invalid = validateMessage({
      type: "POPUP_DOC_PREVIEW",
      requestId: "req-1",
      fileKey: "doc-1",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      pageChunkSize: 30,
    });
    expect(invalid.ok).toBe(false);
  });
});
