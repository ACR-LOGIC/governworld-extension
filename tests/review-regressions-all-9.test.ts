// @vitest-environment jsdom
// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Targeted regression suite for every defect identified during the skeptical
// review across Items 1–9.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { isSafeRegex } from "../src/shared/wizardAnalyzer.js";
import { parseCustomPattern } from "../src/shared/customPatterns.js";
import { runCustomPatternsWithStatus } from "../src/content/detectors/customPatternsRunner.js";
import {
  buildCustomPatternFromRuleSpec,
  compileRuleBuilder,
  type RuleBuilderSpec,
} from "../src/shared/ruleBuilder.js";
import {
  canonicalJsonBytes,
  readRevokedPackIds,
  type CommunityPack,
  type CommunityPackManifest,
} from "../src/shared/communityPack.js";
import {
  loadActiveCommunityRules,
  loadCommunityPackSources,
  saveCommunityPackSource,
  syncCommunityPackSource,
  type CommunityPackSource,
} from "../src/service-worker/communityPackService.js";
import {
  AutofillValueTracker,
  classifyLoginForm,
  evaluateLoneLoginEmailAllowance,
} from "../src/content/paste-guard/loginAndAutofill.js";
import { detect } from "../src/content/detect.js";
import {
  ALARM_NAME_PENDING_DOWNLOADS_SWEEP,
  schedulePendingDownloadsRetentionAlarm,
  stageRedactedCopyForDownload,
} from "../src/service-worker/redactedDownloads.js";
import { detectTieredBareNames, runFocusedNameScanPass } from "../src/content/detectors/nameScanner.js";
import { setNameDictionariesFromPayload } from "../src/content/detectors/nameDictionaries.js";

function setupChromeMock() {
  const localStore = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const alarmsCreated: Array<{ name: string; info: unknown }> = [];

  const mock = {
    runtime: {
      getManifest: () => ({ version: "0.6.0" }),
      sendMessage: vi.fn(async () => ({ ok: true })),
    },
    alarms: {
      create: vi.fn((name: string, info: unknown) => {
        alarmsCreated.push({ name, info });
      }),
    },
    storage: {
      local: {
        get: vi.fn(async (key?: string | string[] | null) => {
          if (key === undefined || key === null) return Object.fromEntries(localStore);
          if (typeof key === "string") return { [key]: localStore.get(key) };
          const out: Record<string, unknown> = {};
          for (const k of key) out[k] = localStore.get(k);
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) localStore.set(k, v);
        }),
      },
      session: {
        get: vi.fn(async (key?: string | string[]) => {
          if (typeof key === "string") return { [key]: sessionStore.get(key) };
          return Object.fromEntries(sessionStore);
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
        }),
      },
    },
  };
  (globalThis as unknown as { chrome: typeof mock }).chrome = mock;
  return { localStore, sessionStore, alarmsCreated, mock };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signBytesEcdsa(bytes: Uint8Array, privateKey: CryptoKey): Promise<string> {
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, bytes.slice().buffer as ArrayBuffer);
  const view = new Uint8Array(sig);
  let bin = "";
  for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return btoa(bin);
}

describe("Review Regressions — Items 1–9", () => {
  beforeEach(() => {
    setupChromeMock();
  });

  describe("Item 5 — Rule Builder runtime parity (multi-clause OR, spaces in exact names, 3-clause AND)", () => {
    it("allows multi-clause OR rules through isSafeRegex, parseCustomPattern, and customPatternsRunner", () => {
      const spec: RuleBuilderSpec = {
        name: "Case or Project IDs",
        action: "redact",
        join: "OR",
        clauses: [
          { id: "c1", field: "id_code", operator: "starts_with", value: "CASE-" },
          { id: "c2", field: "id_code", operator: "starts_with", value: "PROJ-" },
        ],
      };
      const compiled = compileRuleBuilder(spec);
      expect(compiled.valid).toBe(true);
      expect(isSafeRegex(compiled.pattern, compiled.flags)).toBe(true);

      const pat = buildCustomPatternFromRuleSpec(spec, { activate: true });
      const parsed = parseCustomPattern(pat);
      expect(parsed.ok).toBe(true);

      const run = runCustomPatternsWithStatus("Tracked CASE-90482 and PROJ-7712 today.", [pat]);
      expect(run.matches.map((m) => m.value)).toEqual(["CASE-90482", "PROJ-7712"]);
    });

    it("allows two-word exact person names (with spaces) through isSafeRegex, parseCustomPattern, and runtime", () => {
      const spec: RuleBuilderSpec = {
        name: "Exact Name Rule",
        action: "redact",
        join: "OR",
        clauses: [{ id: "c1", field: "person_name", operator: "equals_exact", value: "Jane Doe" }],
      };
      const compiled = compileRuleBuilder(spec);
      expect(compiled.valid).toBe(true);
      expect(isSafeRegex(compiled.pattern, compiled.flags)).toBe(true);

      const pat = buildCustomPatternFromRuleSpec(spec, { activate: true });
      const parsed = parseCustomPattern(pat);
      expect(parsed.ok).toBe(true);

      const run = runCustomPatternsWithStatus("Signed by Jane Doe on Monday.", [pat]);
      expect(run.matches).toHaveLength(1);
      expect(run.matches[0].value).toBe("Jane Doe");
    });

    it("enforces ALL clauses (not ANY) at runtime for 3-clause AND rules", () => {
      const spec: RuleBuilderSpec = {
        name: "Payroll Confidential Acme Emails",
        action: "redact",
        join: "AND",
        clauses: [
          { id: "c1", field: "email_address", operator: "ends_with", value: "@acme.com" },
          { id: "c2", field: "custom_text", operator: "contains", value: "confidential" },
          { id: "c3", field: "custom_text", operator: "contains", value: "payroll" },
        ],
      };
      const pat = buildCustomPatternFromRuleSpec(spec, { activate: true });
      expect(pat.contextCuesMode).toBe("all");
      const parsed = parseCustomPattern(pat);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.pattern.contextCuesMode).toBe("all");
      }

      // Only 2 of 3 conditions met -> MUST NOT match at runtime!
      const partial = runCustomPatternsWithStatus("Forward bob@acme.com confidential memo.", [pat]);
      expect(partial.matches).toHaveLength(0);

      // All 3 conditions met -> MUST match!
      const full = runCustomPatternsWithStatus("Forward bob@acme.com confidential payroll memo.", [pat]);
      expect(full.matches).toHaveLength(1);
      expect(full.matches[0].value).toBe("bob@acme.com");
    });

    it("still blocks catastrophic ReDoS patterns in isSafeRegex", () => {
      expect(isSafeRegex("(a+)+", "g")).toBe(false);
      expect(isSafeRegex("(a|ab)+", "g")).toBe(false);
      expect(isSafeRegex("(?:a|b)*", "g")).toBe(false);
    });
  });

  describe("Item 8 — Community pack revocation persistence & root-only key rotation", () => {
    it("persists signed revocation and immediately purges a previously installed pack", async () => {
      const rootPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const rootPubJwk = await crypto.subtle.exportKey("jwk", rootPair.publicKey);
      const now = new Date("2026-12-06T12:00:00Z");

      const packV1: CommunityPack = {
        packId: "healthcare-pack",
        issuedAt: "2026-12-01T00:00:00Z",
        expiresAt: "2027-01-01T00:00:00Z",
        seq: 1,
        minClientVersion: "0.5.0",
        rules: [
          {
            ruleId: "rule_clinic_01",
            name: "Clinic ID",
            category: "custom",
            pattern: "CLN-\\d{6}",
            flags: "gi",
            confidence: 0.8,
            totalVotes: 20,
            upvotes: 19,
            downvotes: 1,
            verificationStatus: "approved",
            createdByHandle: "reviewer1",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      };
      const packV1Bytes = canonicalJsonBytes(packV1);
      const manifestV1: CommunityPackManifest = {
        packId: "healthcare-pack",
        version: "1.0.0",
        seq: 1,
        publishedAt: "2026-12-01T00:00:00Z",
        expiresAt: "2027-01-01T00:00:00Z",
        sha256: await sha256Hex(packV1Bytes),
        size: packV1Bytes.byteLength,
        minAppVersion: "0.5.0",
        packUrl: "https://packs.example.org/healthcare-v1.json",
        keyId: "root-2026",
        revoked: false,
      };
      const manifestV1Bytes = canonicalJsonBytes(manifestV1);
      const manifestV1Sig = await signBytesEcdsa(manifestV1Bytes, rootPair.privateKey);

      const source: CommunityPackSource = {
        id: "src-1",
        name: "Healthcare Feed",
        manifestUrl: "https://packs.example.org/manifest.json",
        pinnedPublicKeyJwk: rootPubJwk,
        keyId: "root-2026",
        enabled: true,
      };
      await saveCommunityPackSource(source);

      const fetchV1 = (async (url: string) => {
        if (url === source.manifestUrl) {
          return new Response(manifestV1Bytes.slice().buffer as ArrayBuffer, { status: 200, headers: { "x-governworld-signature": manifestV1Sig } });
        }
        return new Response(packV1Bytes.slice().buffer as ArrayBuffer, { status: 200 });
      }) as unknown as typeof fetch;

      const res1 = await syncCommunityPackSource(source, { fetchImpl: fetchV1, now });
      expect(res1.ok).toBe(true);
      expect((await loadActiveCommunityRules(now)).length).toBe(1);

      // Now publisher issues a signed revocation manifest for healthcare-pack
      const revokeManifest: CommunityPackManifest = {
        ...manifestV1,
        version: "1.0.1",
        seq: 2,
        publishedAt: "2026-12-06T10:00:00Z",
        revoked: true,
        revokedPackIds: ["healthcare-pack"],
      };
      const revokeBytes = canonicalJsonBytes(revokeManifest);
      const revokeSig = await signBytesEcdsa(revokeBytes, rootPair.privateKey);
      const fetchRevoke = (async () =>
        new Response(revokeBytes.slice().buffer as ArrayBuffer, { status: 200, headers: { "x-governworld-signature": revokeSig } })) as unknown as typeof fetch;

      const res2 = await syncCommunityPackSource(source, { fetchImpl: fetchRevoke, now });
      expect(res2.ok).toBe(false);
      expect(res2.reason).toBe("revoked");
      // Revocation MUST be persisted and already-installed pack MUST immediately stop serving!
      expect((await readRevokedPackIds()).has("healthcare-pack")).toBe(true);
      expect(await loadActiveCommunityRules(now)).toHaveLength(0);
    });

    it("forbids a rotated successor key from chaining its own successorKey rotation", async () => {
      const rootPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const rotatedPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const roguePair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const rootPubJwk = await crypto.subtle.exportKey("jwk", rootPair.publicKey);
      const rotatedPubJwk = await crypto.subtle.exportKey("jwk", rotatedPair.publicKey);
      const roguePubJwk = await crypto.subtle.exportKey("jwk", roguePair.publicKey);
      const now = new Date("2026-12-06T12:00:00Z");

      const source: CommunityPackSource = {
        id: "src-rot",
        name: "Rotated Feed",
        manifestUrl: "https://packs.example.org/manifest.json",
        pinnedPublicKeyJwk: rootPubJwk,
        keyId: "root-2026",
        rotatedPublicKeyJwk: rotatedPubJwk,
        rotatedKeyId: "rot-2026",
        rotatedNotBefore: "2026-12-01T00:00:00Z",
        enabled: true,
      };
      await saveCommunityPackSource(source);

      const pack: CommunityPack = {
        packId: "rot-pack",
        issuedAt: "2026-12-01T00:00:00Z",
        expiresAt: "2027-01-01T00:00:00Z",
        seq: 1,
        minClientVersion: "0.5.0",
        rules: [
          {
            ruleId: "rule_rot_01",
            name: "R1",
            category: "custom",
            pattern: "ROT-\\d{4}",
            flags: "gi",
            confidence: 0.7,
            totalVotes: 20,
            upvotes: 19,
            downvotes: 1,
            verificationStatus: "approved",
            createdByHandle: "reviewer1",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      };
      const packBytes = canonicalJsonBytes(pack);
      const manifest: CommunityPackManifest = {
        packId: "rot-pack",
        version: "1.0.0",
        seq: 1,
        publishedAt: "2026-12-01T00:00:00Z",
        expiresAt: "2027-01-01T00:00:00Z",
        sha256: await sha256Hex(packBytes),
        size: packBytes.byteLength,
        minAppVersion: "0.5.0",
        packUrl: "https://packs.example.org/rot.json",
        keyId: "rot-2026",
        revoked: false,
        successorKey: {
          keyId: "rogue-key",
          publicKeyJwk: roguePubJwk,
          notBefore: "2026-12-06T00:00:00Z",
        },
      };
      const manifestBytes = canonicalJsonBytes(manifest);
      const sig = await signBytesEcdsa(manifestBytes, rotatedPair.privateKey);
      const fetchMock = (async (url: string) => {
        if (url === source.manifestUrl) {
          return new Response(manifestBytes.slice().buffer as ArrayBuffer, { status: 200, headers: { "x-governworld-signature": sig } });
        }
        return new Response(packBytes.slice().buffer as ArrayBuffer, { status: 200 });
      }) as unknown as typeof fetch;

      const res = await syncCommunityPackSource(source, { fetchImpl: fetchMock, now });
      expect(res.ok).toBe(true);
      const saved = (await loadCommunityPackSources()).find((s) => s.id === "src-rot");
      expect(saved?.rotatedKeyId).toBe("rot-2026"); // Rogue key MUST NOT replace rotatedKeyId
    });
  });

  describe("Items 3 & 7 — Narrow lone-email login allowance & dynamic revocation", () => {
    it("denies a second email field on the same login form and denies pasting a second email into the username field", () => {
      document.body.innerHTML = `
          <form action="/login">
            <input id="u1" type="email" name="email" autocomplete="username" />
            <input id="u2" type="email" name="recovery_email" />
            <input id="pw" type="password" autocomplete="current-password" />
            <button type="submit">Sign in</button>
          </form>
        `;
      const doc = document;
      const u1 = doc.getElementById("u1") as HTMLInputElement;
      const u2 = doc.getElementById("u2") as HTMLInputElement;
      const emailMatches = detect("alice@example.com", ["email"]);

      // Primary username field with single email -> allowed
      expect(evaluateLoneLoginEmailAllowance(u1, emailMatches, doc, (v) => detect(v, ["email", "ssn"])).allowed).toBe(true);
      // Secondary email field -> MUST BE DENIED
      expect(evaluateLoneLoginEmailAllowance(u2, emailMatches, doc, (v) => detect(v, ["email", "ssn"])).allowed).toBe(false);
      // Pasting a second email when primary field already holds one -> MUST BE DENIED
      expect(
        evaluateLoneLoginEmailAllowance(
          u1,
          emailMatches,
          doc,
          (v) => detect(v, ["email", "ssn"]),
          "bob@example.com alice@example.com"
        ).allowed
      ).toBe(false);
    });

    it("supports clearing inspection state when a login form mutates into signup", () => {
      document.body.innerHTML = `<form action="/login"><input id="u" type="email" /><input id="p" type="password" /></form>`;
      const form = document.querySelector("form") as HTMLFormElement;
      const u = document.getElementById("u") as HTMLInputElement;
      const p = document.getElementById("p") as HTMLInputElement;
      expect(classifyLoginForm(form, document).isLogin).toBe(true);

      const tracker = new AutofillValueTracker();
      tracker.markInspected(u, "alice@example.com");
      expect(tracker.hasChangedSinceInspection(u, "alice@example.com")).toBe(false);

      // Mutate into signup form
      p.setAttribute("autocomplete", "new-password");
      expect(classifyLoginForm(form, document).isLogin).toBe(false);
      tracker.clearInspection(u);
      expect(tracker.hasChangedSinceInspection(u, "alice@example.com")).toBe(true);
    });
  });

  describe("Item 1 & Item 2 — Retention alarm, original marker preservation, and first-pass diffing", () => {
    it("schedules the daily pending-download retention alarm and preserves session staged marker", async () => {
      const { sessionStore, alarmsCreated } = setupChromeMock();
      sessionStore.set("docStagedFileKey", "orig-doc-key");

      schedulePendingDownloadsRetentionAlarm();
      expect(alarmsCreated.some((a) => a.name === ALARM_NAME_PENDING_DOWNLOADS_SWEEP)).toBe(true);

      const idb = new Map<string, ArrayBuffer>();
      await stageRedactedCopyForDownload(
        {
          fileKey: "orig-doc-key",
          filename: "report-redacted.pdf",
          mimeType: "application/pdf",
          bytes: new Uint8Array([1, 2, 3, 4]),
          docHash: "abc123",
        },
        async (k, buf) => {
          idb.set(k, buf);
        }
      );
      // Session staged marker MUST still point to original doc key, not the redacted copy key
      expect(sessionStore.get("docStagedFileKey")).toBe("orig-doc-key");
      expect(idb.size).toBe(1);
    });

    it("diffs Scan for Names strictly against first-pass spans so already-detected names are not duplicated", () => {
      setNameDictionariesFromPayload("MARIA\nELENA\nCARLOS", "RODRIGUEZ\nMENDOZA\nSANTOS");
      const text = "Patient Maria Rodriguez signed the intake form.\nYesterday Elena arrived early.";
      const firstPass = detectTieredBareNames(text, { strictMode: false });
      expect(firstPass.map((m) => m.value)).toEqual(["Maria Rodriguez"]);

      const secondPass = runFocusedNameScanPass(
        text,
        firstPass.map((m) => ({ start: m.start, end: m.end }))
      );
      expect(secondPass.newCandidates.map((m) => m.value)).toEqual(["Elena"]);
      expect(secondPass.newCandidates.every((m) => m.reviewOnly)).toBe(true);
    });
  });
});
