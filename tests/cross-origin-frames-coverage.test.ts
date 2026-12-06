// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyInaccessibleIframe } from "../src/content/normalization/iframe.js";
import {
  computeFrameCoverageReport,
  injectContentScriptAllFrames,
  loadTabFrameMap,
  probeInjectedFrames,
  sendToFrame,
} from "../src/service-worker/frameScanner.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Item 6: Cross-origin iframe injection, frameId routing & honest coverage", () => {
  let sessionStore: Record<string, unknown>;
  let executeCalls: Array<Record<string, unknown>>;
  let sendMessageCalls: Array<{ tabId: number; msg: unknown; opts: unknown }>;

  beforeEach(() => {
    sessionStore = {};
    executeCalls = [];
    sendMessageCalls = [];
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(sessionStore, obj);
          }),
        },
      },
      scripting: {
        executeScript: vi.fn(async (details: Record<string, unknown>) => {
          executeCalls.push(details);
          return [
            { frameId: 0, documentId: "doc-top" },
            { frameId: 42, documentId: "doc-child-1" },
          ];
        }),
      },
      tabs: {
        sendMessage: vi.fn(async (tabId: number, msg: unknown, opts?: unknown) => {
          sendMessageCalls.push({ tabId, msg, opts });
          const fid = (opts as { frameId?: number } | undefined)?.frameId ?? 0;
          if (fid === 0) return { ok: true, isTopFrame: true, origin: "https://app.example", href: "https://app.example/" };
          if (fid === 42) return { ok: true, isTopFrame: false, origin: "https://billing.partner.example", href: "https://billing.partner.example/form", tiny: false };
          return { ok: false };
        }),
      },
    });
  });

  it("registers always-on content scripts with allFrames: true and matchOriginAsFallback: true", () => {
    const src = readFileSync(join(extRoot, "src/service-worker/siteProtection.ts"), "utf8");
    expect(src).toContain("allFrames: true");
    expect(src).toContain("matchOriginAsFallback: true");
  });

  it("injects with allFrames: true, persists frame map in chrome.storage.session, and routes via { frameId }", async () => {
    const frames = await injectContentScriptAllFrames(7);
    expect(executeCalls[0]).toMatchObject({
      target: { tabId: 7, allFrames: true },
      files: ["content.js"],
    });
    expect(frames.map((f) => f.frameId)).toEqual([0, 42]);

    const probed = await probeInjectedFrames(7, frames);
    expect(probed).toHaveLength(2);
    expect(probed[1].origin).toBe("https://billing.partner.example");
    // Every SW -> frame call carried explicit { frameId }
    expect(sendMessageCalls.map((c) => c.opts)).toEqual([{ frameId: 0 }, { frameId: 42 }]);

    // Survives SW termination via chrome.storage.session
    const restored = await loadTabFrameMap(7);
    expect(restored).toHaveLength(2);
    expect(restored[1].documentId).toBe("doc-child-1");

    await sendToFrame(7, 42, { type: "SCAN_REQUEST" });
    expect(sendMessageCalls[2].opts).toEqual({ frameId: 42 });
  });

  it("classifies inaccessible iframes honestly by reason (sandboxed, about:blank/srcdoc, cross-origin)", () => {
    const sandboxed = document.createElement("iframe");
    sandboxed.setAttribute("sandbox", "allow-scripts");
    sandboxed.setAttribute("src", "https://widget.example/frame");
    expect(classifyInaccessibleIframe(sandboxed)).toEqual({
      skipReason: "sandboxed-no-same-origin",
      fixable: false,
    });

    const srcdocFrame = document.createElement("iframe");
    srcdocFrame.setAttribute("srcdoc", "<p>hello</p>");
    expect(classifyInaccessibleIframe(srcdocFrame)).toEqual({
      skipReason: "about-blank-or-srcdoc",
      fixable: true,
    });

    const crossOrigin = document.createElement("iframe");
    crossOrigin.setAttribute("src", "https://payments.thirdparty.example/checkout");
    expect(classifyInaccessibleIframe(crossOrigin)).toEqual({
      skipReason: "cross-origin-no-permission",
      origin: "https://payments.thirdparty.example",
      fixable: true,
    });
  });

  it("reports honest incomplete coverage when frames are skipped and full coverage when all frames are injected & scanned", () => {
    // Case 1: 1 cross-origin frame covered by SW injection, 1 unpermitted cross-origin frame, 1 sandboxed frame
    const partial = computeFrameCoverageReport({
      domFramesSeen: 3,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [
        { skipReason: "cross-origin-no-permission", origin: "https://billing.partner.example", fixable: true },
        { skipReason: "cross-origin-no-permission", origin: "https://blocked.vendor.example", fixable: true },
        { skipReason: "sandboxed-no-same-origin", fixable: false },
      ],
      injectedSubframesScanned: [
        { frameId: 42, isTopFrame: false, origin: "https://billing.partner.example", tiny: false, scanned: true },
      ],
    });
    expect(partial.complete).toBe(false);
    expect(partial.framesFound).toBe(3);
    expect(partial.framesScanned).toBe(1);
    expect(partial.framesSkipped).toHaveLength(2);
    expect(partial.framesSkipped[0].label).toContain("https://blocked.vendor.example");
    expect(partial.framesSkipped[0].fixable).toBe(true);
    expect(partial.framesSkipped[1].fixable).toBe(false);
    expect(partial.summaryLine).toContain("Partial — 2 frames not scanned");

    // Case 2: All cross-origin frames injected and scanned -> complete!
    const complete = computeFrameCoverageReport({
      domFramesSeen: 1,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [
        { skipReason: "cross-origin-no-permission", origin: "https://billing.partner.example", fixable: true },
      ],
      injectedSubframesScanned: [
        { frameId: 42, isTopFrame: false, origin: "https://billing.partner.example", tiny: false, scanned: true },
      ],
    });
    expect(complete.complete).toBe(true);
    expect(complete.framesScanned).toBe(1);
    expect(complete.framesSkipped).toHaveLength(0);
    expect(complete.summaryLine).toBe("All frames scanned (1/1)");
  });
});
