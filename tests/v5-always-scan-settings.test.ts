// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * V5 (#7): always-scan settings had code but no tests, failing the
 * code+test close rule. Covers defaults, fail-closed normalization,
 * persistence round-trip, and pipeline consumption: on document upload
 * `alwaysScanNames` must add the names pass and `alwaysScanMedicalTerms`
 * must enable the medical dictionary pass, independently, and the
 * document chunk mode must reach the pipeline as the page budget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface PreviewCapture {
  enabledCategories: string[];
  medicalDictionaryEnabled?: boolean;
  maxPages?: number;
  pageOffset?: number;
  [key: string]: unknown;
}

const hoisted = vi.hoisted(() => {
  const previewInputs: PreviewCapture[] = [];
  const previewMock = vi.fn(async (input: PreviewCapture) => {
    previewInputs.push(input);
    return {
      pages: [
        {
          index: input.pageOffset ?? 0,
          widthPx: 100,
          heightPx: 100,
          previewKey: "filekey1::preview::0",
          findings: [],
        },
      ],
      truncated: false,
    };
  });
  return { previewInputs, previewMock };
});

vi.mock("../src/document-pipeline/browser.js", () => ({
  BrowserDocumentPipeline: class {
    preview = hoisted.previewMock;
    count = vi.fn(async () => 95);
    cancel = vi.fn(async () => undefined);
    redact = vi.fn(async () => {
      throw new Error("redact not used in this suite");
    });
  },
}));

vi.mock("../src/shared/platform.js", () => ({
  DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE: "Document pipeline unavailable.",
  isDocumentPipelineSupported: () => true,
}));

vi.mock("../src/shared/customPatterns.js", () => ({
  loadCustomPatterns: vi.fn(async () => []),
}));

vi.mock("../src/shared/nameProfiles.js", () => ({
  evaluateProfilesForScan: vi.fn(() => ({ activeProfiles: [] })),
  loadCustomNameProfiles: vi.fn(async () => []),
  loadProfileRunTimestamps: vi.fn(async () => ({})),
  recordProfileRunTimestamps: vi.fn(async () => undefined),
}));

vi.mock("../src/shared/docDb.js", () => ({
  docStoreFile: vi.fn(async () => undefined),
  docReadFile: vi.fn(async () => new TextEncoder().encode("%PDF-1.7 fake").buffer),
  docDeleteByPrefix: vi.fn(async () => 0),
  docClearFiles: vi.fn(async () => undefined),
  docListKeys: vi.fn(async () => []),
  docGetStagedStats: vi.fn(async () => ({ keyCount: 0, totalBytes: 0, byPrefix: {} })),
  docListStaleMetaRoots: vi.fn(async () => []),
  docDeleteMetaByPrefix: vi.fn(async () => 0),
  markDocumentStaged: vi.fn(async () => undefined),
  isDocumentStaged: vi.fn(async () => false),
  getStagedFileKey: vi.fn(async () => null),
  clearStagedMarker: vi.fn(async () => undefined),
}));

vi.mock("../src/service-worker/redactedDownloads.js", () => ({
  loadPendingRedactedDownloads: vi.fn(async () => []),
}));

import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  resetSettings,
  saveSettings,
  SETTINGS_KEY,
} from "../src/shared/settings.js";
import { getSession, previewDocument } from "../src/service-worker/documents.js";
import { validateMessage } from "../src/shared/messages.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");

type Store = Record<string, unknown>;
let localStore: Store;
let sessionStore: Store;

function readSubset(store: Store, keys?: string | string[] | Record<string, unknown> | null): Store {
  if (keys == null) return { ...store };
  if (typeof keys === "string") return keys in store ? { [keys]: store[keys] } : {};
  if (Array.isArray(keys)) {
    const out: Store = {};
    for (const k of keys) if (k in store) out[k] = store[k];
    return out;
  }
  const out: Store = {};
  for (const [k, def] of Object.entries(keys)) out[k] = k in store ? store[k] : def;
  return out;
}

function storageArea(store: Store) {
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
      readSubset(store, keys)
    ),
    set: vi.fn(async (items: Store) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    }),
  };
}

beforeEach(() => {
  localStore = {};
  sessionStore = {};
  hoisted.previewInputs.length = 0;
  hoisted.previewMock.mockClear();
  Object.defineProperty(globalThis, "chrome", {
    value: {
      storage: { local: storageArea(localStore), session: storageArea(sessionStore) },
      runtime: { id: "test-extension-id" },
    },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("V5 #7: always-scan / rescan / chunk defaults and normalization", () => {
  it("defaults are off/off/ON with a 20-page chunk", () => {
    // Rescan-on-navigation defaults ON: back/hash navigation must not
    // silently leave a protected page unmasked.
    expect(DEFAULT_SETTINGS.alwaysScanNames).toBe(false);
    expect(DEFAULT_SETTINGS.alwaysScanMedicalTerms).toBe(false);
    expect(DEFAULT_SETTINGS.rescanOnNavigation).toBe(true);
    expect(DEFAULT_SETTINGS.rescanOnNavigationExplicit).toBe(false);
    expect(DEFAULT_SETTINGS.documentChunkMode).toBe(20);
    const normalized = normalizeSettings({});
    expect(normalized.alwaysScanNames).toBe(false);
    expect(normalized.alwaysScanMedicalTerms).toBe(false);
    expect(normalized.rescanOnNavigation).toBe(true);
    expect(normalized.documentChunkMode).toBe(20);
  });

  it("migration: unmarked stored false (old untouched default) turns on once", () => {
    // Pre-flip builds persisted the whole blob on any save, so this stored
    // false cannot be told apart from a deliberate opt-out. It migrates on.
    const migrated = normalizeSettings({ rescanOnNavigation: false });
    expect(migrated.rescanOnNavigation).toBe(true);
    expect(migrated.rescanOnNavigationExplicit).toBe(false);
  });

  it("migration: a marked deliberate opt-out is always respected", () => {
    const optedOut = normalizeSettings({
      rescanOnNavigation: false,
      rescanOnNavigationExplicit: true,
    });
    expect(optedOut.rescanOnNavigation).toBe(false);
    expect(optedOut.rescanOnNavigationExplicit).toBe(true);
    const optedIn = normalizeSettings({
      rescanOnNavigation: true,
      rescanOnNavigationExplicit: true,
    });
    expect(optedIn.rescanOnNavigation).toBe(true);
  });

  it("preserves explicit opt-ins, independently", () => {
    const namesOnly = normalizeSettings({ alwaysScanNames: true });
    expect(namesOnly.alwaysScanNames).toBe(true);
    expect(namesOnly.alwaysScanMedicalTerms).toBe(false);
    expect(namesOnly.rescanOnNavigation).toBe(true);

    const medicalOnly = normalizeSettings({ alwaysScanMedicalTerms: true });
    expect(medicalOnly.alwaysScanNames).toBe(false);
    expect(medicalOnly.alwaysScanMedicalTerms).toBe(true);

    const rescanOnly = normalizeSettings({ rescanOnNavigation: true });
    expect(rescanOnly.rescanOnNavigation).toBe(true);
    expect(rescanOnly.alwaysScanNames).toBe(false);
    expect(rescanOnly.alwaysScanMedicalTerms).toBe(false);
  });

  it("accepts every chunk mode and only those", () => {
    for (const mode of ["full", 20, 40, 60, 80] as const) {
      expect(normalizeSettings({ documentChunkMode: mode }).documentChunkMode).toBe(mode);
    }
  });

  it("fails closed on garbage stored values", () => {
    for (const bad of ["yes", 1, null, undefined, {}, []]) {
      const s = normalizeSettings({
        alwaysScanNames: bad,
        alwaysScanMedicalTerms: bad,
        rescanOnNavigation: bad,
      });
      expect(s.alwaysScanNames).toBe(false);
      expect(s.alwaysScanMedicalTerms).toBe(false);
      // Garbage rescan value resolves to the protective default, not to
      // silently unmasked navigation.
      expect(s.rescanOnNavigation).toBe(true);
    }
    for (const bad of [30, "40", 0, -20, null, undefined, "FULL", {}]) {
      expect(normalizeSettings({ documentChunkMode: bad }).documentChunkMode).toBe(20);
    }
  });
});

describe("V5 #7: persistence round-trip through chrome.storage.local", () => {
  it("saveSettings then loadSettings preserves all four fields", async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      alwaysScanNames: true,
      alwaysScanMedicalTerms: true,
      rescanOnNavigation: true,
      documentChunkMode: 60,
    });
    const raw = localStore[SETTINGS_KEY] as Record<string, unknown>;
    expect(raw.alwaysScanNames).toBe(true);
    expect(raw.alwaysScanMedicalTerms).toBe(true);
    expect(raw.rescanOnNavigation).toBe(true);
    expect(raw.documentChunkMode).toBe(60);

    const loaded = await loadSettings();
    expect(loaded.alwaysScanNames).toBe(true);
    expect(loaded.alwaysScanMedicalTerms).toBe(true);
    expect(loaded.rescanOnNavigation).toBe(true);
    expect(loaded.documentChunkMode).toBe(60);
  });

  it("persists the full-document chunk mode and turning scans back off", async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      alwaysScanNames: true,
      documentChunkMode: "full",
    });
    expect((await loadSettings()).documentChunkMode).toBe("full");

    await saveSettings({ ...DEFAULT_SETTINGS });
    const loaded = await loadSettings();
    expect(loaded.alwaysScanNames).toBe(false);
    expect(loaded.alwaysScanMedicalTerms).toBe(false);
    expect(loaded.documentChunkMode).toBe(20);
  });

  it("a corrupted stored blob loads as defaults, never as opt-ins", async () => {
    // (rescanOnNavigation's default is the protective opt-in: on.)
    localStore[SETTINGS_KEY] = {
      alwaysScanNames: "true",
      alwaysScanMedicalTerms: 1,
      rescanOnNavigation: "yes",
      documentChunkMode: 999,
    };
    const loaded = await loadSettings();
    expect(loaded.alwaysScanNames).toBe(false);
    expect(loaded.alwaysScanMedicalTerms).toBe(false);
    expect(loaded.rescanOnNavigation).toBe(true);
    expect(loaded.documentChunkMode).toBe(20);
  });

  it("resetSettings restores the defaults for all four fields", async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      alwaysScanNames: true,
      alwaysScanMedicalTerms: true,
      rescanOnNavigation: false,
      rescanOnNavigationExplicit: true,
      documentChunkMode: 80,
    });
    expect((await loadSettings()).rescanOnNavigation).toBe(false);
    await resetSettings();
    const loaded = await loadSettings();
    expect(loaded.alwaysScanNames).toBe(false);
    expect(loaded.alwaysScanMedicalTerms).toBe(false);
    expect(loaded.rescanOnNavigation).toBe(true);
    expect(loaded.rescanOnNavigationExplicit).toBe(false);
    expect(loaded.documentChunkMode).toBe(20);
  });
});

async function previewWithSettings(
  settings: Record<string, unknown>,
  maxPages = 20,
  pageOffset = 0,
  totalPages = 95
) {
  localStore[SETTINGS_KEY] = {
    enabledCategories: ["email", "ssn"],
    medicalDictionaryEnabled: false,
    ...settings,
  };
  const result = await previewDocument(
    "filekey1",
    "report.pdf",
    "application/pdf",
    "pdf",
    pageOffset,
    totalPages,
    undefined,
    maxPages
  );
  const input = hoisted.previewInputs[hoisted.previewInputs.length - 1];
  expect(input).toBeDefined();
  return { result, input: input as PreviewCapture };
}

describe("V5 #7: always-scan consumption on document upload (previewDocument)", () => {
  it("both off: no names category is added and the medical pass stays off", async () => {
    const { input } = await previewWithSettings({
      alwaysScanNames: false,
      alwaysScanMedicalTerms: false,
    });
    expect(input.enabledCategories).toEqual(["email", "ssn"]);
    expect(input.medicalDictionaryEnabled).toBe(false);
  });

  it("alwaysScanNames on: the names pass joins the upload scan even when the category is disabled", async () => {
    const { input } = await previewWithSettings({ alwaysScanNames: true });
    expect(input.enabledCategories).toContain("possible_name");
    expect(input.enabledCategories).toContain("email");
    expect(input.medicalDictionaryEnabled).toBe(false);
  });

  it("alwaysScanMedicalTerms on: the medical pass runs on upload even when the dictionary toggle is off", async () => {
    const { input } = await previewWithSettings({ alwaysScanMedicalTerms: true });
    expect(input.medicalDictionaryEnabled).toBe(true);
    expect(input.enabledCategories).not.toContain("possible_name");
  });

  it("both on: both passes run, and possible_name is never duplicated", async () => {
    const { input } = await previewWithSettings({
      alwaysScanNames: true,
      alwaysScanMedicalTerms: true,
      enabledCategories: ["email", "possible_name"],
    });
    expect(input.enabledCategories.filter((c) => c === "possible_name")).toHaveLength(1);
    expect(input.medicalDictionaryEnabled).toBe(true);
  });

  it("always-scan off does not switch off an explicitly enabled medical dictionary", async () => {
    const { input } = await previewWithSettings({
      alwaysScanMedicalTerms: false,
      medicalDictionaryEnabled: true,
    });
    expect(input.medicalDictionaryEnabled).toBe(true);
  });
});

describe("V5 #7: document chunk mode is honored as the page budget", () => {
  it("each numeric chunk mode reaches the pipeline as maxPages and is kept on the session", async () => {
    for (const chunk of [20, 40, 60, 80]) {
      const { result, input } = await previewWithSettings({}, chunk);
      expect(input.maxPages, `chunk ${chunk}`).toBe(chunk);
      expect(input.pageOffset).toBe(0);
      expect(result.totalPages).toBe(95);
      expect(getSession(result.docId)?.pageLimit).toBe(chunk);
    }
  });

  it("a later window keeps its offset under the chunk budget", async () => {
    const { result, input } = await previewWithSettings({}, 40, 40, 95);
    expect(input.maxPages).toBe(40);
    expect(input.pageOffset).toBe(40);
    expect(result.pageOffset).toBe(40);
  });

  it("the full-document budget (worker maps 'full' to the page count) is not cut to 20", async () => {
    const { result, input } = await previewWithSettings({}, 95, 0, 95);
    expect(input.maxPages).toBe(95);
    expect(getSession(result.docId)?.pageLimit).toBe(95);
  });

  it("the message boundary accepts every chunk mode and rejects others", () => {
    for (const pageChunkSize of ["full", 20, 40, 60, 80] as const) {
      const valid = validateMessage({
        type: "POPUP_DOC_PREVIEW",
        requestId: "req-1",
        fileKey: "doc-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        kind: "pdf",
        pageOffset: 0,
        totalPages: 95,
        pageChunkSize,
      });
      expect(valid.ok, String(pageChunkSize)).toBe(true);
    }
    for (const pageChunkSize of [30, "40", 0, -20]) {
      const invalid = validateMessage({
        type: "POPUP_DOC_PREVIEW",
        requestId: "req-1",
        fileKey: "doc-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        kind: "pdf",
        pageChunkSize,
      });
      expect(invalid.ok, String(pageChunkSize)).toBe(false);
    }
  });

  it("the popup sends the stored chunk mode and the worker maps 'full' to the total (source contract)", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain("documentChunkModeSetting = settings.documentChunkMode");
    expect(popup).toContain("pageChunkSize: documentChunkModeSetting");
    const worker = read("src/service-worker/index.ts");
    expect(worker).toContain('pageChunkSize === "full" ? totalPages : pageChunkSize');
  });
});
