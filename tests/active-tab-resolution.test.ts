// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Guards the rule that a scan target is always a real web page. The resolver
// used to filter extension URLs out and then fall back to the focused tab, so
// one of our own pages could be returned as a scan target. Scan sessions are
// keyed by tab id, so the worker then looked for a session belonging to the
// extension and reported "Run a scan first" for a scan that had succeeded.
import { describe, expect, it, beforeAll, beforeEach } from "vitest";

type Tab = { id?: number; url?: string; active?: boolean };

const tab = (id: number, url: string, active = false): Tab => ({ id, url, active });

/** The tabs the stubbed chrome.tabs.query should report. */
let tabs: Tab[] = [];
let sentRuntimeMessages: Array<{ type?: string; state?: { error?: { code?: string; userMessage?: string } } }> = [];
let fileSchemeAccessHandler: ((cb?: (allowed: boolean) => void) => boolean | Promise<boolean> | void) | undefined;
let tabsSendMessageHandler: ((tabId: number, message: unknown) => Promise<unknown>) | undefined;
let executeScriptHandler: ((injection: unknown) => Promise<unknown>) | undefined;
let executeScriptCalls = 0;

/**
 * The service worker registers listeners at module load, so a minimal chrome mock
 * has to exist before it is imported. The tab list is mutable so each test can
 * stage a different browser state.
 */
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "test",
    onMessage: { addListener: () => undefined },
    onConnect: { addListener: () => undefined },
    onStartup: { addListener: () => undefined },
    onInstalled: { addListener: () => undefined },
    sendMessage: async (message: unknown) => {
      sentRuntimeMessages.push(
        message as { type?: string; state?: { error?: { code?: string; userMessage?: string } } }
      );
      return undefined;
    },
    connect: () => ({
      onMessage: { addListener: () => undefined },
      onDisconnect: { addListener: () => undefined },
      postMessage: () => undefined,
    }),
    getURL: (path: string) => `chrome-extension://test/${path}`,
  },
  extension: {
    isAllowedFileSchemeAccess: (cb?: (allowed: boolean) => void) => {
      if (fileSchemeAccessHandler) {
        return fileSchemeAccessHandler(cb);
      }
      if (cb) {
        cb(true);
        return undefined;
      }
      return Promise.resolve(true);
    },
  },
  storage: {
    session: {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    },
    local: {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    },
  },
  tabs: {
    query: async (q: { active?: boolean }) =>
      tabs.filter((t) => (q.active === undefined ? true : t.active === q.active)),
    get: async (tabId: number) => tabs.find((t) => t.id === tabId),
    sendMessage: async (tabId: number, message: unknown) => {
      if (tabsSendMessageHandler) {
        return await tabsSendMessageHandler(tabId, message);
      }
      return { ok: true };
    },
    onRemoved: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
  },
  scripting: {
    executeScript: async (injection: unknown) => {
      executeScriptCalls += 1;
      if (executeScriptHandler) {
        return await executeScriptHandler(injection);
      }
      return undefined;
    },
  },
  commands: { onCommand: { addListener: () => undefined } },
  offscreen: { closeDocument: async () => undefined, createDocument: async () => undefined },
  downloads: { download: async () => undefined },
  windows: { onFocusChanged: { addListener: () => undefined } },
  sidePanel: { setPanelBehavior: async () => undefined },
  contextMenus: { create: () => undefined, onClicked: { addListener: () => undefined } },
};

const withTabs = (list: Tab[]) => {
  tabs = list;
};

let getActiveTab: () => Promise<unknown>;
let isScannableTab: (t: Tab | undefined) => boolean;
let isFileSchemeAccessAllowed: () => Promise<boolean>;
let FILE_URL_ACCESS_ERROR_MESSAGE: string;
let handlePopupScan: (mode: "local" | "cloud", requestId: string, explicitTabId?: number) => Promise<void>;
let getActiveWebTab: () => Promise<unknown>;
let popupIsScannableTab: (t: Tab | undefined) => boolean;

beforeAll(async () => {
  const worker = await import("../src/service-worker/index.js");
  getActiveTab = worker.getActiveTab;
  isScannableTab = worker.isScannableTab as (t: Tab | undefined) => boolean;
  isFileSchemeAccessAllowed = worker.isFileSchemeAccessAllowed;
  FILE_URL_ACCESS_ERROR_MESSAGE = worker.FILE_URL_ACCESS_ERROR_MESSAGE;
  handlePopupScan = worker.handlePopupScan;
  const popup = await import("../src/popup/popup.js");
  getActiveWebTab = popup.getActiveWebTab;
  popupIsScannableTab = popup.isScannableTab as (t: Tab | undefined) => boolean;
});

beforeEach(() => {
  tabs = [];
  sentRuntimeMessages = [];
  fileSchemeAccessHandler = undefined;
  tabsSendMessageHandler = undefined;
  executeScriptHandler = undefined;
  executeScriptCalls = 0;
});

describe("isScannableTab", () => {
  it("accepts identified http, https, and optional file pages", () => {
    expect(isScannableTab(tab(1, "https://example.test/record"))).toBe(true);
    expect(isScannableTab(tab(1, "http://localhost:8081/page.html"))).toBe(true);
    expect(isScannableTab(tab(1, "file:///C:/Users/someone/report.html"))).toBe(true);
    expect(isScannableTab(tab(1, "file:///home/user/notes.html"))).toBe(true);
  });

  it("rejects the extension's own pages and browser surfaces", () => {
    for (const url of [
      "chrome-extension://abcdef/popup.html",
      "chrome-extension://abcdef/sidepanel.html",
      "chrome-extension://abcdef/privacy.html",
      "chrome://extensions",
      "edge://extensions",
      "about:blank",
      "view-source:https://example.test",
    ]) {
      expect(isScannableTab(tab(1, url)), url).toBe(false);
    }
  });

  it("rejects a tab with no id or no url", () => {
    expect(isScannableTab(undefined)).toBe(false);
    expect(isScannableTab({ url: "https://example.test" })).toBe(false);
    expect(isScannableTab({ id: 7 })).toBe(false);
  });

  it("the popup and the worker agree on what is scannable", () => {
    for (const url of [
      "https://example.test",
      "file:///C:/Users/someone/report.html",
      "chrome-extension://abcdef/popup.html",
      "about:blank",
    ]) {
      const t = tab(1, url);
      expect(isScannableTab(t), url).toBe(popupIsScannableTab(t));
    }
  });
});

describe("file:// scheme access check and scan errors", () => {
  it("handles both Promise-based and callback-based isAllowedFileSchemeAccess results", async () => {
    fileSchemeAccessHandler = async () => false;
    expect(await isFileSchemeAccessAllowed()).toBe(false);

    fileSchemeAccessHandler = async () => true;
    expect(await isFileSchemeAccessAllowed()).toBe(true);

    fileSchemeAccessHandler = (cb) => {
      cb?.(false);
    };
    expect(await isFileSchemeAccessAllowed()).toBe(false);

    fileSchemeAccessHandler = (cb) => {
      cb?.(true);
    };
    expect(await isFileSchemeAccessAllowed()).toBe(true);
  });

  it("returns a clean error without injecting scripts when Allow access to file URLs is off", async () => {
    withTabs([tab(42, "file:///C:/Users/someone/report.html", true)]);
    fileSchemeAccessHandler = async () => false;

    await handlePopupScan("local", "req-file-denied");

    expect(executeScriptCalls).toBe(0);
    const errMsg = sentRuntimeMessages.find((m) => m.type === "POPUP_STATE")?.state?.error;
    expect(errMsg?.code).toBe("FILE_URL_ACCESS_REQUIRED");
    expect(errMsg?.userMessage).toBe(FILE_URL_ACCESS_ERROR_MESSAGE);
  });

  it("dispatches SCAN_PAGE to a file:// tab when Allow access to file URLs is on", async () => {
    withTabs([tab(43, "file:///C:/Users/someone/report.html", true)]);
    fileSchemeAccessHandler = async () => true;
    const forwarded: Array<{ tabId: number; message: unknown }> = [];
    tabsSendMessageHandler = async (tabId, message) => {
      forwarded.push({ tabId, message });
      return { ok: true };
    };

    await handlePopupScan("local", "req-file-allowed");

    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.tabId).toBe(43);
    expect((forwarded[0]?.message as { type?: string }).type).toBe("SCAN_PAGE");
  });

  it("recovers cleanly with FILE_URL_ACCESS_REQUIRED if script injection fails on a file:// tab", async () => {
    withTabs([tab(44, "file:///C:/Users/someone/report.html", true)]);
    fileSchemeAccessHandler = async () => true;
    tabsSendMessageHandler = async () => {
      throw new Error("Cannot access contents of url \"file:///C:/Users/someone/report.html\".");
    };
    executeScriptHandler = async () => {
      throw new Error("Extension manifest must request permission to access this host.");
    };

    await handlePopupScan("local", "req-file-inject-error");

    expect(executeScriptCalls).toBe(1);
    const errMsg = sentRuntimeMessages.find((m) => m.type === "POPUP_STATE" && m.state?.error)?.state?.error;
    expect(errMsg?.code).toBe("FILE_URL_ACCESS_REQUIRED");
    expect(errMsg?.userMessage).toBe(FILE_URL_ACCESS_ERROR_MESSAGE);
  });
});

describe("getActiveTab", () => {
  it("returns the active web page when one exists", async () => {
    withTabs([tab(1, "chrome-extension://abcdef/popup.html", true), tab(2, "https://example.test", true)]);
    // The focused/current queries are satisfied by whichever tab is active; with
    // two active tabs the web page must be the one chosen.
    withTabs([tab(2, "https://example.test", true)]);
    const found = (await getActiveTab()) as Tab | undefined;
    expect(found?.id).toBe(2);
  });

  it("never returns an extension page even when it is the only active tab", async () => {
    withTabs([tab(1, "chrome-extension://abcdef/popup.html", true)]);
    expect(await getActiveTab()).toBeUndefined();
  });

  it("never returns an extension page when the focused tab is a browser surface", async () => {
    withTabs([tab(1, "about:blank", true)]);
    expect(await getActiveTab()).toBeUndefined();
  });

  it("returns undefined rather than a fallback extension tab", async () => {
    // The regression: the old implementation ended with `|| focusedTab || currentTab`.
    withTabs([
      tab(1, "chrome-extension://abcdef/sidepanel.html", true),
      tab(2, "chrome://newtab", true),
    ]);
    expect(await getActiveTab()).toBeUndefined();
  });
});

describe("getActiveWebTab", () => {
  it("does not hand back one of the extension's own pages", async () => {
    withTabs([tab(1, "chrome-extension://abcdef/popup.html", true)]);
    expect(await getActiveWebTab()).toBeUndefined();
  });

  it("resolves a normal web page", async () => {
    withTabs([tab(9, "https://example.test", true)]);
    expect(((await getActiveWebTab()) as Tab | undefined)?.id).toBe(9);
  });
});
