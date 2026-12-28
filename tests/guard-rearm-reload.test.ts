// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Fix A1 regression: input guard drops after page reload.
//
// Run 9 live finding: after a reload, a pasted SSN landed raw and submit
// went through with the SSN in the URL. Root cause was distribution, not
// detection: no declarative content script exists, the guard is injected
// per user action (this-tab/activeTab), a reload destroys that document,
// and nothing re-injected it.
//
// These tests pin both halves of the fix:
//   1. the worker re-arms an explicitly armed tab on reload/navigation
//      (and fails visibly, never silently, when it cannot), and
//   2. a fresh document with a freshly initialized guard — the state after
//      re-injection — blocks the paste and the submit exactly like the
//      pre-reload document did. Zero escapes is the hard gate.
//
// Synthetic fixtures only. No network, no clipboard access.
// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { initPasteGuard } from "../src/content/pasteGuard.js";
import {
  clearGuardArmed,
  decideGuardRearm,
  guardableOrigin,
  markGuardArmed,
  readGuardArmed,
} from "../src/shared/guardArmedTabs.js";
import { rearmGuardOnNavigation, syncSiteProtection } from "../src/service-worker/siteProtection.js";

const SSN = "219-09-9999";
const SSN_PASTE = `my ssn is ${SSN} ok`;

interface ChromeStub {
  session: Map<string, unknown>;
  badge: Array<{ tabId?: number; text: string }>;
}

function stubChrome(settings: Record<string, unknown> = { protectionMode: "this-tab" }): ChromeStub {
  const session = new Map<string, unknown>();
  const badge: Array<{ tabId?: number; text: string }> = [];
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: session.get(key) }),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) session.set(k, v);
        },
        remove: async (key: string) => {
          session.delete(key);
        },
      },
      local: { get: async () => ({ settings }) },
      managed: { get: async () => ({}) },
    },
    permissions: { contains: async () => true },
    action: {
      setBadgeText: async (details: { tabId?: number; text: string }) => {
        badge.push(details);
      },
      setBadgeBackgroundColor: async () => undefined,
    },
    scripting: {
      registerContentScripts: vi.fn(async () => undefined),
      unregisterContentScripts: vi.fn(async () => undefined),
      getRegisteredContentScripts: async () => [{ id: "governworld-always-on" }, { id: "governworld-always-on-main" }],
    },
  });
  return { session, badge };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("armed-tab registry", () => {
  it("stores origin only, never the full URL", async () => {
    stubChrome();
    await markGuardArmed(7, `https://example.test/form?ssn=${SSN}`);
    const record = await readGuardArmed(7);
    expect(record?.origin).toBe("https://example.test");
    expect(JSON.stringify(record)).not.toContain(SSN);
    await clearGuardArmed(7);
    expect(await readGuardArmed(7)).toBeNull();
  });

  it("classifies guardable origins", () => {
    expect(guardableOrigin("https://example.test/a")).toBe("https://example.test");
    expect(guardableOrigin("http://example.test/a")).toBe("http://example.test");
    expect(guardableOrigin("chrome://extensions")).toBeNull();
    expect(guardableOrigin("about:blank")).toBeNull();
    expect(guardableOrigin(undefined)).toBeNull();
    expect(guardableOrigin("not a url")).toBeNull();
  });

  it("decides re-arm only for armed tabs on real navigations with mode on", () => {
    const armed = { origin: "https://example.test", armedAt: 1 };
    const base = { armed, mode: "this-tab" as const, url: "https://example.test/form" };
    expect(decideGuardRearm({ ...base, status: "loading" })).toBe("rearm");
    expect(decideGuardRearm({ ...base, status: "complete" })).toBe("rearm");
    expect(decideGuardRearm({ ...base, status: undefined })).toBe("not-a-navigation");
    expect(decideGuardRearm({ ...base, armed: null, status: "complete" })).toBe("not-armed");
    expect(decideGuardRearm({ ...base, mode: "off", status: "complete" })).toBe("mode-off");
    expect(
      decideGuardRearm({ ...base, status: "complete", url: "chrome://extensions" })
    ).toBe("not-guardable");
  });
});

describe("rearmGuardOnNavigation (reload/navigation)", () => {
  it("re-injects the guard into an armed tab after reload", async () => {
    stubChrome();
    await markGuardArmed(11, "https://example.test/form");
    const inject = vi.fn(async () => []);
    const outcome = await rearmGuardOnNavigation(
      11,
      { status: "complete", url: "https://example.test/form" },
      "https://example.test/form",
      { inject }
    );
    expect(outcome).toBe("rearmed");
    expect(inject).toHaveBeenCalledWith(11);
    // Still armed for the next reload, origin refreshed.
    expect((await readGuardArmed(11))?.origin).toBe("https://example.test");
  });

  it("attempts at loading, and a loading failure retries at complete", async () => {
    stubChrome();
    await markGuardArmed(12, "https://example.test/form");
    const failing = vi.fn(async () => {
      throw new Error("document not ready");
    });
    expect(
      await rearmGuardOnNavigation(12, { status: "loading" }, "https://example.test/form", {
        inject: failing,
      })
    ).toBe("retry-pending");
    // Armed record survives for the complete retry.
    expect(await readGuardArmed(12)).not.toBeNull();
    const ok = vi.fn(async () => []);
    expect(
      await rearmGuardOnNavigation(12, { status: "complete" }, "https://example.test/form", {
        inject: ok,
      })
    ).toBe("rearmed");
  });

  it("fails visibly and disarms when re-injection is impossible at complete", async () => {
    const { badge } = stubChrome();
    await markGuardArmed(13, "https://example.test/form");
    const inject = vi.fn(async () => {
      throw new Error("Cannot access contents of the page");
    });
    const outcome = await rearmGuardOnNavigation(
      13,
      { status: "complete", url: "https://other.example/form" },
      "https://other.example/form",
      { inject }
    );
    expect(outcome).toBe("failed");
    expect(await readGuardArmed(13)).toBeNull();
    // Never silent: the badge warns the tab is no longer protected.
    expect(badge).toContainEqual({ tabId: 13, text: "!" });
  });

  it("never re-arms a tab the user did not arm", async () => {
    stubChrome();
    const inject = vi.fn(async () => []);
    expect(
      await rearmGuardOnNavigation(14, { status: "complete" }, "https://example.test/", {
        inject,
      })
    ).toBe("not-armed");
    expect(inject).not.toHaveBeenCalled();
  });

  it("honors OFF mode: no re-injection, armed record cleared", async () => {
    stubChrome({ protectionMode: "off" });
    await markGuardArmed(15, "https://example.test/form");
    const inject = vi.fn(async () => []);
    expect(
      await rearmGuardOnNavigation(15, { status: "complete" }, "https://example.test/form", {
        inject,
      })
    ).toBe("mode-off");
    expect(inject).not.toHaveBeenCalled();
    expect(await readGuardArmed(15)).toBeNull();
  });

  it("keeps the armed record across a non-guardable page", async () => {
    stubChrome();
    await markGuardArmed(16, "https://example.test/form");
    const inject = vi.fn(async () => []);
    expect(
      await rearmGuardOnNavigation(16, { status: "complete" }, "chrome://extensions", {
        inject,
      })
    ).toBe("not-guardable");
    expect(inject).not.toHaveBeenCalled();
    expect(await readGuardArmed(16)).not.toBeNull();
  });
});

describe("always-on registration survives worker wakes", () => {
  it("does not re-register an already-registered always-on script", async () => {
    stubChrome({ protectionMode: "always-on" });
    await syncSiteProtection();
    const chromeStub = (globalThis as unknown as { chrome: { scripting: { registerContentScripts: ReturnType<typeof vi.fn> } } }).chrome;
    expect(chromeStub.scripting.registerContentScripts).not.toHaveBeenCalled();
  });
});

/** A paste event with a stubbed clipboard payload, in the target's realm. */
function makePaste(target: Element, text: string): Event {
  const view = target.ownerDocument!.defaultView!;
  const event = new view.Event("paste", { bubbles: true, cancelable: true }) as Event & {
    clipboardData?: { getData: (t: string) => string };
  };
  event.clipboardData = { getData: (type: string) => (type.startsWith("text") ? text : "") };
  return event;
}

describe("guard after reload (fresh document, fresh init)", () => {
  it("blocks the SSN paste before reload and again after reload", async () => {
    // Pre-reload document: guard armed, paste blocked.
    const win1 = new Window({ url: "https://example.test/form" });
    const doc1 = win1.document as unknown as Document;
    const input1 = doc1.createElement("input");
    input1.type = "text";
    doc1.body.appendChild(input1);
    const teardown1 = initPasteGuard(doc1);
    const paste1 = makePaste(input1 as unknown as Element, SSN_PASTE);
    (input1 as unknown as Element).dispatchEvent(paste1);
    expect(paste1.defaultPrevented).toBe(true);
    expect(input1.value).toBe("");

    // Reload: the old document and its listeners are destroyed. The worker
    // re-injects (tested above), which initializes a fresh guard on the new
    // document — simulated here with a brand-new Window and init.
    teardown1();
    await win1.close();

    const win2 = new Window({ url: "https://example.test/form" });
    const doc2 = win2.document as unknown as Document;
    const input2 = doc2.createElement("input");
    input2.type = "text";
    doc2.body.appendChild(input2);
    const teardown2 = initPasteGuard(doc2);
    try {
      const paste2 = makePaste(input2 as unknown as Element, SSN_PASTE);
      (input2 as unknown as Element).dispatchEvent(paste2);
      expect(paste2.defaultPrevented).toBe(true);
      expect(input2.value).toBe("");
      expect(doc2.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    } finally {
      teardown2();
      await win2.close();
    }
  });

  it("blocks submit carrying an SSN in the reloaded document", async () => {
    const win = new Window({ url: "https://example.test/form" });
    const doc = win.document as unknown as Document;
    const form = doc.createElement("form");
    form.method = "get";
    const input = doc.createElement("input");
    input.type = "text";
    input.name = "ssn";
    // Value already in the field (typed/autofilled): submit must not carry
    // it out in the URL — the second half of the Run 9 escape.
    input.value = SSN;
    form.appendChild(input);
    doc.body.appendChild(form);
    const teardown = initPasteGuard(doc);
    try {
      const view = doc.defaultView!;
      const submit = new view.Event("submit", { bubbles: true, cancelable: true });
      form.dispatchEvent(submit);
      expect(submit.defaultPrevented).toBe(true);
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    } finally {
      teardown();
      await win.close();
    }
  });
});
