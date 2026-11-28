// The community rule structural boundary: validates rule shapes cleanly.
import { describe, expect, it } from "vitest";
import { isValidCommunityRule } from "../src/shared/customPatterns.js";

/** A structurally sound rule; tests mutate exactly one field at a time. */
function rule(overrides: Record<string, unknown> = {}) {
  return {
    ruleId: "rule_abc123",
    name: "Internal Ticket Reference",
    category: "custom",
    pattern: "TKT-\\d{6}",
    flags: "gi",
    confidence: 0.8,
    totalVotes: 12,
    upvotes: 12,
    downvotes: 0,
    verificationStatus: "approved",
    createdByHandle: "contributor42",
    createdAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

const ok = (r: unknown) => isValidCommunityRule(r);

describe("community rule inbound validation", () => {
  it("accepts a well-formed rule", () => {
    expect(ok(rule())).toBe(true);
  });

  it("rejects an unknown category", () => {
    // The detector routes findings by category, so a typo'd value would not
    // throw - it would silently drop the finding from the report.
    expect(ok(rule({ category: "not-a-category" }))).toBe(false);
    expect(ok(rule({ category: 42 }))).toBe(false);
    expect(ok(rule({ category: undefined }))).toBe(false);
  });

  it("accepts a real finding category as well as 'custom'", () => {
    expect(ok(rule({ category: "custom" }))).toBe(true);
  });

  it("rejects flag combinations the local wizard would never produce", () => {
    // Sticky 'y' ties a match to the previous match's end position, so a rule
    // authored against one string can silently match nothing in the next scan.
    expect(ok(rule({ flags: "y" }))).toBe(false);
    expect(ok(rule({ flags: "gy" }))).toBe(false);
    expect(ok(rule({ flags: "d" }))).toBe(false);
    expect(ok(rule({ flags: "" }))).toBe(true);
  });

  it("rejects a catastrophic-backtracking pattern", () => {
    expect(ok(rule({ pattern: "(a+)+$" }))).toBe(false);
    expect(ok(rule({ pattern: "(a|a?)+$" }))).toBe(false);
  });

  it("rejects out-of-range and non-finite numbers", () => {
    expect(ok(rule({ confidence: 1.5 }))).toBe(false);
    expect(ok(rule({ confidence: -0.1 }))).toBe(false);
    expect(ok(rule({ confidence: Number.NaN }))).toBe(false);
    expect(ok(rule({ confidence: Number.POSITIVE_INFINITY }))).toBe(false);
    expect(ok(rule({ totalVotes: -1 }))).toBe(false);
    expect(ok(rule({ upvotes: 2_000_000 }))).toBe(false);
  });

  it("rejects oversized and malformed identifiers", () => {
    expect(ok(rule({ ruleId: "has space" }))).toBe(false);
    expect(ok(rule({ ruleId: "x".repeat(65) }))).toBe(false);
    expect(ok(rule({ name: "" }))).toBe(false);
    expect(ok(rule({ name: "x".repeat(121) }))).toBe(false);
    expect(ok(rule({ pattern: "a".repeat(501) }))).toBe(false);
    expect(ok(rule({ createdAt: "not-a-date" }))).toBe(false);
  });

  it("rejects non-objects outright", () => {
    for (const bad of [null, undefined, "rule", 42, [], true]) {
      expect(ok(bad)).toBe(false);
    }
  });
});
