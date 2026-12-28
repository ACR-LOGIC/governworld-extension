// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

/**
 * Worker-level undo (Item 3): scan-result session writes seed
 * activeMaskIds from the selected findings and preserve maskHistory,
 * so the FIRST mask action after a scan — uncheck-all, single uncheck,
 * or Remove All — snapshots the real painted set and Undo restores it.
 * Before the fix those writes set neither field: the first action
 * pushed an empty previous set, Undo applied [], and a mutation-rescan
 * emit wiped whatever history existed. No worker undo tests existed.
 */

type MessageListener = (
  raw: unknown,
  sender: Record<string, unknown>,
  sendResponse: (response: unknown) => void
) => boolean | void;

const messageListeners: MessageListener[] = [];
const sessionStore = new Map<string, unknown>();
const runtimeSent: unknown[] = [];
const tabSent: Array<{ tabId: number; message: Record<string, unknown> }> = [];

const chromeMock = {
  runtime: {
    id: "test",
    onMessage: { addListener: (fn: MessageListener) => messageListeners.push(fn) },
    onConnect: { addListener: () => undefined },
    sendMessage: (message: unknown) => {
      runtimeSent.push(message);
      return Promise.resolve();
    },
    connect: () => ({
      onMessage: { addListener: () => undefined },
      onDisconnect: { addListener: () => undefined },
      postMessage: () => undefined,
    }),
    getURL: (path: string) => `chrome-extension://test/${path}`,
  },
  storage: {
    session: {
      get: async (key: string | string[]) => {
        const keys = Array.isArray(key) ? key : [key];
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = sessionStore.get(k);
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
      },
      remove: async (key: string | string[]) => {
        for (const k of Array.isArray(key) ? key : [key]) sessionStore.delete(k);
      },
    },
    local: {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    },
  },
  tabs: {
    query: async () => [{ id: 42, url: "https://example.com/record", active: true }],
    get: async () => ({ id: 42, url: "https://example.com/record", active: true }),
    sendMessage: async (tabId: number, message: Record<string, unknown>) => {
      tabSent.push({ tabId, message });
      return { ok: true, started: true };
    },
    onRemoved: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
  },
  scripting: { executeScript: async () => undefined },
  commands: { onCommand: { addListener: () => undefined } },
  offscreen: {
    closeDocument: async () => undefined,
    createDocument: async () => undefined,
  },
  downloads: { download: async () => undefined },
  action: {
    setBadgeText: async () => undefined,
    setBadgeBackgroundColor: async () => undefined,
  },
};

const popupSender = { id: "test", url: "chrome-extension://test/popup.html" };
const contentSender = {
  id: "test",
  url: "https://example.com/record",
  tab: { id: 42, url: "https://example.com/record" },
  frameId: 0,
};

async function invoke(raw: unknown, sender: Record<string, unknown>): Promise<unknown> {
  const listener = messageListeners[0];
  if (!listener) throw new Error("service worker onMessage listener was never registered");
  return new Promise((resolve) => {
    const syncResponse = listener(raw, sender, (response) => resolve(response));
    if (syncResponse !== true) resolve(undefined);
  });
}

function finding(id: string, selected = true) {
  return {
    id,
    category: "ssn",
    confidence: 0.96,
    preview: "***-**-9999",
    nodeId: `seg_${id}`,
    startOffset: 0,
    endOffset: 11,
    rects: [{ x: 10, y: 10, width: 100, height: 18 }],
    source: "local-rules",
    selected,
  };
}

interface StoredSession {
  sessionId: string;
  findings: Array<{ id: string; selected: boolean }>;
  activeMaskIds?: string[];
  maskHistory?: string[][];
}

function stored(): StoredSession {
  return sessionStore.get("scan:42") as StoredSession;
}

function selectedIds(): string[] {
  return stored().findings.filter((f) => f.selected).map((f) => f.id);
}

/** POPUP_SCAN, then the content script's SCAN_RESULT with 3 selected findings. */
async function scanWithThreeFindings(requestId: string): Promise<string> {
  await invoke({ type: "POPUP_SCAN", requestId, mode: "local" }, popupSender);
  const sessionId = stored().sessionId;
  await invoke(
    {
      type: "SCAN_RESULT",
      requestId,
      sessionId,
      findings: [finding("f1"), finding("f2"), finding("f3")],
      stats: { visibleChars: 100, truncated: false, totalFindings: 3 },
    },
    contentSender
  );
  tabSent.length = 0;
  return sessionId;
}

describe("worker mask undo (scan-result seeding + history preservation)", () => {
  beforeAll(async () => {
    vi.stubGlobal("chrome", chromeMock);
    await import("../src/service-worker/index.js");
  });

  beforeEach(() => {
    sessionStore.clear();
    runtimeSent.length = 0;
    tabSent.length = 0;
  });

  it("scan result seeds activeMaskIds from selected findings, history empty", async () => {
    await scanWithThreeFindings("req-seed");
    expect(stored().activeMaskIds).toEqual(["f1", "f2", "f3"]);
    expect(stored().maskHistory).toEqual([]);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
  });

  it("undo after uncheck-all as the first action restores every mask", async () => {
    await scanWithThreeFindings("req-uncheck-all");
    await invoke(
      { type: "POPUP_APPLY_MASKS", requestId: "req-uncheck-all-apply", findingIds: [] },
      popupSender
    );
    expect(selectedIds()).toEqual([]);
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);

    tabSent.length = 0;
    await invoke({ type: "POPUP_UNDO_MASKS", requestId: "req-uncheck-all-undo" }, popupSender);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
    expect(stored().activeMaskIds).toEqual(["f1", "f2", "f3"]);
    const apply = tabSent.find((t) => t.message.type === "APPLY_MASKS");
    expect(apply?.message.findingIds).toEqual(["f1", "f2", "f3"]);
  });

  it("undo after a single uncheck as the first action restores that mask", async () => {
    await scanWithThreeFindings("req-single");
    await invoke(
      { type: "POPUP_APPLY_MASKS", requestId: "req-single-apply", findingIds: ["f1", "f3"] },
      popupSender
    );
    expect(selectedIds()).toEqual(["f1", "f3"]);
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);

    await invoke({ type: "POPUP_UNDO_MASKS", requestId: "req-single-undo" }, popupSender);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
  });

  it("undo after Remove All as the first action restores every mask", async () => {
    await scanWithThreeFindings("req-remove-all");
    await invoke({ type: "POPUP_REMOVE_MASKS", requestId: "req-remove-all-apply" }, popupSender);
    expect(selectedIds()).toEqual([]);
    expect(stored().activeMaskIds).toEqual([]);
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);

    await invoke({ type: "POPUP_UNDO_MASKS", requestId: "req-remove-all-undo" }, popupSender);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
  });

  it("Run14: unchecking one by one, one Undo restores all masks", async () => {
    await scanWithThreeFindings("req-stepwise");
    // Each checkbox toggle auto-applies: 3 -> 2 -> 1 -> 0.
    await invoke({ type: "POPUP_APPLY_MASKS", requestId: "s1", findingIds: ["f2", "f3"] }, popupSender);
    await invoke({ type: "POPUP_APPLY_MASKS", requestId: "s2", findingIds: ["f3"] }, popupSender);
    await invoke({ type: "POPUP_APPLY_MASKS", requestId: "s3", findingIds: [] }, popupSender);
    expect(selectedIds()).toEqual([]);
    // One gesture, one history entry: the full prior set.
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);

    await invoke({ type: "POPUP_UNDO_MASKS", requestId: "s-undo" }, popupSender);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
    expect(stored().activeMaskIds).toEqual(["f1", "f2", "f3"]);
  });

  it("mask history survives a mutation-rescan emit; undo still restores", async () => {
    const sessionId = await scanWithThreeFindings("req-mutation");
    await invoke(
      { type: "POPUP_APPLY_MASKS", requestId: "req-mutation-apply", findingIds: ["f1", "f3"] },
      popupSender
    );
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);

    // Mutation rescan: same session, f2 stays deselected, new f4 arrives
    // selected and painted. The emit must not wipe history, and the
    // active set must track what is actually painted now.
    await invoke(
      {
        type: "SCAN_RESULT",
        requestId: "rescan_1",
        sessionId,
        findings: [finding("f1"), finding("f2", false), finding("f3"), finding("f4")],
        stats: { visibleChars: 140, truncated: false, totalFindings: 4 },
      },
      contentSender
    );
    expect(stored().maskHistory).toEqual([["f1", "f2", "f3"]]);
    expect(stored().activeMaskIds).toEqual(["f1", "f3", "f4"]);

    await invoke({ type: "POPUP_UNDO_MASKS", requestId: "req-mutation-undo" }, popupSender);
    expect(selectedIds()).toEqual(["f1", "f2", "f3"]);
    expect(stored().maskHistory).toEqual([]);
  });
});
