// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 5: Plain-language, correct-by-construction Rule Builder (replaces the
// 4-step regex Logic Wizard).
//
// Invariants:
// - One screen, clause rows: field -> valid operator for that field -> value.
// - No regex shown by default (read-only Advanced disclosure only).
// - Live plain-language sentence echoes the rule back for human auditability.
// - Explicit single-group boolean join (ALL/AND or ANY/OR — never ambiguous mixed AND/OR).
// - One-step path for exact values (field = "exact_text" skips operator choice).
// - Live "will catch / will not catch" preview with highlighted spans + custom test box.
// - Validation + preview evidence required before enabling; new rules default to draft.
// - Purely local & deterministic — zero LLM / zero network.

import { isSafeRegex } from "./wizardAnalyzer.js";
import type { CustomPattern, CustomPatternCategory } from "./customPatterns.js";

export type RuleField =
  | "exact_text"
  | "email_address"
  | "id_code"
  | "person_name"
  | "phone_number"
  | "custom_text";

export type RuleOperator =
  | "equals_exact"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "matches_format";

export type RuleJoin = "OR" | "AND";
export type RuleAction = "redact" | "warn" | "block";

export interface RuleClause {
  id: string;
  field: RuleField;
  operator: RuleOperator;
  value: string;
}

export interface RuleBuilderSpec {
  name: string;
  action: RuleAction;
  join: RuleJoin;
  clauses: RuleClause[];
  caseSensitive?: boolean;
  /** Drafts arrive disabled until the user reviews preview evidence and activates them. */
  status?: "draft" | "active";
}

export interface RuleFieldMeta {
  field: RuleField;
  label: string;
  placeholder: string;
  category: CustomPatternCategory;
  operators: readonly RuleOperator[];
  /** True when the user can skip picking an operator (one-step exact value flow). */
  oneStepExact?: boolean;
}

export const RULE_FIELDS: readonly RuleFieldMeta[] = [
  {
    field: "exact_text",
    label: "Exact value / text",
    placeholder: "e.g. alice@acme.com or ACME-9942",
    category: "custom",
    operators: ["equals_exact"],
    oneStepExact: true,
  },
  {
    field: "email_address",
    label: "Email address",
    placeholder: "e.g. @example.com",
    category: "email",
    operators: ["ends_with", "starts_with", "contains", "equals_exact"],
  },
  {
    field: "id_code",
    label: "ID / Reference code",
    placeholder: "e.g. CASE- or MRN-####",
    category: "custom",
    operators: ["starts_with", "ends_with", "contains", "matches_format"],
  },
  {
    field: "person_name",
    label: "Person name",
    placeholder: "e.g. Jane Doe",
    category: "possible_name",
    operators: ["equals_exact", "contains", "starts_with"],
  },
  {
    field: "phone_number",
    label: "Phone number",
    placeholder: "e.g. 555- or +44",
    category: "phone",
    operators: ["starts_with", "contains", "ends_with"],
  },
  {
    field: "custom_text",
    label: "Any word or phrase",
    placeholder: "e.g. Project Orion",
    category: "custom",
    operators: ["contains", "starts_with", "ends_with", "equals_exact"],
  },
] as const;

export const OPERATOR_LABELS: Record<RuleOperator, string> = {
  equals_exact: "matches this exact text",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  matches_format: "matches format (# = digit, A = letter)",
};

export interface RuleTemplate {
  id: string;
  label: string;
  spec: RuleBuilderSpec;
}

export const RULE_BUILDER_TEMPLATES: readonly RuleTemplate[] = [
  {
    id: "exact-email",
    label: "Block this exact email",
    spec: {
      name: "Exact Email Rule",
      action: "block",
      join: "OR",
      status: "draft",
      clauses: [{ id: "c1", field: "exact_text", operator: "equals_exact", value: "" }],
    },
  },
  {
    id: "exact-name",
    label: "Redact this exact name",
    spec: {
      name: "Exact Name Rule",
      action: "redact",
      join: "OR",
      status: "draft",
      clauses: [{ id: "c1", field: "person_name", operator: "equals_exact", value: "" }],
    },
  },
  {
    id: "email-domain",
    label: "Redact emails at a domain",
    spec: {
      name: "Company Domain Emails",
      action: "redact",
      join: "OR",
      status: "draft",
      clauses: [{ id: "c1", field: "email_address", operator: "ends_with", value: "@example.com" }],
    },
  },
  {
    id: "id-prefix",
    label: "Redact IDs with a prefix",
    spec: {
      name: "Internal Reference IDs",
      action: "redact",
      join: "OR",
      status: "draft",
      clauses: [{ id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" }],
    },
  },
] as const;

export function getFieldMeta(field: RuleField): RuleFieldMeta {
  return RULE_FIELDS.find((f) => f.field === field) ?? RULE_FIELDS[0];
}

export function getAllowedOperators(field: RuleField): readonly RuleOperator[] {
  return getFieldMeta(field).operators;
}

function escapeLiteral(val: string): string {
  return val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileFormatTemplate(template: string): string {
  // Translates human-friendly format masks: # -> \d, A -> [A-Za-z], * -> [A-Za-z0-9]
  let out = "";
  for (const ch of template) {
    if (ch === "#") out += "\\d";
    else if (ch === "A") out += "[A-Za-z]";
    else out += escapeLiteral(ch);
  }
  return out;
}

function compileSingleClause(clause: RuleClause): { pattern: string; phrase: string } | null {
  const val = clause.value.trim();
  if (!val) return null;

  const esc = escapeLiteral(val);
  switch (clause.field) {
    case "exact_text":
      return {
        pattern: esc,
        phrase: `text matching "${val}"`,
      };
    case "email_address": {
      if (clause.operator === "ends_with") {
        const suffix = val.startsWith("@") ? val : `@${val}`;
        return {
          pattern: `[A-Za-z0-9._%+\\-]{1,64}${escapeLiteral(suffix)}`,
          phrase: `any email address that ends with ${suffix}`,
        };
      }
      if (clause.operator === "starts_with") {
        return {
          pattern: `${esc}[A-Za-z0-9._%+\\-]{0,40}@[A-Za-z0-9.\\-]{1,64}\\.[A-Za-z]{2,12}`,
          phrase: `any email address that starts with "${val}"`,
        };
      }
      if (clause.operator === "contains") {
        return {
          pattern: `[A-Za-z0-9._%+\\-]{0,40}${esc}[A-Za-z0-9._%+\\-]{0,40}@[A-Za-z0-9.\\-]{1,64}\\.[A-Za-z]{2,12}`,
          phrase: `any email address containing "${val}"`,
        };
      }
      return {
        pattern: esc,
        phrase: `the exact email address "${val}"`,
      };
    }
    case "id_code": {
      if (clause.operator === "starts_with") {
        return {
          pattern: `${esc}[A-Za-z0-9_\\-]{2,24}`,
          phrase: `any ID code starting with "${val}"`,
        };
      }
      if (clause.operator === "ends_with") {
        return {
          pattern: `[A-Za-z0-9_\\-]{2,24}${esc}`,
          phrase: `any ID code ending with "${val}"`,
        };
      }
      if (clause.operator === "matches_format") {
        return {
          pattern: compileFormatTemplate(val),
          phrase: `any ID matching format "${val}"`,
        };
      }
      return {
        pattern: `[A-Za-z0-9_\\-]{0,12}${esc}[A-Za-z0-9_\\-]{0,12}`,
        phrase: `any ID code containing "${val}"`,
      };
    }
    case "person_name": {
      if (clause.operator === "starts_with") {
        return {
          pattern: `${esc}[A-Za-z\\-']{0,24}`,
          phrase: `any name starting with "${val}"`,
        };
      }
      if (clause.operator === "contains") {
        return {
          pattern: `${esc}`,
          phrase: `any name containing "${val}"`,
        };
      }
      return {
        pattern: esc,
        phrase: `the exact name "${val}"`,
      };
    }
    case "phone_number": {
      if (clause.operator === "starts_with") {
        return {
          pattern: `${esc}[0-9\\-\\.\\s]{4,14}`,
          phrase: `any phone number starting with "${val}"`,
        };
      }
      if (clause.operator === "ends_with") {
        return {
          pattern: `[+0-9\\-\\.\\s]{4,14}${esc}`,
          phrase: `any phone number ending with "${val}"`,
        };
      }
      return {
        pattern: esc,
        phrase: `any phone number containing "${val}"`,
      };
    }
    case "custom_text": {
      if (clause.operator === "starts_with") {
        return {
          pattern: `${esc}[A-Za-z0-9_\\-]{0,24}`,
          phrase: `any word starting with "${val}"`,
        };
      }
      if (clause.operator === "ends_with") {
        return {
          pattern: `[A-Za-z0-9_\\-]{0,24}${esc}`,
          phrase: `any word ending with "${val}"`,
        };
      }
      return {
        pattern: esc,
        phrase: clause.operator === "equals_exact" ? `the exact text "${val}"` : `any text containing "${val}"`,
      };
    }
  }
}

export interface CompiledRule {
  valid: boolean;
  missing: string[];
  warnings: string[];
  sentence: string;
  pattern: string;
  flags: string;
  category: CustomPatternCategory;
  /** Additional required clause patterns when join === "AND" (evaluated as context cues / co-occurrence). */
  contextCues?: string[];
}

/**
 * Compile clause rows into a plain-language sentence + guaranteed-safe regex.
 * Reports exact missing pieces if a clause is half-built.
 */
export function compileRuleBuilder(spec: RuleBuilderSpec): CompiledRule {
  const missing: string[] = [];
  const warnings: string[] = [];

  if (!spec.clauses || spec.clauses.length === 0) {
    missing.push("Add at least one condition.");
  }

  const compiledClauses: Array<{ clause: RuleClause; pattern: string; phrase: string }> = [];
  for (let i = 0; i < (spec.clauses ?? []).length; i++) {
    // eslint-disable-next-line security/detect-object-injection
    const clause = spec.clauses[i];
    const allowedOps = getAllowedOperators(clause.field);
    if (!allowedOps.includes(clause.operator)) {
      missing.push(`Condition ${i + 1}: operator "${clause.operator}" is not valid for ${getFieldMeta(clause.field).label}.`);
      continue;
    }
    const val = clause.value.trim();
    if (!val) {
      missing.push(`Condition ${i + 1}: enter a value for ${getFieldMeta(clause.field).label}.`);
      continue;
    }
    if (val.length < 2) {
      warnings.push(`Condition ${i + 1}: "${val}" is very short and may match too broadly.`);
    }
    const built = compileSingleClause(clause);
    if (built) {
      compiledClauses.push({ clause, ...built });
    }
  }

  const actionVerb = spec.action === "block" ? "Block" : spec.action === "warn" ? "Warn on" : "Redact";
  const flags = spec.caseSensitive ? "g" : "gi";

  if (compiledClauses.length === 0) {
    return {
      valid: false,
      missing,
      warnings,
      sentence: `${actionVerb} … (enter a value to complete this rule)`,
      pattern: "",
      flags,
      category: "custom",
    };
  }

  const primaryField = compiledClauses[0].clause.field;
  const category = getFieldMeta(primaryField).category;

  let pattern: string;
  let contextCues: string[] | undefined;
  let sentence: string;

  if (compiledClauses.length === 1) {
    pattern = compiledClauses[0].pattern;
    sentence = `${actionVerb} ${compiledClauses[0].phrase}.`;
  } else if (spec.join === "AND") {
    // Primary clause pattern + remaining clauses enforced as required nearby context cues
    pattern = compiledClauses[0].pattern;
    contextCues = compiledClauses.slice(1).map((c) => c.clause.value.trim()).slice(0, 10);
    sentence = `${actionVerb} ${compiledClauses.map((c) => c.phrase).join(" AND ")}.`;
  } else {
    // OR group: combine up to 8 branches cleanly
    const branches = compiledClauses.slice(0, 8).map((c) => c.pattern);
    pattern = branches.join("|");
    sentence = `${actionVerb} ${compiledClauses.map((c) => c.phrase).join(" OR ")}.`;
  }

  // Verify the full compiled pattern passes the safety gate (exact same gate
  // enforced by parseCustomPattern and customPatternsRunner at runtime).
  const allSafe = isSafeRegex(pattern, flags);
  if (!allSafe) {
    missing.push("Generated pattern did not pass safety validation — refine your condition value.");
  }

  return {
    valid: missing.length === 0 && allSafe,
    missing,
    warnings,
    sentence,
    pattern,
    flags,
    category,
    ...(contextCues ? { contextCues } : {}),
  };
}

export interface PreviewExample {
  text: string;
  matched: boolean;
  matchStart?: number;
  matchEnd?: number;
  matchedText?: string;
}

export interface RulePreviewResult {
  compiled: CompiledRule;
  liveMatchCount: number;
  willCatch: PreviewExample[];
  willNotCatch: PreviewExample[];
  customTest?: {
    text: string;
    matched: boolean;
    matchCount: number;
    spans: Array<{ start: number; end: number; text: string }>;
  };
  conflictWarnings: string[];
  /** True only when validation passes AND live preview confirms at least one concrete match. */
  canActivate: boolean;
}

function buildSampleTextsForSpec(spec: RuleBuilderSpec): string[] {
  const first = spec.clauses.find((c) => c.value.trim().length > 0);
  if (!first) return [];
  const v = first.value.trim();
  const extraAndValues = spec.clauses
    .slice(1)
    .map((c) => c.value.trim())
    .filter((val) => val.length > 0);
  const andSuffix =
    spec.join === "AND" && extraAndValues.length > 0
      ? ` (${extraAndValues.join(", ")})`
      : "";

  switch (first.field) {
    case "email_address": {
      if (first.operator === "ends_with") {
        const dom = v.startsWith("@") ? v : `@${v}`;
        return [
          `Send report to jane.doe${dom}${andSuffix}`,
          `CC: ops.team${dom}${andSuffix}`,
          "Contact support@other-domain.org for help",
          "No email address on this status line",
        ];
      }
      if (first.operator === "starts_with") {
        return [
          `Primary contact: ${v}admin@clinic.org${andSuffix}`,
          `Backup: ${v}01@hospital.net${andSuffix}`,
          "General inbox: info@clinic.org",
          "Regular note without email",
        ];
      }
      return [
        `Email recorded: ${v.includes("@") ? v : `user.${v}@clinic.org`}${andSuffix}`,
        `Reply to: ${v.includes("@") ? v : `team_${v}@example.org`}${andSuffix}`,
        "Public address: help@unrelated.test",
        "Plain sentence with no sensitive email",
      ];
    }
    case "id_code": {
      if (first.operator === "matches_format") {
        const sample1 = v.replace(/#/g, "4").replace(/A/g, "K");
        const sample2 = v.replace(/#/g, "9").replace(/A/g, "M");
        return [
          `Reference ${sample1} confirmed${andSuffix}`,
          `Batch record: ${sample2}${andSuffix}`,
          "Reference UNMATCHED-00",
          "Ordinary summary line without IDs",
        ];
      }
      if (first.operator === "ends_with") {
        return [
          `Record ABC123${v} verified${andSuffix}`,
          `Item 99482${v} archived${andSuffix}`,
          "Record ABC123-OTHER verified",
          "General note without matching code",
        ];
      }
      return [
        `Ticket ${v}904821 opened${andSuffix}`,
        `Tracking ${v}AB7720 pending${andSuffix}`,
        "Ticket OTHER-0001 closed",
        "Ordinary status update with no codes",
      ];
    }
    case "phone_number": {
      return [
        `Call ${v}884-2210 immediately${andSuffix}`,
        `Direct line: ${v}9901${andSuffix}`,
        "Extension 12 only",
        "No phone numbers in this note",
      ];
    }
    case "person_name": {
      return [
        `Patient record for ${v} reviewed${andSuffix}`,
        `Signed by ${v}${andSuffix}`,
        "Patient record for Unrelated Person",
        "General clinic announcement",
      ];
    }
    default: {
      return [
        `Document mentions ${v} on page 1${andSuffix}`,
        `Header value: ${v}${andSuffix}`,
        "Document mentions completely unrelated text",
        "Routine status check passed",
      ];
    }
  }
}

function runPreviewMatch(
  text: string,
  compiled: CompiledRule,
  join: RuleJoin
): { matched: boolean; spans: Array<{ start: number; end: number; text: string }> } {
  if (!compiled.valid || !compiled.pattern) return { matched: false, spans: [] };

  // Enforce AND co-occurrence via contextCues
  if (join === "AND" && compiled.contextCues && compiled.contextCues.length > 0) {
    const lower = text.toLowerCase();
    const allPresent = compiled.contextCues.every((cue) => lower.includes(cue.toLowerCase()));
    if (!allPresent) return { matched: false, spans: [] };
  }

  const spans: Array<{ start: number; end: number; text: string }> = [];
  try {
    // eslint-disable-next-line security/detect-non-literal-regexp
    const re = new RegExp(compiled.pattern, compiled.flags.includes("g") ? compiled.flags : `${compiled.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null && spans.length < 50) {
      spans.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
      if (m[0].length === 0) re.lastIndex += 1;
    }
  } catch {
    return { matched: false, spans: [] };
  }
  return { matched: spans.length > 0, spans };
}

/**
 * Evaluate live "will catch / will not catch" preview examples, custom user test
 * box, match counts, and human-language overlap/conflict warnings against existing rules.
 */
export function evaluateRulePreview(
  spec: RuleBuilderSpec,
  options?: {
    customTestText?: string;
    pageSamples?: readonly string[];
    existingPatterns?: readonly CustomPattern[];
  }
): RulePreviewResult {
  const compiled = compileRuleBuilder(spec);
  const builtInSamples = buildSampleTextsForSpec(spec);
  const samples = [...builtInSamples, ...(options?.pageSamples ?? []).slice(0, 10)];

  const willCatch: PreviewExample[] = [];
  const willNotCatch: PreviewExample[] = [];
  let liveMatchCount = 0;

  for (const sample of samples) {
    const res = runPreviewMatch(sample, compiled, spec.join);
    if (res.matched && res.spans[0]) {
      liveMatchCount += res.spans.length;
      if (willCatch.length < 3) {
        willCatch.push({
          text: sample,
          matched: true,
          matchStart: res.spans[0].start,
          matchEnd: res.spans[0].end,
          matchedText: res.spans[0].text,
        });
      }
    } else if (willNotCatch.length < 3) {
      willNotCatch.push({ text: sample, matched: false });
    }
  }

  let customTest: RulePreviewResult["customTest"];
  if (typeof options?.customTestText === "string" && options.customTestText.trim().length > 0) {
    const res = runPreviewMatch(options.customTestText, compiled, spec.join);
    customTest = {
      text: options.customTestText,
      matched: res.matched,
      matchCount: res.spans.length,
      spans: res.spans,
    };
    liveMatchCount += res.spans.length;
  }

  // Conflict/overlap check in plain language with the colliding example
  const conflictWarnings: string[] = [];
  if (compiled.valid && options?.existingPatterns && willCatch.length > 0) {
    const sampleHit = willCatch[0];
    for (const existing of options.existingPatterns) {
      if (!existing.pattern || !existing.flags) continue;
      if (!isSafeRegex(existing.pattern, existing.flags)) continue;
      try {
        // eslint-disable-next-line security/detect-non-literal-regexp
        const re = new RegExp(existing.pattern, existing.flags.replace("g", ""));
        if (re.test(sampleHit.text)) {
          conflictWarnings.push(
            `Overlaps with existing rule "${existing.name}" — both match "${sampleHit.matchedText ?? sampleHit.text}".`
          );
        }
      } catch {
        // Ignore broken existing rule
      }
    }
  }

  const canActivate = compiled.valid && (willCatch.length > 0 || Boolean(customTest?.matched));

  return {
    compiled,
    liveMatchCount,
    willCatch,
    willNotCatch,
    ...(customTest ? { customTest } : {}),
    conflictWarnings,
    canActivate,
  };
}

/**
 * Convert a validated RuleBuilderSpec into a CustomPattern ready for storage.
 * New/edited rules default to disabled drafts (`enabled: false`) unless explicitly activated.
 */
export function buildCustomPatternFromRuleSpec(
  spec: RuleBuilderSpec,
  options?: { activate?: boolean; id?: string }
): CustomPattern {
  const preview = evaluateRulePreview(spec);
  if (!preview.compiled.valid) {
    throw new Error(preview.compiled.missing[0] ?? "Rule is incomplete.");
  }
  if (options?.activate && !preview.canActivate) {
    throw new Error("Rule requires preview match evidence before it can be enabled.");
  }
  const id =
    options?.id ??
    (typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : "00000000-0000-4000-8000-000000000000");

  return {
    id,
    name: spec.name.trim() || preview.compiled.sentence.slice(0, 75),
    category: preview.compiled.category,
    strategy: "text",
    pattern: preview.compiled.pattern,
    flags: preview.compiled.flags,
    captureGroup: 0,
    confidence: 0.85,
    ...(preview.compiled.contextCues
      ? { contextCues: preview.compiled.contextCues, contextCuesMode: "all" as const }
      : {}),
    createdAt: new Date().toISOString(),
    source: "local",
    contributionStatus: "local_only",
    enabled: options?.activate === true,
    plainLanguageSummary: preview.compiled.sentence,
  };
}
