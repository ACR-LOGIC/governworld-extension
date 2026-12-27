// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
// Founder spec Dec 26, 2026: skip-passcode document sandbox flow
// (keep-unprotected vs delete-on-timeout, ask-again preference) and
// reopening a staged document after a browser close.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DocSandbox,
  DOC_SANDBOX_IDLE_LOCK_MS,
  DOC_SANDBOX_SKIP_STORAGE_KEY,
  resolveStagedCrypto,
  type DocSandboxStorage,
} from "../src/shared/docSandbox.js";
import { DOC_SANDBOX_STRINGS } from "../src/popup/docSandboxStrings.js";
import { renderPopupHtml } from "./helpers/shell-html.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function memoryStorage(backing = new Map<string, unknown>()): DocSandboxStorage {
  return {
    async get(key: string) { return backing.get(key); },
    async set(key: string, value: unknown) { backing.set(key, value); },
    async remove(key: string) { backing.delete(key); },
  };
}
function makeSandbox(nowRef: { now: number }, local = new Map<string, unknown>(), session = new Map<string, unknown>()) {
  return new DocSandbox({ local: memoryStorage(local), session: memoryStorage(session), now: () => nowRef.now });
}

describe("skip passcode: preference modes", () => {
  it("skip-yes keep-unprotected + ask again persists and is honestly unprotected", async () => {
    const clock = { now: 1_000_000 };
    const local = new Map<string, unknown>();
    const session = new Map<string, unknown>();
    const sandbox = makeSandbox(clock, local, session);
    const pref = await sandbox.setSkipPreference("keep-unprotected", true);
    expect(pref).toMatchObject({ mode: "keep-unprotected", askAgain: true });
    expect((await sandbox.getState()).skipPreference).toMatchObject({ mode: "keep-unprotected", askAgain: true });
    expect((await sandbox.getState()).configured).toBe(false);
    expect(await sandbox.skipSessionStatus()).toBe("active");
    const mode = await resolveStagedCrypto(sandbox);
    expect(mode.mode).toBe("skipped-unprotected");
    // Browser close: session storage cleared, preference survives, re-entry.
    session.clear();
    const reopened = makeSandbox(clock, local, session);
    expect(await reopened.skipSessionStatus()).toBe("expired");
    expect((await reopened.getSkipPreference())?.askAgain).toBe(true);
    // Keep mode never wipes on expiry.
    let wiped = false;
    expect(await reopened.enforceSkipExpiry(async () => { wiped = true; })).toBe(false);
    expect(wiped).toBe(false);
  });

  it("skip-yes don't-ask-again persists askAgain=false", async () => {
    const clock = { now: 2_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setSkipPreference("keep-unprotected", false);
    expect((await sandbox.getSkipPreference())?.askAgain).toBe(false);
  });

  it("skip-no delete-on-timeout wipes on idle expiry and clears preference", async () => {
    const clock = { now: 3_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setSkipPreference("delete-on-timeout", true);
    expect((await sandbox.getSkipPreference())?.askAgain).toBe(false);
    let wipes = 0;
    expect(await sandbox.enforceSkipExpiry(async () => { wipes += 1; })).toBe(false);
    clock.now += DOC_SANDBOX_IDLE_LOCK_MS + 1;
    expect(await sandbox.skipSessionStatus()).toBe("expired");
    // Expired delete mode refuses staged access until the gate wipes.
    expect((await resolveStagedCrypto(sandbox)).mode).toBe("locked");
    expect(await sandbox.enforceSkipExpiry(async () => { wipes += 1; })).toBe(true);
    expect(wipes).toBe(1);
    expect(await sandbox.getSkipPreference()).toBeNull();
  });

  it("skip-no delete-on-timeout wipes after browser close (session gone)", async () => {
    const clock = { now: 4_000_000 };
    const local = new Map<string, unknown>();
    const session = new Map<string, unknown>();
    await makeSandbox(clock, local, session).setSkipPreference("delete-on-timeout", false);
    session.clear(); // browser closed
    const reopened = makeSandbox(clock, local, session);
    let wiped = false;
    expect(await reopened.enforceSkipExpiry(async () => { wiped = true; })).toBe(true);
    expect(wiped).toBe(true);
    expect(local.has(DOC_SANDBOX_SKIP_STORAGE_KEY)).toBe(false);
  });

  it("passcode path unchanged: setup after skip clears preference; skip after setup refused", async () => {
    const clock = { now: 5_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setSkipPreference("keep-unprotected", true);
    await sandbox.setup({
      passcode: "open-sesame-42",
      question1: "First dog?", answer1: "Rex",
      question2: "Birth city?", answer2: "Laredo",
    });
    const state = await sandbox.getState();
    expect(state.configured).toBe(true);
    expect(state.unlocked).toBe(true);
    expect(state.skipPreference).toBeNull();
    await expect(sandbox.setSkipPreference("keep-unprotected", false)).rejects.toThrow();
    await sandbox.lock();
    expect((await sandbox.tryPasscode("wrong")).ok).toBe(false);
    expect((await sandbox.tryPasscode("open-sesame-42")).ok).toBe(true);
  });

  it("dialog offers Skip beside Set passcode/Cancel, warned choices, and Open staged", () => {
    const html = renderPopupHtml();
    expect(html).toContain('id="doc-sandbox-alt-btn"');
    expect(html).toContain("Skip passcode");
    expect(html).toContain('id="doc-open-staged-btn"');
    expect(html).toContain("Open staged document");
    expect(DOC_SANDBOX_STRINGS.en["doc_sandbox_skip_warn"]).toContain("NOT encrypted");
    expect(DOC_SANDBOX_STRINGS.en["doc_sandbox_skip_yes_btn"]).toContain("without a passcode");
    expect(DOC_SANDBOX_STRINGS.en["doc_sandbox_skip_no_btn"]).toContain("delete it on timeout or browser close");
    expect(DOC_SANDBOX_STRINGS.en["doc_sandbox_skip_dont_ask_btn"]).toContain("don't ask again");
    const ui = readFileSync(join(extRoot, "src/popup/docSandboxUi.ts"), "utf8");
    expect(ui).toContain('"skip-confirm"');
    expect(ui).toContain('"skip-ask"');
    expect(ui).toContain("enforceSkipExpiry");
  });
});

// --- Reopen staged document after browser close (durable descriptor) ---
interface FakeReq { result: unknown; error: unknown; onsuccess: ((ev?: unknown) => void) | null; onerror: ((ev?: unknown) => void) | null }
function createInMemoryIndexedDb(backing: Map<string, unknown>) {
  const storeKey = (storeName: string, key: string): string => `${storeName}::${key}`;
  const mkReq = (compute: () => unknown): FakeReq => {
    const req: FakeReq = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try { req.result = compute(); req.onsuccess?.(); }
      catch (err) { req.error = err; req.onerror?.(); }
    });
    return req;
  };
  const makeStore = (storeName: string) => ({
    put(val: unknown, key: string) { backing.set(storeKey(storeName, String(key)), val); return mkReq(() => key); },
    get(key: string) { return mkReq(() => backing.get(storeKey(storeName, String(key)))); },
    delete(key: string) { backing.delete(storeKey(storeName, String(key))); return mkReq(() => undefined); },
    clear() { backing.clear(); return mkReq(() => undefined); },
    getAllKeys() {
      const prefix = `${storeName}::`;
      return mkReq(() => Array.from(backing.keys()).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
    },
    openCursor() {
      const prefix = `${storeName}::`;
      const entries = Array.from(backing.entries()).filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => [k.slice(prefix.length), v] as [string, unknown]);
      let idx = 0;
      const req: FakeReq = { result: null, error: null, onsuccess: null, onerror: null };
      const emit = () => queueMicrotask(() => {
        if (idx >= entries.length) { req.result = null; req.onsuccess?.(); return; }
        const [key, value] = entries[idx++]!;
        req.result = { key, value, continue: emit, delete: () => { backing.delete(storeKey(storeName, key)); } };
        req.onsuccess?.();
      });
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
              oncomplete: null, onabort: null, onerror: null, error: null,
              objectStore: (name: string) => makeStore(String(name)),
            };
            setTimeout(() => (tx.oncomplete as (() => void) | null)?.(), 5);
            return tx;
          },
        },
        onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null,
      };
      queueMicrotask(() => (openReq.onsuccess as (() => void) | null)?.());
      return openReq;
    },
  };
}

describe("open staged document", () => {
  const backing = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const localStore = new Map<string, unknown>();
  let origIndexedDB: unknown;
  let origChrome: unknown;

  beforeEach(async () => {
    backing.clear(); sessionStore.clear(); localStore.clear();
    vi.resetModules();
    origIndexedDB = (globalThis as Record<string, unknown>).indexedDB;
    origChrome = (globalThis as Record<string, unknown>).chrome;
    (globalThis as Record<string, unknown>).indexedDB = createInMemoryIndexedDb(backing);
    const area = (store: Map<string, unknown>) => ({
      get: vi.fn(async (keys?: string | string[]) => {
        if (!keys) return Object.fromEntries(store.entries());
        const list = Array.isArray(keys) ? keys : [keys];
        const res: Record<string, unknown> = {};
        for (const k of list) if (store.has(k)) res[k] = store.get(k);
        return res;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store.set(k, v);
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
      }),
    });
    (globalThis as Record<string, unknown>).chrome = {
      runtime: { id: "test-ext", getURL: (p: string) => `chrome-extension://test-ext/${p}`,
        sendMessage: vi.fn().mockResolvedValue({}), onConnect: { addListener: vi.fn() }, onMessage: { addListener: vi.fn() } },
      storage: { session: area(sessionStore), local: area(localStore) },
      offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined), createDocument: vi.fn().mockResolvedValue(undefined) },
    };
    const { resetDocDb } = await import("../src/shared/docDb.js");
    resetDocDb();
  });
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = origIndexedDB;
    (globalThis as Record<string, unknown>).chrome = origChrome;
    vi.restoreAllMocks();
  });

  async function stageWithDescriptor() {
    const { docStoreFile } = await import("../src/shared/docDb.js");
    await docStoreFile("jobOpen", new Uint8Array([37, 80, 68, 70]).buffer);
    const descriptor = {
      docId: "doc-open", fileKey: "jobOpen", name: "staged.pdf",
      mimeType: "application/pdf", kind: "pdf", pages: [], categories: [],
    };
    await docStoreFile("jobOpen::session", new TextEncoder().encode(JSON.stringify(descriptor)).buffer as ArrayBuffer);
  }

  it("restores staged document from durable descriptor after browser close", async () => {
    await stageWithDescriptor();
    sessionStore.clear(); // browser closed: session descriptor/marker gone
    const docs = await import("../src/service-worker/documents.js");
    expect(await docs.hasReopenableStagedDocument()).toBe(true);
    // Startup orphan purge must not delete it before the user can open it.
    expect(await docs.purgeOrphanedStagedKeys()).toBe(0);
    const restored = await docs.restoreLastSession();
    expect(restored?.docId).toBe("doc-open");
    expect(restored?.name).toBe("staged.pdf");
    expect(docs.isSessionLocked("doc-open")).toBe(true); // resume/open gate first
    expect(docs.unlockSession("doc-open")).toBe(true);
  });

  it("delete-on-timeout skip choice deletes staged copies instead of reopening", async () => {
    await stageWithDescriptor();
    localStore.set(DOC_SANDBOX_SKIP_STORAGE_KEY, { mode: "delete-on-timeout", askAgain: false, chosenAt: 1 });
    sessionStore.clear(); // browser closed, no skip session
    const docs = await import("../src/service-worker/documents.js");
    expect(await docs.restoreLastSession()).toBeNull();
    const { docListKeys } = await import("../src/shared/docDb.js");
    expect(await docListKeys()).toEqual([]);
    expect(localStore.has(DOC_SANDBOX_SKIP_STORAGE_KEY)).toBe(false);
  });
});
