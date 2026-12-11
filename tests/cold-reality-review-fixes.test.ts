// @vitest-environment jsdom
// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Comprehensive regression suite verifying every blocker and regression raised in the
// cold reality review across Items 1–9.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNameDictionariesFromPayload, resetNameDictionariesForTests } from "../src/content/detectors/nameDictionaries.js";
import { detectTextTableNames } from "../src/content/detectors/nameScanner.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import type { OcrPageResult } from "../src/document-pipeline/ocr.js";
import {
  CUSTOM_NAME_PROFILES_SEEDED_KEY,
  deleteCustomNameProfile,
  ensureDefaultCustomNameProfile,
  evaluateProfilesForScan,
  isScheduleActive,
  type CustomNameProfile,
} from "../src/shared/nameProfiles.js";
import { computeFrameCoverageReport, probeInjectedFrames } from "../src/service-worker/frameScanner.js";
import {
  MAX_RULE_CLAUSES,
  RULE_BUILDER_CUE_WINDOW,
  buildCustomPatternFromRuleSpec,
  compileRuleBuilder,
  evaluateRulePreview,
  type RuleBuilderSpec,
} from "../src/shared/ruleBuilder.js";
import { canonicalJsonBytes, type CommunityPack, type CommunityPackManifest } from "../src/shared/communityPack.js";
import {
  saveCommunityPackSource,
  syncCommunityPackSource,
  toHttpsOriginPattern,
  type CommunityPackSource,
} from "../src/service-worker/communityPackService.js";
import {
  SAVE_AS_GRACE_MS,
  confirmFallbackRedactedDownload,
  loadPendingRedactedDownloads,
  reconcilePendingRedactedDownloads,
  stageRedactedCopyForDownload,
} from "../src/service-worker/redactedDownloads.js";
import { loadSettings } from "../src/shared/settings.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signEcdsa(bytes: Uint8Array, privateKey: CryptoKey): Promise<string> {
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, bytes.slice().buffer as ArrayBuffer);
  const view = new Uint8Array(sig);
  let bin = "";
  for (let i = 0; i < view.length; i += 1) {
    // eslint-disable-next-line security/detect-object-injection
    bin += String.fromCharCode(view[i]);
  }
  return btoa(bin);
}

describe("Cold Reality Review — Regression Verification", () => {
  let localStore: Record<string, unknown>;
  let sessionStore: Record<string, unknown>;

  beforeEach(() => {
    localStore = {};
    sessionStore = {};
    resetNameDictionariesForTests(true);
    vi.stubGlobal("chrome", {
      runtime: {
        getManifest: () => ({ version: "0.6.0" }),
        sendMessage: vi.fn(async () => ({ ok: true })),
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string | string[] | null) => {
            if (typeof key === "string") return { [key]: localStore[key] };
            if (Array.isArray(key)) {
              const out: Record<string, unknown> = {};
              for (const k of key) out[k] = localStore[k];
              return out;
            }
            return { ...localStore };
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
          remove: vi.fn(async (key: string | string[]) => {
            const keys = Array.isArray(key) ? key : [key];
            for (const k of keys) delete localStore[k];
          }),
        },
        session: {
          get: vi.fn(async (key?: string | string[] | null) => {
            if (typeof key === "string") return { [key]: sessionStore[key] };
            return { ...sessionStore };
          }),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(sessionStore, obj);
          }),
        },
      },
    });
  });

  afterEach(() => {
    resetNameDictionariesForTests(false);
    vi.unstubAllGlobals();
  });

  it("Review Item 2A: Document uploads run tiered bare names, custom profiles, text tables & Scan for Names parity", () => {
    setNameDictionariesFromPayload("MARIA\nCARLOS\nSOPHIA\nMATEO", "GONZALEZ\nHERNANDEZ");

    const text = "VIP: Zaphod Beeblebrox signed\nPatient | Status\nMateo | Active\nSophia rested";
    const tokens = [];
    let offset = 0;
    let x = 20;
    const lines = text.split("\n");
    for (let li = 0; li < lines.length; li++) {
      // eslint-disable-next-line security/detect-object-injection
      const words = lines[li].split(" ");
      for (let wi = 0; wi < words.length; wi++) {
        // eslint-disable-next-line security/detect-object-injection
        const w = words[wi];
        tokens.push({
          text: w,
          confidence: 96,
          lineIndex: li,
          bbox: { x: x + wi * 55, y: 20 + li * 20, width: Math.max(12, w.length * 7), height: 14 },
        });
      }
      // eslint-disable-next-line security/detect-object-injection
      offset += lines[li].length + 1;
      void offset;
    }

    const ocrPage: OcrPageResult = {
      pageIndex: 0,
      widthPx: 800,
      heightPx: 600,
      tokens,
      fullText: text,
    };

    const profile: CustomNameProfile = {
      id: "prof-vip",
      name: "VIP Watchlist",
      mode: "always",
      schedule: null,
      entries: [{ value: "Zaphod Beeblebrox", type: "watchlist", action: "mask" }],
      enabled: true,
    };

    // Baseline pass runs custom profile watchlist automatically
    const baseline = findingsFromOcrPages([ocrPage], ["possible_name", "custom"], undefined, {
      customNameProfiles: [profile],
    });
    expect(baseline.some((f) => f.entityType === "custom_watchlist" && f.selected === true)).toBe(true);

    // Columnar text table detector catches single-token table cell value "Mateo" under "Patient | Status"
    const tblHits = detectTextTableNames(text);
    expect(tblHits.map((h) => h.value)).toEqual(["Mateo"]);

    // Focused "Scan for Names" pass catches BOTH table-only "Mateo" and un-cued Tier 3 "Sophia" as unchecked review items
    const focused = findingsFromOcrPages([ocrPage], ["possible_name", "custom"], undefined, {
      customNameProfiles: [profile],
      focusedNameScan: true,
    });
    const scanForNamesFindings = focused.filter((f) => f.id.includes(":name_"));
    expect(scanForNamesFindings.length).toBeGreaterThanOrEqual(2);
    expect(scanForNamesFindings.every((f) => f.selected === false)).toBe(true);
  });

  it("Review Item 2B: Seeds default always-on profile once, respects deletion, and enforces schedule intervalMinutes", async () => {
    const first = await ensureDefaultCustomNameProfile();
    expect(first).toHaveLength(1);
    expect(first[0].mode).toBe("always");
    expect(first[0].enabled).toBe(true);
    expect(localStore[CUSTOM_NAME_PROFILES_SEEDED_KEY]).toBe(true);

    // Deleting the default profile must NOT re-seed it on next load
    await deleteCustomNameProfile(first[0].id);
    const second = await ensureDefaultCustomNameProfile();
    expect(second).toHaveLength(0);

    // Schedule cooldown intervalMinutes gate
    const sched = { enabled: true, daysOfWeek: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, intervalMinutes: 30 };
    const monMorning = new Date(2026, 11, 7, 10, 0, 0); // Mon Dec 7 2026 10:00
    expect(isScheduleActive(sched, monMorning, monMorning.getTime() - 10 * 60_000)).toBe(false);
    expect(isScheduleActive(sched, monMorning, monMorning.getTime() - 35 * 60_000)).toBe(true);

    const evalRes = evaluateProfilesForScan(
      [{ id: "s1", name: "Shift", mode: "always", schedule: sched, entries: [{ value: "Jane Doe", type: "person", action: "mask" }], enabled: true }],
      {
        scanNumber: 1,
        now: monMorning,
        lastRunByProfile: { s1: monMorning.getTime() - 5 * 60_000 },
      }
    );
    expect(evalRes.activeProfiles).toHaveLength(0);
    expect(evalRes.skipped[0].reason).toBe("outside-schedule");
  });

  it("Review Item 4: Never counts unscanned probed frames (scanned: false) as complete", async () => {
    (globalThis as unknown as { chrome: Record<string, unknown> }).chrome = {
      ...(globalThis as unknown as { chrome: Record<string, unknown> }).chrome,
      tabs: {
        sendMessage: vi.fn(async (_tabId: number, _msg: unknown, opts?: { frameId?: number }) => {
          if (opts?.frameId === 42) {
            return { ok: true, isTopFrame: false, origin: "https://sub.example", tiny: false };
          }
          return { ok: true, isTopFrame: true, origin: "https://top.example", tiny: false };
        }),
      },
    };

    const probed = await probeInjectedFrames(5, [
      { frameId: 0, isTopFrame: true },
      { frameId: 42, isTopFrame: false },
    ]);
    expect(probed[1].scanned).toBe(false);

    // Before child frame finishes scanning, report MUST stay incomplete!
    const inFlightReport = computeFrameCoverageReport({
      domFramesSeen: 1,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [{ skipReason: "cross-origin-no-permission", origin: "https://sub.example", fixable: true }],
      injectedSubframesScanned: probed,
    });
    expect(inFlightReport.complete).toBe(false);
    expect(inFlightReport.framesScanned).toBe(0);

    // Once child frame reports scanned: true, report reconciles cleanly to All frames scanned (1/1)
    const doneReport = computeFrameCoverageReport({
      domFramesSeen: 1,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [{ skipReason: "cross-origin-no-permission", origin: "https://sub.example", fixable: true }],
      injectedSubframesScanned: probed.map((f) => (f.frameId === 42 ? { ...f, scanned: true } : f)),
    });
    expect(doneReport.complete).toBe(true);
    expect(doneReport.summaryLine).toBe("All frames scanned (1/1)");
  });

  it("Review Item 6: Stops Rule Builder lying — no self-echo evidence, ±120 char AND cue window, explicit 8-clause cap", () => {
    // 1) Garbage literal never matches static corpus -> canActivate MUST be false!
    const garbageSpec: RuleBuilderSpec = {
      name: "Nonexistent",
      action: "redact",
      join: "OR",
      clauses: [{ id: "c1", field: "exact_text", operator: "equals_exact", value: "ZZZ-NEVER-MATCHES-999" }],
    };
    const garbagePreview = evaluateRulePreview(garbageSpec);
    expect(garbagePreview.compiled.valid).toBe(true);
    expect(garbagePreview.willCatch).toEqual([]);
    expect(garbagePreview.canActivate).toBe(false);
    expect(() => buildCustomPatternFromRuleSpec(garbageSpec, { activate: true })).toThrow(/evidence/i);

    // Real user test evidence allows activation
    const withRealTest = evaluateRulePreview(garbageSpec, {
      customTestText: "Found ZZZ-NEVER-MATCHES-999 in test fixture",
    });
    expect(withRealTest.canActivate).toBe(true);

    // 2) ±120 char window for AND contextCues (beyond 120 chars MUST NOT match in preview)
    const andSpec: RuleBuilderSpec = {
      name: "Cue Distance",
      action: "redact",
      join: "AND",
      clauses: [
        { id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" },
        { id: "c2", field: "custom_text", operator: "contains", value: "CONFIDENTIAL" },
      ],
    };
    const farApart = `CASE-12345 ${"word ".repeat(40)} CONFIDENTIAL`;
    expect(farApart.length).toBeGreaterThan(RULE_BUILDER_CUE_WINDOW + 20);
    expect(evaluateRulePreview(andSpec, { customTestText: farApart }).customTest?.matched).toBe(false);
    expect(evaluateRulePreview(andSpec, { customTestText: "CASE-12345 — CONFIDENTIAL" }).customTest?.matched).toBe(true);

    // 3) > MAX_RULE_CLAUSES (9 clauses) fails validation instead of silently dropping clause 9
    const nineClauses = Array.from({ length: MAX_RULE_CLAUSES + 1 }, (_, i) => ({
      id: `c${i + 1}`,
      field: "id_code" as const,
      operator: "starts_with" as const,
      value: `ID${i + 1}-`,
    }));
    const overLimit = compileRuleBuilder({
      name: "Too many",
      action: "redact",
      join: "OR",
      clauses: nineClauses,
    });
    expect(overLimit.valid).toBe(false);
    expect(overLimit.missing.some((m) => /at most 8 conditions/i.test(m))).toBe(true);
  });

  it("Review Item 5: Community packs fail closed on missing MV3 host permission and succeed once granted", async () => {
    let permissionGranted = false;
    (globalThis as unknown as { chrome: Record<string, unknown> }).chrome = {
      ...(globalThis as unknown as { chrome: Record<string, unknown> }).chrome,
      permissions: {
        contains: vi.fn(async () => permissionGranted),
      },
    };
    expect(toHttpsOriginPattern("https://rules.example.org/packs/manifest.json")).toBe("https://rules.example.org/*");
    expect(toHttpsOriginPattern("http://insecure.example.org/manifest.json")).toBeNull();

    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
    const packObj: CommunityPack = {
      packId: "perm-test-pack",
      issuedAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2027-11-01T00:00:00.000Z",
      seq: 1,
      minClientVersion: "0.5.0",
      rules: [
        {
          ruleId: "r1",
          name: "Test",
          category: "custom",
          pattern: "TEST-\\d{4}",
          flags: "gi",
          confidence: 0.8,
          totalVotes: 5,
          upvotes: 5,
          downvotes: 0,
          verificationStatus: "approved",
          createdByHandle: "tester",
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    };
    const packBytes = canonicalJsonBytes(packObj);
    const manifestObj: CommunityPackManifest = {
      packId: "perm-test-pack",
      version: "1.0.0",
      seq: 1,
      publishedAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2027-11-01T00:00:00.000Z",
      sha256: await sha256Hex(packBytes),
      size: packBytes.byteLength,
      minAppVersion: "0.5.0",
      packUrl: "https://rules.example.org/packs/pack.json",
      keyId: "root-2026",
      revoked: false,
    };
    const manifestBytes = canonicalJsonBytes(manifestObj);
    const sig = await signEcdsa(manifestBytes, kp.privateKey);
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("manifest.json")
        ? new Response(manifestBytes.slice().buffer, { status: 200, headers: { "x-governworld-signature": sig } })
        : new Response(packBytes.slice().buffer, { status: 200 })
    ) as unknown as typeof fetch;

    const source: CommunityPackSource = {
      id: "src-perm",
      name: "Perm Test",
      manifestUrl: "https://rules.example.org/packs/manifest.json",
      pinnedPublicKeyJwk: pubJwk,
      keyId: "root-2026",
      enabled: true,
    };
    await saveCommunityPackSource(source);

    const blocked = await syncCommunityPackSource(source, { fetchImpl: fetchMock, now: new Date("2026-11-02T00:00:00.000Z") });
    expect(blocked.ok).toBe(false);
    expect(blocked.missingOriginPermission).toBe("https://rules.example.org/*");
    expect(fetchMock).not.toHaveBeenCalled();

    permissionGranted = true;
    const allowed = await syncCommunityPackSource(source, { fetchImpl: fetchMock, now: new Date("2026-11-02T00:00:00.000Z") });
    expect(allowed.ok).toBe(true);
    expect(allowed.updated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("Review Item 1: Reconciles downloadId === null saveAs grace & recovers/confirms fallback without deleting original", async () => {
    const idb = new Map<string, ArrayBuffer>();
    idb.set("doc_orig", new Uint8Array([1, 2, 3]).buffer);

    const rec = await stageRedactedCopyForDownload(
      {
        fileKey: "doc_orig",
        filename: "chart-redacted.pdf",
        mimeType: "application/pdf",
        bytes: new Uint8Array([9, 8, 7, 6]),
        docHash: "hash123",
      },
      async (k, buf) => {
        idb.set(k, buf);
      }
    );

    // 1) Within SAVE_AS_GRACE_MS and downloadId === null: stays pending (does not prematurely fail open saveAs dialog)
    (globalThis as unknown as { chrome: Record<string, unknown> }).chrome = {
      ...(globalThis as unknown as { chrome: Record<string, unknown> }).chrome,
      downloads: { search: vi.fn(async () => []) },
    };
    const withinGrace = await reconcilePendingRedactedDownloads({ deleteBytes: async (k) => void idb.delete(k) });
    expect(withinGrace.stillPending).toBe(1);
    expect(withinGrace.recoverable).toBe(0);

    // 2) Past SAVE_AS_GRACE_MS with no browser download: becomes recoverable interrupted
    localStore.pendingRedactedDownloads = [{ ...rec, createdAt: Date.now() - SAVE_AS_GRACE_MS - 5000 }];
    const pastGrace = await reconcilePendingRedactedDownloads({ deleteBytes: async (k) => void idb.delete(k) });
    expect(pastGrace.recoverable).toBe(1);
    expect(idb.has(rec.redactedKey)).toBe(true);
    expect(idb.has("doc_orig")).toBe(true);

    // 3) An unverified fallback claim deletes nothing (A5 existence check)
    const unverified = await confirmFallbackRedactedDownload(rec.copyId, {
      deleteBytes: async (k) => void idb.delete(k),
    });
    expect(unverified).toBe(false);
    expect(idb.has(rec.redactedKey)).toBe(true);

    // 4) Verified fallback completion clears ONLY redactedKey + pending record, preserving original doc_orig
    const verified = await confirmFallbackRedactedDownload(rec.copyId, {
      deleteBytes: async (k) => void idb.delete(k),
      downloadId: 4242,
      search: async () => [{ id: 4242, state: "complete", exists: true, bytesReceived: 4, totalBytes: 4 }],
    });
    expect(verified).toBe(true);
    expect(idb.has(rec.redactedKey)).toBe(false);
    expect(idb.has("doc_orig")).toBe(true);
    expect(await loadPendingRedactedDownloads()).toHaveLength(0);
  });

  it("Review Items 7 & 8: Strips dead OCR language codes in settings.ts and removes secondary DOM out of #tab-protection", async () => {
    localStore.settings = { ocrLanguage: "fra" };
    expect((await loadSettings()).ocrLanguage).toBe("eng");

    localStore.settings = { ocrLanguage: "eng+spa" };
    expect((await loadSettings()).ocrLanguage).toBe("spa+eng"); // legacy order normalized Spanish-first

    localStore.settings = { ocrLanguage: "spa" };
    expect((await loadSettings()).ocrLanguage).toBe("spa");

    for (const rel of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, rel), "utf8");
      const doc = new DOMParser().parseFromString(html, "text/html");
      const prot = doc.getElementById("tab-protection");
      expect(prot?.querySelector("#quick-tools")).toBeNull();
      expect(prot?.querySelector("#tab-scan-status")).toBeNull();
      expect(prot?.querySelector("#protection-howto-card")).toBeNull();
      expect(doc.getElementById("tab-document")?.querySelector("#doc-scan-names-btn")).toBeTruthy();
    }
  });

  it("MV3 RPC Safety: No runtime.onMessage.addListener uses an async callback directly", () => {
    const srcFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && full.endsWith(".ts")) srcFiles.push(full);
      }
    };
    walk(join(extRoot, "src"));
    expect(srcFiles.length).toBeGreaterThan(10);
    for (const file of srcFiles) {
      const code = readFileSync(file, "utf8");
      expect(code, `Async chrome.runtime.onMessage listener in ${file}`).not.toMatch(
        /runtime\.onMessage\.addListener\s*\(\s*async\b/
      );
    }
  });
});
