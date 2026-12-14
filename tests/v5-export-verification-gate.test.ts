// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
/**
 * V5 (#9): the pre-export "I understand" verification gate had code but no
 * tests, failing the code+test close rule. Every extension-controlled
 * output path must block until the user acknowledges, abort on
 * dismiss/cancel, and proceed only after "I understand." — per output,
 * never remembered from a previous acknowledgment.
 *
 * The six gated paths: copy redacted text, findings CSV export, findings
 * JSON export, document redaction, document print view, signed audit
 * export. Also covers the #7 settings toggles on the popup surface.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Finding, PopupState } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const popupHtml = readFileSync(join(extRoot, "src/popup/index.html"), "utf8");
const sidepanelHtml = readFileSync(join(extRoot, "src/sidepanel/sidepanel.html"), "utf8");
const popupTs = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

type Store = Record<string, unknown>;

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

interface Harness {
  localStore: Store;
  sent: Array<Record<string, unknown>>;
  downloads: Array<{ download: string; href: string }>;
  blobs: Blob[];
  emit: (msg: Record<string, unknown>) => Promise<void>;
  sentOfType: (type: string) => Array<Record<string, unknown>>;
}

async function setupPopupHarness(settings: Record<string, unknown> = {}): Promise<Harness> {
  const localStore: Store = {
    settings: {
      disclosureAcknowledged: true,
      // The one-time scan notice shares the verify dialog; acknowledging it
      // in advance keeps it from masking the per-export gate under test.
      verificationNoticeAcknowledged: true,
      ...settings,
    },
  };
  const sessionStore: Store = {};
  const listeners: Array<(msg: unknown) => unknown> = [];
  const sent: Array<Record<string, unknown>> = [];
  const downloads: Array<{ download: string; href: string }> = [];
  const blobs: Blob[] = [];

  const parsedDoc = new DOMParser().parseFromString(popupHtml, "text/html");
  parsedDoc.querySelectorAll("script, link").forEach((el) => el.remove());
  document.documentElement.innerHTML = parsedDoc.documentElement.innerHTML;
  delete document.documentElement.dataset.gwReady;
  delete document.documentElement.dataset.surface;
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true, writable: true });

  if (typeof HTMLDialogElement !== "undefined") {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.removeAttribute("open");
    };
  }
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return "blob:mock-url";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, "close").mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push({ download: this.download, href: this.href });
  });

  const storageArea = (store: Store) => ({
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
      readSubset(store, keys)
    ),
    set: vi.fn(async (items: Store) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    }),
  });

  const chromeMock: Record<string, unknown> = {
    storage: { local: storageArea(localStore), session: storageArea(sessionStore) },
    runtime: {
      id: "test-governworld-ext",
      getURL: vi.fn((path: string) => `chrome-extension://test-governworld-ext/${path}`),
      sendMessage: vi.fn(async (msg: Record<string, unknown>) => {
        sent.push(msg);
        return undefined;
      }),
      onMessage: {
        addListener: vi.fn((fn: (msg: unknown) => unknown) => {
          listeners.push(fn);
        }),
      },
    },
    tabs: {
      query: vi.fn(async () => [
        { id: 1, url: "https://example.test/patient-record", active: true },
      ]),
      create: vi.fn(async () => ({ id: 2 })),
    },
    windows: {
      getCurrent: vi.fn(async () => ({ id: 101 })),
      create: vi.fn(async () => ({ id: 102 })),
    },
    permissions: {
      contains: vi.fn(async () => false),
      request: vi.fn(async () => false),
    },
    offscreen: { createDocument: vi.fn(async () => undefined) },
    sidePanel: { open: vi.fn(async () => undefined) },
    scripting: {
      registerContentScripts: vi.fn(async () => undefined),
      unregisterContentScripts: vi.fn(async () => undefined),
      executeScript: vi.fn(async () => undefined),
    },
  };
  Object.defineProperty(globalThis, "chrome", {
    value: chromeMock,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "fetch", {
    value: vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
    configurable: true,
    writable: true,
  });

  vi.resetModules();
  const popupMod = await import("../src/popup/popup.js");
  await popupMod.initPopup();
  expect(document.documentElement.dataset.gwReady).toBe("1");
  await flushAsync();
  sent.length = 0;

  const emit = async (msg: Record<string, unknown>): Promise<void> => {
    const payload = { requestId: "req-test-1", ...msg };
    for (const listener of listeners) await listener(payload);
    await flushAsync();
  };

  return {
    localStore,
    sent,
    downloads,
    blobs,
    emit,
    sentOfType: (type: string) => sent.filter((m) => m.type === type),
  };
}

const sampleFinding: Finding = {
  id: "f-1",
  category: "ssn",
  confidence: 0.99,
  source: "local-rules",
  preview: "***-**-1234",
  nodeId: "n-1",
  startOffset: 0,
  endOffset: 11,
  rects: [{ x: 10, y: 20, width: 100, height: 18 }],
  selected: true,
};

function popupStateWithFinding(): PopupState {
  return {
    mode: "local",
    operatingMode: "LOCAL",
    scanning: false,
    findings: [sampleFinding],
    scanned: true,
    truncated: false,
    visibleChars: 100,
    consentRequired: false,
  };
}

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id) as T | null;
  expect(node, `#${id}`).not.toBeNull();
  return node as T;
};
const verifyDialog = () => el<HTMLDialogElement>("verify-dialog");
const dismissGate = async (): Promise<void> => {
  el<HTMLButtonElement>("verify-dismiss").click();
  await flushAsync();
};
const acknowledgeGate = async (): Promise<void> => {
  el<HTMLButtonElement>("verify-understood").click();
  await flushAsync();
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("V5 #9: pre-export verification gate", () => {
  it("dialog states the deterministic-detection limit and user responsibility, on both surfaces", () => {
    for (const html of [popupHtml, sidepanelHtml]) {
      expect(html).toContain('id="verify-dialog"');
      expect(html).toContain('id="verify-dismiss"');
      expect(html).toContain('id="verify-understood"');
      expect(html).toContain("I understand.");
      expect(html).toContain("Deterministic detection can miss sensitive information");
      expect(html).toContain("does not use AI to read documents");
      expect(html).toContain("You remain responsible for the final check");
      expect(html).toContain("Cancel export");
    }
    // Item 8: one definition plus the gated call sites, each with its
    // export kind. Auto-copy no longer gates per Apply (standing opt-in);
    // document verification moved after generation (POPUP_DOC_DONE).
    expect(popupTs.match(/requestExportVerification\(/g)).toHaveLength(11);
  });

  it("copy redacted text: blocked until acknowledged, dismiss aborts, acknowledgment is per-output", async () => {
    const h = await setupPopupHarness();
    await h.emit({ type: "POPUP_STATE", state: popupStateWithFinding() });
    h.sent.length = 0;

    el<HTMLButtonElement>("copy-redacted-btn").click();
    await flushAsync();
    // Copy opens its own copy-dialog (single modal), not the verify dialog.
    expect(el<HTMLDialogElement>("copy-dialog").open).toBe(true);
    expect(verifyDialog().open).toBe(false);
    expect(h.sentOfType("POPUP_COPY_REDACTED")).toHaveLength(0);

    el<HTMLButtonElement>("copy-cancel").click();
    await flushAsync();
    expect(el<HTMLDialogElement>("copy-dialog").open).toBe(false);
    expect(h.sentOfType("POPUP_COPY_REDACTED")).toHaveLength(0);

    // A previous dismiss does not poison the next attempt, and the gate
    // is asked again rather than remembered.
    el<HTMLButtonElement>("copy-redacted-btn").click();
    await flushAsync();
    expect(el<HTMLDialogElement>("copy-dialog").open).toBe(true);
    expect(h.sentOfType("POPUP_COPY_REDACTED")).toHaveLength(0);

    el<HTMLButtonElement>("copy-confirm").click();
    await flushAsync();
    expect(el<HTMLDialogElement>("copy-dialog").open).toBe(false);
    const copies = h.sentOfType("POPUP_COPY_REDACTED");
    expect(copies).toHaveLength(1);
    expect(copies[0]?.findingIds).toEqual(["f-1"]);

    // Acknowledging once does not waive the gate for the next output.
    el<HTMLButtonElement>("copy-redacted-btn").click();
    await flushAsync();
    expect(el<HTMLDialogElement>("copy-dialog").open).toBe(true);
    expect(h.sentOfType("POPUP_COPY_REDACTED")).toHaveLength(1);
    el<HTMLButtonElement>("copy-cancel").click();
    await flushAsync();
    expect(h.sentOfType("POPUP_COPY_REDACTED")).toHaveLength(1);
  });

  it("findings CSV and JSON exports: no download until acknowledged", async () => {
    const h = await setupPopupHarness();
    await h.emit({ type: "POPUP_STATE", state: popupStateWithFinding() });
    h.sent.length = 0;

    el<HTMLButtonElement>("export-csv-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    expect(h.downloads).toHaveLength(0);
    await dismissGate();
    expect(h.downloads).toHaveLength(0);

    el<HTMLButtonElement>("export-csv-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    expect(h.downloads).toHaveLength(0);
    await acknowledgeGate();
    expect(h.downloads).toHaveLength(1);
    expect(h.downloads[0]?.download).toMatch(/^governworld-findings-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(h.blobs[0]?.type).toBe("text/csv");
    expect(await h.blobs[0]?.text()).toContain("***-**-1234");

    el<HTMLButtonElement>("export-json-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    expect(h.downloads).toHaveLength(1);
    await dismissGate();
    expect(h.downloads).toHaveLength(1);

    el<HTMLButtonElement>("export-json-btn").click();
    await flushAsync();
    await acknowledgeGate();
    expect(h.downloads).toHaveLength(2);
    expect(h.downloads[1]?.download).toMatch(/^governworld-findings-\d{4}-\d{2}-\d{2}\.json$/);
    expect(h.blobs[1]?.type).toBe("application/json");
    const parsed = JSON.parse((await h.blobs[1]?.text()) ?? "{}") as { totalFindings?: number };
    expect(parsed.totalFindings).toBe(1);
  });

  it("document redaction: verify runs after generation, before export (Item 8)", async () => {
    const h = await setupPopupHarness();
    await h.emit({
      type: "POPUP_DOC_STATE",
      docId: "doc-1",
      fileKey: "filekey1",
      name: "report.pdf",
      mimeType: "application/pdf",
      kind: "pdf",
      totalPages: 1,
      pageOffset: 0,
      pages: [
        {
          index: 0,
          widthPx: 612,
          heightPx: 792,
          previewKey: "filekey1::preview::0",
          findings: [sampleFinding],
        },
      ],
    });
    // Fresh-restore resume prompt: resume so the studio is usable.
    const resumeBtn = document.getElementById("doc-resume-btn") as HTMLButtonElement | null;
    if (resumeBtn && el<HTMLDialogElement>("doc-resume-dialog").open) {
      resumeBtn.click();
      await flushAsync();
    }
    h.sent.length = 0;

    // Single modal per decision: Redact opens only the confirm dialog.
    el<HTMLButtonElement>("doc-redact-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(false);
    expect(el<HTMLDialogElement>("doc-confirm-dialog").open).toBe(true);
    expect(h.sentOfType("POPUP_DOC_REDACT")).toHaveLength(0);

    el<HTMLButtonElement>("doc-confirm").click();
    await flushAsync();
    const redactions = h.sentOfType("POPUP_DOC_REDACT");
    expect(redactions).toHaveLength(1);
    expect(redactions[0]?.docId).toBe("doc-1");
    expect(redactions[0]?.findingIds).toEqual(["f-1"]);
    // Generation is staged, not downloaded, until verification passes.
    expect(
      (redactions[0]?.options as { deferDownload?: boolean } | undefined)?.deferDownload
    ).toBe(true);

    // Redaction exists -> verify dialog -> Cancel export: nothing exported.
    await h.emit({
      type: "POPUP_DOC_DONE",
      outputName: "report-redacted.pdf",
      pendingCopyId: "copy-1",
      downloadDeferred: true,
    });
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    await dismissGate();
    expect(h.sentOfType("POPUP_PENDING_DOWNLOAD_RETRY")).toHaveLength(0);

    // Again, acknowledged: the staged copy exports.
    await h.emit({
      type: "POPUP_DOC_DONE",
      outputName: "report-redacted.pdf",
      pendingCopyId: "copy-1",
      downloadDeferred: true,
    });
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    await acknowledgeGate();
    const retries = h.sentOfType("POPUP_PENDING_DOWNLOAD_RETRY");
    expect(retries).toHaveLength(1);
    expect(retries[0]?.copyId).toBe("copy-1");
  });

  it("document print view and signed audit export: blocked until acknowledged", async () => {
    const h = await setupPopupHarness();
    await h.emit({
      type: "POPUP_DOC_DONE",
      outputName: "report-redacted.pdf",
      printFileKey: "printkey1",
    });
    h.sent.length = 0;

    el<HTMLButtonElement>("doc-print-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    expect(h.sentOfType("POPUP_DOC_PRINT")).toHaveLength(0);
    await dismissGate();
    expect(h.sentOfType("POPUP_DOC_PRINT")).toHaveLength(0);

    el<HTMLButtonElement>("doc-print-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    await acknowledgeGate();
    const prints = h.sentOfType("POPUP_DOC_PRINT");
    expect(prints).toHaveLength(1);
    expect(prints[0]?.fileKey).toBe("printkey1");

    el<HTMLButtonElement>("review-export-audit-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(0);
    await dismissGate();
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(0);

    el<HTMLButtonElement>("review-export-audit-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    await acknowledgeGate();
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(1);
  });

  it("Escape/cancel aborts the output and the gate re-arms cleanly", async () => {
    const h = await setupPopupHarness();

    el<HTMLButtonElement>("review-export-audit-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    verifyDialog().dispatchEvent(new Event("cancel", { bubbles: true, cancelable: true }));
    await flushAsync();
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(0);

    el<HTMLButtonElement>("review-export-audit-btn").click();
    await flushAsync();
    expect(verifyDialog().open).toBe(true);
    await acknowledgeGate();
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(1);
  });

  it("fails closed when the verification dialog is missing from the surface", async () => {
    const h = await setupPopupHarness();
    verifyDialog().remove();

    el<HTMLButtonElement>("review-export-audit-btn").click();
    await flushAsync();
    expect(h.sentOfType("POPUP_EXPORT_AUDIT")).toHaveLength(0);
  });
});

describe("V5 #7: popup settings toggles reflect and persist stored values", () => {
  it("always-scan, rescan and chunk controls load from settings and save on change", async () => {
    const h = await setupPopupHarness({
      alwaysScanNames: true,
      alwaysScanMedicalTerms: false,
      rescanOnNavigation: true,
      documentChunkMode: 40,
    });

    const names = el<HTMLInputElement>("always-scan-names-toggle");
    const medical = el<HTMLInputElement>("always-scan-medical-terms-toggle");
    const rescan = el<HTMLInputElement>("rescan-on-navigation-toggle");
    const chunk = el<HTMLSelectElement>("document-chunk-mode-select");

    expect(names.checked).toBe(true);
    expect(names.getAttribute("aria-checked")).toBe("true");
    expect(medical.checked).toBe(false);
    expect(medical.getAttribute("aria-checked")).toBe("false");
    expect(rescan.checked).toBe(true);
    expect(chunk.value).toBe("40");

    const stored = () => h.localStore.settings as Record<string, unknown>;

    names.checked = false;
    names.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    expect(stored().alwaysScanNames).toBe(false);
    expect(names.getAttribute("aria-checked")).toBe("false");

    medical.checked = true;
    medical.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    expect(stored().alwaysScanMedicalTerms).toBe(true);
    expect(medical.getAttribute("aria-checked")).toBe("true");

    rescan.checked = false;
    rescan.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    expect(stored().rescanOnNavigation).toBe(false);
    // The toggle marks the choice deliberate, so the opt-out sticks.
    expect(stored().rescanOnNavigationExplicit).toBe(true);

    chunk.value = "full";
    chunk.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    expect(stored().documentChunkMode).toBe("full");

    chunk.value = "80";
    chunk.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    expect(stored().documentChunkMode).toBe(80);
  });

  it("controls exist on both surfaces with the document-upload wording", () => {
    for (const html of [popupHtml, sidepanelHtml]) {
      expect(html).toContain('id="always-scan-names-toggle"');
      expect(html).toContain("Always scan for names on document upload");
      expect(html).toContain('id="always-scan-medical-terms-toggle"');
      expect(html).toContain("Always scan for medical terms on document upload");
      expect(html).toContain('id="rescan-on-navigation-toggle"');
      expect(html).toContain('id="document-chunk-mode-select"');
      expect(html).toContain('value="full"');
      expect(html).toContain("Full document");
      expect(html).toContain('value="80"');
      expect(html).toContain("Separate parts: 80 pages");
    }
  });
});
