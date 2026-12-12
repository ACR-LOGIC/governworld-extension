// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * "Never block" exception rules (Feature 1: three-dot menu on findings).
 *
 * A rule is an explicit, user-created, deterministic exception: a finding the
 * user chose not to block/mask, with a recorded justification. Rules live only
 * in chrome.storage.local, are viewable/removable in Settings, and are never
 * created silently. Exact-value rules store a SHA-256 hash of the normalized
 * value plus the already-masked preview — never the raw value — so the
 * exception list does not become a second copy of the sensitive data.
 * Category rules ("any future email on this page") store no value at all.
 *
 * Detection recall is reduced ONLY where a rule matches, and every surface
 * that applies rules discloses how many findings were excepted, so coverage
 * is never claimed over values the user excepted.
 */

import type { FindingCategory } from "./types.js";

export const FINDING_EXCEPTIONS_KEY = "findingExceptions";
export const MAX_FINDING_EXCEPTIONS = 200;

export type ExceptionScope = "page" | "general";
export type ExceptionMatch = "value" | "category";
export type ExceptionJustification =
  | "false-negative"
  | "training-data"
  | "email-login-page"
  | "safe-page";

export const EXCEPTION_JUSTIFICATIONS: ExceptionJustification[] = [
  "false-negative",
  "training-data",
  "email-login-page",
  "safe-page",
];

/** Justifications that are tied to a place: they must save that place. */
export function justificationRequiresPage(justification: ExceptionJustification): boolean {
  return justification === "email-login-page" || justification === "safe-page";
}

export interface FindingExceptionRule {
  id: string;
  createdAt: number;
  scope: ExceptionScope;
  /**
   * Where a page-scoped rule applies: origin + pathname for a web page
   * (query/hash dropped — login pages carry session parameters that change
   * every visit), or `doc:<file name>` for a document. Absent for general.
   */
  scopeKey?: string;
  category: FindingCategory;
  match: ExceptionMatch;
  /** SHA-256 hex of `${category}:${normalizedValue}`; value rules only. */
  valueHash?: string;
  /** Masked preview (e.g. "a***@example.com") for the Settings list. */
  valuePreview?: string;
  justification: ExceptionJustification;
  note?: string;
}

export interface ExceptionCandidate {
  category: FindingCategory;
  value: string;
}

/**
 * Deterministic page key for a URL: origin + pathname. Returns null for
 * anything that is not an http(s)/file page, so a page-scoped rule is never
 * saved against a place that cannot be matched again.
 */
export function pageScopeKeyForUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    if (parsed.protocol === "file:") {
      return `file://${parsed.pathname}`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Deterministic scope key for a document, by file name. */
export function documentScopeKeyForName(name: string | undefined | null): string | null {
  const trimmed = (name ?? "").trim().toLowerCase();
  return trimmed ? `doc:${trimmed}` : null;
}

/**
 * Normalize a value the same way at rule-creation and at match time, so
 * formatting differences do not defeat an exact-value rule: case and accents
 * fold, whitespace collapses, and digit sequences compare by digits alone
 * ("123-45-6789" and "123 45 6789" are the same SSN).
 */
export function normalizeExceptionValue(category: FindingCategory, value: string): string {
  const collapsed = value.trim().replace(/\s+/g, " ");
  if (/^[\d\s().+-]+$/.test(collapsed)) {
    const digits = collapsed.replace(/\D/g, "");
    if (digits.length >= 6) return digits;
  }
  const folded = collapsed
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
  void category;
  return folded;
}

/** Synchronous SHA-256 (hex). Detection paths are synchronous; crypto.subtle is not. */
export function sha256HexSync(input: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < padded.length; block += 64) {
    // eslint-disable-next-line security/detect-object-injection
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      // eslint-disable-next-line security/detect-object-injection
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      // eslint-disable-next-line security/detect-object-injection
      const t1 = (h + s1 + ch + K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => (x >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

export function exceptionValueHash(category: FindingCategory, value: string): string {
  return sha256HexSync(`${category}:${normalizeExceptionValue(category, value)}`);
}

export interface BuildExceptionInput {
  scope: ExceptionScope;
  scopeKey?: string | null;
  category: FindingCategory;
  match: ExceptionMatch;
  value?: string;
  valuePreview?: string;
  justification: ExceptionJustification;
  note?: string;
  id?: string;
  createdAt?: number;
}

/**
 * Build a rule from the user's explicit choices. Throws with a plain reason
 * when the choices cannot be saved deterministically — the scope is never
 * guessed: a page-tied justification without a page, or a page scope without
 * a scope key, is an error the UI surfaces, not a silent widening to general.
 */
export function buildFindingExceptionRule(input: BuildExceptionInput): FindingExceptionRule {
  if (!EXCEPTION_JUSTIFICATIONS.includes(input.justification)) {
    throw new Error("Choose a justification for this Never block rule.");
  }
  if (justificationRequiresPage(input.justification) && input.scope !== "page") {
    throw new Error("This justification is tied to this page, so the rule must be for this page only.");
  }
  const scopeKey = input.scopeKey?.trim() ? input.scopeKey.trim() : undefined;
  if (input.scope === "page" && !scopeKey) {
    throw new Error("This page could not be identified, so a page-only rule cannot be saved. Choose “in general” or cancel.");
  }
  let valueHash: string | undefined;
  if (input.match === "value") {
    const value = (input.value ?? "").trim();
    if (value.length < 2) {
      throw new Error("The exact value is no longer available, so a value rule cannot be saved.");
    }
    valueHash = exceptionValueHash(input.category, value);
  }
  const note = input.note?.trim().slice(0, 200);
  return {
    id: input.id ?? `exc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: input.createdAt ?? Date.now(),
    scope: input.scope,
    ...(input.scope === "page" && scopeKey ? { scopeKey } : {}),
    category: input.category,
    match: input.match,
    ...(valueHash ? { valueHash } : {}),
    ...(input.valuePreview?.trim() ? { valuePreview: input.valuePreview.trim().slice(0, 120) } : {}),
    justification: input.justification,
    ...(note ? { note } : {}),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parse one stored rule; anything malformed is dropped (fail closed: no rule). */
export function parseFindingExceptionRule(raw: unknown): FindingExceptionRule | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 80) return null;
  if (raw.scope !== "page" && raw.scope !== "general") return null;
  if (raw.match !== "value" && raw.match !== "category") return null;
  if (typeof raw.category !== "string" || !raw.category || raw.category.length > 40) return null;
  if (!EXCEPTION_JUSTIFICATIONS.includes(raw.justification as ExceptionJustification)) return null;
  const scopeKey = typeof raw.scopeKey === "string" && raw.scopeKey.trim() ? raw.scopeKey.trim().slice(0, 2048) : undefined;
  if (raw.scope === "page" && !scopeKey) return null;
  if (justificationRequiresPage(raw.justification as ExceptionJustification) && raw.scope !== "page") return null;
  const valueHash = typeof raw.valueHash === "string" && /^[0-9a-f]{64}$/.test(raw.valueHash) ? raw.valueHash : undefined;
  if (raw.match === "value" && !valueHash) return null;
  return {
    id: raw.id.trim(),
    createdAt: typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    scope: raw.scope,
    ...(raw.scope === "page" && scopeKey ? { scopeKey } : {}),
    category: raw.category as FindingCategory,
    match: raw.match,
    ...(raw.match === "value" && valueHash ? { valueHash } : {}),
    ...(typeof raw.valuePreview === "string" && raw.valuePreview.trim()
      ? { valuePreview: raw.valuePreview.trim().slice(0, 120) }
      : {}),
    justification: raw.justification as ExceptionJustification,
    ...(typeof raw.note === "string" && raw.note.trim() ? { note: raw.note.trim().slice(0, 200) } : {}),
  };
}

export function parseFindingExceptionRules(raw: unknown): FindingExceptionRule[] {
  if (!Array.isArray(raw)) return [];
  const out: FindingExceptionRule[] = [];
  for (const item of raw.slice(0, MAX_FINDING_EXCEPTIONS)) {
    const parsed = parseFindingExceptionRule(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export async function loadFindingExceptions(): Promise<FindingExceptionRule[]> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return [];
    const raw = await chrome.storage.local.get(FINDING_EXCEPTIONS_KEY);
    // eslint-disable-next-line security/detect-object-injection
    return parseFindingExceptionRules(raw[FINDING_EXCEPTIONS_KEY]);
  } catch {
    return [];
  }
}

export async function saveFindingExceptions(rules: FindingExceptionRule[]): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    [FINDING_EXCEPTIONS_KEY]: rules.slice(0, MAX_FINDING_EXCEPTIONS),
  });
}

function sameRule(a: FindingExceptionRule, b: FindingExceptionRule): boolean {
  return (
    a.scope === b.scope &&
    a.scopeKey === b.scopeKey &&
    a.category === b.category &&
    a.match === b.match &&
    a.valueHash === b.valueHash
  );
}

/** Add a rule, deduping an identical existing rule instead of stacking copies. */
export async function addFindingException(
  rule: FindingExceptionRule
): Promise<{ rules: FindingExceptionRule[]; added: boolean }> {
  const existing = await loadFindingExceptions();
  if (existing.some((r) => sameRule(r, rule))) return { rules: existing, added: false };
  const rules = [...existing, rule].slice(0, MAX_FINDING_EXCEPTIONS);
  await saveFindingExceptions(rules);
  return { rules, added: true };
}

export async function removeFindingException(
  id: string
): Promise<FindingExceptionRule[]> {
  const rules = (await loadFindingExceptions()).filter((r) => r.id !== id);
  await saveFindingExceptions(rules);
  return rules;
}

/** True when one rule excepts one candidate in one context (page/document key). */
export function exceptionRuleMatches(
  rule: FindingExceptionRule,
  candidate: ExceptionCandidate,
  contextKey: string | null
): boolean {
  if (rule.category !== candidate.category) return false;
  if (rule.scope === "page" && (!contextKey || rule.scopeKey !== contextKey)) return false;
  if (rule.match === "category") return true;
  return rule.valueHash === exceptionValueHash(candidate.category, candidate.value);
}

/**
 * Split detector matches into kept vs excepted. `protectedCategories`
 * (administrator-enforced) are never excepted by a user rule: a managed
 * policy outranks a local Never block choice, and the finding stays visible
 * rather than the rule silently overriding the administrator.
 */
export function partitionByExceptions<T extends ExceptionCandidate>(
  matches: readonly T[],
  rules: readonly FindingExceptionRule[],
  contextKey: string | null,
  protectedCategories?: ReadonlySet<string>
): { kept: T[]; excepted: T[] } {
  if (rules.length === 0 || matches.length === 0) return { kept: [...matches], excepted: [] };
  const kept: T[] = [];
  const excepted: T[] = [];
  for (const match of matches) {
    const isProtected = protectedCategories?.has(match.category) === true;
    if (!isProtected && rules.some((rule) => exceptionRuleMatches(rule, match, contextKey))) {
      excepted.push(match);
    } else {
      kept.push(match);
    }
  }
  return { kept, excepted };
}
