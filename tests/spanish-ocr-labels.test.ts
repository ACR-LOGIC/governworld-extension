// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, expect, it } from "vitest";
import { detectSpanishLabelledFields } from "../src/document-pipeline/spanishLabels.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import { ocrUpscaleFactor } from "../src/document-pipeline/ocr.js";
import type { FindingCategory } from "../src/shared/types.js";

const ALL: FindingCategory[] = [
  "email", "phone", "ssn", "dob", "medical_record_number", "member_id",
  "npi", "dea", "mbi", "address", "payment_card", "secrets", "possible_name",
];

// Exact spa+eng OCR output for tests/fixtures/photo-spanish.png (measured
// with the vendored traineddata; scripts/verify-offline-ocr.mjs re-checks
// the image itself). Before this fix the document path found only
// email/phone/ssn (3 of 8) on this text; English labels found 8 of 8.
const ES_OCR = `SERVICIOS DE SALUD ACME
RESUMEN DE INGRESO DEL PACIENTE
Nombre del paciente: José Hernández
Fecha de nacimiento: 14/03/1975
Correo electrónico: jose.hernandez@example.test
Teléfono: 210-555-0147
Número de miembro: 4471-8820-33
Número de seguro social: 219-09-9999
Diagnóstico: diabetes tipo 2
Dirección: 123 Calle Principal, San Antonio`;

describe("Spanish OCR label detection (document pipeline)", () => {
  it("finds every label-bound field on a perfectly OCR'd Spanish page", () => {
    const lines = ES_OCR.split("\n");
    const tokens = lines.flatMap((line, li) =>
      line.split(" ").map((w, wi) => ({
        text: w,
        confidence: 95,
        lineIndex: li,
        bbox: { x: wi * 100, y: li * 40, width: 90, height: 30 },
      }))
    );
    const findings = findingsFromOcrPages(
      [{ pageIndex: 0, widthPx: 1240, heightPx: 1754, tokens, fullText: ES_OCR }],
      ALL
    );
    const byCategory = new Map(findings.map((f) => [f.category, f]));
    for (const category of [
      "possible_name", "dob", "email", "phone", "member_id", "ssn",
      "medical_record_number", "address",
    ] as const) {
      expect(byCategory.has(category), `missing ${category}`).toBe(true);
    }
    expect(findings.length).toBeGreaterThanOrEqual(8);
  });

  it("extracts the exact Spanish-labelled values", () => {
    const hits = detectSpanishLabelledFields(ES_OCR, ALL);
    const values = hits.map((h) => `${h.category}=${h.value}`);
    expect(values).toContain("possible_name=José Hernández");
    expect(values).toContain("dob=14/03/1975");
    expect(values).toContain("member_id=4471-8820-33");
    expect(values).toContain("medical_record_number=diabetes tipo 2");
    expect(values).toContain("address=123 Calle Principal, San Antonio");
    for (const h of hits) expect(ES_OCR.slice(h.start, h.end)).toBe(h.value);
  });

  it("still matches when OCR drops the diacritics from labels", () => {
    const stripped = ES_OCR.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const values = detectSpanishLabelledFields(stripped, ALL).map(
      (h) => `${h.category}=${h.value}`
    );
    expect(values).toContain("possible_name=Jose Hernandez");
    expect(values).toContain("dob=14/03/1975");
    expect(values).toContain("member_id=4471-8820-33");
    expect(values).toContain("medical_record_number=diabetes tipo 2");
    expect(values).toContain("address=123 Calle Principal, San Antonio");
  });

  it("covers MRN, bare SSN cue, Spanish month DOB, and medication labels", () => {
    const text = [
      "Número de expediente: AX-9921",
      "Número de seguro social: 219099999",
      "Fecha de nacimiento: 14 de marzo de 1975",
      "Medicamentos: metformina 500 mg, lisinopril",
      "Paciente: María de la Cruz",
    ].join("\n");
    const values = detectSpanishLabelledFields(text, ALL).map(
      (h) => `${h.category}=${h.value}`
    );
    expect(values).toContain("medical_record_number=AX-9921");
    expect(values).toContain("ssn=219099999");
    expect(values).toContain("dob=14 de marzo de 1975");
    expect(values).toContain("medical_record_number=metformina 500 mg");
    expect(values).toContain("possible_name=María de la Cruz");
  });

  it("produces nothing on ordinary Spanish prose or status values", () => {
    const prose = [
      "El paciente llegó temprano y la dirección del hospital es conocida.",
      "Nombre del paciente: desconocido",
      "Dirección: pendiente",
      "Diagnóstico: ninguno",
      "La fecha de la cita es el 14/03/2026 y el número de personas es 4471.",
      "Calle Principal es una calle tranquila del barrio.",
    ].join("\n");
    expect(detectSpanishLabelledFields(prose, ALL)).toEqual([]);
  });

  it("respects disabled categories", () => {
    expect(detectSpanishLabelledFields(ES_OCR, ["email"])).toEqual([]);
  });
});

describe("ocrUpscaleFactor", () => {
  it("upscales narrow pages 2x, leaves wide pages alone, caps pixels", () => {
    expect(ocrUpscaleFactor(434, 614)).toBe(2); // small phone image
    expect(ocrUpscaleFactor(620, 877)).toBe(2);
    expect(ocrUpscaleFactor(1240, 1754)).toBe(2); // 150dpi letter render
    expect(ocrUpscaleFactor(2000, 2800)).toBe(1);
    expect(ocrUpscaleFactor(2480, 3508)).toBe(1); // 300dpi scan
    // Tall narrow page: pixel cap binds below 2.
    const f = ocrUpscaleFactor(1000, 10000);
    expect(f).toBeGreaterThan(1);
    expect(f).toBeLessThan(2);
    expect(1000 * f * (10000 * f)).toBeLessThanOrEqual(16_000_001);
    expect(ocrUpscaleFactor(0, 100)).toBe(1);
  });
});
