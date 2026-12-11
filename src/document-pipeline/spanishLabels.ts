// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { RawMatch } from "../content/detect.js";
import type { FindingCategory } from "../shared/types.js";

/**
 * Spanish field labels for OCR'd documents.
 *
 * Measured gap: a Spanish intake page OCR'd perfectly (spa+eng) produced
 * only 3 of 8 findings — email, phone, and SSN, the three pattern-only
 * detectors. Every label-bound detector (name, date of birth, member ID,
 * address, diagnosis) keyed on English labels only, so "Nombre del
 * paciente:", "Fecha de nacimiento:", "Número de miembro:",
 * "Diagnóstico:", and "Dirección:" values stayed visible. The English
 * version of the same page produced 8 of 8.
 *
 * This lives in the document pipeline, not content/detect.ts: it serves the
 * OCR path, and content.js sits within ~200 bytes of its 350,000-byte gate.
 * Spanish labels on web pages are therefore still a gap (flagged, not
 * silently claimed). Labels are accent-optional (n[uú]mero, direcci[oó]n)
 * because OCR frequently drops diacritics even when it reads the value
 * exactly. Every rule stays label-bound like its English counterpart, so
 * ordinary Spanish prose produces nothing.
 */

const NAME_LABEL_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /(?:^|\n)[ \t]*(?:nombre(?:[ \t]+(?:completo|legal|del[ \t]+(?:paciente|cliente|empleado|asegurado|titular|miembro)))?|paciente|cliente|empleado|asegurado|titular|m[eé]dico|doctor|doctora)[ \t]*[:.\-=|][ \t]*(?=\S)/gi;
// Capitalized name tokens, Spanish particles allowed ("María de la Cruz").
const NAME_VALUE_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /^([\p{Lu}][\p{L}\p{M}.'’-]*(?:[ \t]+(?:(?:de|del|la|las|los|y)[ \t]+)*[\p{Lu}][\p{L}\p{M}.'’-]*)*)/u;
const GENERIC_NAME_VALUES = new Set([
  "desconocido", "desconocida", "pendiente", "ninguno", "ninguna", "no",
  "especificado", "especificada", "requerido", "opcional", "hospital",
  "clínica", "clinica", "centro", "médico", "medico", "general",
]);

const DOB_LABEL_RE =
   
  /(?:fecha[ \t]+de[ \t]+nacimiento|f\.?[ \t]*de[ \t]+nac\.?|nacido|nacida)[ \t]*[:.\-=]?[ \t]*/gi;
// DD/MM/YYYY (Spanish order), ISO, and "14 de marzo de 1975".
const DOB_VALUE_RE =
   
  /^(?:\d{1,2}[\/\-]\d{1,2}[\/\-](?:\d{4}|\d{2})|(?:19|20)\d{2}[\/\-]\d{1,2}[\/\-]\d{1,2}|\d{1,2}[ \t]+de[ \t]+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)[ \t]+de[ \t]+(?:19|20)\d{2})\b/i;

const MEMBER_LABEL_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /\b(?:n[uú]mero|id|identificaci[oó]n)[ \t]+(?:de[ \t]+|del[ \t]+)?(?:miembro|afiliado|afiliada|asegurado|asegurada|socio|socia|p[oó]liza|paciente)[ \t]*[:#\-]?[ \t]*(?=\S)/gi;
const MRN_LABEL_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /\b(?:n[uú]mero[ \t]+de[ \t]+(?:expediente|historia[ \t]+cl[ií]nica|registro[ \t]+m[eé]dico|cuenta(?:[ \t]+del[ \t]+paciente)?)|historia[ \t]+cl[ií]nica|expediente[ \t]+m[eé]dico)[ \t]*[:#\-]?[ \t]*(?=\S)/gi;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,20}/;

// Bare 9-digit SSN only with the Spanish cue (dashed form is pattern-caught).
const SSN_CUE_RE = /\bn[uú]mero[ \t]+de[ \t]+seguro[ \t]+social\b/i;
const SSN_BARE_RE = /\b(?!000|666|9\d\d)\d{3}(?!00)\d{2}(?!0000)\d{4}\b/g;

const ADDRESS_LABEL_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /(?:^|\n)[ \t]*(?:direcci[oó]n(?:[ \t]+(?:postal|de[ \t]+(?:casa|domicilio|residencia)))?|domicilio)[ \t]*[:.\-=][ \t]*(?=\S)/gi;
// Spanish street forms without a label: "123 Calle Principal",
// "Calle Principal 123" is left to the labelled rule (too prose-like bare).
const STREET_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /(?<![\dA-Za-z])\d{1,5}[ \t]+(?:Calle|Avenida|Av\.|Camino|Bulevar|Blvd\.|Carretera|Paseo)[ \t]+[\p{Lu}][\p{L}\p{M}.'-]*(?:[ \t]+[\p{Lu}][\p{L}\p{M}.'-]*){0,3}/gu;

const DIAGNOSIS_LABEL_RE =
  // eslint-disable-next-line security/detect-unsafe-regex
  /\b(?:diagn[oó]stico|historial[ \t]+m[eé]dico|antecedentes(?:[ \t]+m[eé]dicos)?|alergias|evaluaci[oó]n)[ \t]*[:.\-=][ \t]*(?=\S)/gi;
const MEDICATION_LABEL_RE =
   
  /\b(?:medicamentos|medicaci[oó]n|recetas?|tratamiento)[ \t]*[:.\-=][ \t]*(?=\S)/gi;

function lineRest(text: string, start: number, max = 200): string {
  const rest = text.slice(start, Math.min(text.length, start + max));
  const end = rest.search(/[\r\n]/);
  return end === -1 ? rest : rest.slice(0, end);
}

function identifierAfter(text: string, valueStart: number): RawMatch | null {
  const m = text.slice(valueStart, valueStart + 40).match(IDENTIFIER_RE);
  if (!m || !/\d/.test(m[0])) return null;
  if (/^\d+$/.test(m[0]) && m[0].length > 12) return null;
  return {
    category: "member_id",
    confidence: 0.78,
    value: m[0],
    start: valueStart,
    end: valueStart + m[0].length,
  };
}

/**
 * Spanish label-bound findings over OCR text, gated by the same enabled
 * categories as the English detectors. Caller merges with overlap checks.
 */
export function detectSpanishLabelledFields(
  text: string,
  enabledCategories: readonly FindingCategory[]
): RawMatch[] {
  const out: RawMatch[] = [];
  const enabled = (c: FindingCategory) => enabledCategories.includes(c);

  if (enabled("possible_name")) {
    for (const m of text.matchAll(NAME_LABEL_RE)) {
      const valueStart = m.index + m[0].length;
      const vm = lineRest(text, valueStart, 90).match(NAME_VALUE_RE);
      if (!vm) continue;
      const value = vm[1].trim();
      const tokens = value.toLowerCase().split(/\s+/);
      if (tokens.some((t) => GENERIC_NAME_VALUES.has(t))) continue;
      out.push({
        category: "possible_name",
        confidence: 0.82,
        value,
        start: valueStart,
        end: valueStart + value.length,
      });
    }
  }

  if (enabled("dob")) {
    for (const m of text.matchAll(DOB_LABEL_RE)) {
      const valueStart = m.index + m[0].length;
      const vm = text.slice(valueStart, valueStart + 40).match(DOB_VALUE_RE);
      if (!vm) continue;
      out.push({
        category: "dob",
        confidence: 0.8,
        value: vm[0],
        start: valueStart,
        end: valueStart + vm[0].length,
        entityType: "dob",
      });
    }
  }

  if (enabled("member_id")) {
    for (const m of text.matchAll(MEMBER_LABEL_RE)) {
      const hit = identifierAfter(text, m.index + m[0].length);
      if (hit) out.push(hit);
    }
  }

  if (enabled("medical_record_number")) {
    for (const m of text.matchAll(MRN_LABEL_RE)) {
      const hit = identifierAfter(text, m.index + m[0].length);
      if (hit) out.push({ ...hit, category: "medical_record_number", entityType: "mrn" });
    }
    for (const [re, entityType] of [
      [DIAGNOSIS_LABEL_RE, "diagnosis"],
      [MEDICATION_LABEL_RE, "medication"],
    ] as const) {
      for (const m of text.matchAll(re)) {
        const valueStart = m.index + m[0].length;
        const line = lineRest(text, valueStart);
        for (const part of line.split(/,|;/)) {
          const cleaned = part.replace(/^[\s•\-]+|[\s.]+$/g, "");
          if (cleaned.length < 3) continue;
          const lower = cleaned.toLowerCase();
          if (["ninguno", "ninguna", "ningún", "desconocido", "n/a", "no"].includes(lower)) continue;
          const rel = line.indexOf(cleaned);
          if (rel < 0) continue;
          out.push({
            category: "medical_record_number",
            confidence: 0.88,
            value: cleaned,
            start: valueStart + rel,
            end: valueStart + rel + cleaned.length,
            entityType,
          });
        }
      }
    }
  }

  if (enabled("ssn")) {
    for (const m of text.matchAll(SSN_BARE_RE)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (!SSN_CUE_RE.test(before)) continue;
      out.push({
        category: "ssn",
        confidence: 0.85,
        value: m[0],
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }

  if (enabled("address")) {
    for (const m of text.matchAll(ADDRESS_LABEL_RE)) {
      const valueStart = m.index + m[0].length;
      const line = lineRest(text, valueStart, 140).replace(/[,.\s]+$/, "");
      // A labelled address value must carry a number ("Dirección: pendiente"
      // is a status, not an address).
      if (!/\d/.test(line) || line.length < 6) continue;
      out.push({
        category: "address",
        confidence: 0.78,
        value: line,
        start: valueStart,
        end: valueStart + line.length,
      });
    }
    for (const m of text.matchAll(STREET_RE)) {
      out.push({
        category: "address",
        confidence: 0.72,
        value: m[0],
        start: m.index,
        end: m.index + m[0].length,
      });
    }
  }

  return out;
}
