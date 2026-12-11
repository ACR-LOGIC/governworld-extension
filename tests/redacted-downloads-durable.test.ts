// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PENDING_RETENTION_TTL_MS,
  cancelPendingRedactedDownload,
  discardPendingRedactedDownload,
  handleRedactedDownloadChanged,
  loadPendingRedactedDownloads,
  reconcilePendingRedactedDownloads,
  retryPendingRedactedDownload,
  stageRedactedCopyForDownload,
  updatePendingRedactedDownload,
} from "../src/service-worker/redactedDownloads.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Item 1: Durable redacted copy & MV3 download lifecycle", () => {
  let localStore: Record<string, unknown>;
  let idbFiles: Map<string, ArrayBuffer>;
  let searchItems: Record<number, Partial<chrome.downloads.DownloadItem>>;
  let downloadCalls: Array<{ url: string; filename: string; saveAs?: boolean }>;
  let resumeCalls: number[];
  let cancelCalls: number[];
  let eraseCalls: number[];
  let removeFileCalls: number[];
  let revokedBlobUrls: string[];
  let nextDlId: number;

  beforeEach(() => {
    localStore = {};
    idbFiles = new Map();
    searchItems = {};
    downloadCalls = [];
    resumeCalls = [];
    cancelCalls = [];
    eraseCalls = [];
    removeFileCalls = [];
    revokedBlobUrls = [];
    nextDlId = 100;

    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key?: string) => (key ? { [key]: localStore[key] } : { ...localStore })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(localStore, obj);
          }),
          remove: vi.fn(async (key: string) => {
            delete localStore[key];
          }),
        },
      },
      downloads: {
        download: vi.fn(async (opts: { url: string; filename: string; saveAs?: boolean }) => {
          downloadCalls.push(opts);
          return nextDlId++;
        }),
        search: vi.fn(async (q: { id?: number }) => {
          if (q.id !== undefined && searchItems[q.id]) return [searchItems[q.id]];
          return [];
        }),
        resume: vi.fn(async (id: number) => {
          resumeCalls.push(id);
        }),
        cancel: vi.fn(async (id: number) => {
          cancelCalls.push(id);
        }),
        erase: vi.fn(async (q: { id?: number }) => {
          if (q.id !== undefined) eraseCalls.push(q.id);
          return [];
        }),
        removeFile: vi.fn(async (id: number) => {
          removeFileCalls.push(id);
        }),
      },
    });
  });

  const storeMock = async (key: string, buf: ArrayBuffer) => {
    idbFiles.set(key, buf);
  };
  const readMock = async (key: string) => idbFiles.get(key) ?? null;
  const deleteMock = async (key: string) => {
    idbFiles.delete(key);
  };
  const revokeMock = async (url: string) => {
    revokedBlobUrls.push(url);
  };

  it("registers chrome.downloads.onChanged synchronously at top level of service worker", () => {
    const sw = readFileSync(join(extRoot, "src/service-worker/index.ts"), "utf8");
    expect(sw).toContain("chrome.downloads.onChanged.addListener");
  });

  it("write-then-download: commits redacted copy to IDB before download, preserves original for undo, and deletes redacted copy ONLY on confirmed complete", async () => {
    // Original document lives at "doc_orig"
    idbFiles.set("doc_orig", new Uint8Array([1, 2, 3]).buffer);

    const staged = await stageRedactedCopyForDownload(
      {
        fileKey: "doc_orig",
        filename: "report-redacted.pdf",
        mimeType: "application/pdf",
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        docHash: "a".repeat(64),
      },
      storeMock
    );

    // Durable redacted copy is stored separately from original
    expect(idbFiles.has(staged.redactedKey)).toBe(true);
    expect(staged.redactedKey).not.toBe("doc_orig");
    expect(idbFiles.has("doc_orig")).toBe(true);

    // Attach downloadId + blob URL
    await updatePendingRedactedDownload(staged.copyId, {
      downloadId: 77,
      blobUrl: "blob:chrome-extension://test/large-pdf",
    });

    // While in_progress, nothing is deleted
    const inProg = await handleRedactedDownloadChanged(
      { id: 77, state: { current: "in_progress" } },
      { deleteBytes: deleteMock, revokeUrl: revokeMock }
    );
    expect(inProg.matched).toBe(false);
    expect(idbFiles.has(staged.redactedKey)).toBe(true);

    // On confirmed complete (verified present on disk): ONLY the redacted copy
    // is deleted; original stays for undo; blob URL revoked
    searchItems[77] = { id: 77, state: "complete", exists: true, bytesReceived: 4, totalBytes: 4, filename: "/dl/report-redacted.pdf" };
    const done = await handleRedactedDownloadChanged(
      { id: 77, state: { current: "complete" } },
      { deleteBytes: deleteMock, revokeUrl: revokeMock }
    );
    expect(done.matched).toBe(true);
    expect(done.outcome).toBe("complete");
    expect(idbFiles.has(staged.redactedKey)).toBe(false);
    expect(idbFiles.has("doc_orig")).toBe(true); // Original preserved for undo!
    expect(revokedBlobUrls).toEqual(["blob:chrome-extension://test/large-pdf"]);
    expect(await loadPendingRedactedDownloads()).toHaveLength(0);
  });

  it("preserves redacted copy on interrupted download and supports Resume & Retry from IndexedDB", async () => {
    const staged = await stageRedactedCopyForDownload(
      {
        fileKey: "doc_2",
        filename: "scan-redacted.pdf",
        mimeType: "application/pdf",
        bytes: new Uint8Array([9, 8, 7, 6]),
        docHash: "b".repeat(64),
      },
      storeMock
    );
    await updatePendingRedactedDownload(staged.copyId, { downloadId: 88 });

    // Chrome interrupts with USER_CANCELED, canResume: false
    searchItems[88] = { id: 88, state: "interrupted", error: "USER_CANCELED", canResume: false };
    const interrupted = await handleRedactedDownloadChanged(
      { id: 88, state: { current: "interrupted" }, error: { current: "USER_CANCELED" } },
      { deleteBytes: deleteMock }
    );
    expect(interrupted.outcome).toBe("interrupted");
    expect(interrupted.record?.error).toBe("USER_CANCELED");
    expect(interrupted.record?.canResume).toBe(false);
    // Redacted copy MUST still be in IDB!
    expect(idbFiles.has(staged.redactedKey)).toBe(true);

    // Retry re-downloads from the durable IndexedDB copy
    const retried = await retryPendingRedactedDownload(staged.copyId, undefined, readMock);
    expect(retried.ok).toBe(true);
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0].filename).toBe("scan-redacted.pdf");

    // When canResume is true, retry uses chrome.downloads.resume()
    await updatePendingRedactedDownload(staged.copyId, { downloadId: 99, state: "interrupted", canResume: true });
    const resumed = await retryPendingRedactedDownload(staged.copyId, undefined, readMock);
    expect(resumed.ok).toBe(true);
    expect(resumeCalls).toEqual([99]);
  });

  it("reconciles pending downloads on startup: cleans completed, preserves interrupted/missing as recoverable", async () => {
    const sComplete = await stageRedactedCopyForDownload(
      { fileKey: "d1", filename: "done.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1]), docHash: "1".repeat(64) },
      storeMock
    );
    await updatePendingRedactedDownload(sComplete.copyId, { downloadId: 201 });

    const sMissing = await stageRedactedCopyForDownload(
      { fileKey: "d2", filename: "lost.pdf", mimeType: "application/pdf", bytes: new Uint8Array([2]), docHash: "2".repeat(64) },
      storeMock
    );
    await updatePendingRedactedDownload(sMissing.copyId, { downloadId: 202 });

    const sOld = await stageRedactedCopyForDownload(
      { fileKey: "d3", filename: "old.pdf", mimeType: "application/pdf", bytes: new Uint8Array([3]), docHash: "3".repeat(64) },
      storeMock
    );
    await updatePendingRedactedDownload(sOld.copyId, {
      downloadId: 203,
      createdAt: Date.now() - PENDING_RETENTION_TTL_MS - 1000,
    });

    searchItems[201] = { id: 201, state: "complete", exists: true, bytesReceived: 1, totalBytes: 1 };
    // 202 missing from Chrome history; 203 interrupted
    searchItems[203] = { id: 203, state: "interrupted", error: "NETWORK_FAILED", canResume: true };

    const summary = await reconcilePendingRedactedDownloads({ deleteBytes: deleteMock });
    expect(summary).toEqual({ cleaned: 1, recoverable: 2, stillPending: 0 });
    expect(idbFiles.has(sComplete.redactedKey)).toBe(false);
    expect(idbFiles.has(sMissing.redactedKey)).toBe(true);
    expect(idbFiles.has(sOld.redactedKey)).toBe(true);

    const remaining = await loadPendingRedactedDownloads();
    expect(remaining.find((r) => r.copyId === sOld.copyId)?.needsRetentionConfirm).toBe(true);
  });

  it("explicit Cancel keeps copy recoverable; explicit Discard deletes IDB copy & calls erase (never removeFile)", async () => {
    const staged = await stageRedactedCopyForDownload(
      { fileKey: "d4", filename: "cancel-me.pdf", mimeType: "application/pdf", bytes: new Uint8Array([4, 5]), docHash: "4".repeat(64) },
      storeMock
    );
    await updatePendingRedactedDownload(staged.copyId, { downloadId: 301 });

    await cancelPendingRedactedDownload(staged.copyId);
    expect(cancelCalls).toEqual([301]);
    expect(idbFiles.has(staged.redactedKey)).toBe(true);

    await discardPendingRedactedDownload(staged.copyId, { deleteBytes: deleteMock });
    expect(idbFiles.has(staged.redactedKey)).toBe(false);
    expect(eraseCalls).toEqual([301]);
    expect(removeFileCalls).toEqual([]);
    expect(await loadPendingRedactedDownloads()).toHaveLength(0);
  });
});
