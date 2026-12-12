// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Milestone 7 — Item 7 matching partial: Spanish compound names,
// invented/rare names, span overreach, and review false positives.
//
// Measured before (main e47e2c3, real dictionary 53,615 first /
// 156,621 last, detectTieredBareNames with unknownSurnameReview):
// - Recall fixture below: 7/24 exact-span. Invented/rare names missed
//   ("Zorvanna Torres", "Dr. Quilbex", "Quilbex's chart"), Spanish
//   compounds fragmented ("José María Peña" + "Núñez" review; ALL-CAPS /
//   lowercase dropped the 4th surname entirely; "María de los" bogus
//   fragment; "Juan de la" with Cruz missed), inverted "García López,
//   José" split in two, span overreach ("José Hernández both",
//   "José Hernández jose" from an email local-part).
// - Benign fixture below: 11 findings (8 review, 3 auto) over the fixture lines,
//   including "Care Unit", "frank ocean", "river ocean forest",
//   "meadow trail".
// Measured after: recall 24/24 exact-span; benign 4 findings (1 review,
// 3 auto — auto FPs unchanged: Title-Case nature phrases stay
// auto-eligible for recall). Documented limits: a bare both-unknown
// Title-Case pair with no person context ("Zorvanna Quilbex" alone) and a
// lowercase unknown surname before a time adverb with no cue
// ("Elena quilbex today") stay missed — both are indistinguishable from
// Title-Case phrases / lowercase verbs without context.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import {
  detectTieredBareNames,
  runFocusedNameScanPass,
} from "../src/content/detectors/nameScanner.js";
import { detectSpanishLabelledFields } from "../src/document-pipeline/spanishLabels.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadRealDictionaries(): void {
  const raw = JSON.parse(
    readFileSync(join(extRoot, "vendor/name-dictionaries.json"), "utf8")
  ) as { first: string; last: string };
  setNameDictionariesFromPayload(raw.first, raw.last);
}

const scan = (text: string) => detectTieredBareNames(text, { unknownSurnameReview: true });
const values = (text: string) => scan(text).map((h) => h.value);

afterEach(() => resetNameDictionariesForTests(true));

describe("Spanish compound names (Item 7)", () => {
  it("4-token names are one finding in every casing, never a dropped surname", () => {
    loadRealDictionaries();
    const title = scan("José María Peña Núñez arrived.");
    expect(title.map((h) => h.value)).toEqual(["José María Peña Núñez"]);
    expect(title[0].reviewOnly).toBe(false);
    for (const text of [
      "JOSÉ MARÍA PEÑA NÚÑEZ arrived.",
      "josé maría peña núñez arrived.",
    ]) {
      const hits = scan(text);
      expect(hits, text).toHaveLength(1);
      expect(hits[0].value).toBe(text.split(" arrived")[0]);
      expect(hits[0].reviewOnly).toBe(true);
    }
  });

  it("particle surnames are name-internal connectors, one correct span", () => {
    loadRealDictionaries();
    for (const [text, want] of [
      ["Juan de la Cruz arrived.", "Juan de la Cruz"],
      ["María de la Cruz arrived.", "María de la Cruz"],
      ["Juan del Toro arrived.", "Juan del Toro"],
      ["Ana de los Reyes arrived.", "Ana de los Reyes"],
      ["José García y López arrived.", "José García y López"],
      ["María de los Ángeles García López arrived.", "María de los Ángeles García López"],
      ["María de los Ángeles arrived.", "María de los Ángeles"],
      ["Ana María de la Torre García arrived.", "Ana María de la Torre García"],
    ] as const) {
      const hits = scan(text);
      expect(hits.map((h) => h.value), text).toEqual([want]);
      expect(hits[0].reviewOnly, text).toBe(false);
    }
  });

  it("inverted Spanish roster form is one finding", () => {
    loadRealDictionaries();
    expect(values("García López, José arrived.")).toEqual(["García López, José"]);
    expect(values("García López, José María arrived.")).toEqual(["García López, José María"]);
    expect(values("de la Cruz, Juan arrived.")).toEqual(["de la Cruz, Juan"]);
    expect(values("Torres, Elena — intake pending")).toEqual(["Torres, Elena"]);
    const caps = scan("TORRES, ELENA — intake pending");
    expect(caps.map((h) => h.value)).toEqual(["TORRES, ELENA"]);
    expect(caps[0].reviewOnly).toBe(true);
    // Forward form followed by the next person is not swallowed inverted.
    expect(values("Elena Torres, Carlos Torres and staff attended.")).toEqual([
      "Elena Torres",
      "Carlos Torres",
    ]);
  });

  it("unknown surname after a particle chain surfaces review-only", () => {
    loadRealDictionaries();
    const hits = scan("Juan de la Quilbex arrived.");
    expect(hits.map((h) => h.value)).toEqual(["Juan de la Quilbex"]);
    expect(hits[0].reviewOnly).toBe(true);
  });
});

describe("invented / rare names (Item 7)", () => {
  it("cued single unknown names surface review-only", () => {
    loadRealDictionaries();
    for (const text of ["Dr. Quilbex signed the note.", "Dra. Quilbex signed.", "Sra. Quilbex called."]) {
      const hits = scan(text);
      expect(hits.map((h) => h.value), text).toEqual(["Quilbex"]);
      expect(hits[0].reviewOnly).toBe(true);
    }
    const possessive = scan("Quilbex's chart was filed.");
    expect(possessive.map((h) => h.value)).toEqual(["Quilbex"]);
    expect(possessive[0].reviewOnly).toBe(true);
    // Weak/no cue unknown singles stay missed (FP cliff).
    expect(values("the Quilbex exhibit")).toEqual([]);
    expect(values("by Quilbex")).toEqual([]);
  });

  it("invented first name + dictionary surname surfaces review-only", () => {
    loadRealDictionaries();
    for (const [text, want] of [
      ["Zorvanna Torres arrived.", "Zorvanna Torres"],
      ["Zorvanna de la Cruz arrived.", "Zorvanna de la Cruz"],
    ] as const) {
      const hits = scan(text);
      expect(hits.map((h) => h.value), text).toEqual([want]);
      expect(hits[0].reviewOnly).toBe(true);
    }
    // Place/common-noun prefixes do not become invented first names.
    expect(values("Fort Smith is a city in Arkansas.")).toEqual([]);
    expect(values("Quality Team reviewed the Safety Report.")).toEqual([]);
    // Unknown Title token + lowercase dictionary word is prose, not a name.
    expect(values("Baseline clear clinical line.")).toEqual([]);
    expect(values("Sophia rested")).toEqual([]);
  });

  it("known first + unknown surname has casing parity (Title / CAPS / lower)", () => {
    loadRealDictionaries();
    for (const text of [
      "Elena Quilbex arrived.",
      "Elena QUILBEX arrived.",
      "Elena quilbex arrived.",
      "ELENA QUILBEX arrived.",
      "elena quilbex arrived.",
    ]) {
      const hits = scan(text);
      expect(hits, text).toHaveLength(1);
      expect(hits[0].value).toBe(text.split(" arrived")[0]);
      expect(hits[0].reviewOnly).toBe(true);
    }
    // A lowercase verb after a known first name is not an unknown surname.
    expect(values("Elena smiled and waved.")).toEqual([]);
    expect(values("Elena arrived yesterday")).toEqual([]);
  });

  it("both-unknown Title-Case pair needs strong person context", () => {
    loadRealDictionaries();
    for (const [text, want] of [
      ["Zorvanna Quilbex arrived for intake.", "Zorvanna Quilbex"],
      ["Ketzaly Xolalpa arrived for intake.", "Ketzaly Xolalpa"],
      ["Leire Irati signed the form.", "Leire Irati"],
      ["Patient: Zorvanna Quilbex", "Zorvanna Quilbex"],
    ] as const) {
      const hits = scan(text);
      expect(hits.map((h) => h.value), text).toEqual([want]);
      expect(hits[0].reviewOnly).toBe(true);
    }
    // Documented limit: bare both-unknown with no cue stays missed.
    expect(values("Zorvanna Quilbex")).toEqual([]);
    expect(values("The Zorvanna Quilbex exhibit opened.")).toEqual([]);
  });

  it("inverted unknown forms surface review-only", () => {
    loadRealDictionaries();
    expect(values("Quilbex, Elena arrived.")).toEqual(["Quilbex, Elena"]);
    expect(values("García, Zorvanna arrived.")).toEqual(["García, Zorvanna"]);
    expect(scan("Quilbex, Elena arrived.")[0].reviewOnly).toBe(true);
  });
});

describe("span overreach (Item 7)", () => {
  it("lowercase common word / email local-part never extends the span", () => {
    loadRealDictionaries();
    const both = scan("José Hernández both attended.");
    expect(both.map((h) => h.value)).toEqual(["José Hernández"]);
    expect(both[0].reviewOnly).toBe(false);
    const email = scan("José Hernández jose@example.com");
    expect(email.map((h) => h.value)).toEqual(["José Hernández"]);
    expect(values("Contact jose@example.com today.")).toEqual([]);
    expect(values("José María Peña Núñez, Elena Torres attended.")).toEqual([
      "José María Peña Núñez",
      "Elena Torres",
    ]);
  });
});

const BENIGN = [
  "Care Unit opened at dawn.", "frank ocean played on the radio.", "river ocean forest trail winds north.",
  "meadow trail ahead is muddy.", "General Hospital opened the Medical Center in January.",
  "The Privacy Policy and Terms of Service were updated.", "United States Census Bureau published the Annual Report.",
  "Please Review The Document Before Signing.", "New York City Council met on Monday Morning.",
  "PATIENT RECORD SUMMARY", "HIPAA PRIVACY NOTICE", "Intake Form arrived by mail.",
  "Fort Smith is a city in Arkansas.", "the mountain lake reflected the sky.", "willow creek runs behind the cedar grove.",
  "Quality Team reviewed the Safety Report.", "the nursing station called the pharmacy.",
  "Spring Garden Festival opens Saturday.", "the harbor lights guided ships home.",
  "Marketing Group announced the Product Launch.", "the valley river bends toward the ocean.",
  "Unit's schedule changed today.", "Hospital's policy was updated.", "the morning briefing covered staffing.",
  "River Ocean Forest is a protected area.", "Meadow Trail is closed for repairs.",
  "Synthetic Live Test Page", "Clean start page.",
];

const RECALL: Array<[string, string]> = [
  ["Elena Torres arrived.", "Elena Torres"], ["ELENA TORRES arrived.", "ELENA TORRES"],
  ["elena torres arrived.", "elena torres"], ["Elena Quilbex arrived.", "Elena Quilbex"],
  ["Elena QUILBEX arrived.", "Elena QUILBEX"], ["Elena quilbex arrived.", "Elena quilbex"],
  ["Zorvanna Torres arrived.", "Zorvanna Torres"], ["Dr. Quilbex signed the note.", "Quilbex"],
  ["Quilbex's chart was filed.", "Quilbex"], ["Zorvanna Quilbex arrived for intake.", "Zorvanna Quilbex"],
  ["José María Peña Núñez arrived.", "José María Peña Núñez"],
  ["JOSÉ MARÍA PEÑA NÚÑEZ arrived.", "JOSÉ MARÍA PEÑA NÚÑEZ"],
  ["josé maría peña núñez arrived.", "josé maría peña núñez"],
  ["María de los Ángeles García López arrived.", "María de los Ángeles García López"],
  ["Juan de la Cruz arrived.", "Juan de la Cruz"], ["José García y López arrived.", "José García y López"],
  ["García López, José arrived.", "García López, José"], ["María de la Cruz arrived.", "María de la Cruz"],
  ["Juan del Toro arrived.", "Juan del Toro"], ["Ana de los Reyes arrived.", "Ana de los Reyes"],
  ["Ketzaly Xolalpa arrived for intake.", "Ketzaly Xolalpa"], ["Leire Irati signed the form.", "Leire Irati"],
  ["Carlos Torres arrived.", "Carlos Torres"], ["frank ocean arrived for intake.", "frank ocean"],
];

describe("FP / recall fixtures (Item 7)", () => {
  it("benign fixture: review FPs trimmed, auto FPs unchanged (11 -> 4 findings)", () => {
    loadRealDictionaries();
    const all = BENIGN.flatMap((line) => scan(line));
    // Before: 11 findings (8 review, 3 auto). After: 4 (1 review, 3 auto).
    expect(all).toHaveLength(4);
    expect(all.filter((h) => h.reviewOnly)).toHaveLength(1);
    expect(all.filter((h) => !h.reviewOnly)).toHaveLength(3);
    const found = all.map((h) => h.value);
    expect(found).not.toContain("Care Unit");
    expect(found).not.toContain("river ocean forest");
    expect(found).not.toContain("meadow trail");
  });

  it("name-recall fixture: 24/24 exact-span (was 7/24)", () => {
    loadRealDictionaries();
    const misses = RECALL.filter(
      ([text, want]) => !scan(text).some((h) => h.value === want)
    );
    expect(misses).toEqual([]);
  });
});

describe("page wiring parity (Item 7)", () => {
  it("focused Scan for Names surfaces unknown-side names when enabled", () => {
    loadRealDictionaries();
    const pass = runFocusedNameScanPass("Elena Quilbex arrived.", [], {
      unknownSurnameReview: true,
    });
    expect(pass.newCandidates.map((c) => c.value)).toContain("Elena Quilbex");
  });

  it("page scan passes unknownSurnameReview and runs Spanish labels", () => {
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    // Page Scan-for-Names focused pass (parity with documents).
    expect(content).toMatch(
      /runFocusedNameScanPass\(combined, existingSpans, \{[\s\S]*?unknownSurnameReview: true/
    );
    // Spanish label-bound fields layered into every page scan slice.
    expect(content).toContain("detectSpanishLabelledFields(");
    expect(content).toContain('from "../document-pipeline/spanishLabels.js"');
  });

  it("Spanish labels catch labelled values the bare scanner cannot", () => {
    loadRealDictionaries();
    const hits = detectSpanishLabelledFields(
      "Nombre del paciente: Zorvanna Quilbex\nFecha de nacimiento: 14 de marzo de 1975",
      ["possible_name", "dob"]
    );
    expect(hits.map((h) => `${h.category}:${h.value}`)).toEqual([
      "possible_name:Zorvanna Quilbex",
      "dob:14 de marzo de 1975",
    ]);
  });
});
