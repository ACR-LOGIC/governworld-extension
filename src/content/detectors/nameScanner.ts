// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 2: Tiered bare-name detection, DOM table-cell label association, and
// focused second-pass "Scan for Names" over an already-extracted snapshot.

import type { RawMatch } from "../detect.js";
import {
  STOP_WORDS,
  isFirstNameEntry,
  isLastNameEntry,
  isNameDictionariesLoaded,
} from "./nameDictionaries.js";
import { GENERIC_NAME_LABELS } from "./names.js";
import { detectCustomProfileEntries, type CustomNameProfile } from "../../shared/nameProfiles.js";

/**
 * High-value safelist/blocklist preventing precision collapse on common words,
 * calendar terms, places, brands, and clinical eponyms (e.g. Foley catheter,
 * Marcaine, Apgar score, Doppler ultrasound, Holter monitor).
 */
export const NAME_BLOCKLIST = new Set<string>([
  // Months & days
  "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
  "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER",
  "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY",
  // Clinical eponyms, procedures & drugs that collide with surnames
  "FOLEY", "MARCAINE", "APGAR", "BABINSKI", "CUSHING", "CROHN", "PARKINSON",
  "ALZHEIMER", "HODGKIN", "DOPPLER", "HOLTER", "HICKMAN", "LOVENOX", "TYLENOL",
  "ADVIL", "MOTRIN", "LIPITOR", "METFORMIN", "WARFARIN", "HEPARIN", "INSULIN",
  "ASPIRIN", "PERCOCET", "VICODIN", "XANAX", "PROZAC", "ZOLOFT", "AMBIEN",
  "ADDISON", "BELL", "BRUDZINSKI", "CHARCOT", "GRAVES", "HASHIMOTO", "KAWASAKI",
  "MARFAN", "MENIERE", "PAGET", "RAYNAUD", "REYE", "SJOGREN", "TOURETTE",
  "TURNER", "WILSON", "WHIPPLE", "BILLROTH", "MCBURNEY", "MURPHY", "ROMBERG",
  "TINEL", "PHALEN", "LASEGUE", "KERNIG", "GLEASON", "WELLS", "CHADS",
  // Common places, states, cities & institutions
  "AMERICA", "AMERICAN", "UNITED", "STATES", "CALIFORNIA", "TEXAS", "FLORIDA",
  "VIRGINIA", "GEORGIA", "CAROLINA", "DAKOTA", "WASHINGTON", "LINCOLN", "MADISON",
  "JACKSON", "FRANKLIN", "JEFFERSON", "CLINTON", "AUSTIN", "HOUSTON", "DALLAS",
  "ORLANDO", "BOSTON", "CHICAGO", "SEATTLE", "DENVER", "PHOENIX", "ATLANTA",
  "MIAMI", "LONDON", "PARIS", "BERLIN", "MADRID", "ROME", "TOKYO", "CANADA",
  "MEXICO", "INDIA", "CHINA", "EUROPE", "NORTH", "SOUTH", "EAST", "WEST",
  "STREET", "AVENUE", "ROAD", "DRIVE", "LANE", "COURT", "PLACE", "PLAZA",
  "HOSPITAL", "CLINIC", "MEDICAL", "CENTER", "HEALTH", "SYSTEM", "GENERAL",
  "MEMORIAL", "UNIVERSITY", "COLLEGE", "SCHOOL", "ACADEMY", "INSTITUTE",
  "CITY", "COUNCIL",
  // Common brands & UI/document nouns
  "GOOGLE", "APPLE", "MICROSOFT", "AMAZON", "ORACLE", "ADOBE", "SLACK", "ZOOM",
  "CHROME", "SAFARI", "FIREFOX", "WINDOWS", "LINUX", "GITHUB", "STRIPE", "VISA",
  "MASTERCARD", "CHASE", "WELLS", "FARGO", "FIDELITY", "VANGUARD", "AETNA",
  "CIGNA", "HUMANA", "KAISER", "MEDICARE", "MEDICAID", "BLUE", "CROSS", "SHIELD",
  "SUMMARY", "REPORT", "RECORD", "PATIENT", "DOCTOR", "PROVIDER", "MEMBER",
  "ACCOUNT", "PROFILE", "DETAILS", "SECTION", "CHAPTER", "TABLE", "INDEX",
  "TOTAL", "AMOUNT", "BALANCE", "STATUS", "ACTIVE", "PENDING", "COMPLETE",
  "ERROR", "WARNING", "NOTICE", "ALERT", "PRIVACY", "SECURITY", "POLICY",
  "TERMS", "SERVICE", "SUPPORT", "CONTACT", "EMAIL", "PHONE", "ADDRESS",
  "DATE", "TIME", "NAME", "FIRST", "LAST", "MIDDLE", "FULL", "SIGN", "SIGNED",
  "PLEASE", "THANK", "THANKS", "REGARDS", "HELLO", "DEAR", "ATTN", "FROM",
  "SUBJECT", "TITLE", "NOTES", "COMMENT", "COMMENTS", "ACTION", "RESULT",
  "RESULTS", "VALUE", "VALUES", "FIELD", "FIELDS", "OPTION", "OPTIONS",
  "GRANT", "WILL", "BILL", "MARK", "HOPE", "GRACE", "FAITH", "JOY", "APRIL",
  "JUNE", "MAY", "AUGUST", "CHASE", "MILES", "STONE", "BROOKS", "FORD", "PRICE",
  "YOUNG", "WHITE", "BLACK", "BROWN", "GREEN", "GRAY", "GREY", "LONG", "SHORT",
  "SMALL", "LARGE", "RICH", "POOR", "BEST", "GOOD", "NEW", "OLD", "FREE", "OPEN",
  "CLOSE", "READ", "VIEW", "EDIT", "SAVE", "SEND", "COPY", "PRINT", "EXPORT",
  "SCAN", "MASK", "REDACT", "UPLOAD", "DOWNLOAD", "CANCEL", "RETRY", "DISCARD",
]);

/** Common sentence-starting words that should not initiate a Tier-1/Tier-3 bare name. */
const SENTENCE_INITIAL_BLOCKLIST = new Set<string>([
  "THE", "THIS", "THAT", "THESE", "THOSE", "THERE", "HERE", "WHEN", "WHERE",
  "WHILE", "AFTER", "BEFORE", "DURING", "SINCE", "UNTIL", "UNLESS", "BECAUSE",
  "ALTHOUGH", "HOWEVER", "THEREFORE", "FURTHERMORE", "MOREOVER", "MEANWHILE",
  "PLEASE", "KINDLY", "THANK", "THANKS", "HELLO", "DEAR", "NOTE", "SEE", "VIEW",
  "CHECK", "VERIFY", "CONFIRM", "ENSURE", "REVIEW", "UPDATE", "DELETE", "REMOVE",
  "CREATE", "SELECT", "CLICK", "PRESS", "ENTER", "OPEN", "CLOSE", "START", "STOP",
  "ALL", "ANY", "SOME", "MANY", "MOST", "SEVERAL", "EACH", "EVERY", "BOTH",
  "EITHER", "NEITHER", "OTHER", "ANOTHER", "SUCH", "ONLY", "JUST", "ALSO",
  "STILL", "ALREADY", "NEVER", "ALWAYS", "OFTEN", "SOMETIMES", "USUALLY",
  "MAY", "WILL", "CAN", "COULD", "SHOULD", "WOULD", "MUST", "SHALL", "MIGHT",
  "GRANT", "MARK", "BILL", "CHASE", "READ", "HOPE", "CALL", "ASK", "TELL",
]);

const TIER2_PRECEDING_CUE_RE =
  /(?:^|[\s([{"'])(?:dr|mr|mrs|ms|mx|prof|sr|sra|srta|rev|hon|by|from|to|with|contact|signed|signed by|attn|dear|hi|hello|patient|author|provider|doctor|physician|clinician|client|customer|employee|member|guardian|representative|full name|name|patient name|client name|contact name)\.?\s*[:,-]?\s*$/i;

const NEARBY_PII_RE = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/i;

const TABLE_LABEL_CELL_RE =
  /^(?:possible name|patient|patient name|member|member name|full name|(?:full )?legal name|name of (?:the )?(?:patient|client|customer|employee|member)|first name|last name|surname|given name|name|contact|contact name|author|signed|signed by|provider|provider name|employee|employee name|customer|customer name|client|client name|attending|attending physician|attending provider|referring physician|referring provider|physician|doctor|clinician|guardian|guardian name|subscriber|subscriber name|insured|insured name)\s*:?$/i;

const TITLE_TOKEN_RE = /[\p{Lu}\p{Lt}][\p{L}\p{M}'’-]{1,28}/gu;

export interface TieredNameMatch extends RawMatch {
  tier: 1 | 2 | 3;
  reviewOnly: boolean;
  source: "bare-tier1" | "bare-tier2" | "bare-tier3-strict" | "table-cell" | "custom-profile";
  contextSnippet?: string;
  tableCoords?: { tableIndex: number; row: number; col: number };
}

function foldTokenForDict(token: string): string {
  return token
    .replace(/Ł/g, "L")
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();
}

function isSentenceStart(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 8), index);
  if (before.trim().length === 0) return true;
  return /[.!?\n\r]\s*$/.test(before);
}

function extractContextSnippet(text: string, start: number, end: number, radius = 32): string {
  const s = Math.max(0, start - radius);
  const e = Math.min(text.length, end + radius);
  const prefix = s > 0 ? "…" : "";
  const suffix = e < text.length ? "…" : "";
  return `${prefix}${text.slice(s, e).replace(/\s+/g, " ").trim()}${suffix}`;
}

function overlapsAny(start: number, end: number, spans: ReadonlyArray<{ start: number; end: number }>): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

interface TokenPos {
  raw: string;
  norm: string;
  start: number;
  end: number;
  /** title = Elena, caps = ELENA, lower = elena, mixed = McDonald/eBay. */
  casing: "title" | "caps" | "lower" | "mixed";
}

function tokenCasing(raw: string): TokenPos["casing"] {
  const letters = raw.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return "caps";
  if (letters === letters.toLowerCase()) return "lower";
  if (/^[\p{Lu}\p{Lt}][\p{Ll}\p{M}'’-]*$/u.test(raw)) return "title";
  return "mixed";
}

const WORD_TOKEN_RE = /[\p{L}][\p{L}\p{M}'’-]{1,28}/gu;

function tokenizeTitleCase(text: string): TokenPos[] {
  const out: TokenPos[] = [];
  for (const m of text.matchAll(WORD_TOKEN_RE)) {
    let raw = m[0];
    let end = m.index + raw.length;
    // Strip trailing possessive ('s / ’s) so "Carlos's" tokenizes as "Carlos"
    // and leaves "'s" immediately after the token for Tier-2 possessive detection.
    if (/['’]s$/i.test(raw) && raw.length > 3) {
      raw = raw.slice(0, -2);
      end -= 2;
    }
    const norm = foldTokenForDict(raw);
    if (norm.length < 2) continue;
    // ALL-CAPS and lowercase tokens are kept for multi-token dictionary
    // matches (rosters print "ELENA TORRES"; chat/paste writes "elena
    // torres"). They never drive single-token tiers, and multi-token
    // matches involving them are review-only, so headings/acronyms and
    // common-word bigrams cannot auto-mask.
    out.push({ raw, norm, start: m.index, end, casing: tokenCasing(raw) });
  }
  return out;
}

/**
 * Detect bare names in prose using layered confidence tiers backed by the loaded
 * census dictionary + safelist/blocklist:
 * - Tier 1: Title-Case First Last / First Middle Last where both tokens are in the
 *   dictionary and neither is blocklisted.
 * - Tier 2 (review-only default): single Title-Case dictionary name WITH a context
 *   cue (honorific/cue word, possessive 's, or nearby known name/email/phone).
 * - Tier 3 (strictMode only, ALWAYS review-only with 0.85 confidence penalty):
 *   single Title-Case dictionary name without cue, still respecting blocklist &
 *   sentence-initial stop-list.
 */
export function detectTieredBareNames(
  text: string,
  options?: {
    strictMode?: boolean;
    existingSpans?: ReadonlyArray<{ start: number; end: number }>;
    /**
     * Document path only: a dictionary first name followed by a Title-Case
     * token that is NOT in the surname dictionary ("Elena Torres" when the
     * surname payload misses Torres) is emitted as a Tier-2 REVIEW-ONLY
     * candidate instead of being missed entirely. Never auto-masked: an
     * unknown second token can be a common capitalized word, so the user
     * confirms it. Off by default so page prose is unchanged.
     */
    unknownSurnameReview?: boolean;
  }
): TieredNameMatch[] {
  if (!text || !isNameDictionariesLoaded()) return [];
  const strictMode = options?.strictMode === true;
  const occupied: Array<{ start: number; end: number }> = [...(options?.existingSpans ?? [])];
  const results: TieredNameMatch[] = [];
  const tokens = tokenizeTitleCase(text);

  const isBlocked = (norm: string): boolean => NAME_BLOCKLIST.has(norm) || STOP_WORDS.has(norm);

  // Pass 1: Tier 1 — Multi-token bare names (First Last or First Middle Last).
  // The token gap may cross ONE line break: document OCR and page segment
  // joining wrap names as "Elena\nTorres", and requiring same-line spaces
  // missed exactly those bare document names (B1). A blank line or sentence
  // punctuation in the gap still breaks the match.
  const NAME_GAP_RE = /^(?:[ \t]+|[ \t]*\r?\n[ \t]*)$/;
  const usedTokenIndices = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    // eslint-disable-next-line security/detect-object-injection
    const t1 = tokens[i];
    if (isBlocked(t1.norm)) continue;
    if (isSentenceStart(text, t1.start) && SENTENCE_INITIAL_BLOCKLIST.has(t1.norm)) continue;

    // Inverted bare name ("Torres, Carlos") when both sides are dictionary
    // entries — common in document rosters/indexes.
    if (!isFirstNameEntry(t1.norm)) {
      if (isLastNameEntry(t1.norm) && i + 1 < tokens.length) {
        const t2 = tokens[i + 1];
        const gap = text.slice(t1.end, t2.start);
        if (
          /^,[ \t]+$/.test(gap) &&
          !isBlocked(t2.norm) &&
          isFirstNameEntry(t2.norm) &&
          !overlapsAny(t1.start, t2.end, occupied)
        ) {
          const value = text.slice(t1.start, t2.end);
          const nonTitle = t1.casing !== "title" || t2.casing !== "title";
          results.push({
            category: "possible_name",
            confidence: nonTitle ? 0.62 : 0.78,
            value,
            start: t1.start,
            end: t2.end,
            entityType: "patient_name",
            tier: nonTitle ? 2 : 1,
            reviewOnly: nonTitle,
            source: "bare-tier1",
            contextSnippet: extractContextSnippet(text, t1.start, t2.end),
          });
          occupied.push({ start: t1.start, end: t2.end });
          usedTokenIndices.add(i);
          usedTokenIndices.add(i + 1);
        }
      }
      continue;
    }

    // Try 3-token First Middle Last first, then 2-token First Last
    let matchedEndIdx = -1;
    let unknownSurnameReviewMatch = false;
    if (i + 2 < tokens.length) {
      const t2 = tokens[i + 1];
      const t3 = tokens[i + 2];
      const gap12 = text.slice(t1.end, t2.start);
      const gap23 = text.slice(t2.end, t3.start);
      if (
        NAME_GAP_RE.test(gap12) &&
        NAME_GAP_RE.test(gap23) &&
        !isBlocked(t2.norm) &&
        !isBlocked(t3.norm) &&
        (isFirstNameEntry(t2.norm) || isLastNameEntry(t2.norm)) &&
        isLastNameEntry(t3.norm)
      ) {
        matchedEndIdx = i + 2;
      }
    }
    if (matchedEndIdx === -1 && i + 1 < tokens.length) {
      const t2 = tokens[i + 1];
      const gap12 = text.slice(t1.end, t2.start);
      if (NAME_GAP_RE.test(gap12) && !isBlocked(t2.norm) && isLastNameEntry(t2.norm)) {
        matchedEndIdx = i + 1;
      } else if (
        options?.unknownSurnameReview === true &&
        NAME_GAP_RE.test(gap12) &&
        !isBlocked(t2.norm) &&
        t2.norm.length >= 3 &&
        (t2.casing === "title" || t2.casing === "mixed") &&
        !GENERIC_NAME_LABELS.has(t2.raw.toLowerCase())
      ) {
        // Dictionary first name + unknown Title-Case second token: surface
        // for review at Tier 2, never auto-mask (see option doc).
        matchedEndIdx = i + 1;
        unknownSurnameReviewMatch = true;
      }
    }

    if (matchedEndIdx !== -1) {
      // eslint-disable-next-line security/detect-object-injection
      const endPos = tokens[matchedEndIdx].end;
      const value = text.slice(t1.start, endPos);
      if (!GENERIC_NAME_LABELS.has(value.toLowerCase().trim()) && !overlapsAny(t1.start, endPos, occupied)) {
        const nonTitleCasing = tokens
          .slice(i, matchedEndIdx + 1)
          .some((t) => t.casing !== "title" && t.casing !== "mixed");
        const reviewOnly = unknownSurnameReviewMatch || nonTitleCasing;
        results.push({
          category: "possible_name",
          confidence: unknownSurnameReviewMatch ? 0.6 : nonTitleCasing ? 0.62 : 0.78,
          value,
          start: t1.start,
          end: endPos,
          entityType: "patient_name",
          tier: reviewOnly ? 2 : 1,
          reviewOnly,
          source: reviewOnly ? "bare-tier2" : "bare-tier1",
          contextSnippet: extractContextSnippet(text, t1.start, endPos),
        });
        occupied.push({ start: t1.start, end: endPos });
        for (let k = i; k <= matchedEndIdx; k++) usedTokenIndices.add(k);
      }
    }
  }

  // Pass 2: Tier 2 (context-gated single names, review-only) & Tier 3 (strict opt-in, review-only)
  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    // eslint-disable-next-line security/detect-object-injection
    const tok = tokens[i];
    if (tok.casing === "caps" || tok.casing === "lower") continue;
    if (overlapsAny(tok.start, tok.end, occupied)) continue;
    if (isBlocked(tok.norm)) continue;
    if (GENERIC_NAME_LABELS.has(tok.raw.toLowerCase())) continue;

    const inDict = isFirstNameEntry(tok.norm) || isLastNameEntry(tok.norm);
    if (!inDict) continue;

    const beforeWindow = text.slice(Math.max(0, tok.start - 40), tok.start);
    const afterWindow = text.slice(tok.end, Math.min(text.length, tok.end + 40));

    // A token immediately followed by ":" is a field label ("Seed:", "Status:"), never a person name.
    if (/^\s*:/.test(afterWindow)) continue;

    // Scope nearby-PII cue to the SAME line/sentence so a label or sentence-initial
    // English word on another line is never promoted just because an email is nearby.
    const lineStart = text.lastIndexOf("\n", tok.start - 1) + 1;
    const nextNl = text.indexOf("\n", tok.end);
    const lineEnd = nextNl === -1 ? text.length : nextNl;
    const sameLineWindow = text.slice(Math.max(lineStart, tok.start - 60), Math.min(lineEnd, tok.end + 60));

    const hasPrecedingCue = TIER2_PRECEDING_CUE_RE.test(beforeWindow);
    const hasPossessive = /^['’]s\b/.test(afterWindow);
    const sentenceStart = isSentenceStart(text, tok.start);
    const hasNearbyKnownNameOrPii =
      !sentenceStart &&
      (NEARBY_PII_RE.test(sameLineWindow) ||
        results.some((r) => r.tier === 1 && r.start >= lineStart && r.end <= lineEnd && Math.abs(r.start - tok.start) <= 60));

    if (hasPrecedingCue || hasPossessive || hasNearbyKnownNameOrPii) {
      results.push({
        category: "possible_name",
        confidence: 0.55,
        value: tok.raw,
        start: tok.start,
        end: tok.end,
        entityType: "patient_name",
        tier: 2,
        reviewOnly: true,
        source: "bare-tier2",
        contextSnippet: extractContextSnippet(text, tok.start, tok.end),
      });
      occupied.push({ start: tok.start, end: tok.end });
      continue;
    }

    // Tier 3 (opt-in strict mode, e.g. "Scan for Names" second pass):
    // Keep blocklist + sentence-initial stop-list, apply 0.85 confidence penalty, ALWAYS review-only.
    if (strictMode) {
      if (isSentenceStart(text, tok.start) && SENTENCE_INITIAL_BLOCKLIST.has(tok.norm)) continue;
      if (tok.norm.length < 3) continue;
      results.push({
        category: "possible_name",
        confidence: Number((0.55 * 0.85).toFixed(2)), // 0.47 — confidence penalty
        value: tok.raw,
        start: tok.start,
        end: tok.end,
        entityType: "patient_name",
        tier: 3,
        reviewOnly: true,
        source: "bare-tier3-strict",
        contextSnippet: extractContextSnippet(text, tok.start, tok.end),
      });
      occupied.push({ start: tok.start, end: tok.end });
    }
  }

  return results;
}

export interface TableLabeledNameFinding {
  value: string;
  label: string;
  tableIndex: number;
  row: number;
  col: number;
  cell: HTMLTableCellElement;
  isSingleToken: boolean;
  reviewOnly: boolean;
  confidence: number;
}

function isLikelyCellNameValue(raw: string): { ok: boolean; value: string; isSingle: boolean } {
  const cleaned = raw.trim().replace(/^[:.\-\s]+/, "").replace(/\s+/g, " ").trim();
  if (cleaned.length < 2 || cleaned.length > 80) return { ok: false, value: "", isSingle: false };
  if (GENERIC_NAME_LABELS.has(cleaned.toLowerCase())) return { ok: false, value: "", isSingle: false };
  if (TABLE_LABEL_CELL_RE.test(cleaned)) return { ok: false, value: "", isSingle: false };
  if (/\d/.test(cleaned)) return { ok: false, value: "", isSingle: false };

  const words = cleaned.split(/\s+/).filter(Boolean);
  // A value cell often carries a trailing status word ("Carlos Torres
  // Active"); drop trailing blocklisted/status tokens instead of claiming
  // them as part of the name or rejecting the whole cell.
  while (
    words.length > 1 &&
    (NAME_BLOCKLIST.has(foldTokenForDict(words[words.length - 1])) ||
      STOP_WORDS.has(foldTokenForDict(words[words.length - 1])))
  ) {
    words.pop();
  }
  if (words.length === 0 || words.length > 4) return { ok: false, value: "", isSingle: false };
  // Each significant word must start with an uppercase letter (or be a particle like "de"/"van")
  const particles = new Set(["de", "del", "la", "las", "los", "y", "van", "von", "der", "da", "di", "du", "le"]);
  for (const w of words) {
    if (particles.has(w.toLowerCase())) continue;
    if (!/^[\p{Lu}\p{Lt}][\p{L}\p{M}.'’-]*$/u.test(w)) return { ok: false, value: "", isSingle: false };
  }
  const firstNorm = foldTokenForDict(words[0]);
  if (STOP_WORDS.has(firstNorm) || NAME_BLOCKLIST.has(firstNorm)) {
    // Allow non-ASCII accented names even if dictionary isn't loaded
    if (!/[^\x00-\x7F]/.test(cleaned)) return { ok: false, value: "", isSingle: false };
  }
  return { ok: true, value: words.join(" "), isSingle: words.length === 1 };
}

/**
 * Walk DOM tables structurally (`table > tr > td/th`) instead of relying on flat
 * text. A label cell (`Name`, `Patient`, `Contact`, `Signed by`, etc.) acts as
 * the context cue for:
 *   1. The next cell in the same row (`row, col + 1`)
 *   2. The cell directly below it in the same column (`row + 1, col`) — fixes the
 *      single-name-on-next-line-in-table gap!
 *   3. Same-cell `Label: Value` or `Label\nValue` pairs.
 */
export function detectTableLabeledNames(root: Document | Element): TableLabeledNameFinding[] {
  const findings: TableLabeledNameFinding[] = [];
  if (!root || typeof root.querySelectorAll !== "function") return findings;

  const tables = Array.from(root.querySelectorAll("table")) as HTMLTableElement[];
  const visitedCells = new Set<HTMLTableCellElement>();

  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    // eslint-disable-next-line security/detect-object-injection
    const table = tables[tIdx];
    const rows = Array.from(table.querySelectorAll("tr"));
    const grid: HTMLTableCellElement[][] = rows.map(
      (tr) => Array.from(tr.querySelectorAll("th, td")) as HTMLTableCellElement[]
    );

    for (let r = 0; r < grid.length; r++) {
      // eslint-disable-next-line security/detect-object-injection
      const rowCells = grid[r];
      for (let c = 0; c < rowCells.length; c++) {
        // eslint-disable-next-line security/detect-object-injection
        const cell = rowCells[c];
        // A header split across lines/spans ("Patient\nName") is the
        // same label as "Patient Name"; collapse whitespace before the
        // label tests below. Inline "Label: Value" splitting still uses
        // the raw text so the value side keeps its own spacing.
        const rawText = (cell.textContent ?? "").trim();
        const labelText = rawText.replace(/\s+/g, " ");
        if (!rawText) continue;

        // Case A: Same cell contains "Label: Value" or "Label\nValue"
        // (value may itself wrap: "Patient:\nMaria\nGarcia"). A header
        // split across lines ("Patient\nName") also matches this shape
        // with a label as its "value"; that check fails and must fall
        // through to Case B, not skip the column association entirely.
        const inlineSplit = rawText.match(/^([^:\r\n]{2,32})\s*(?::|\r?\n)\s*([\s\S]+)$/);
        if (inlineSplit && TABLE_LABEL_CELL_RE.test(inlineSplit[1].trim().replace(/\s+/g, " "))) {
          const check = isLikelyCellNameValue(inlineSplit[2]);
          if (check.ok && !visitedCells.has(cell)) {
            visitedCells.add(cell);
            findings.push({
              value: check.value,
              label: inlineSplit[1].trim(),
              tableIndex: tIdx,
              row: r,
              col: c,
              cell,
              isSingleToken: check.isSingle,
              reviewOnly: check.isSingle,
              confidence: check.isSingle ? 0.62 : 0.82,
            });
            continue;
          }
          if (check.ok) continue;
        }

        // Case B: Pure label cell -> associate next cell in same row AND cell below in same column
        if (!TABLE_LABEL_CELL_RE.test(labelText)) continue;

        const targets: Array<{ row: number; col: number; el: HTMLTableCellElement }> = [];
        if (c + 1 < rowCells.length) {
          targets.push({ row: r, col: c + 1, el: rowCells[c + 1] });
        }
        // If this label is in a header row (r === 0 or <th>), check ALL data rows below it in the same column;
        // otherwise check the immediately adjacent cell below (r + 1, col).
        const isColumnHeader = cell.tagName === "TH" || r === 0;
        const maxBelowRow = isColumnHeader ? grid.length : Math.min(grid.length, r + 2);
        for (let br = r + 1; br < maxBelowRow; br++) {
          // eslint-disable-next-line security/detect-object-injection
          const belowRow = grid[br];
          if (belowRow && c < belowRow.length) {
            // eslint-disable-next-line security/detect-object-injection
            targets.push({ row: br, col: c, el: belowRow[c] });
          }
        }

        for (const target of targets) {
          if (visitedCells.has(target.el)) continue;
          const valText = (target.el.textContent ?? "").trim();
          const check = isLikelyCellNameValue(valText);
          if (!check.ok) continue;
          visitedCells.add(target.el);
          findings.push({
            value: check.value,
            label: rawText,
            tableIndex: tIdx,
            row: target.row,
            col: target.col,
            cell: target.el,
            isSingleToken: check.isSingle,
            reviewOnly: check.isSingle,
            confidence: check.isSingle ? 0.62 : 0.82,
          });
        }
      }
    }
  }

  return findings;
}

export interface FocusedNamePassResult {
  newCandidates: TieredNameMatch[];
  tableCandidates: TableLabeledNameFinding[];
  dictionaryReady: boolean;
}

/**
 * Focused second pass — "Scan for Names".
 * Reuses the already-extracted text snapshot + DOM (does NOT re-crawl or re-run
 * SSN/card/secrets regexes), runs Tier 1 + Tier 2 + Tier 3 strict + custom profiles
 * + table-label pass, diffs against first-pass spans, and returns ONLY new
 * candidates with context snippets for review.
 */
export function runFocusedNameScanPass(
  snapshotText: string,
  existingSpans: ReadonlyArray<{ start: number; end: number }>,
  options?: {
    root?: Document | Element;
    activeProfiles?: readonly CustomNameProfile[];
    unknownSurnameReview?: boolean;
  }
): FocusedNamePassResult {
  const occupied: Array<{ start: number; end: number }> = [...existingSpans];
  const newCandidates: TieredNameMatch[] = [];

  // 1. Custom profile entries (first priority)
  if (options?.activeProfiles && options.activeProfiles.length > 0) {
    const customHits = detectCustomProfileEntries(snapshotText, options.activeProfiles);
    for (const h of customHits) {
      if (overlapsAny(h.start, h.end, occupied)) continue;
      newCandidates.push({
        ...h,
        tier: 1,
        reviewOnly: h.entryAction === "review",
        source: "custom-profile",
        contextSnippet: extractContextSnippet(snapshotText, h.start, h.end),
      });
      occupied.push({ start: h.start, end: h.end });
    }
  }

  // 2. Tiered bare-name detector with strictMode enabled (Tier 3 always review-only)
  const bareHits = detectTieredBareNames(snapshotText, {
    strictMode: true,
    existingSpans: occupied,
    unknownSurnameReview: options?.unknownSurnameReview === true,
  });
  for (const hit of bareHits) {
    newCandidates.push(hit);
    occupied.push({ start: hit.start, end: hit.end });
  }

  // 3. Structural table-cell label pass (when DOM root is provided)
  const tableCandidates = options?.root ? detectTableLabeledNames(options.root) : [];

  return {
    newCandidates,
    tableCandidates,
    dictionaryReady: isNameDictionariesLoaded(),
  };
}

/**
 * Text-layout columnar table name detector for PDF/DOCX/OCR flat text
 * (where no HTML <table> DOM exists). Finds header lines containing a
 * name-label column separated by pipes, tabs, or 2+ spaces and emits
 * candidate values aligned to that column on subsequent rows.
 */
export function detectTextTableNames(
  text: string,
  existingSpans: ReadonlyArray<{ start: number; end: number }> = []
): TieredNameMatch[] {
  if (!text) return [];
  const results: TieredNameMatch[] = [];
  const occupied: Array<{ start: number; end: number }> = [...existingSpans];

  const lines: Array<{ raw: string; start: number }> = [];
  let offset = 0;
  for (const part of text.split("\n")) {
    lines.push({ raw: part, start: offset });
    offset += part.length + 1;
  }

  const splitCols = (line: string): Array<{ text: string; offset: number }> => {
    const hasPipeOrTab = /[|\t]/.test(line);
    const sepRe = hasPipeOrTab ? /[|\t]+/g : /\s{2,}/g;
    const cols: Array<{ text: string; offset: number }> = [];
    let lastIdx = 0;
    for (const m of line.matchAll(sepRe)) {
      const seg = line.slice(lastIdx, m.index);
      const trimmed = seg.trim();
      if (trimmed) {
        const leading = seg.indexOf(trimmed);
        cols.push({ text: trimmed, offset: lastIdx + leading });
      }
      lastIdx = m.index + m[0].length;
    }
    const tail = line.slice(lastIdx);
    const tailTrim = tail.trim();
    if (tailTrim) {
      cols.push({ text: tailTrim, offset: lastIdx + tail.indexOf(tailTrim) });
    }
    return cols;
  };

  for (let i = 0; i < lines.length; i++) {
    // eslint-disable-next-line security/detect-object-injection
    const headerCols = splitCols(lines[i].raw);
    // Single-column name list: a lone label line ("Name") followed by one
    // name per line — the shape a document roster takes after OCR. Rows
    // must each look like a cell name value; the first row that does not
    // ends the list so following prose is never claimed.
    if (headerCols.length === 1 && TABLE_LABEL_CELL_RE.test(headerCols[0].text)) {
      for (let r = i + 1; r < lines.length; r++) {
        // eslint-disable-next-line security/detect-object-injection
        const rowLine = lines[r];
        if (!rowLine.raw.trim()) break;
        if (TABLE_LABEL_CELL_RE.test(rowLine.raw.trim())) break;
        const check = isLikelyCellNameValue(rowLine.raw);
        if (!check.ok) break;
        const valRel = rowLine.raw.indexOf(check.value);
        if (valRel < 0) break;
        const start = rowLine.start + valRel;
        const end = start + check.value.length;
        if (overlapsAny(start, end, occupied)) continue;
        results.push({
          category: "possible_name",
          confidence: check.isSingle ? 0.62 : 0.82,
          value: check.value,
          start,
          end,
          entityType: "patient_name",
          tier: check.isSingle ? 2 : 1,
          reviewOnly: check.isSingle,
          source: "table-cell",
          contextSnippet: extractContextSnippet(text, start, end),
        });
        occupied.push({ start, end });
      }
      continue;
    }
    if (headerCols.length < 2) continue;
    const nameColIndices: number[] = [];
    for (let c = 0; c < headerCols.length; c++) {
      // eslint-disable-next-line security/detect-object-injection
      if (TABLE_LABEL_CELL_RE.test(headerCols[c].text)) nameColIndices.push(c);
    }
    if (nameColIndices.length === 0) continue;

    for (let r = i + 1; r < lines.length; r++) {
      // eslint-disable-next-line security/detect-object-injection
      const rowLine = lines[r];
      if (!rowLine.raw.trim()) break;
      const rowCols = splitCols(rowLine.raw);
      if (rowCols.length === 0) break;
      if (rowCols.every((rc) => TABLE_LABEL_CELL_RE.test(rc.text))) break;

      for (const cIdx of nameColIndices) {
        if (cIdx >= rowCols.length) continue;
        // eslint-disable-next-line security/detect-object-injection
        const col = rowCols[cIdx];
        const check = isLikelyCellNameValue(col.text);
        if (!check.ok) continue;
        const valRel = col.text.indexOf(check.value);
        const start = rowLine.start + col.offset + Math.max(0, valRel);
        const end = start + check.value.length;
        if (overlapsAny(start, end, occupied)) continue;
        results.push({
          category: "possible_name",
          confidence: check.isSingle ? 0.62 : 0.82,
          value: check.value,
          start,
          end,
          entityType: "patient_name",
          tier: check.isSingle ? 2 : 1,
          // A multi-token value under a name label is as strong as the DOM
          // table path (auto-selected); a single token stays review-only
          // unless the user enabled auto-mask single names.
          reviewOnly: check.isSingle,
          source: "table-cell",
          contextSnippet: extractContextSnippet(text, start, end),
        });
        occupied.push({ start, end });
      }
    }
  }

  return results;
}
