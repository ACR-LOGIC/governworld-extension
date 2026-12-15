// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

/**
 * Checkout Guard + Parental Control — pure decision logic.
 *
 * This module is imported by the content script, so it must stay lean
 * (content.js has a hard size gate) and must never hold secrets: no codes,
 * no card fragments beyond the first4/last4 a caller passes in for a single
 * comparison, and never a full card number. Storage, encryption, and the
 * code verifier live in familyGuardVault.ts, which the content script does
 * not import.
 *
 * Honest limits, by design:
 * - Checkout detection is a heuristic over visible page signals. A checkout
 *   that shows none of these signals, or a pay step inside a cross-origin
 *   frame the extension cannot read, may not be recognized.
 * - Parental Control only acts on a site's own mature label (standard
 *   rating meta signals). GovernWorld does no content classification of its
 *   own, so an unlabeled site may not be blocked.
 */

export const CHECKOUT_GUARD_VAULT_KEY = "checkoutGuardVault";
export const CHECKOUT_GUARD_ENFORCEMENT_KEY = "checkoutGuardEnforcement";
export const PARENTAL_CONTROL_VAULT_KEY = "parentalControlVault";
export const PARENTAL_CONTROL_ENFORCEMENT_KEY = "parentalControlEnforcement";
export const FAMILY_GUARD_ATTEMPTS_KEY = "familyGuardAttempts";

export type FamilyGuardFeature = "checkout" | "parental";

export interface CardFragment {
  first4: string;
  last4: string;
}

export interface CheckoutGuardConfig {
  enabled: boolean;
  watchAnySite: boolean;
  cards: CardFragment[];
  whitelist: string[];
}

export interface ParentalControlConfig {
  enabled: boolean;
  whitelist: string[];
}

export const DEFAULT_CHECKOUT_CONFIG: CheckoutGuardConfig = {
  enabled: false,
  watchAnySite: false,
  cards: [],
  whitelist: [],
};

export const DEFAULT_PARENTAL_CONFIG: ParentalControlConfig = {
  enabled: false,
  whitelist: [],
};

const FOUR_DIGITS = /^\d{4}$/;

export function isCardFragment(value: unknown): value is CardFragment {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<CardFragment>;
  return (
    typeof candidate.first4 === "string" &&
    FOUR_DIGITS.test(candidate.first4) &&
    typeof candidate.last4 === "string" &&
    FOUR_DIGITS.test(candidate.last4)
  );
}

/** Normalize user-entered fragments; invalid rows are dropped, never guessed. */
export function normalizeCards(value: unknown): CardFragment[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const cards: CardFragment[] = [];
  for (const entry of value) {
    if (!isCardFragment(entry)) continue;
    const key = `${entry.first4}:${entry.last4}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ first4: entry.first4, last4: entry.last4 });
    if (cards.length >= 50) break;
  }
  return cards;
}

/** Hostnames only — a whitelist entry never stores a path or page content. */
export function normalizeWhitelist(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const hosts = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const host = entry.trim().toLowerCase();
    // eslint-disable-next-line security/detect-unsafe-regex -- anchored hostname shape, no nested quantifiers over the same class
    if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) && !host.includes("..")) hosts.add(host);
    if (hosts.size >= 200) break;
  }
  return [...hosts];
}

export function normalizeCheckoutConfig(value: unknown): CheckoutGuardConfig {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_CHECKOUT_CONFIG, cards: [], whitelist: [] };
  const candidate = value as Partial<CheckoutGuardConfig>;
  return {
    enabled: candidate.enabled === true,
    watchAnySite: candidate.watchAnySite === true,
    cards: normalizeCards(candidate.cards),
    whitelist: normalizeWhitelist(candidate.whitelist),
  };
}

export function normalizeParentalConfig(value: unknown): ParentalControlConfig {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_PARENTAL_CONFIG, whitelist: [] };
  const candidate = value as Partial<ParentalControlConfig>;
  return {
    enabled: candidate.enabled === true,
    whitelist: normalizeWhitelist(candidate.whitelist),
  };
}

/** Exact host or a subdomain of a whitelisted host. */
export function isWhitelistedHost(hostname: string, whitelist: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  return whitelist.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

/**
 * Card-like digit sequences: 13–19 digits, optionally grouped with spaces or
 * dashes. Returns only the first4/last4 of each sequence — the full sequence
 * is never returned, stored, or logged by callers of this module.
 */
export function extractCardFragmentCandidates(text: string): CardFragment[] {
  const out: CardFragment[] = [];
  const seen = new Set<string>();
  const add = (digits: string): void => {
    if (digits.length < 13 || digits.length > 19 || out.length >= 20) return;
    const fragment = { first4: digits.slice(0, 4), last4: digits.slice(-4) };
    const key = `${fragment.first4}:${fragment.last4}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(fragment);
    }
  };
  // Maximal digit runs (groups joined by single spaces/dashes). A single
  // contiguous run longer than 19 digits is an order/tracking id, never a
  // card, and is not truncated into one. A longer grouped run (a card next
  // to another number) is checked by consecutive-group windows.
  // eslint-disable-next-line security/detect-unsafe-regex -- digit groups joined by single separators; linear scan
  for (const match of text.matchAll(/\d+(?:[ -]\d+)*/g)) {
    const groups = match[0].split(/[ -]/);
    const total = groups.reduce((sum, group) => sum + group.length, 0);
    if (total >= 13 && total <= 19) {
      add(groups.join(""));
    } else if (total > 19 && groups.length > 1) {
      for (let start = 0; start < groups.length; start += 1) {
        let digits = "";
        for (let end = start; end < groups.length && digits.length <= 19; end += 1) {
          // eslint-disable-next-line security/detect-object-injection -- internal loop index
          digits += groups[end];
          if (digits.length >= 13) add(digits);
        }
      }
    }
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Saved-card displays reveal only the ending: "•••• 4242", "****4242",
 * "ending in 4242", "termina en 4242". Returns the last4 values found.
 */
export function extractSavedCardLast4(text: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /[•·*xX]{2,}[\s-]*(\d{4})\b/g,
    /\bending in\s+(\d{4})\b/gi,
    /\btermina en\s+(\d{4})\b/gi,
    /\blast (?:four|4) digits?\s*(?:are|:)?\s*(\d{4})\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]) out.add(match[1]);
      if (out.size >= 20) break;
    }
  }
  return [...out];
}

/**
 * A candidate matches when its opening digits match a saved first4 (many
 * banks share opening digits, so this can catch a family card that was
 * never saved) or its ending matches a saved last4 (how saved cards are
 * usually shown).
 */
export function fragmentMatchesCards(candidate: CardFragment, cards: readonly CardFragment[]): boolean {
  return cards.some((card) => card.first4 === candidate.first4 || card.last4 === candidate.last4);
}

const CHECKOUT_SIGNAL_PATTERNS: RegExp[] = [
  /\bcheckout\b/i,
  /\bcheck out\b/i,
  /\bpayment\b/i,
  /\bpay now\b/i,
  /\bamount due\b/i,
  /\btotal due\b/i,
  /\border total\b/i,
  /\bplace (?:your )?order\b/i,
  /\bcomplete (?:your )?purchase\b/i,
  /\bcard number\b/i,
  /\bexpir(?:y|ation|es)\b/i,
  /\bcvv\b|\bcvc\b/i,
  /\bbilling\b/i,
  /\btax(?:es)?\b/i,
  /\bsaved card\b/i,
  /\bpagar\b/i,
  /\bpago\b/i,
  /\bimpuestos?\b/i,
  /\btotal a pagar\b/i,
  /\bfinalizar (?:la )?compra\b/i,
  /\bn[úu]mero de tarjeta\b/i,
  /\bfacturaci[óo]n\b/i,
];

/** Count distinct checkout/payment signals in visible text (bounded input). */
export function countCheckoutSignals(text: string): number {
  const bounded = text.slice(0, 20000);
  let count = 0;
  for (const pattern of CHECKOUT_SIGNAL_PATTERNS) {
    if (pattern.test(bounded)) count += 1;
  }
  return count;
}

const PAY_ACTION_PATTERN =
  /\b(pay|place (?:your )?order|complete (?:your )?purchase|process payment|confirm payment|confirm order|buy now|checkout|pagar|confirmar pago|finalizar compra|realizar pedido)\b/i;

/** Does this control's label read as the pay / process-payment step? */
export function isPayActionLabel(label: string): boolean {
  return PAY_ACTION_PATTERN.test(label.slice(0, 200));
}

export type CheckoutDecision = "allow" | "block";

export interface CheckoutEvaluation {
  enabled: boolean;
  whitelisted: boolean;
  /** The clicked control reads as pay/process, or submits a checkout form. */
  payAction: boolean;
  signalCount: number;
  /** A card candidate matched a saved first4/last4. */
  fragmentMatch: boolean;
  /** Any card candidate (full sequence or saved last4) was visible at all. */
  candidateSeen: boolean;
}

/**
 * Block the pay step when checkout signals are present and either a saved
 * fragment matches, or no card candidate is visible at all (one-click /
 * wallet checkout with a saved card the page never shows — fail closed).
 * A visible card that matches nothing saved is allowed: it is not one of
 * the protected cards.
 */
export function evaluateCheckout(evaluation: CheckoutEvaluation): CheckoutDecision {
  if (!evaluation.enabled || evaluation.whitelisted || !evaluation.payAction) return "allow";
  if (evaluation.signalCount < 2) return "allow";
  if (evaluation.fragmentMatch) return "block";
  if (!evaluation.candidateSeen) return "block";
  return "allow";
}

/** Any-site watch: a matching card-like sequence anywhere is blocked. */
export function evaluateAnySiteWatch(input: {
  enabled: boolean;
  watchAnySite: boolean;
  whitelisted: boolean;
  fragmentMatch: boolean;
}): CheckoutDecision {
  if (!input.enabled || !input.watchAnySite || input.whitelisted) return "allow";
  return input.fragmentMatch ? "block" : "allow";
}

export interface MetaSignal {
  name: string;
  property: string;
  content: string;
}

const RTA_LABEL = "RTA-5042-1996-1400-1577-RTA";

/**
 * Only a site's own mature label counts: the standard RTA label, rating /
 * age-rating meta values that say adult/mature/18+, or an OpenGraph age
 * restriction of 18+. No label, no block — GovernWorld classifies nothing.
 */
export function detectMatureLabel(metas: readonly MetaSignal[]): boolean {
  for (const meta of metas) {
    const name = meta.name.trim().toLowerCase();
    const property = meta.property.trim().toLowerCase();
    const content = meta.content.trim().toLowerCase();
    if (!content) continue;
    if (meta.content.includes(RTA_LABEL)) return true;
    if (property === "og:restrictions:age" && /^(18|19|2\d)\+?$/.test(content)) return true;
    if (
      (name === "rating" || name === "age-rating" || name === "content-rating" || name === "audience") &&
      /\b(adult|mature|restricted|18\+|rta)\b/.test(content)
    ) {
      return true;
    }
  }
  return false;
}

export function evaluateParental(input: {
  enabled: boolean;
  whitelisted: boolean;
  matureLabeled: boolean;
}): CheckoutDecision {
  if (!input.enabled || input.whitelisted) return "allow";
  return input.matureLabeled ? "block" : "allow";
}
