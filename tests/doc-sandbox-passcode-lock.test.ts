// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Feature 2: document sandbox passcode lock — setup, encryption at rest,
// attempt counting, security-question flow, 24-hour lockout persistence,
// third-cycle wipe + reset, and the original file staying untouched.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DocSandbox,
  DOC_SANDBOX_IDLE_LOCK_MS,
  DOC_SANDBOX_LOCKOUT_MS,
  isEncryptedStagedBytes,
  normalizeSecurityAnswer,
  type DocSandboxStorage,
} from "../src/shared/docSandbox.js";
import { DOC_SANDBOX_STRINGS } from "../src/popup/docSandboxStrings.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function memoryStorage(backing = new Map<string, unknown>()): DocSandboxStorage {
  return {
    async get(key: string) {
      return backing.get(key);
    },
    async set(key: string, value: unknown) {
      backing.set(key, value);
    },
    async remove(key: string) {
      backing.delete(key);
    },
  };
}

const SETUP = {
  passcode: "open-sesame-42",
  question1: "First dog?",
  answer1: "José María",
  question2: "Birth city?",
  answer2: "Aguascalientes",
};

function makeSandbox(nowRef: { now: number }, local = new Map<string, unknown>(), session = new Map<string, unknown>()) {
  return new DocSandbox({
    local: memoryStorage(local),
    session: memoryStorage(session),
    now: () => nowRef.now,
  });
}

/** Drive one full failed cycle: 5 wrong passcodes, Q1 wrong twice, Q2 wrong. */
async function failCycle(sandbox: DocSandbox): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    const r = await sandbox.tryPasscode("wrong-passcode");
    expect(r.ok).toBe(false);
  }
  expect((await sandbox.getState()).stage).toBe("question1");
  expect((await sandbox.tryAnswer("nope")).ok).toBe(false);
  expect((await sandbox.getState()).stage).toBe("question1");
  expect((await sandbox.tryAnswer("still nope")).ok).toBe(false);
  expect((await sandbox.getState()).stage).toBe("question2");
  expect((await sandbox.tryAnswer("wrong city")).ok).toBe(false);
}

describe("doc sandbox passcode lock: core state machine", () => {
  it("setup unlocks, lock locks, correct passcode unlocks again; any-length passcode works", async () => {
    const clock = { now: 1_000_000 };
    const sandbox = makeSandbox(clock);
    expect((await sandbox.getState()).configured).toBe(false);
    await sandbox.setup({ ...SETUP, passcode: "x" });
    let state = await sandbox.getState();
    expect(state.configured).toBe(true);
    expect(state.unlocked).toBe(true);
    await sandbox.lock();
    state = await sandbox.getState();
    expect(state.unlocked).toBe(false);
    expect((await sandbox.tryPasscode("y")).ok).toBe(false);
    expect((await sandbox.tryPasscode("x")).ok).toBe(true);
    expect((await sandbox.getState()).unlocked).toBe(true);
  });

  it("never stores the passcode or answers in plaintext", async () => {
    const clock = { now: 1_000_000 };
    const local = new Map<string, unknown>();
    const sandbox = makeSandbox(clock, local);
    await sandbox.setup(SETUP);
    const persisted = JSON.stringify([...local.values()]);
    expect(persisted).not.toContain(SETUP.passcode);
    expect(persisted).not.toContain("José");
    expect(persisted).not.toContain("jose maria");
    expect(persisted).not.toContain("Aguascalientes");
    // Questions themselves are shown to the user, so they are stored.
    expect(persisted).toContain("First dog?");
  });

  it("counts 5 wrong passcodes, then question 1 (second try), then question 2; correct answer unlocks", async () => {
    const clock = { now: 1_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setup(SETUP);
    await sandbox.lock();
    for (let i = 1; i <= 4; i += 1) {
      const r = await sandbox.tryPasscode("wrong");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.state.passcodeAttemptsRemaining).toBe(5 - i);
      expect((await sandbox.getState()).stage).toBe("passcode");
    }
    expect((await sandbox.tryPasscode("wrong")).ok).toBe(false);
    let state = await sandbox.getState();
    expect(state.stage).toBe("question1");
    expect(state.currentQuestion).toBe("First dog?");
    // Passcode attempts are not counted in the question stage.
    const wrongStage = await sandbox.tryPasscode(SETUP.passcode);
    expect(wrongStage.ok).toBe(false);
    if (!wrongStage.ok) expect(wrongStage.reason).toBe("wrong-stage");
    // Q1 wrong once: second try on the same question.
    expect((await sandbox.tryAnswer("rex")).ok).toBe(false);
    state = await sandbox.getState();
    expect(state.stage).toBe("question1");
    expect(state.question1AttemptsRemaining).toBe(1);
    // Correct answer, different case/accents/spacing: unlocks.
    expect((await sandbox.tryAnswer("  JOSE   maria ")).ok).toBe(true);
    state = await sandbox.getState();
    expect(state.unlocked).toBe(true);
    expect(state.stage).toBe("passcode");
    expect(state.passcodeAttemptsRemaining).toBe(5);
    expect(state.cyclesFailed).toBe(0);
  });

  it("question 2 correct answer also unlocks", async () => {
    const clock = { now: 1_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setup(SETUP);
    await sandbox.lock();
    for (let i = 0; i < 5; i += 1) await sandbox.tryPasscode("wrong");
    await sandbox.tryAnswer("no");
    await sandbox.tryAnswer("no again");
    expect((await sandbox.getState()).currentQuestion).toBe("Birth city?");
    expect((await sandbox.tryAnswer("aguascalientes")).ok).toBe(true);
    expect((await sandbox.getState()).unlocked).toBe(true);
  });

  it("failing a cycle locks 24 hours, persists across instances, and refuses attempts until it elapses", async () => {
    const clock = { now: 1_000_000 };
    const local = new Map<string, unknown>();
    const sandbox = makeSandbox(clock, local);
    await sandbox.setup(SETUP);
    await sandbox.lock();
    await failCycle(sandbox);
    let state = await sandbox.getState();
    expect(state.stage).toBe("locked24h");
    expect(state.lockedUntil).toBe(clock.now + DOC_SANDBOX_LOCKOUT_MS);
    expect(state.cyclesFailed).toBe(1);

    // Browser restart: new instance, same persisted config, fresh session.
    const restarted = makeSandbox(clock, local, new Map());
    state = await restarted.getState();
    expect(state.stage).toBe("locked24h");
    expect(state.unlocked).toBe(false);
    const refused = await restarted.tryPasscode(SETUP.passcode);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe("locked24h");

    // Clock rolled back: lockout does not shorten.
    clock.now -= 12 * 60 * 60 * 1000;
    expect((await restarted.getState()).stage).toBe("locked24h");

    // After 24 hours the next cycle starts at the passcode stage.
    clock.now = 1_000_000 + DOC_SANDBOX_LOCKOUT_MS + 1;
    state = await restarted.getState();
    expect(state.stage).toBe("passcode");
    expect(state.passcodeAttemptsRemaining).toBe(5);
    expect(state.cyclesFailed).toBe(1);
    expect((await restarted.tryPasscode(SETUP.passcode)).ok).toBe(true);
    expect((await restarted.getState()).cyclesFailed).toBe(0);
  });

  it("third failed cycle requires reset; reset clears config for a fresh setup", async () => {
    const clock = { now: 1_000_000 };
    const sandbox = makeSandbox(clock);
    await sandbox.setup(SETUP);
    await sandbox.lock();
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      await failCycle(sandbox);
      const state = await sandbox.getState();
      if (cycle < 3) {
        expect(state.stage).toBe("locked24h");
        clock.now += DOC_SANDBOX_LOCKOUT_MS + 1;
        expect((await sandbox.getState()).stage).toBe("passcode");
      } else {
        expect(state.stage).toBe("reset-required");
        expect(state.resetRequired).toBe(true);
        expect(state.cyclesFailed).toBe(3);
      }
    }
    const refused = await sandbox.tryPasscode(SETUP.passcode);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe("reset-required");
    // Even waiting does not reopen a reset-required sandbox.
    clock.now += 7 * DOC_SANDBOX_LOCKOUT_MS;
    expect((await sandbox.getState()).stage).toBe("reset-required");

    await sandbox.clearConfig();
    expect((await sandbox.getState()).configured).toBe(false);
    await sandbox.setup({ ...SETUP, passcode: "new-passcode" });
    expect((await sandbox.getState()).unlocked).toBe(true);
    await sandbox.lock();
    expect((await sandbox.tryPasscode(SETUP.passcode)).ok).toBe(false);
    expect((await sandbox.tryPasscode("new-passcode")).ok).toBe(true);
  });

  it("idle timeout locks; activity keeps it unlocked; browser restart locks", async () => {
    const clock = { now: 1_000_000 };
    const local = new Map<string, unknown>();
    const session = new Map<string, unknown>();
    const sandbox = makeSandbox(clock, local, session);
    await sandbox.setup(SETUP);
    clock.now += DOC_SANDBOX_IDLE_LOCK_MS - 1000;
    expect(await sandbox.unlockedKey()).not.toBeNull();
    await sandbox.touchActivity();
    clock.now += DOC_SANDBOX_IDLE_LOCK_MS - 1000;
    expect(await sandbox.unlockedKey()).not.toBeNull();
    clock.now += 2000;
    expect(await sandbox.unlockedKey()).toBeNull();
    expect(session.size).toBe(0);

    expect((await sandbox.tryPasscode(SETUP.passcode)).ok).toBe(true);
    const restarted = makeSandbox(clock, local, new Map());
    expect(await restarted.unlockedKey()).toBeNull();
    expect((await restarted.getState()).unlocked).toBe(false);
  });

  it("answer normalization is deterministic", () => {
    expect(normalizeSecurityAnswer("  José   MARÍA ")).toBe("jose maria");
    expect(normalizeSecurityAnswer("Aguascalientes")).toBe("aguascalientes");
    expect(normalizeSecurityAnswer("")).toBe("");
  });
});

// --- Staged-bytes integration: encryption at rest through docDb/docStore ---

interface FakeReq {
  result: unknown;
  error: unknown;
  onsuccess: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

function createInMemoryIndexedDb(backing: Map<string, unknown>) {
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
      for (const k of [...backing.keys()]) {
        if (k.startsWith(`${storeName}::`)) backing.delete(k);
      }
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
          const [key, value] = entries[idx++]!;
          req.result = { key, value, continue: emit, delete: () => { backing.delete(storeKey(storeName, key)); }, update: (v: unknown) => { backing.set(storeKey(storeName, key), v); return mkReq(() => key); } };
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
          onclose: null,
          onversionchange: null,
          transaction: () => {
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onabort: null,
              onerror: null,
              error: null,
              objectStore: (name: string) => makeStore(String(name)),
            };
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

describe("doc sandbox passcode lock: staged bytes at rest", () => {
  let localStore: Map<string, unknown>;
  let sessionStore: Map<string, unknown>;
  let idb: Map<string, unknown>;

  beforeEach(() => {
    localStore = new Map();
    sessionStore = new Map();
    idb = new Map();
    const area = (backing: Map<string, unknown>) => ({
      get: vi.fn(async (key: string) => ({ [key]: backing.get(key) })),
      set: vi.fn(async (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) backing.set(k, v);
      }),
      remove: vi.fn(async (key: string | string[]) => {
        for (const k of Array.isArray(key) ? key : [key]) backing.delete(k);
      }),
    });
    vi.stubGlobal("chrome", {
      storage: { local: area(localStore), session: area(sessionStore) },
    });
    vi.stubGlobal("indexedDB", createInMemoryIndexedDb(idb));
  });

  it("encrypts staged originals/previews at rest, refuses reads/writes while locked, wipe leaves the original untouched", async () => {
    vi.resetModules();
    const { docSandbox } = await import("../src/shared/docSandbox.js");
    const { docStoreFile, docReadFile, resetDocDb } = await import("../src/shared/docDb.js");
    const { putDocBytes, getDocBytes, getRawDocBytes, wipeAllStagedRecords, migratePlaintextStagedRecords } =
      await import("../src/shared/docStore.js");
    resetDocDb();

    // The user's original file, outside the sandbox. Nothing may touch it.
    const original = new TextEncoder().encode("%PDF-1.7 patient Jane Doe SSN 123-45-6789").buffer as ArrayBuffer;
    const originalCopy = new Uint8Array(original.slice(0));

    // Pre-setup legacy staging is plaintext; setup + migration encrypts it.
    await docStoreFile("legacyDoc", original.slice(0));
    expect(isEncryptedStagedBytes((await getRawDocBytes("legacyDoc"))!)).toBe(false);

    const sandbox = docSandbox();
    await sandbox.setup(SETUP);
    expect(await migratePlaintextStagedRecords()).toBe(1);
    const migratedRaw = (await getRawDocBytes("legacyDoc"))!;
    expect(isEncryptedStagedBytes(migratedRaw)).toBe(true);
    expect(new TextDecoder().decode(migratedRaw)).not.toContain("Jane Doe");
    expect(new Uint8Array((await docReadFile("legacyDoc"))!)).toEqual(originalCopy);

    // New staging (original + preview) is ciphertext at rest, readable unlocked.
    await docStoreFile("doc1", original.slice(0));
    await putDocBytes("doc1::preview::0", new TextEncoder().encode("PNGDATA-Jane-Doe").buffer as ArrayBuffer);
    for (const key of ["doc1", "doc1::preview::0"]) {
      const raw = (await getRawDocBytes(key))!;
      expect(isEncryptedStagedBytes(raw)).toBe(true);
      expect(new TextDecoder().decode(raw)).not.toContain("Jane Doe");
    }
    expect(new Uint8Array((await docReadFile("doc1"))!)).toEqual(originalCopy);
    expect(new TextDecoder().decode((await getDocBytes("doc1::preview::0"))!)).toBe("PNGDATA-Jane-Doe");

    // Locked: reads and writes refused, deletion still possible.
    await sandbox.lock();
    await expect(docReadFile("doc1")).rejects.toThrow(/locked/i);
    await expect(getDocBytes("doc1::preview::0")).rejects.toThrow(/locked/i);
    await expect(docStoreFile("doc2", original.slice(0))).rejects.toThrow(/locked/i);
    await expect(putDocBytes("doc1::preview::1", new ArrayBuffer(4))).rejects.toThrow(/locked/i);

    // Unlock restores access; wrong passcode does not.
    expect((await sandbox.tryPasscode("wrong")).ok).toBe(false);
    await expect(docReadFile("doc1")).rejects.toThrow(/locked/i);
    expect((await sandbox.tryPasscode(SETUP.passcode)).ok).toBe(true);
    expect(new Uint8Array((await docReadFile("doc1"))!)).toEqual(originalCopy);

    // Reset wipe: every staged copy gone, original bytes untouched.
    await sandbox.lock();
    const wiped = await wipeAllStagedRecords();
    expect(wiped).toBeGreaterThanOrEqual(3);
    expect(await getRawDocBytes("doc1")).toBeNull();
    expect(await getRawDocBytes("legacyDoc")).toBeNull();
    expect(new Uint8Array(original)).toEqual(originalCopy);
  });

  it("Spanish strings exist for every sandbox key in every locale", () => {
    const enKeys = Object.keys(DOC_SANDBOX_STRINGS.en).sort();
    expect(enKeys.length).toBeGreaterThanOrEqual(28);
    for (const [lang, dict] of Object.entries(DOC_SANDBOX_STRINGS)) {
      expect(Object.keys(dict).sort(), lang).toEqual(enKeys);
      for (const key of enKeys) {
        // eslint-disable-next-line security/detect-object-injection
        expect(dict[key], `${lang} ${key}`).toBeTruthy();
      }
    }
    expect(DOC_SANDBOX_STRINGS.es.doc_sandbox_unlock_title).toContain("bloqueada");
    expect(DOC_SANDBOX_STRINGS.es.doc_sandbox_reset_warn).toContain("NO se borra");
  });

  it("content script graph does not import the sandbox or document store", () => {
    const messages = readFileSync(join(extRoot, "src/shared/messages.ts"), "utf8");
    expect(messages).not.toContain('from "./docStore.js"');
    expect(messages).not.toContain("docSandbox");
    const content = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
    expect(content).not.toContain("docSandbox");
    expect(content).not.toContain("docStore");
  });
});
