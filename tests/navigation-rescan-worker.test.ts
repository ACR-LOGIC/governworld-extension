// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

/**
 * Back/hash/pushState navigation must leave a protected page protected by
 * default. The worker sees every tabs.onUpdated URL change — including
 * page-world pushState/replaceState, which the content script's
 * isolated-world history patch cannot see — so it owns the stale-session
 * reset and the rescan nudge:
 *  - default (never touched the toggle): stale counts hidden behind an
 *    empty scanning placeholder, then NAVIGATION_RESCAN to the tab;
 *  - deliberate opt-out: session cleared, no nudge, honestly unscanned;
 *  - full navigation: session cleared, no same-document nudge;
 *  - never-scanned tab: navigation alone starts nothing.
 */

type UpdatedListener = (
  tabId: number,
  changeInfo: { url?: string; status?: string; title?: string },
  tab: { id: number; url?: string; active?: boolean; title?: string }
) => void;

const updatedListeners: UpdatedListener[] = [];
const localStore = new Map<string, unknown>();
const sessionStore = new Map<string, unknown>();
const runtimeSent: Array<Record<string, unknown>> = [];
const tabSent: Array<{ tabId: number; message: Record<string, unknown> }> = [];
let liveTabUrl = "https://example.test/record#second";

function area(map: Map<string, unknown>) {
  return {
    get: async (keys?: string | string[]) => {
      if (keys === undefined) return Object.fromEntries(map);
      const list = typeof keys === "string" ? [keys] : keys;
      const out: Record<string, unknown> = {};
      for (const k of list) {
        const v = map.get(k);
        if (v !== undefined) out[k] = v;
      }
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) map.set(k, v);
    },
    remove: async (keys: string | string[]) => {
      const list = typeof keys === "string" ? [keys] : keys;
      for (const k of list) map.delete(k);
    },
  };
}

const listenerStub = { addListener: () => undefined };
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "test-extension-id",
    onMessage: listenerStub,
    onConnect: listenerStub,
    onStartup: listenerStub,
    onInstalled: listenerStub,
    onSuspend: listenerStub,
    sendMessage: async (message: Record<string, unknown>) => {
      runtimeSent.push(message);
      return undefined;
    },
    connect: () => ({
      onMessage: listenerStub,
      onDisconnect: listenerStub,
      postMessage: () => undefined,
    }),
    getURL: (path: string) => `chrome-extension://test/${path}`,
  },
  storage: {
    session: area(sessionStore),
    local: area(localStore),
    onChanged: listenerStub,
  },
  tabs: {
    query: async () => [{ id: 7, url: liveTabUrl, active: true }],
    get: async (tabId: number) => ({ id: tabId, url: liveTabUrl, active: true }),
    sendMessage: async (tabId: number, message: Record<string, unknown>) => {
      tabSent.push({ tabId, message });
      return { ok: true, started: true };
    },
    create: async (tab: unknown) => tab,
    remove: async () => undefined,
    onRemoved: listenerStub,
    onUpdated: { addListener: (fn: UpdatedListener) => updatedListeners.push(fn) },
  },
  scripting: { executeScript: async () => undefined },
  commands: { onCommand: listenerStub },
  permissions: {
    contains: async () => false,
    request: async () => false,
    remove: async () => false,
    onAdded: listenerStub,
    onRemoved: listenerStub,
  },
  offscreen: {
    closeDocument: async () => undefined,
    createDocument: async () => undefined,
  },
  downloads: {
    download: async () => undefined,
    onChanged: listenerStub,
    onDeterminingFilename: listenerStub,
  },
  windows: { onFocusChanged: listenerStub, onRemoved: listenerStub, getAll: async () => [] },
  sidePanel: { setPanelBehavior: async () => undefined },
  contextMenus: { create: () => undefined, onClicked: listenerStub },
  alarms: { create: () => undefined, onAlarm: listenerStub },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
    setTitle: async () => undefined,
  },
  extension: { isAllowedFileSchemeAccess: async () => true },
};

function seedSession(): void {
  sessionStore.set("scan:7", {
    sessionId: "sess-before-nav",
    mode: "local",
    findings: [
      {
        id: "f1",
        category: "ssn",
        confidence: 1,
        preview: "***-**-9999",
        nodeId: "n1",
        startOffset: 0,
        endOffset: 11,
        rects: [],
        source: "local-rules",
        selected: true,
      },
    ],
    stats: { visibleChars: 100, truncated: false, totalFindings: 1, coverageStatus: "FULLY_SCANNED" },
    scannedAt: Date.now() - 1000,
    scanning: false,
  });
}

function fireUrlChange(url: string, status?: string): void {
  liveTabUrl = url;
  for (const fn of updatedListeners) {
    fn(7, { url, ...(status ? { status } : {}) }, { id: 7, url, active: true });
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  await import("../src/service-worker/index.js");
  expect(updatedListeners.length).toBeGreaterThan(0);
});

beforeEach(() => {
  localStore.clear();
  sessionStore.clear();
  runtimeSent.length = 0;
  tabSent.length = 0;
  liveTabUrl = "https://example.test/record#second";
});

describe("navigation rescan (worker)", () => {
  it("default install: same-document URL change hides stale counts, shows scanning, nudges rescan", async () => {
    seedSession();
    // No stored settings at all: the untouched default governs.
    fireUrlChange("https://example.test/record#second");
    await wait(80);

    const placeholder = sessionStore.get("scan:7") as Record<string, unknown>;
    expect(placeholder).toBeDefined();
    expect(placeholder.scanning).toBe(true);
    expect(placeholder.navigationRescan).toBe(true);
    expect(placeholder.findings).toEqual([]);
    expect((placeholder.stats as Record<string, unknown>).totalFindings).toBe(0);
    expect((placeholder.stats as Record<string, unknown>).coverageStatus).toBeUndefined();

    const popupState = runtimeSent.find((m) => m.requestId === "navigation-rescan-started");
    expect(popupState).toBeDefined();
    const state = popupState?.state as Record<string, unknown>;
    expect(state.scanning).toBe(true);
    expect(state.findings).toEqual([]);

    await wait(450);
    const nudge = tabSent.find((t) => t.message.type === "NAVIGATION_RESCAN");
    expect(nudge).toBeDefined();
    expect(nudge?.tabId).toBe(7);
    expect(nudge?.message.url).toBe("https://example.test/record#second");
    expect(
      (nudge?.message.settings as Record<string, unknown>).rescanOnNavigation
    ).toBe(true);
  });

  it("legacy stored false without a deliberate-choice marker migrates on", async () => {
    seedSession();
    localStore.set("settings", { rescanOnNavigation: false });
    fireUrlChange("https://example.test/record#second");
    await wait(80);
    const placeholder = sessionStore.get("scan:7") as Record<string, unknown>;
    expect(placeholder.navigationRescan).toBe(true);
    await wait(450);
    expect(tabSent.some((t) => t.message.type === "NAVIGATION_RESCAN")).toBe(true);
  });

  it("deliberate opt-out: session cleared, no nudge, honestly unscanned", async () => {
    seedSession();
    localStore.set("settings", {
      rescanOnNavigation: false,
      rescanOnNavigationExplicit: true,
    });
    fireUrlChange("https://example.test/record#second");
    await wait(80);
    expect(sessionStore.get("scan:7")).toBeUndefined();
    const cleared = runtimeSent.find((m) => m.requestId === "navigation-session-cleared");
    expect(cleared).toBeDefined();
    expect((cleared?.state as Record<string, unknown>).scanned).toBe(false);
    await wait(450);
    expect(tabSent.some((t) => t.message.type === "NAVIGATION_RESCAN")).toBe(false);
    // But the content script is told to clear its session/masks, so the
    // popup's honest 0/0 never stands over painted masks.
    const clear = tabSent.find((t) => t.message.type === "NAVIGATION_CLEAR");
    expect(clear).toBeDefined();
    expect(clear?.tabId).toBe(7);
    expect(clear?.message.url).toBe("https://example.test/record#second");
  });

  it("full navigation clears the session and sends no same-document nudge", async () => {
    seedSession();
    fireUrlChange("https://example.test/other", "loading");
    await wait(80);
    expect(sessionStore.get("scan:7")).toBeUndefined();
    await wait(450);
    expect(tabSent.some((t) => t.message.type === "NAVIGATION_RESCAN")).toBe(false);
    expect(tabSent.some((t) => t.message.type === "NAVIGATION_CLEAR")).toBe(false);
  });

  it("same-URL reload (status loading, no URL change) clears the stale session", async () => {
    seedSession();
    for (const fn of updatedListeners) {
      fn(7, { status: "loading" }, { id: 7, url: liveTabUrl, active: true });
    }
    await wait(80);
    expect(sessionStore.get("scan:7")).toBeUndefined();
    const cleared = runtimeSent.find((m) => m.requestId === "navigation-session-cleared");
    expect(cleared).toBeDefined();
    expect((cleared?.state as Record<string, unknown>).scanned).toBe(false);
  });

  it("never-scanned tab: navigation alone starts nothing", async () => {
    fireUrlChange("https://example.test/record#second");
    await wait(500);
    expect(sessionStore.get("scan:7")).toBeUndefined();
    expect(tabSent).toEqual([]);
  });
});
