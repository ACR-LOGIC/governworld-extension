// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import { pagesToPdf } from "../src/document-pipeline/render.js";

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0)
);

describe("PDF redaction metadata hygiene", () => {
  it("omits default pdf-lib producer strings and wall-clock timestamps", async () => {
    const pdfBytes = await pagesToPdf([{ pngBytes: PNG_1X1, widthPt: 612, heightPt: 792 }]);
    const rawLatin1 = Buffer.from(pdfBytes).toString("latin1");
    expect(rawLatin1).not.toContain("Hopding/pdf-lib");
    expect(rawLatin1).not.toContain("pdf-lib");
    expect(rawLatin1).not.toContain("/Producer");
    expect(rawLatin1).not.toContain("/CreationDate");

    const parsed = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    expect(parsed.getTitle()).toBeUndefined();
    expect(parsed.getAuthor()).toBeUndefined();
    expect(parsed.getSubject()).toBeUndefined();
    expect(parsed.getKeywords()).toBeUndefined();
    expect(parsed.getCreator()).toBeUndefined();
    expect(parsed.getProducer()).toBeUndefined();
    expect(parsed.getCreationDate()).toBeUndefined();
    expect(parsed.getModificationDate()).toBeUndefined();
  });
});
