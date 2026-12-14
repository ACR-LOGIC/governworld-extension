// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PENDING_RETENTION_TTL_MS,
  handleRedactedDownloadChanged,
  isVerifiedCompleteDownload,
  loadPendingRedactedDownloads,
  reconcilePendingRedactedDownloads,
  sanitizeRedactedFilename,
  stageRedactedCopyForDownload,
  suggestedFilenameForDownload,
  updatePendingRedactedDownload,
} from "../src/service-worker/redactedDownloads.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

interface FakeReq {
  result: unknown;
  error: unknown;
  onsuccess: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

function createInMemoryIndexedDb(backing: Map<string, unknown>) {
  // This fake used to ignore store names and kept one flat map; the document
  // store now also has a `docfilemeta` store for write timestamps, so keys are
  // namespaced per store to keep the two namespaces apart.
  const storeKey = (storeName: string, key: string): string => `${storeName}::${key}`;

  const mkReq = (compute: () => unknown): FakeReq => {
    const req: FakeReq = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = compute();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };

  const makeStore = (storeName: string) => ({
    put(val: unknown, key: string) {
      backing.set(storeKey(storeName, String(key)), val);
      return mkReq(() => key);
    },
    get(key: string) {
      return mkReq(() => backing.get(storeKey(storeName, String(key))));
    },
    delete(key: string) {
      backing.delete(storeKey(storeName, String(key)));
      return mkReq(() => undefined);
    },
    clear() {
      backing.clear();
      return mkReq(() => undefined);
    },
    getAllKeys() {
      const prefix = `${storeName}::`;
      return mkReq(() =>
        Array.from(backing.keys())
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length)),
      );
    },
    openCursor() {
      const prefix = `${storeName}::`;
      const entries = Array.from(backing.entries())
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => [k.slice(prefix.length), v] as [string, unknown]);
      let idx = 0;
      const req: FakeReq = { result: null, error: null, onsuccess: null, onerror: null };
      const emit = () => {
        queueMicrotask(() => {
          if (idx >= entries.length) {
            req.result = null;
            req.onsuccess?.();
            return;
          }
          const [key, value] = entries[idx++];
          req.result = {
            key,
            value,
            continue: emit,
            delete: () => { backing.delete(storeKey(storeName, key)); },
          };
          req.onsuccess?.();
        });
      };
      emit();
      return req;
    },
  });

  return {
    open() {
      const openReq: Record<string, unknown> = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction: () => {
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onabort: null,
              onerror: null,
              error: null,
              objectStore: (name: string) => makeStore(String(name)),
            };
            // Resolve transaction after microtask ops finish
            setTimeout(() => (tx.oncomplete as (() => void) | null)?.(), 5);
            return tx;
          },
        },
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => (openReq.onsuccess as (() => void) | null)?.());
      return openReq;
    },
  };
}


describe("A5: redacted download flow", () => {
  let localStore: Record<string, unknown>;
  let idbFiles: Map<string, ArrayBuffer>;
  const storeMock = async (key: string, buf: ArrayBuffer) => { idbFiles.set(key, buf); };
  const deleteMock = async (key: string) => { idbFiles.delete(key); };

  beforeEach(() => {
    localStore = {};
    idbFiles = new Map();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => { Object.assign(localStore, obj); }),
          remove: vi.fn(async (key: string) => { delete localStore[key]; }),
        },
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
      },
      downloads: {
        search: vi.fn(async () => []),
        download: vi.fn(async () => 1),
      },
    });
  });

  it("filename is a real …-redacted.pdf end to end, never a bare UUID", async () => {
    expect(sanitizeRedactedFilename("report.pdf", "application/pdf")).toBe("report-redacted.pdf");
    expect(sanitizeRedactedFilename("report-redacted.pdf", "application/pdf")).toBe("report-redacted.pdf");
    expect(sanitizeRedactedFilename("report-redacted-p21-40.pdf", "application/pdf")).toBe("report-redacted-p21-40.pdf");
    expect(sanitizeRedactedFilename("", "application/pdf")).toBe("document-redacted.pdf");
    expect(sanitizeRedactedFilename(".pdf", "application/pdf")).toBe("document-redacted.pdf");
    expect(sanitizeRedactedFilename("C:\\\\tmp\\\\chart.docx", "application/pdf")).toBe("chart-redacted.pdf");
    expect(sanitizeRedactedFilename("scan.png", "image/png")).toBe("scan-redacted.png");
    const staged = await stageRedactedCopyForDownload(
      { fileKey: "doc1", filename: "chart", mimeType: "application/pdf", bytes: new Uint8Array([1, 2]), docHash: "a".repeat(64) },
      storeMock
    );
    expect(staged.filename).toBe("chart-redacted.pdf");
    // onDeterminingFilename suggestion matches by id, and by exact size pre-id
    expect(suggestedFilenameForDownload({ id: 9, totalBytes: 2 }, [{ ...staged, downloadId: 9 }])).toBe("chart-redacted.pdf");
    expect(suggestedFilenameForDownload({ id: 10, totalBytes: 2 }, [staged])).toBe("chart-redacted.pdf");
    expect(suggestedFilenameForDownload({ id: 11, totalBytes: 999 }, [staged])).toBeNull();
    const sw = readFileSync(join(extRoot, "src/service-worker/index.ts"), "utf8");
    expect(sw).toContain("chrome.downloads.onDeterminingFilename.addListener");
    expect(sw).toContain("filename: sanitizeRedactedFilename(outputName, outputMimeType)");
    // Blob URLs at any size; data: only as last resort (filename ignored there)
    expect(sw).not.toContain("bytes.byteLength > OFFSCREEN_BLOB_THRESHOLD_BYTES");
  });

  it("complete delta without a verified file on disk keeps the durable copy", async () => {
    const staged = await stageRedactedCopyForDownload(
      { fileKey: "doc2", filename: "a-redacted.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1, 2, 3]), docHash: "b".repeat(64) },
      storeMock
    );
    await updatePendingRedactedDownload(staged.copyId, { downloadId: 55 });
    for (const items of [
      [],
      [{ id: 55, state: "complete", exists: false, bytesReceived: 3, totalBytes: 3 }],
      [{ id: 55, state: "complete", exists: true, bytesReceived: 0, totalBytes: 3 }],
      [{ id: 55, state: "complete", exists: true, bytesReceived: 1, totalBytes: 3 }],
    ]) {
      const out = await handleRedactedDownloadChanged(
        { id: 55, state: { current: "complete" } },
        { deleteBytes: deleteMock, search: async () => items }
      );
      expect(out.outcome).toBe("unverified");
      expect(idbFiles.has(staged.redactedKey)).toBe(true);
      expect(await loadPendingRedactedDownloads()).toHaveLength(1);
    }
    expect(isVerifiedCompleteDownload({ state: "complete", exists: true, bytesReceived: 3, totalBytes: 3 }, staged)).toBe(true);
    const done = await handleRedactedDownloadChanged(
      { id: 55, state: { current: "complete" } },
      { deleteBytes: deleteMock, search: async () => [{ id: 55, state: "complete", exists: true, bytesReceived: 3, totalBytes: 3 }] }
    );
    expect(done.outcome).toBe("complete");
    expect(idbFiles.has(staged.redactedKey)).toBe(false);
  });

  it("reconcile never retires a copy on a same-size or same-name unrelated download", async () => {
    const staged = await stageRedactedCopyForDownload(
      { fileKey: "doc3", filename: "keep-redacted.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1, 2, 3, 4]), docHash: "c".repeat(64) },
      storeMock
    );
    localStore.pendingRedactedDownloads = [{ ...staged, createdAt: Date.now() - 120_000 }];
    const summary = await reconcilePendingRedactedDownloads({
      deleteBytes: deleteMock,
      search: async () => [
        { id: 1, state: "complete", exists: true, bytesReceived: 4, totalBytes: 4, filename: "/dl/other.pdf" },
        { id: 2, state: "complete", exists: true, bytesReceived: 99, totalBytes: 99, filename: "/dl/keep-redacted.pdf" },
      ],
    });
    expect(summary.cleaned).toBe(0);
    expect(idbFiles.has(staged.redactedKey)).toBe(true);
    expect(await loadPendingRedactedDownloads()).toHaveLength(1);
  });

  it("retention is until confirmed download: 7-day flag only, never auto-delete", async () => {
    expect(PENDING_RETENTION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    const staged = await stageRedactedCopyForDownload(
      { fileKey: "doc4", filename: "old-redacted.pdf", mimeType: "application/pdf", bytes: new Uint8Array([7]), docHash: "d".repeat(64) },
      storeMock
    );
    localStore.pendingRedactedDownloads = [
      { ...staged, downloadId: 77, createdAt: Date.now() - PENDING_RETENTION_TTL_MS - 86_400_000 },
    ];
    const summary = await reconcilePendingRedactedDownloads({
      deleteBytes: deleteMock,
      search: async () => [{ id: 77, state: "interrupted", error: "USER_CANCELED", canResume: false }],
    });
    expect(summary.cleaned).toBe(0);
    expect(idbFiles.has(staged.redactedKey)).toBe(true);
    const [rec] = await loadPendingRedactedDownloads();
    expect(rec.needsRetentionConfirm).toBe(true);
  });

  it("waiting banner renders from durable storage and resume dialog exists", () => {
    const popup = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
    const html = readFileSync(join(extRoot, "src/popup/index.html"), "utf8");
    const side = readFileSync(join(extRoot, "src/sidepanel/sidepanel.html"), "utf8");
    expect(popup).toContain("renderPendingDownloadsFromStorage");
    expect(popup).toContain('chrome.storage.local.get("pendingRedactedDownloads")');
    expect(popup).toContain("wirePendingDownloadsStorageListener");
    expect(popup).toContain("showDocResumeDialog");
    expect(popup).toContain('type: "POPUP_DOC_RESUME"');
    expect(popup).not.toContain("Saved ${message.outputName}");
    for (const surface of [html, side]) {
      expect(surface).toContain('id="pending-downloads-banner"');
      expect(surface).toContain('id="doc-resume-dialog"');
      expect(surface).toContain('id="doc-resume-btn"');
      expect(surface).toContain('id="doc-resume-export-btn"');
      expect(surface).toContain('id="doc-resume-delete-btn"');
    }
  });
});

describe("A5/#8: staged sandbox purge protection and lock", () => {
  const backing = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  let localStore: Record<string, unknown>;

  beforeEach(async () => {
    backing.clear();
    sessionStore.clear();
    localStore = {};
    vi.resetModules();
    (globalThis as Record<string, unknown>).indexedDB = createInMemoryIndexedDb(backing);
    (globalThis as Record<string, unknown>).chrome = {
      runtime: { id: "test-ext", getURL: (p: string) => `chrome-extension://test-ext/${p}`, sendMessage: vi.fn().mockResolvedValue({}), onConnect: { addListener: vi.fn() }, onMessage: { addListener: vi.fn() } },
      storage: {
        session: {
          get: vi.fn(async (keys?: string | string[]) => {
            const list = keys === undefined ? [...sessionStore.keys()] : Array.isArray(keys) ? keys : [keys];
            const res: Record<string, unknown> = {};
            for (const k of list) if (sessionStore.has(k)) res[k] = sessionStore.get(k);
            return res;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => { for (const [k, v] of Object.entries(items)) sessionStore.set(k, v); }),
          remove: vi.fn(async (keys: string | string[]) => { for (const k of Array.isArray(keys) ? keys : [keys]) sessionStore.delete(k); }),
        },
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => { Object.assign(localStore, obj); }),
          remove: vi.fn(async (key: string) => { delete localStore[key]; }),
        },
      },
      downloads: { search: vi.fn(async () => []) },
      offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined), createDocument: vi.fn().mockResolvedValue(undefined) },
    };
    const { resetDocDb } = await import("../src/shared/docDb.js");
    resetDocDb();
  });

  it("clearAllFiles, TTL purge and manual purge all spare a waiting redacted copy", async () => {
    const { docStoreFile, docListKeys } = await import("../src/shared/docDb.js");
    const docs = await import("../src/service-worker/documents.js");
    const buf = new Uint8Array([1, 2, 3]).buffer;
    await docStoreFile("waitDoc", buf);
    await docStoreFile("waitDoc::redacted-copy::copy1", buf);
    await docStoreFile("orphanDoc", buf);
    backing.set("docfilemeta::waitDoc", 1);
    backing.set("docfilemeta::orphanDoc", 1);
    localStore.pendingRedactedDownloads = [{
      copyId: "copy1", fileKey: "waitDoc", redactedKey: "waitDoc::redacted-copy::copy1",
      docHash: "e".repeat(64), downloadId: null, filename: "wait-redacted.pdf",
      mimeType: "application/pdf", bytes: 3, createdAt: Date.now() - 8 * 86_400_000, state: "interrupted",
    }];
    const ttl = await docs.purgeExpiredDocuments();
    expect(ttl.roots).toEqual(["orphanDoc"]);
    expect(await docListKeys()).toContain("waitDoc::redacted-copy::copy1");
    const manual = await docs.purgeStagedData({ includeIdleSession: true });
    expect(manual.deletedKeys).toBe(0);
    expect(await docListKeys()).toContain("waitDoc::redacted-copy::copy1");
    await docStoreFile("junkDoc", buf);
    await docs.clearAllFiles();
    const keys = await docListKeys();
    expect(keys).toContain("waitDoc");
    expect(keys).toContain("waitDoc::redacted-copy::copy1");
    expect(keys).not.toContain("junkDoc");
  });

  it("restored session is locked until resumed; locking deletes nothing", async () => {
    const { docStoreFile, docListKeys } = await import("../src/shared/docDb.js");
    const docs = await import("../src/service-worker/documents.js");
    await docStoreFile("lockDoc", new Uint8Array([9]).buffer);
    sessionStore.set("lastDocSession", {
      docId: "doc-lock", fileKey: "lockDoc", name: "lock.pdf", mimeType: "application/pdf",
      kind: "pdf", pages: [], categories: [],
    });
    const restored = await docs.restoreLastSession();
    expect(restored?.docId).toBe("doc-lock");
    expect(docs.isSessionLocked("doc-lock")).toBe(true);
    await expect(
      docs.redactDocument("doc-lock", "lockDoc", "lock.pdf", "application/pdf", "pdf", [{ pageIndex: 0, rects: [{ x: 0, y: 0, width: 1, height: 1 }] }], [])
    ).rejects.toThrowError(/locked/i);
    expect(await docListKeys()).toContain("lockDoc");
    expect(docs.unlockSession("doc-lock")).toBe(true);
    expect(docs.isSessionLocked("doc-lock")).toBe(false);
    docs.lockAllSessions();
    expect(docs.isSessionLocked("doc-lock")).toBe(true);
  });
});
