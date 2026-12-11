// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { RawMatch } from "../detect.js";

/**
 * Unicode-aware name detection (Priority 0 — Item 6).
 *
 * Uses Unicode property escapes (`\p{Lu}`, `\p{L}`, `\p{M}`) with the `u` flag
 * instead of ASCII-only `[A-Z][a-zA-Z]` assumptions so international names with
 * accents, diacritics, and non-ASCII Latin letters (e.g., José, Hernández,
 * Peña, Müller, François, Łukasz) are accurately detected.
 */

const NAME_LABEL_WORDS =
  "(?:possible\\s+name|name\\s+of\\s+(?:the\\s+)?(?:patient|client|customer|employee|member)|(?:full\\s+)?legal\\s+name|patient(?:\\s+name)?|member(?:\\s+name)?|full\\s+name|name|provider(?:\\s+name)?|employee(?:\\s+name)?|customer(?:\\s+name)?|client(?:\\s+name)?|contact(?:\\s+name)?|attending\\s+(?:physician|provider)|referring\\s+(?:physician|provider)|physician|doctor|clinician|guardian(?:\\s+name)?|subscriber(?:\\s+name)?|insured(?:\\s+name)?|author|signed\\s+by)";

/**
 * A label followed by its separator. The separator set includes a line break
 * (`\r` / `\n`): the content script joins one text node per segment with
 * "\n", so a label in one table cell and its value in the next arrive as
 * adjacent lines ("Patient name\nJane Doe"), not "Patient name: Jane Doe".
 * Without the line break here, table-form records — the shape real EHR
 * pages use — never produced a possible_name finding at all.
 */
// Separator between label and value: punctuation ("Name: X", "Name = X"),
// a tab or 2+ spaces (columnar document/OCR layout, "Name    X"), or a line
// break (label cell and value cell arrive as adjacent lines). A single space
// is deliberately NOT a separator: "patient Maria arrived" is prose, and the
// single-token fallback would flag prose words after every label word.
const NAME_LABEL_SEPARATOR = "(?:[ \\t]*[:.\\-=|][ \\t]*|\\t[ \\t]*|[ \\t]{2,}|(?:[ \\t]*\\r?\\n)+[ \\t]*)";
export const NAME_LABEL_RE = new RegExp(
  `(?<=^|\\n)\\b${NAME_LABEL_WORDS}${NAME_LABEL_SEPARATOR}(?=\\S)|(?<![\\w])\\b${NAME_LABEL_WORDS}${NAME_LABEL_SEPARATOR}(?=\\S)`,
  "gi",
);

const INTL_HONORIFIC_PART = "(?:(?:Dr|Mr|Mrs|Ms|Mx|Prof|Sr|Sra|Srta|M|Mme|Mlle)\\.?\\s+)";
const NAME_PARTICLE = "(?:(?:de|del|la|las|los|y|van|von|der|den|da|das|do|dos|di|du|le|al|bin|ibn)\\s+)*";
const UNICODE_NAME_TOKEN = "[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]{0,30}";
const NAME_SUFFIX_PART = "(?:,?\\s+(?:Jr|Sr|II|III|IV|MD|DO|NP|PA|RN|PhD|MBBS|FACP|PharmD)\\.?)?";

/**
 * Multi-word Unicode name matcher (2 to 4 capitalized tokens with optional
 * honorifics, particles, and clinical/generational suffixes).
 *
 * Uses Unicode-aware lookaround `(?<![\\p{L}\\p{M}\\d])` and `(?![\\p{L}\\p{M}\\d])`
 * because standard ASCII `\\b` does not treat non-ASCII letters (such as Ł, É, ñ) as word characters.
 */
export const NAME_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\d])(?:${INTL_HONORIFIC_PART})?([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*(?:[ \\t]+${NAME_PARTICLE}[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*){1,3}${NAME_SUFFIX_PART})(?![\\p{L}\\p{M}\\d])`,
  "u",
);

/**
 * Labelled-value variant of NAME_RE whose token separator may cross ONE line
 * break: document OCR and page segment joining split a wrapped full name as
 * "Name: Carlos\nTorres" (or label/value/name over three lines). Without this
 * the labelled path saw only the first line and emitted the single first name
 * "Carlos" — the surname stayed visible (V3). The blank-line truncation in
 * detectNames keeps the match from reaching into the next paragraph.
 */
export const LABELLED_NAME_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\d])(?:${INTL_HONORIFIC_PART})?([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*(?:(?:[ \\t]+|[ \\t]*\\r?\\n[ \\t]*)${NAME_PARTICLE}[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*){1,3}${NAME_SUFFIX_PART})(?![\\p{L}\\p{M}\\d])`,
  "u",
);

/** Inverted labelled value: "Name: Torres, Carlos" (surname first). */
const INVERTED_LABELLED_NAME_RE = new RegExp(
  `^([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]{1,28}),[ \\t]+([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]{1,28})(?:[ \\t]+([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]{1,28}))?`,
  "u",
);

/**
 * Tokens that make a labelled candidate a place/placeholder, not a person
 * ("Client name: General Hospital", "Name: Unknown"). Widening the label set
 * must not blanket-mask common capitalized words, so any candidate carrying
 * one of these tokens is rejected outright.
 */
const GENERIC_LABEL_VALUE_TOKENS = new Set([
  "THE", "GENERAL", "HOSPITAL", "MEDICAL", "CENTER", "CENTRE", "CLINIC",
  "HEALTH", "SYSTEM", "UNIVERSITY", "COLLEGE", "SCHOOL", "UNKNOWN",
  "PENDING", "NONE", "NOT", "SPECIFIED", "REQUIRED", "OPTIONAL", "SELECT",
  "ACTIVE", "INACTIVE", "VERIFIED", "COMPLETE", "COMPLETED", "STATUS",
  "SUMMARY", "REPORT", "RECORD", "ACCOUNT", "PROFILE", "DETAILS",
  "DATE", "TIME", "ADDRESS", "PHONE", "EMAIL", "NAME", "PATIENT", "MEMBER",
  "FIRST", "LAST", "USER", "YOUR", "ENTER", "FIELD", "ONE", "ATTENDING",
  "PHYSICIAN", "PROVIDER", "DOCTOR", "CLINICIAN",
]);

function hasGenericLabelValueToken(value: string): boolean {
  return value
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean)
    .some((tok) =>
      GENERIC_LABEL_VALUE_TOKENS.has(
        tok.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()
      )
    );
}

/**
 * Single-token Unicode name matcher for labeled fields where a single given
 * name or surname with diacritics/non-ASCII letters (e.g., "Name: José",
 * "Surname: Hernández", "Patient: Peña", "Doctor: Müller", "Client: François",
 * "Employee: Łukasz") or an honorific-prefixed single surname ("Dr. Müller")
 * is provided.
 */
export const SINGLE_UNICODE_NAME_RE = new RegExp(
  `^(?:${INTL_HONORIFIC_PART}${UNICODE_NAME_TOKEN}|${UNICODE_NAME_TOKEN})(?![\\p{L}\\p{M}\\d])`,
  "u",
);

/**
 * A name in prose directly followed by a parenthetical clinical/identity
 * qualifier ("José Hernández (DOB ...; MRN ...)").
 */
export const NAME_BEFORE_IDENTIFIER_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\d])(?:(?:Dr|Mr|Mrs|Ms|Prof)\\.?\\s+)?([\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*(?:[ \\t]+${NAME_PARTICLE}[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}.'’-]*){1,3}(?:,?\\s+(?:Jr|Sr|II|III|IV)\\.?)?)[ \\t]*\\((?=\\s*(?:DOB|MRN|Date of Birth|date of birth|Member ID|member id|Provider NPI|NPI|DEA|SSN|ITIN|Patient ID|PAT-ID)\\b)`,
  "gu",
);

export const GENERIC_NAME_LABELS = new Set([
  "first name",
  "last name",
  "user name",
  "enter name",
  "your name",
  "medical record number",
  "medical record",
  "date of birth",
  "patient id",
  "member id",
  "chart number",
  "attending physician",
  "referring physician",
  "admitting physician",
  "primary care physician",
  "clinical note",
  "progress note",
  "intake note",
  "discharge summary",
  "history and physical",
  "chief complaint",
  "assessment and plan",
  "past medical history",
  "review of systems",
  "vital signs",
  "medication administration record",
  "lab results",
  "radiology report",
  "emergency department",
  "operating room",
  "intensive care unit",
  "general hospital",
  "medical center",
  "health system",
  "clinic note",
  "nursing note",
  "consult note",
  "operative report",
  "pathology report",
  "diagnostic report",
  "cardiology report",
  "physician notes",
  "patient chart",
  "medical history",
  "treatment plan",
  "discharge instructions",
  "prescription order",
  "doctor notes",
  "intake form",
  "registration form",
  "consent form",
  "billing statement",
  "account summary",
  "encounter note",
  "case note",
  "summary note",
  "note summary",
  "required",
  "optional",
  "select one",
  "required field",
  "not specified",
  "unknown",
  "pending",
  "none",
]);

function hasNonAsciiUnicodeLetter(value: string): boolean {
  return /[^\x00-\x7F]/.test(value) && /[\p{L}\p{M}]/u.test(value);
}

export function detectNames(text: string): RawMatch[] {
  const out: RawMatch[] = [];
  for (const m of text.matchAll(NAME_LABEL_RE)) {
    const valueStart = m.index + m[0].length;
    const rest = text.slice(valueStart, Math.min(text.length, valueStart + 90));
    const lineEnd = rest.search(/[\r\n]/);
    const lineSlice = lineEnd === -1 ? rest : rest.slice(0, lineEnd);
    // The labelled value may wrap onto the next line ("Name: Carlos\nTorres")
    // but never across a blank line into the next paragraph/field block.
    const blankLineAt = rest.search(/\r?\n[ \t]*\r?\n/);
    const valueWindow = blankLineAt === -1 ? rest : rest.slice(0, blankLineAt);
    const newlineSeparated = /[\r\n]/.test(m[0]);

    // Inverted surname-first value ("Name: Torres, Carlos") — the plain
    // multi-token matcher stops at the comma and left only "Torres" visible
    // as a single name (V3). Label context makes this deterministic.
    const inverted = lineSlice.match(INVERTED_LABELLED_NAME_RE);
    if (inverted && !hasGenericLabelValueToken(inverted[0])) {
      out.push({
        category: "possible_name",
        confidence: 0.6,
        value: inverted[0],
        start: valueStart,
        end: valueStart + inverted[0].length,
        entityType: "patient_name",
      });
      continue;
    }

    let nameMatch = valueWindow.match(LABELLED_NAME_RE);
    if (nameMatch) {
      const matchIndex = nameMatch.index ?? 0;
      // A match that starts on a later line is only the labelled value when
      // the first line is empty or a placeholder ("Name: Unknown\nCarlos
      // Torres"); otherwise it is the next field's/prose's capitalized words
      // and must not be claimed for this label.
      const firstLine = lineSlice.trim().toLowerCase();
      const firstLineIsPlaceholder =
        firstLine.length === 0 || GENERIC_NAME_LABELS.has(firstLine);
      if (lineEnd !== -1 && matchIndex > lineEnd && !firstLineIsPlaceholder) {
        nameMatch = lineSlice.match(NAME_RE);
      }
      if (nameMatch) {
        // Crossing a line break is only for completing a wrapped name: if
        // two or more tokens already sit before the break, the name is
        // complete and the next line is the next field ("John Doe\nLast
        // Name: Smith", "Robert Smith\nAttending Physician | ..."). If one
        // token sits before the break but the next line opens with an
        // honorific or a field label, it is a new field, not a surname
        // ("Name: Qwertyuiop\nDr. José Hernández").
        const nlAt = nameMatch[0].search(/\r?\n/);
        if (nlAt > 0) {
          const beforeBreak = nameMatch[0].slice(0, nlAt).trim();
          const afterBreak = nameMatch[0].slice(nlAt).replace(/^[\r\n \t]+/, "");
          const beforeTokens = beforeBreak.split(/\s+/).filter(Boolean).length;
          const nextLineIsField =
            /^(?:Dr|Mr|Mrs|Ms|Mx|Prof|Sr|Sra|Srta)\.?\s/.test(afterBreak) ||
            /^[\p{L}][\p{L} ]{1,30}:/u.test(afterBreak);
          if (beforeTokens >= 2 || nextLineIsField) {
            const idx = nameMatch.index ?? 0;
            nameMatch = Object.assign([beforeBreak], { index: idx, input: valueWindow }) as RegExpMatchArray;
          }
        }
        // The multi-token matcher is greedy across the wrap: "Name: Carlos
        // Torres\nStatus: Active" would claim "Status" as a third name
        // token. Drop trailing generic/field-label tokens while a full
        // name remains; a candidate that is generic at two tokens is a
        // place/placeholder and is rejected whole.
        let candidate = nameMatch[0];
        for (;;) {
          const toks = [...candidate.matchAll(/[^\s]+/g)];
          if (toks.length <= 2) break;
          const last = toks[toks.length - 1];
          if (!hasGenericLabelValueToken(last[0])) break;
          candidate = candidate.slice(0, last.index).replace(/\s+$/, "");
        }
        if (hasGenericLabelValueToken(candidate)) {
          nameMatch = null;
        } else if (candidate !== nameMatch[0]) {
          const idx = nameMatch.index ?? 0;
          nameMatch = Object.assign([candidate], { index: idx, input: valueWindow }) as RegExpMatchArray;
        }
      }
    }
    // Newline-separated label/value (table cells, see NAME_LABEL_RE): the
    // label ends one line and the value starts the next. In that case require
    // a multi-word name. The single-token fallback would flag the first word
    // of whatever sentence follows the label ("Patient name\nThe clinic
    // opens…" -> "The"), so it stays available only when label and value
    // share a line ("Name: José", "Patient: Peña").
    if (!nameMatch && !newlineSeparated) {
      const singleMatch = lineSlice.match(SINGLE_UNICODE_NAME_RE);
      if (singleMatch) {
        const candidate = singleMatch[0];
        if (
          !GENERIC_NAME_LABELS.has(candidate.toLowerCase().trim()) &&
          !hasGenericLabelValueToken(candidate)
        ) {
          nameMatch = singleMatch;
        }
      }
    }
    if (!nameMatch) continue;
    const value = nameMatch[0];
    if (GENERIC_NAME_LABELS.has(value.toLowerCase().trim())) continue;
    const nameStart = nameMatch.index ?? 0;
    if (value.length < 2) continue;
    out.push({
      category: "possible_name",
      confidence: 0.52,
      value,
      start: valueStart + nameStart,
      end: valueStart + nameStart + value.length,
      entityType: "patient_name",
    });
  }

  // Tab-separated or multiline names after "Possible name"
  const POSS_TABLE_RE = /\b(?:Possible\s+name)\s*[:.\t\n]\s*([^\n\r]+)/gi;
  for (const m of text.matchAll(POSS_TABLE_RE)) {
    const rawLine = m[1];
    const parts = rawLine.split(/[\t|]/);
    for (const part of parts) {
      const trimmed = part.trim();
      const nMatch = trimmed.match(NAME_RE);
      if (nMatch && !GENERIC_NAME_LABELS.has(nMatch[0].toLowerCase())) {
        const offset = m.index + m[0].indexOf(nMatch[0]);
        if (offset >= 0) {
          out.push({
            category: "possible_name",
            confidence: 0.85,
            value: nMatch[0],
            start: offset,
            end: offset + nMatch[0].length,
            entityType: "patient_name",
          });
        }
      }
    }
  }

  for (const m of text.matchAll(NAME_BEFORE_IDENTIFIER_RE)) {
    const value = m[1];
    if (!value || GENERIC_NAME_LABELS.has(value.toLowerCase().trim())) continue;
    const isSingleWord = !/\s/.test(value.trim());
    if (isSingleWord && !hasNonAsciiUnicodeLetter(value)) continue;
    const leadingSpace = m[0].indexOf(value);
    out.push({
      category: "possible_name",
      confidence: 0.6,
      value,
      start: m.index + leadingSpace,
      end: m.index + leadingSpace + value.length,
      entityType: "patient_name",
    });
  }
  return out;
}
