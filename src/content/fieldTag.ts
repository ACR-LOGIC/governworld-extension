// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { FindingCategory as Cat } from "../shared/types.js";

/**
 * Field-declared category tagging: a field label is a fast explicit signal
 * complementing content detection, never replacing it. Pure module: no
 * enabled-category, login, policy, or UI knowledge; wiring decides outcomes.
 * `signal` is always a normalized label/token from these tables, never raw
 * site text (labels can themselves contain sensitive data). Tables are
 * string-encoded to keep the content bundle inside its size gate.
 */
export type FieldTagConfidence = "high" | "medium" | "low";
export type FieldTagSource =
  | "autocomplete" | "type" | "name-id" | "placeholder" | "aria-label"
  | "label" | "title" | "data-attr";
export interface FieldTag {
  category: Cat;
  confidence: FieldTagConfidence;
  source: FieldTagSource;
  signal: string;
}
export interface FieldElementLike {
  getAttribute(name: string): string | null;
  name?: unknown; id?: unknown; type?: unknown; placeholder?: unknown;
  autocomplete?: unknown;
  dataset?: Record<string, unknown> | null;
  labels?: Iterable<{ textContent?: unknown }> | ArrayLike<{ textContent?: unknown }> | null;
  closest?: (selector: string) => { textContent?: unknown } | null;
  ownerDocument?: { getElementById?: (id: string) => { textContent?: unknown } | null } | null;
}

// code:category pairs; codes keep label tables short.
const CODE = new Map(
  "n:possible_name e:email p:phone a:address s:ssn d:dob c:payment_card m:medical_record_number i:member_id u:username b:bank_account f:financial x:secrets g:government_id"
    .split(" ").map((p) => p.split(":") as [string, Cat])
);
const catOf = (code: string): Cat => CODE.get(code) ?? (code as Cat);
// Closed exact-label vocabulary, accent-folded: code=label|label;code=...
// Driver's licence / government ID is its own category (government_id,
// generic, not Texas-only; Andres Dec 26). cc-csc/CVV and cc-exp: vetoed
// below, mismatch context only, never tag-only. Gender/free-text/password
// have no honest category and stay untagged (password vetoed).
// Patient ID -> member_id, matching content detection (Andres Dec 26);
// medical_record_number keeps MRN proper plus meds/diagnosis/allergies.
const LABEL_MAP = new Map<string, Cat>();
for (const part of (
  "n=name|first name|last name|full name|patient name|given name|family name|surname|emergency contact|emergency contact name|nombre|apellido|nombre completo;" +
  "e=email|e mail|email address|correo electronico|correo;" +
  "p=phone|phone number|telephone|mobile|cell|cell phone|cell number|emergency contact phone|telefono|numero de telefono|celular;" +
  "a=address|street address|direccion|domicilio|zip code|postal code|codigo postal|city|state|zip|postal|ciudad|estado;" +
  "s=ssn|social security|social security number|seguro social|numero de seguro social;" +
  "d=dob|date of birth|birth date|birthday|fecha de nacimiento|nacimiento|cumpleanos;" +
  "c=card number|credit card number|numero de tarjeta|tarjeta;" +
  "m=mrn|medical record number|medications|medication|meds|diagnosis|allergies|allergy|expediente medico|historia clinica|medicamentos|diagnostico|alergias;" +
  "i=member id|member number|patient id|medical card|insurance|insurance id|policy number|policy id|group number|group id|tarjeta medica|seguro medico;" +
  "u=username|user name|usuario|nombre de usuario;" +
  "b=bank account|account number|numero de cuenta|cuenta bancaria;" +
  "f=transaction amount;x=password|contrasena|api key;npi=npi;dea=dea;mbi=mbi|medicare number;" +
  "g=drivers license|driver license|driver s license|license number|dl number|dl|state id|id number|government id|licencia de conducir|numero de licencia"
).split(";")) {
  const eq = part.indexOf("=");
  for (const label of part.slice(eq + 1).split("|"))
    LABEL_MAP.set(label, catOf(part.slice(0, eq)));
}
const PHRASES = [...LABEL_MAP.keys()].sort((a, b) => b.length - a.length);
const pairs = (s: string): Map<string, string> =>
  new Map(s.split(" ").map((p) => p.split(":") as [string, string]));
const TOKEN_LOOKUP = pairs(
  "fname:n lname:n fullname:n firstname:n lastname:n patientname:n givenname:n familyname:n surname:n mail:e tel:p cell:p street:a zip:a zipcode:a postal:a city:a state:a birthday:d birthdate:d cardnumber:c ccnumber:c mrn:m patientid:i medications:m diagnosis:m allergies:m memberid:i insurance:i policynumber:i groupnumber:i driverslicense:g driverlicense:g licensenumber:g dlnumber:g stateid:g idnumber:g governmentid:g userid:u"
);
const AC_LOOKUP = pairs(
  "name:n given-name:n additional-name:n family-name:n cc-name:n email:e tel:p street-address:a postal-code:a cc-number:c bday:d username:u transaction-amount:f"
);
const acCategory = (t: string): string | undefined =>
  AC_LOOKUP.get(t) ?? (t.startsWith("tel-") && t !== "tel-extension" ? "p"
    : t.startsWith("address-") ? "a" : t.startsWith("bday-") ? "d" : undefined);
// Explicit no-tag signals: a CVV/expiry/password/OTP/search field must not be
// rescued into a category by a placeholder saying "card number" etc.
const AC_VETO = new Set("cc-csc cc-exp cc-exp-month cc-exp-year cc-type current-password new-password one-time-code tel-extension".split(" "));
const TYPE_VETO = new Set("password hidden search file checkbox radio submit button reset image color range".split(" "));
const CONF = "low medium high".split(" ");
const SRC = "title data-attr label aria-label placeholder name-id type autocomplete".split(" ");

const fold = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function normalizeLabel(raw: string): string {
  return fold(raw).replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ")
    .replace(/^(required|optional|obligatorio|opcional) /, "")
    .replace(/ (required|optional|obligatorio|opcional)$/, "").trim();
}
type Hit = { category: Cat; signal: string };
const exactLabel = (raw: string): Hit | null => {
  const s = normalizeLabel(raw), category = LABEL_MAP.get(s);
  return category ? { category, signal: s } : null;
};
function proseLabel(raw: string): Hit | null {
  const s = ` ${normalizeLabel(raw)} `;
  if (s.trim()) for (const phrase of PHRASES)
    if (s.includes(` ${phrase} `)) return { category: LABEL_MAP.get(phrase) as Cat, signal: phrase };
  return / names /.test(s) ? { category: "possible_name", signal: "name" } : null;
}
const str = (v: unknown): string => (typeof v === "string" ? v : "");
function attr(el: FieldElementLike, name: string): string {
  try { return el.getAttribute(name) ?? ""; } catch { return ""; }
}
const tag = (h: Hit, confidence: FieldTagConfidence, source: FieldTagSource): FieldTag =>
  ({ ...h, confidence, source });

function nameId(raw: string): FieldTag | null {
  const tokens = fold(raw).replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[^a-z0-9]+/).filter(Boolean);
  if (!tokens.length) return null;
  const joined = tokens.join(" "), exact = LABEL_MAP.get(joined);
  if (exact) return tag({ category: exact, signal: joined }, "high", "name-id");
  const single = tokens.length === 1 ? TOKEN_LOOKUP.get(tokens[0]) : undefined;
  if (single) return tag({ category: catOf(single), signal: tokens[0] }, "high", "name-id");
  // Whole-token matching only: filename/hostname/namespace never match "name";
  // username is its own category. Embedded known phrase/token = compound = medium.
  const prose = proseLabel(joined);
  if (prose) return tag(prose, "medium", "name-id");
  for (const t of tokens) { const c = TOKEN_LOOKUP.get(t); if (c)
    return tag({ category: catOf(c), signal: t }, "medium", "name-id"); }
  return null;
}

function labelTexts(el: FieldElementLike): string[] {
  const out: string[] = [];
  const push = (v: unknown): void => { const t = str(v); if (t.trim()) out.push(t); };
  try { if (el.labels) for (const l of Array.from(el.labels as Iterable<{ textContent?: unknown }>)) push(l?.textContent); }
  catch { /* non-iterable fake */ }
  try { push(el.closest?.("label")?.textContent); } catch { /* ignore */ }
  const by = attr(el, "aria-labelledby").trim();
  if (by && el.ownerDocument?.getElementById) for (const id of by.split(/\s+/)) {
    try { push(el.ownerDocument.getElementById(id)?.textContent); } catch { /* ignore */ }
  }
  return out;
}

/** Classify the category a field declares, or null for no honest signal. */
export function classifyField(el: FieldElementLike): FieldTag | null {
  if (!el || typeof el.getAttribute !== "function") return null;
  const type = (str(el.type) || attr(el, "type")).trim().toLowerCase();
  if (TYPE_VETO.has(type)) return null;
  const ac = (str(el.autocomplete) || attr(el, "autocomplete")).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const acFinal = ac.length ? ac[ac.length - 1] : "";
  if (AC_VETO.has(acFinal)) return null;

  const out: FieldTag[] = [];
  const addText = (raw: string, source: FieldTagSource, exact: FieldTagConfidence, prose: FieldTagConfidence) => {
    if (!raw.trim()) return;
    const hit = exactLabel(raw);
    if (hit) out.push(tag(hit, exact, source));
    else { const p = proseLabel(raw); if (p) out.push(tag(p, prose, source)); }
  };

  const acCat = acFinal && acFinal !== "off" && acFinal !== "on" ? acCategory(acFinal) : undefined;
  if (acCat) out.push(tag({ category: catOf(acCat), signal: acFinal }, "high", "autocomplete"));
  // type=date/url map to nothing: generic date is not a DOB, URL has no category.
  if (type === "email" || type === "tel")
    out.push(tag({ category: type === "email" ? "email" : "phone", signal: type }, "high", "type"));
  for (const raw of [str(el.name) || attr(el, "name"), str(el.id) || attr(el, "id")]) {
    const c = nameId(raw); if (c) out.push(c);
  }
  addText(str(el.placeholder) || attr(el, "placeholder"), "placeholder", "high", "low");
  addText(attr(el, "aria-label"), "aria-label", "high", "medium");
  for (const text of labelTexts(el)) addText(text, "label", "high", "medium");
  addText(attr(el, "data-placeholder"), "data-attr", "high", "low");
  if (el.dataset) for (const [key, value] of Object.entries(el.dataset))
    if (key !== "placeholder" && typeof value === "string") addText(value, "data-attr", "medium", "low");
  addText(attr(el, "title"), "title", "medium", "low");

  let winner: FieldTag | null = null;
  for (const c of out)
    if (!winner || CONF.indexOf(c.confidence) > CONF.indexOf(winner.confidence) ||
      (c.confidence === winner.confidence && SRC.indexOf(c.source) > SRC.indexOf(winner.source)))
      winner = c;
  return winner;
}

const digits = (v: string): string => v.replace(/\D/g, "");
const urlish = (v: string): boolean => /^(https?:\/\/|www\.)/i.test(v) || /\S+@\S+/.test(v);
// Digit-count categories a field tag can declare: name:min-max pairs.
// (Categories no tag declares are not plausibility-checked here.)
const DIGIT_LENS = new Map(
  "ssn:9-9 npi:10-10 payment_card:13-19 bank_account:6-20 canadian_sin:9-9 uk_nhs:10-10 aadhaar:12-12 australian_tfn:8-9 cpf:11-11"
    .split(" ").map((p) => { const [k, r] = p.split(":"); return [k, r.split("-").map(Number)] as [string, number[]]; })
);
function plausibleDob(v: string): boolean {
  const year = new Date().getFullYear();
  if (/^\d{1,2}$/.test(v)) return Number(v) >= 1 && Number(v) <= 31;
  if (/^\d{4}$/.test(v)) return Number(v) >= 1900 && Number(v) <= year;
  const m = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/) ?? v.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (!m) return false;
  const iso = m[1].length === 4, y = Number(iso ? m[1] : m[3]);
  const a = Number(iso ? m[2] : m[1]), b = Number(iso ? m[3] : m[2]);
  return y >= 1900 && y <= year &&
    ((a >= 1 && a <= 12 && b >= 1 && b <= 31) || (b >= 1 && b <= 12 && a >= 1 && a <= 31));
}

/**
 * Value-shape gate per category. Failure on a high-confidence tag is a
 * mismatch: flagged/protected under the declared category by the wiring,
 * never reclassified by content logic here.
 */
export function isPlausibleValue(category: Cat, value: string, signal = ""): boolean {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v || v.length > 512) return false;
  const range = DIGIT_LENS.get(category);
  if (range) {
    const d = digits(v).length;
    return /^[\d\s.-]+$/.test(v) && d >= range[0] && d <= range[1];
  }
  switch (category) {
    case "possible_name": {
      if (v.length > 80 || /\d/.test(v) || urlish(v)) return false;
      const parts = v.split(/\s+/);
      return parts.length <= 6 && parts.every((p) => /^[\p{L}][\p{L}'’.-]*$/u.test(p));
    }
    case "email": return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    case "phone": { const d = digits(v).length; return /^[+()\-.\s\d]+$/.test(v) && d >= 7 && d <= 15; }
    case "dob": return plausibleDob(v);
    case "address": {
      // Signal-aware: a declared City/State/ZIP field holds just that part,
      // so a correct "San Antonio"/"TX"/"78205" must not yellow-flag, while
      // a generic Address field keeps the stricter street shape.
      if (signal === "zip" || signal === "zip code" || signal === "postal" || signal === "postal code")
        // eslint-disable-next-line security/detect-unsafe-regex -- bounded ZIP shapes
        return /^\d{5}(-\d{4})?$/.test(v) || /^[A-Za-z]\d[A-Za-z] ?\d[A-Za-z]\d$/.test(v);
      if (signal === "city" || signal === "state" || signal === "ciudad" || signal === "estado")
        return v.length >= 2 && v.length <= 60 && !urlish(v) && !/\d/.test(v) &&
          v.split(/\s+/).length <= 5 && /^[\p{L}][\p{L}\s.'-]*$/u.test(v);
      return v.length >= 5 && v.length <= 160 && !urlish(v) && v.split(/\s+/).length <= 20 &&
        /\p{L}/u.test(v) && (/\d/.test(v) ||
          /\b(st|street|ave|avenue|rd|road|blvd|lane|ln|drive|dr|calle|avenida|p\.?\s?o\.?\s?box)\b/i.test(v));
    }
    case "username":
      return v.length >= 3 && v.length <= 64 && !/\s/.test(v) && /^[\p{L}\p{N}._@+-]+$/u.test(v);
    case "medical_record_number": {
      // Meds/diagnosis/allergies labels declare clinical text, not an ID:
      // a drug or condition name must not mismatch-flag for being words.
      if (/^(medications?|meds|diagnosis|allergies|allergy|medicamentos|diagnostico|alergias)$/.test(signal))
        return v.length >= 2 && v.length <= 200 && !urlish(v) && /\p{L}/u.test(v) &&
          /^[\p{L}\p{N}][\p{L}\p{N}\s,.;:/()'+-]*$/u.test(v);
      return v.length >= 4 && v.length <= 32 && v.split(/\s+/).length <= 3 &&
        /^[\p{L}\p{N}][\p{L}\p{N}\s-]*$/u.test(v);
    }
    case "government_id": {
      const compact = v.replace(/[\s-]/g, "");
      return compact.length >= 4 && compact.length <= 20 && /\d/.test(compact) &&
        /^[A-Za-z0-9]+$/.test(compact);
    }
    case "member_id":
      return v.length >= 4 && v.length <= 32 && v.split(/\s+/).length <= 3 &&
        /^[\p{L}\p{N}][\p{L}\p{N}\s-]*$/u.test(v);
    case "financial": {
      const amount = v.replace(/^[$€£]\s?/, ""), dot = amount.split(".");
      return dot.length <= 2 && /^[\d,]+$/.test(dot[0]) &&
        (dot.length === 1 || /^\d{1,2}$/.test(dot[1])) && digits(v).length <= 15;
    }
    case "ip_address": {
      const parts = v.split(".");
      return (parts.length === 4 && parts.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255)) ||
        (/^[0-9a-fA-F:]{3,45}$/.test(v) && v.includes(":"));
    }
    case "pan_india": return /^[A-Za-z]{5}\d{4}[A-Za-z]$/.test(v.replace(/[\s-]/g, ""));
    case "custom": return v.length >= 1;
    case "dea": return /^[A-Za-z]{2}\d{7}$/.test(v.replace(/[\s-]/g, ""));
    case "mbi": return /^[A-Za-z0-9-]{11,14}$/.test(v) && digits(v).length >= 4;
    case "secrets": return v.length >= 8 && !/\s{2,}/.test(v);
    default: return false;
  }
}

export interface FieldTagMatch {
  category: Cat; confidence: number; value: string; start: number; end: number;
  mismatch?: { declaredCategory: Cat; detectedCategory?: Cat };
}
/**
 * Wiring outcome for one field value. High-confidence tags only (medium/low
 * are context, never coverage): the declared category governs even when the
 * value is implausible for it or content detection found a different
 * category — that is a mismatch, flagged and protected under the declared
 * category, deselect/proceed to uncover. `guardOnly` (paste/typing/submit)
 * returns only mismatches: a plausible value in its own field is expected
 * use and must not intercept. Enabled categories are respected.
 */
export function fieldTagMatch(
  el: FieldElementLike, value: string, enabled: readonly Cat[],
  detected: readonly { category: Cat; start: number; end: number }[] = [],
  guardOnly = false
): FieldTagMatch | null {
  const t = classifyField(el);
  if (!t || t.confidence !== "high" || !enabled.includes(t.category)) return null;
  const v = value.trim();
  if (!v || v.length > 512) return null;
  const start = value.indexOf(v), end = start + v.length;
  const diff = detected.find((m) => m.category !== t.category && m.start < end && m.end > start);
  const mismatch = !isPlausibleValue(t.category, v, t.signal) || diff
    ? { declaredCategory: t.category, ...(diff ? { detectedCategory: diff.category } : {}) }
    : undefined;
  if (guardOnly && !mismatch) return null;
  return { category: t.category, confidence: 0.9, value: v, start, end, ...(mismatch ? { mismatch } : {}) };
}
