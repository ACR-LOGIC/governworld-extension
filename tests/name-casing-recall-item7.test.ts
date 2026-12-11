// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 7 (Run 12 finish): bare-name casing recall. Rosters/documents print
// "ELENA TORRES", chat/paste writes "elena torres", mixed forms occur in
// exports. All were silently missed because the tokenizer skipped ALL-CAPS
// and never saw lowercase. Multi-token dictionary matches in non-Title
// casing now surface as REVIEW-ONLY candidates (never auto-mask), so recall
// rises without headings/acronyms/common-word bigrams auto-masking.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import { detectTieredBareNames } from "../src/content/detectors/nameScanner.js";

beforeEach(() => {
  setNameDictionariesFromPayload("ELENA\nCARLOS\nMARIA", "TORRES\nGONZALEZ\nSMITH");
});
afterEach(() => resetNameDictionariesForTests(true));

describe("bare-name casing recall (Item 7)", () => {
  it("surfaces ALL-CAPS roster names as review-only", () => {
    const hits = detectTieredBareNames("ELENA TORRES arrived for intake.");
    const hit = hits.find((h) => h.value === "ELENA TORRES");
    expect(hit).toBeDefined();
    expect(hit!.reviewOnly).toBe(true);
  });

  it("surfaces lowercase chat/paste names as review-only", () => {
    const hits = detectTieredBareNames("please send the chart to elena torres today");
    const hit = hits.find((h) => h.value === "elena torres");
    expect(hit).toBeDefined();
    expect(hit!.reviewOnly).toBe(true);
  });

  it("surfaces mixed-casing names as review-only", () => {
    for (const text of ["ELENA Torres arrived.", "Elena TORRES arrived."]) {
      const hits = detectTieredBareNames(text);
      expect(hits.length, text).toBeGreaterThan(0);
      expect(hits[0].reviewOnly).toBe(true);
    }
  });

  it("Title-Case dictionary names stay Tier 1 auto-mask eligible", () => {
    const hits = detectTieredBareNames("Elena Torres arrived for intake.");
    const hit = hits.find((h) => h.value === "Elena Torres");
    expect(hit).toBeDefined();
    expect(hit!.reviewOnly).toBe(false);
    expect(hit!.tier).toBe(1);
  });

  it("ALL-CAPS headings/acronyms do not become name candidates", () => {
    const hits = detectTieredBareNames("PATIENT RECORD SUMMARY\nHIPAA PRIVACY NOTICE");
    expect(hits).toEqual([]);
  });

  it("single ALL-CAPS or lowercase dictionary tokens never fire alone", () => {
    expect(detectTieredBareNames("ELENA was here.")).toEqual([]);
    expect(detectTieredBareNames("elena was here yesterday")).toEqual([]);
  });

  it("inverted ALL-CAPS roster form surfaces review-only", () => {
    const hits = detectTieredBareNames("TORRES, ELENA — intake pending");
    const hit = hits.find((h) => h.value === "TORRES, ELENA");
    expect(hit).toBeDefined();
    expect(hit!.reviewOnly).toBe(true);
  });

  it("unknown surname review needs a Title-Case second token", () => {
    const hits = detectTieredBareNames("Elena arrived yesterday", { unknownSurnameReview: true });
    expect(hits.find((h) => h.value.includes("arrived"))).toBeUndefined();
    const review = detectTieredBareNames("Elena Xylophone arrived", { unknownSurnameReview: true });
    const hit = review.find((h) => h.value === "Elena Xylophone");
    expect(hit).toBeDefined();
    expect(hit!.reviewOnly).toBe(true);
  });
});
