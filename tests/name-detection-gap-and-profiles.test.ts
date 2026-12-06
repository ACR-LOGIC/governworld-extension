// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DICTIONARY_STATUS_STORAGE_KEY,
  awaitNameDictionariesReady,
  getNameDictionaryStatus,
  resetNameDictionariesForTests,
  setNameDictionariesFromPayload,
} from "../src/content/detectors/nameDictionaries.js";
import {
  detectTableLabeledNames,
  detectTieredBareNames,
  runFocusedNameScanPass,
} from "../src/content/detectors/nameScanner.js";
import {
  detectCustomProfileEntries,
  evaluateProfilesForScan,
  loadCustomNameProfiles,
  upsertCustomNameProfile,
  type CustomNameProfile,
} from "../src/shared/nameProfiles.js";

describe("Item 2: Name-detection gap, Scan for Names & custom profiles", () => {
  let localStore: Record<string, unknown>;

  beforeEach(() => {
    localStore = {};
    resetNameDictionariesForTests(false);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({ ok: false, error: "bundle missing" })),
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
        },
      },
    });
  });

  afterEach(() => {
    resetNameDictionariesForTests(false);
    vi.unstubAllGlobals();
  });

  it("dictionary gate fails loudly with persistent failed status instead of failing silently", async () => {
    resetNameDictionariesForTests(true);
    const gate = await awaitNameDictionariesReady(500);
    expect(gate.ok).toBe(false);
    expect(gate.degraded).toBe(true);
    expect(gate.status).toBe("failed");
    expect(getNameDictionaryStatus().status).toBe("failed");
    expect((localStore[DICTIONARY_STATUS_STORAGE_KEY] as { status: string }).status).toBe("failed");
  });

  it("Tier 1 catches bare full names in plain sentences while blocking clinical eponyms, months, places & brands", () => {
    setNameDictionariesFromPayload(
      "MARIA\nROBERT\nFOLEY\nMARCAINE\nMAY\nAPRIL\nELENA\nCARLOS\nSOPHIA",
      "GONZALEZ\nMILLER\nCATHETER\nFOLEY\nDOPPLER\nHOSPITAL\nSMITH"
    );

    const text =
      "Maria Gonzalez arrived at 9am. Please send the chart to Robert Miller. " +
      "Inserted Foley catheter and ordered Doppler scan in April after Marcaine block at General Hospital.";

    const hits = detectTieredBareNames(text, { strictMode: false });
    const values = hits.map((h) => h.value);
    expect(values).toContain("Maria Gonzalez");
    expect(values).toContain("Robert Miller");
    // Clinical eponyms, months, and institutions MUST NOT trigger false positives
    expect(values.some((v) => /Foley|Marcaine|Doppler|April|Hospital/i.test(v))).toBe(false);
    expect(hits.find((h) => h.value === "Maria Gonzalez")?.tier).toBe(1);
    expect(hits.find((h) => h.value === "Maria Gonzalez")?.reviewOnly).toBe(false);
  });

  it("Tier 2 flags single names ONLY with a context cue (review-only); never flags lone uncued words without strict mode", () => {
    setNameDictionariesFromPayload("ELENA\nCARLOS\nSOPHIA", "RAMIREZ\nHERNANDEZ");

    const text = "Signed by Elena yesterday. Carlos's chart is ready. Sophia walked outside.";
    const nonStrict = detectTieredBareNames(text, { strictMode: false });
    expect(nonStrict.map((h) => h.value)).toEqual(["Elena", "Carlos"]);
    expect(nonStrict.every((h) => h.tier === 2 && h.reviewOnly === true)).toBe(true);

    // Focused second pass (strictMode = true) catches Sophia as Tier 3 review-only with confidence penalty
    const secondPass = runFocusedNameScanPass(text, nonStrict);
    expect(secondPass.newCandidates.map((c) => c.value)).toEqual(["Sophia"]);
    expect(secondPass.newCandidates[0].tier).toBe(3);
    expect(secondPass.newCandidates[0].reviewOnly).toBe(true);
    expect(secondPass.newCandidates[0].confidence).toBeLessThan(0.55);
    expect(secondPass.newCandidates[0].contextSnippet).toContain("Sophia");
  });

  it("parses DOM table structure: catches single names in the next cell in same row AND cell below a label header", () => {
    document.body.innerHTML = `
      <table id="t1">
        <tr><th>Name</th><th>Status</th></tr>
        <tr><td>Carlos</td><td>Active</td></tr>
        <tr><td>Hernández</td><td>Pending</td></tr>
      </table>
      <table id="t2">
        <tr><td>Patient</td><td>Maria</td></tr>
        <tr><td>Contact: Elena</td><td>Verified</td></tr>
      </table>
    `;

    const hits = detectTableLabeledNames(document);
    expect(hits.map((h) => h.value)).toEqual(["Carlos", "Hernández", "Maria", "Elena"]);
    expect(hits[0]).toMatchObject({ tableIndex: 0, row: 1, col: 0, isSingleToken: true, reviewOnly: true });
    expect(hits[2]).toMatchObject({ tableIndex: 1, row: 0, col: 1, isSingleToken: true, reviewOnly: true });
  });

  it("evaluates custom local-only profiles with always / first / when-applicable / only-if-selected run modes and schedules", async () => {
    const profiles: CustomNameProfile[] = [
      {
        id: "p-always",
        name: "Executive Watchlist",
        mode: "always",
        schedule: null,
        entries: [{ value: "Zaphod Beeblebrox", type: "person", action: "mask" }],
        enabled: true,
      },
      {
        id: "p-first",
        name: "Intake First Pass",
        mode: "first",
        schedule: null,
        entries: [{ value: "Project Phoenix", type: "watchlist", action: "mask" }],
        enabled: true,
      },
      {
        id: "p-when",
        name: "EHR Portal Names",
        mode: "when-applicable",
        schedule: null,
        trigger: { urlPatterns: ["ehr.clinic.example"] },
        entries: [{ value: "Dr. Strange", type: "person", action: "review" }],
        enabled: true,
      },
      {
        id: "p-selected",
        name: "Audit VIP List",
        mode: "only-if-selected",
        schedule: null,
        entries: [{ value: "VIP-999", type: "watchlist", action: "mask" }],
        enabled: true,
      },
      {
        id: "p-sched",
        name: "Business Hours Only",
        mode: "always",
        schedule: { enabled: true, startHour: 9, endHour: 17 },
        entries: [{ value: "NightShift", type: "watchlist", action: "mask" }],
        enabled: true,
      },
    ];

    for (const p of profiles) await upsertCustomNameProfile(p);
    const loaded = await loadCustomNameProfiles();
    expect(loaded).toHaveLength(5);

    // Scan #2 at 20:00 on non-EHR site with no selected profile
    const eval2 = evaluateProfilesForScan(loaded, {
      scanNumber: 2,
      url: "https://docs.example/page",
      documentKind: "web",
      selectedProfileIds: [],
      now: new Date(2026, 10, 5, 20, 0, 0),
    });

    expect(eval2.activeProfiles.map((p) => p.id)).toEqual(["p-always"]);
    expect(eval2.skipped.map((s) => s.summaryText)).toEqual([
      "Profile Intake First Pass: not run — first scan only",
      "Profile EHR Portal Names: not run — condition not met",
      "Profile Audit VIP List: not run — not selected",
      "Profile Business Hours Only: not run — outside scheduled window",
    ]);

    // First-pass matching runs custom profile entries cleanly
    const matches = detectCustomProfileEntries("Meeting with Zaphod Beeblebrox today.", eval2.activeProfiles);
    expect(matches).toHaveLength(1);
    expect(matches[0].value).toBe("Zaphod Beeblebrox");
    expect(matches[0].category).toBe("possible_name");
  });
});
