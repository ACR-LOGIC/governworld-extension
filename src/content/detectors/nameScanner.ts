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
  /(?:^|[\s([{"'])(?:dr|dra|mr|mrs|ms|mx|prof|sr|sra|srta|rev|hon|doña|by|from|to|with|contact|signed|signed by|attn|dear|hi|hello|patient|author|provider|doctor|physician|clinician|client|customer|employee|member|guardian|representative|full name|name|patient name|client name|contact name|nombre|paciente|cliente|empleado|asegurado|titular|médico|doctora)\.?\s*[:,-]?\s*$/i;

/** Strong cue for an UNKNOWN single name ("Dr. Quilbex"): honorific or label. */
const STRONG_SINGLE_CUE_RE =
  /(?:^|[\s([{"'])(?:(?:dr|dra|mr|mrs|ms|mx|prof|sr|sra|srta|rev|hon|doña)\.?\s+|(?:patient|name|contact|nombre|paciente|cliente|empleado|asegurado|titular)\s*[:,-]\s*)$/i;

/** Spanish name-internal particles: "Juan de la Cruz", "José García y López". */
const PARTICLE_NORMS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y"]);

/**
 * Common-noun first tokens that must not drive an unknown-name review path
 * ("Care Unit", "Quality Team"): the dictionary lists CARE as a first name,
 * so the unknown-surname rule surfaced unit/team phrases as people. Only
 * the unknown paths are trimmed; a dictionary surname after them
 * ("Care Torres") still matches.
 */
const COMMON_NOUN_FIRST = new Set([
  "CARE", "QUALITY", "SAFETY", "NURSING", "MARKETING", "INTAKE", "PRODUCT",
  "CLINICAL", "CUSTOMER", "HUMAN", "OPERATIONS", "FINANCE", "LEGAL", "SALES",
  "BUSINESS", "COMMUNITY", "PUBLIC", "PRIVATE", "NATIONAL", "REGIONAL",
  "CENTRAL", "GENERAL", "SPECIAL", "PRIMARY", "URGENT", "FAMILY", "ADULT",
  "PEDIATRIC", "SURGICAL", "BEHAVIORAL", "MENTAL", "DENTAL", "VISION",
  "CENSUS", "BUREAU", "FESTIVAL", "COMMITTEE", "BOARD", "COMMISSION",
  "AGENCY", "AUTHORITY", "FOUNDATION", "ASSOCIATION", "SOCIETY", "UNION",
  "LEAGUE", "CLUB", "MORNING", "EVENING", "WEEKLY", "MONTHLY", "ANNUAL",
  // Meta/test-data words: "Synthetic Live Test Page" is a fixture heading,
  // not an invented first name plus dictionary surnames (LIVE/TEST).
  "SYNTHETIC", "SAMPLE", "EXAMPLE", "DEMO", "TEST", "LIVE",
]);

/** Unit/place second tokens that are never an unknown surname ("Care Unit"). */
const UNIT_SECOND_WORDS = new Set([
  "UNIT", "DESK", "ROOM", "SUITE", "WING", "HALL", "LOBBY", "COUNTER",
  "WINDOW", "STATION", "DEPARTMENT", "DIVISION", "OFFICE", "TEAM", "GROUP",
]);

/** Place prefixes that must not drive invented-first review ("Fort Smith"). */
const PLACE_PREFIX_WORDS = new Set(["FORT", "MOUNT", "MT", "PORT", "CAPE", "CAMP", "POINT", "ISLE"]);

/**
 * Nature/common nouns: an all-lowercase or ALL-CAPS sequence made ONLY of
 * these ("river ocean forest", "meadow trail", "RIVER OCEAN") is prose or a
 * heading, not a roster name. Title-Case sequences are kept (a person named
 * River Ocean capitalized in prose still surfaces), and any sequence with a
 * non-common token ("frank ocean") is kept, so the trim is measured-FP only.
 */
const COMMON_NOUN_WORDS = new Set([
  "RIVER", "OCEAN", "FOREST", "MEADOW", "TRAIL", "WILLOW", "CREEK", "CEDAR",
  "GROVE", "VALLEY", "HARBOR", "LIGHTS", "LAKE", "MOUNTAIN", "SKY", "RAIN",
  "SNOW", "WIND", "BROOK", "FIELD", "FIELDS", "HILL", "HILLS", "RIDGE",
  "CANYON", "DESERT", "ISLAND", "BEACH", "COAST", "CLIFF", "FALLS", "SPRING",
  "SUMMER", "AUTUMN", "WINTER", "GARDEN", "PINE", "OAK", "MAPLE", "BIRCH",
  "STONE", "ROCK", "SAND", "SHORE", "BAY", "PEAK", "GLEN", "HOLLOW",
]);

/** Lowercase common words that must never extend a name span ("…Hernández both"). */
const EXTENSION_COMMON_BLOCKERS = new Set([
  "BOTH", "ALSO", "THEN", "TOGETHER", "ALONE", "YESTERDAY", "TOMORROW",
  "HERE", "THERE", "AGAIN", "STILL", "JUST", "ONLY", "EVEN", "BACK",
]);

/**
 * Common given names used to disambiguate inverted Spanish names:
 * "García López, José" is Surname Surname, Given, but "Elena Torres,
 * Carlos" is Given Surname followed by the next person. The dictionary is
 * binary (most surnames are also listed as first names), so a first token
 * that is a common given name keeps the forward parse; surname coverage is
 * preserved either way.
 */
const COMMON_GIVEN_NAMES = new Set([
  "ELENA", "CARLOS", "MARIA", "JOSE", "JUAN", "ANA", "LUIS", "CARMEN",
  "FRANCISCO", "JAVIER", "ANTONIO", "MANUEL", "ISABEL", "CRISTINA", "DOLORES",
  "PILAR", "TERESA", "ROSA", "MIGUEL", "ANGEL", "PEDRO", "PABLO", "JORGE",
  "FERNANDO", "SERGIO", "RAFAEL", "ALBERTO", "ROBERTO", "ALEJANDRO", "DIEGO",
  "ANDRES", "SOFIA", "LUCIA", "MARTINA", "VALERIA", "CAMILA", "FERNANDA",
  "JOHN", "JAMES", "ROBERT", "MICHAEL", "WILLIAM", "DAVID", "RICHARD",
  "JOSEPH", "THOMAS", "CHARLES", "MARY", "PATRICIA", "JENNIFER", "LINDA",
  "ELIZABETH", "BARBARA", "SUSAN", "JESSICA", "SARAH", "KAREN", "NANCY",
  "LISA", "BETTY", "MARGARET", "SANDRA", "ASHLEY", "KIMBERLY", "EMILY",
  "MICHELLE", "AMANDA", "MELISSA", "DEBORAH", "STEPHANIE", "REBECCA",
  "MARIE", "ANN", "GRACE", "ROSE", "JANE", "LYNN", "NICOLE", "KAY",
]);

/** Personhood verbs that give a both-unknown Title-Case pair person context. */
const PERSON_VERB_AFTER_RE =
  /^\s+(?:arrived|attended|signed|called|said|spoke|presented|admitted|discharged|visited|met|greeted|smiled|laughed|cried|waited|sat|stood|walked|entered|returned|agreed|asked|answered|confirmed|reported|stated|works|lives|died|nodded|waved|thanked|explained|described|requested|received|completed|submitted|registered|checked)\b/i;

/**
 * The same verbs as unknown-token blockers: a verb must never be claimed
 * as an unknown surname ("Elena Torres attended." at sentence end).
 */
const PERSON_VERB_WORDS = new Set([
  "ARRIVED", "ATTENDED", "SIGNED", "CALLED", "SAID", "SPOKE", "PRESENTED",
  "ADMITTED", "DISCHARGED", "VISITED", "MET", "GREETED", "SMILED", "LAUGHED",
  "CRIED", "WAITED", "SAT", "STOOD", "WALKED", "ENTERED", "RETURNED",
  "AGREED", "ASKED", "ANSWERED", "CONFIRMED", "REPORTED", "STATED", "WORKS",
  "LIVES", "DIED", "NODDED", "WAVED", "THANKED", "EXPLAINED", "DESCRIBED",
  "REQUESTED", "RECEIVED", "COMPLETED", "SUBMITTED", "REGISTERED", "CHECKED",
  "OPENED", "CLOSED", "STARTED", "FINISHED", "PLAYED", "GUIDED", "REFLECTED",
  "RESTED", "SLEPT", "WOKE", "ATE", "DRANK", "RECOVERED", "IMPROVED",
  "CONTINUED", "REMAINED", "APPEARED", "SEEMED", "FELT", "LOOKED", "SOUNDED",
]);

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

const WORD_TOKEN_RE = /[\p{L}][\p{L}\p{M}'’-]{0,28}/gu;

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
    // Single letters are dropped except the Spanish particle "y"
    // ("José García y López"), which the sequence matcher consumes only
    // between name tokens.
    if (norm.length < 2 && norm !== "Y") continue;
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
     * Unknown-side review paths, enabled by every production caller (page
     * scan, page Scan for Names, document scan, document Scan for Names):
     * a dictionary first name + unknown surname in any casing
     * ("Elena Quilbex" / "Elena QUILBEX" / "Elena quilbex"), an invented
     * first name + dictionary surname ("Zorvanna Torres"), a both-unknown
     * Title-Case pair with strong person context, and inverted unknown
     * forms are emitted as Tier-2 REVIEW-ONLY candidates instead of being
     * missed entirely. Never auto-masked: an unknown token can be a common
     * word, so the user confirms it. Off by default for bare API callers.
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

  // Pass 1: multi-token bare names as a token SEQUENCE, not a fixed
  // 2/3-token window. Spanish compound names fragment under a 3-token cap
  // ("José María Peña Núñez" dropped/fragmented the 4th token; "María de
  // los Ángeles García López" produced a bogus "María de los"), and
  // invented/rare names missed entirely when either side was absent from
  // the dictionary. The sequence matcher extends over dictionary name
  // tokens and Spanish particle chains (de / de la / de los / del / y),
  // caps at 6 name tokens, and surfaces unknown-side variants review-only.
  // The token gap may cross ONE line break: document OCR and page segment
  // joining wrap names as "Elena\nTorres". A blank line or sentence
  // punctuation in the gap still breaks the match.
  const NAME_GAP_RE = /^(?:[ \t]+|[ \t]*\r?\n[ \t]*)$/;
  const COMMA_GAP_RE = /^,[ \t]+$|^,[ \t]*\r?\n[ \t]*$/;
  const usedTokenIndices = new Set<number>();
  const unknownReview = options?.unknownSurnameReview === true;

  const gapOk = (a: TokenPos, b: TokenPos): boolean => NAME_GAP_RE.test(text.slice(a.end, b.start));
  /** Token is part of an email address ("jose@example.com") — never a name token. */
  const isEmailPart = (tok: TokenPos): boolean => {
    let s = tok.start;
    while (s > 0 && /[A-Za-z0-9._%+@-]/.test(text[s - 1])) s--;
    let e = tok.end;
    // eslint-disable-next-line security/detect-object-injection
    while (e < text.length && /[A-Za-z0-9._%+@-]/.test(text[e])) e++;
    return text.slice(s, e).includes("@");
  };
  const isDictName = (tok: TokenPos): boolean =>
    !PARTICLE_NORMS.has(tok.norm) &&
    !isBlocked(tok.norm) &&
    (isFirstNameEntry(tok.norm) || isLastNameEntry(tok.norm));
  const isUnknownCandidate = (tok: TokenPos): boolean =>
    tok.norm.length >= 3 &&
    !PARTICLE_NORMS.has(tok.norm) &&
    !isBlocked(tok.norm) &&
    !COMMON_NOUN_FIRST.has(tok.norm) &&
    !UNIT_SECOND_WORDS.has(tok.norm) &&
    !PLACE_PREFIX_WORDS.has(tok.norm) &&
    !PERSON_VERB_WORDS.has(tok.norm) &&
    !GENERIC_NAME_LABELS.has(tok.raw.toLowerCase()) &&
    !isFirstNameEntry(tok.norm) &&
    !isLastNameEntry(tok.norm);

  /**
   * Parse a particle chain starting at tokens[j] ("de", "de la", "de los",
   * "de las", "del", "y"). Returns the index just past the chain, or -1.
   * A bare "la/los/las" is not a connector without "de".
   */
  const particleChainEnd = (j: number): number => {
    // eslint-disable-next-line security/detect-object-injection
    const tok = tokens[j];
    if (!tok) return -1;
    if (tok.norm === "DEL" || tok.norm === "Y") return j + 1;
    if (tok.norm !== "DE") return -1;
    const next = tokens[j + 1];
    if (next && (next.norm === "LA" || next.norm === "LAS" || next.norm === "LOS") && gapOk(tok, next)) {
      return j + 2;
    }
    return j + 1;
  };

  interface Sequence {
    /** Token indices of name tokens (particles excluded), in order. */
    nameIdx: number[];
    endIdx: number;
    unknownSurname: boolean;
    unknownFirst: boolean;
    inverted: boolean;
  }

  /**
   * Unknown-surname context gates, measured against the benign fixture:
   * - A lowercase unknown surname ("Elena quilbex") is indistinguishable
   *   from a lowercase verb ("Elena smiled", "frank ocean played"), so it
   *   always needs following person context (personhood verb, possessive,
   *   punctuation/line end) or a preceding cue.
   * - An unknown token extending an already-valid sequence
   *   ("José García Quilbex" vs "Spring Garden Festival opens") needs the
   *   same context in any casing.
   * - Title-Case/ALL-CAPS unknown surname as the second token
   *   ("Elena Quilbex", "Elena QUILBEX") fires on shape alone (parity).
   */
  const unknownSurnameEligible = (first: TokenPos, tok: TokenPos, seqLen: number): boolean => {
    if (!unknownReview || !isUnknownCandidate(tok) || isEmailPart(tok)) return false;
    if (seqLen > 3) return false;
    if (tok.casing === "lower" && EXTENSION_COMMON_BLOCKERS.has(tok.norm)) return false;
    if (tok.casing !== "lower" && seqLen < 2) return true;
    const after = text.slice(tok.end, Math.min(text.length, tok.end + 28));
    if (PERSON_VERB_AFTER_RE.test(after)) return true;
    if (/^['’]s\b/.test(after)) return true;
    if (/^\s*(?:[,:;.!?)\]]|\r?\n|$)/.test(after)) return true;
    const before = text.slice(Math.max(0, first.start - 40), first.start);
    return TIER2_PRECEDING_CUE_RE.test(before);
  };

  /**
   * Extend a sequence starting with name token(s) already accepted.
   * `allowUnknownSurname` is false for unknown-first sequences (that pair
   * is the both-unknown path, which needs person context).
   */
  const extendSequence = (
    nameIdx: number[],
    allowUnknownSurname: boolean
  ): { nameIdx: number[]; unknownSurname: boolean; particleBeforeLast: boolean } => {
    const first = tokens[nameIdx[0]];
    let j = nameIdx[nameIdx.length - 1] + 1;
    let unknownSurname = false;
    let particleBeforeLast = false;
    while (j < tokens.length && nameIdx.length < 6) {
      // eslint-disable-next-line security/detect-object-injection
      const tok = tokens[j];
      const prev = tokens[j - 1];
      if (!gapOk(prev, tok)) break;
      if (PARTICLE_NORMS.has(tok.norm)) {
        const chainEnd = particleChainEnd(j);
        if (chainEnd === -1 || chainEnd >= tokens.length) break;
        // Validate gaps across the chain and into the following name token.
        let chainOk = true;
        for (let k = j; k < chainEnd; k++) {
          // eslint-disable-next-line security/detect-object-injection
          if (!gapOk(tokens[k], tokens[k + 1])) chainOk = false;
        }
        // eslint-disable-next-line security/detect-object-injection
        const after = tokens[chainEnd];
        if (!chainOk || isEmailPart(after)) break;
        if (isDictName(after)) {
          nameIdx.push(chainEnd);
          particleBeforeLast = true;
          j = chainEnd + 1;
          continue;
        }
        if (allowUnknownSurname && unknownSurnameEligible(first, after, nameIdx.length)) {
          nameIdx.push(chainEnd);
          unknownSurname = true;
          particleBeforeLast = true;
          j = chainEnd + 1;
        }
        break;
      }
      if (isEmailPart(tok)) break;
      if (tok.casing === "lower" && EXTENSION_COMMON_BLOCKERS.has(tok.norm)) break;
      if (isDictName(tok)) {
        nameIdx.push(j);
        particleBeforeLast = false;
        j++;
        continue;
      }
      if (allowUnknownSurname && unknownSurnameEligible(first, tok, nameIdx.length)) {
        // "Care Unit"-class trim: a common-noun first token plus an unknown
        // second token is a unit/phrase, not a person. A dictionary surname
        // after the same first token still matched above.
        if (nameIdx.length === 1 && COMMON_NOUN_FIRST.has(first.norm)) break;
        nameIdx.push(j);
        unknownSurname = true;
        particleBeforeLast = false;
        j++;
      }
      break;
    }
    return { nameIdx, unknownSurname, particleBeforeLast };
  };

  const sequenceValid = (
    nameIdx: number[],
    unknownSurname: boolean,
    particleBeforeLast: boolean
  ): boolean => {
    if (nameIdx.length < 2) return false;
    // eslint-disable-next-line security/detect-object-injection
    const nameToks = nameIdx.map((k) => tokens[k]);
    // All-common-noun lowercase/caps prose ("river ocean forest") is not a
    // name; Title-Case and mixed sequences are kept for recall.
    if (
      nameToks.every((t) => t.casing === "lower" || t.casing === "caps") &&
      nameToks.every((t) => COMMON_NOUN_WORDS.has(t.norm))
    ) {
      return false;
    }
    if (unknownSurname || particleBeforeLast) return true;
    return isLastNameEntry(nameToks[nameToks.length - 1].norm);
  };

  /** Trim trailing given-name-only tokens that overshot the surname. */
  const trimSequence = (nameIdx: number[], unknownSurname: boolean): number[] => {
    const out = [...nameIdx];
    while (
      out.length > 2 &&
      !unknownSurname &&
      !isLastNameEntry(tokens[out[out.length - 1]].norm)
    ) {
      out.pop();
    }
    return out;
  };

  const tryForwardSequence = (i: number): Sequence | null => {
    // eslint-disable-next-line security/detect-object-injection
    const t1 = tokens[i];
    if (isEmailPart(t1)) return null;
    if (isFirstNameEntry(t1.norm) && !PARTICLE_NORMS.has(t1.norm)) {
      const ext = extendSequence([i], true);
      const nameIdx = trimSequence(ext.nameIdx, ext.unknownSurname);
      if (!sequenceValid(nameIdx, ext.unknownSurname, ext.particleBeforeLast && nameIdx.length === ext.nameIdx.length)) {
        return null;
      }
      return {
        nameIdx,
        endIdx: nameIdx[nameIdx.length - 1],
        unknownSurname: ext.unknownSurname,
        unknownFirst: false,
        inverted: false,
      };
    }
    if (!unknownReview || t1.casing !== "title" || !isUnknownCandidate(t1)) return null;
    const t2 = tokens[i + 1];
    if (!t2 || !gapOk(t1, t2)) return null;
    // Invented/rare first name + dictionary surname ("Zorvanna Torres",
    // "Zorvanna de la Cruz"): review-only.
    if ((isDictName(t2) && isLastNameEntry(t2.norm)) || PARTICLE_NORMS.has(t2.norm)) {
      const ext = extendSequence([i], false);
      const nameIdx = trimSequence(ext.nameIdx, false);
      // The dictionary surname after an unknown first name must not be
      // lowercase: "Baseline clear" is prose (adjective), not a person.
      // "Zorvanna torres" lowercase-surname is a documented limit.
      // eslint-disable-next-line security/detect-object-injection
      if (nameIdx.length >= 2 && tokens[nameIdx[1]].casing === "lower") return null;
      // eslint-disable-next-line security/detect-object-injection
      const hasDictSurname = nameIdx.slice(1).some((k) => isLastNameEntry(tokens[k].norm));
      if (nameIdx.length >= 2 && hasDictSurname && sequenceValid(nameIdx, false, ext.particleBeforeLast)) {
        return { nameIdx, endIdx: nameIdx[nameIdx.length - 1], unknownSurname: false, unknownFirst: true, inverted: false };
      }
      return null;
    }
    // Both-invented Title-Case pair: only with strong person context
    // (preceding cue, following personhood verb, or possessive). A bare
    // both-unknown pair with no cue stays a documented limit — it is
    // indistinguishable from Title-Case phrases.
    if ((t2.casing === "title" || t2.casing === "mixed") && isUnknownCandidate(t2) && !isEmailPart(t2)) {
      const before = text.slice(Math.max(0, t1.start - 40), t1.start);
      const after = text.slice(t2.end, Math.min(text.length, t2.end + 28));
      const hasContext =
        TIER2_PRECEDING_CUE_RE.test(before) ||
        PERSON_VERB_AFTER_RE.test(after) ||
        /^['’]s\b/.test(after);
      if (hasContext) {
        return { nameIdx: [i, i + 1], endIdx: i + 1, unknownSurname: true, unknownFirst: true, inverted: false };
      }
    }
    return null;
  };

  /**
   * Inverted roster form: Surname [Surname], Given [Given]
   * ("García López, José", "Torres, Elena", "de la Cruz, Juan").
   * A common-given first token keeps the forward parse so
   * "Elena Torres, Carlos" is not swallowed as one inverted name.
   */
  const tryInvertedSequence = (i: number): Sequence | null => {
    // eslint-disable-next-line security/detect-object-injection
    const t1 = tokens[i];
    if (isEmailPart(t1) || COMMON_GIVEN_NAMES.has(t1.norm)) return null;
    const surnameIdx: number[] = [];
    let j = i;
    if (PARTICLE_NORMS.has(t1.norm)) {
      const chainEnd = particleChainEnd(i);
      if (chainEnd === -1 || chainEnd >= tokens.length) return null;
      // eslint-disable-next-line security/detect-object-injection
      const after = tokens[chainEnd];
      if (!isDictName(after) || !isLastNameEntry(after.norm)) return null;
      surnameIdx.push(chainEnd);
      j = chainEnd + 1;
    } else if (isLastNameEntry(t1.norm) && !isBlocked(t1.norm)) {
      surnameIdx.push(i);
      j = i + 1;
      // Optional second surname, only when a comma follows it.
      // eslint-disable-next-line security/detect-object-injection
      const t2 = tokens[j];
      const t3 = tokens[j + 1];
      if (
        t2 && t3 && isDictName(t2) && isLastNameEntry(t2.norm) &&
        !COMMON_GIVEN_NAMES.has(t2.norm) &&
        gapOk(t1, t2) && COMMA_GAP_RE.test(text.slice(t2.end, t3.start))
      ) {
        surnameIdx.push(j);
        j++;
      }
    } else if (unknownReview && t1.casing === "title" && isUnknownCandidate(t1)) {
      // Unknown surname inverted ("Quilbex, Elena"): review-only.
      surnameIdx.push(i);
      j = i + 1;
    } else {
      return null;
    }
    // eslint-disable-next-line security/detect-object-injection
    const given = tokens[j];
    if (!given) return null;
    const prevSurname = tokens[surnameIdx[surnameIdx.length - 1]];
    if (!COMMA_GAP_RE.test(text.slice(prevSurname.end, given.start))) return null;
    if (isEmailPart(given)) return null;
    const givenIdx: number[] = [];
    let unknownGiven = false;
    if (isDictName(given) && isFirstNameEntry(given.norm)) {
      givenIdx.push(j);
      const second = tokens[j + 1];
      if (
        second && gapOk(given, second) && isDictName(second) &&
        COMMON_GIVEN_NAMES.has(second.norm)
      ) {
        givenIdx.push(j + 1);
      }
    } else if (unknownReview && given.casing === "title" && isUnknownCandidate(given)) {
      givenIdx.push(j);
      unknownGiven = true;
    } else {
      return null;
    }
    const nameIdx = [...surnameIdx, ...givenIdx];
    return {
      nameIdx,
      endIdx: givenIdx[givenIdx.length - 1],
      // eslint-disable-next-line security/detect-object-injection
      unknownSurname: unknownGiven || surnameIdx.some((k) => !isLastNameEntry(tokens[k].norm)),
      unknownFirst: false,
      inverted: true,
    };
  };

  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    // eslint-disable-next-line security/detect-object-injection
    const t1 = tokens[i];
    if (isBlocked(t1.norm)) continue;
    if (isSentenceStart(text, t1.start) && SENTENCE_INITIAL_BLOCKLIST.has(t1.norm)) continue;

    const seq = tryInvertedSequence(i) ?? tryForwardSequence(i);
    if (!seq) continue;
    const startPos = t1.start;
    const endPos = tokens[seq.endIdx].end;
    const value = text.slice(startPos, endPos);
    if (GENERIC_NAME_LABELS.has(value.toLowerCase().trim())) continue;
    if (overlapsAny(startPos, endPos, occupied)) continue;
    // Particle casing never decides review: "Juan de la Cruz" is a
    // Title-Case name with lowercase particles and stays auto-eligible;
    // ALL-CAPS/lowercase name tokens surface review-only.
    const nonTitleCasing = seq.nameIdx.some((k) => {
      // eslint-disable-next-line security/detect-object-injection
      const c = tokens[k].casing;
      return c !== "title" && c !== "mixed";
    });
    const reviewOnly = seq.unknownSurname || seq.unknownFirst || nonTitleCasing;
    results.push({
      category: "possible_name",
      confidence: seq.unknownSurname || seq.unknownFirst ? 0.6 : nonTitleCasing ? 0.62 : 0.78,
      value,
      start: startPos,
      end: endPos,
      entityType: "patient_name",
      tier: reviewOnly ? 2 : 1,
      reviewOnly,
      source: reviewOnly ? "bare-tier2" : "bare-tier1",
      contextSnippet: extractContextSnippet(text, startPos, endPos),
    });
    occupied.push({ start: startPos, end: endPos });
    for (let k = i; k <= seq.endIdx; k++) usedTokenIndices.add(k);
    i = seq.endIdx;
  }
  // Pass 2: Tier 2 (context-gated single names, review-only) & Tier 3 (strict opt-in, review-only)
  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    // eslint-disable-next-line security/detect-object-injection
    const tok = tokens[i];
    if (tok.casing === "caps" || tok.casing === "lower") continue;
    if (PARTICLE_NORMS.has(tok.norm)) continue;
    if (overlapsAny(tok.start, tok.end, occupied)) continue;
    if (isBlocked(tok.norm)) continue;
    if (GENERIC_NAME_LABELS.has(tok.raw.toLowerCase())) continue;
    // A token inside an email address is never a name ("jose@example.com"
    // must not surface "jose" via the nearby-PII cue).
    if (isEmailPart(tok)) continue;

    const beforeWindow = text.slice(Math.max(0, tok.start - 40), tok.start);
    const afterWindow = text.slice(tok.end, Math.min(text.length, tok.end + 40));

    const inDict = isFirstNameEntry(tok.norm) || isLastNameEntry(tok.norm);
    if (!inDict) {
      // Invented/rare single name with a STRONG cue only: honorific or
      // label ("Dr. Quilbex", "Paciente: Quilbex") or possessive
      // ("Quilbex's chart"). Weak cues (by/from/to) and bare unknown
      // singles stay missed — that is the FP cliff. Review-only.
      const strongCue =
        STRONG_SINGLE_CUE_RE.test(beforeWindow) || /^['’]s\b/.test(afterWindow);
      if (strongCue && isUnknownCandidate(tok) && !/^\s*:/.test(afterWindow)) {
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
      }
      continue;
    }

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
