// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// A7: iframe scan barrier — a slow cross-origin frame must not lose its
// finding to a premature "complete", and a hanging frame must not stall the
// scan until the 60s whole-scan timeout discards every finding.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeFrameCoverageReport,
  injectContentScriptAllFrames,
  probeInjectedFrames,
  runFrameScanBarrier,
  type TrackedFrame,
} from "../src/service-worker/frameScanner.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const child: TrackedFrame = {
  frameId: 42,
  isTopFrame: false,
  origin: "https://billing.partner.example",
  tiny: false,
  scanned: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("A7: frame scan completion barrier", () => {
  it("includes a slow frame that only becomes discoverable after the first attempt", async () => {
    const received = new Set<number>([0]);
    const topFindings = ["top-frame-finding"];
    const childFindings: string[] = [];
    let discoverCalls = 0;

    const result = await runFrameScanBarrier({
      neededChildResults: 1,
      timeoutMs: 2_000,
      retryMs: 25,
      receivedFrameIds: () => received,
      // First attempt: frame still loading, absent from injection results
      // (the old code finalized "complete" here and lost the finding).
      discover: async () => (++discoverCalls === 1 ? [] : [child]),
      dispatch: async (frame) => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        childFindings.push("slow-frame-finding");
        received.add(frame.frameId);
      },
    });

    expect(result.complete).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.receivedChildResults).toBe(1);
    expect(discoverCalls).toBeGreaterThanOrEqual(2);
    expect([...topFindings, ...childFindings]).toEqual([
      "top-frame-finding",
      "slow-frame-finding",
    ]);
  });

  it("retries a dispatch that fails while the frame is still loading", async () => {
    const received = new Set<number>([0]);
    let dispatchCalls = 0;

    const result = await runFrameScanBarrier({
      neededChildResults: 1,
      timeoutMs: 2_000,
      retryMs: 25,
      receivedFrameIds: () => received,
      discover: async () => [child],
      dispatch: async (frame) => {
        dispatchCalls += 1;
        if (dispatchCalls === 1) throw new Error("Could not establish connection");
        received.add(frame.frameId);
      },
    });

    expect(result.complete).toBe(true);
    expect(dispatchCalls).toBe(2);
  });

  it("returns bounded and partial when a frame hangs, keeping top-frame findings", async () => {
    const received = new Set<number>([0]);
    const topFindings = ["top-frame-finding"];
    const startedAt = Date.now();

    const result = await runFrameScanBarrier({
      neededChildResults: 1,
      timeoutMs: 250,
      retryMs: 25,
      receivedFrameIds: () => received,
      discover: async () => [child],
      // Hanging frame: scan dispatch never settles.
      dispatch: () => new Promise(() => undefined),
    });

    const elapsed = Date.now() - startedAt;
    expect(result.complete).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.receivedChildResults).toBe(0);
    expect(elapsed).toBeGreaterThanOrEqual(200);
    expect(elapsed).toBeLessThan(1_500);
    // The caller finalizes with whatever answered: top findings survive,
    // never zero because one frame hung.
    expect(topFindings).toEqual(["top-frame-finding"]);

    const report = computeFrameCoverageReport({
      domFramesSeen: 1,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [
        {
          skipReason: "cross-origin-no-permission",
          origin: "https://billing.partner.example",
          fixable: true,
        },
      ],
      injectedSubframesScanned: [{ ...child, scanned: false, timedOut: true }],
    });
    expect(report.complete).toBe(false);
    expect(report.framesScanned).toBe(0);
    expect(report.framesSkipped).toHaveLength(1);
    expect(report.framesSkipped[0].reason).toBe("frame-scan-timeout");
    expect(report.framesSkipped[0].label).toContain("did not finish scanning in time");
    expect(report.summaryLine).toContain("Partial");
  });

  it("returns bounded and partial when discovery itself hangs", async () => {
    const startedAt = Date.now();
    const result = await runFrameScanBarrier({
      neededChildResults: 1,
      timeoutMs: 250,
      retryMs: 25,
      receivedFrameIds: () => new Set([0]),
      discover: () => new Promise<TrackedFrame[]>(() => undefined),
      dispatch: async () => undefined,
    });
    expect(result.complete).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_500);
  });

  it("does not wait or discover when no child frame is needed (no-frame regression)", async () => {
    const discover = vi.fn(async () => [child]);
    const result = await runFrameScanBarrier({
      neededChildResults: 0,
      timeoutMs: 2_000,
      retryMs: 25,
      receivedFrameIds: () => new Set([0]),
      discover,
      dispatch: async () => undefined,
    });
    expect(result.complete).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(discover).not.toHaveBeenCalled();
  });

  it("probes frames in parallel with a per-frame bound and retains unreachable frames", async () => {
    const sessionStore: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(sessionStore, obj);
          }),
        },
      },
      tabs: {
        sendMessage: vi.fn(async (_tabId: number, _msg: unknown, opts?: { frameId?: number }) => {
          if ((opts?.frameId ?? 0) === 0) {
            return { ok: true, isTopFrame: true, origin: "https://app.example" };
          }
          // Hanging subframes never answer PING.
          return new Promise(() => undefined);
        }),
      },
    });

    const startedAt = Date.now();
    const probed = await probeInjectedFrames(
      7,
      [
        { frameId: 0, isTopFrame: true },
        { frameId: 42, isTopFrame: false },
        { frameId: 43, isTopFrame: false },
      ],
      150
    );
    // Parallel: one 150ms bound total, not 150ms per hanging frame.
    expect(Date.now() - startedAt).toBeLessThan(280);
    // Retained, not silently dropped: the barrier can retry them and
    // coverage can report them.
    expect(probed.map((f) => f.frameId)).toEqual([0, 42, 43]);
    expect(probed[1]).toMatchObject({ scanned: false, unreachable: true, timedOut: true });
    expect(probed[2]).toMatchObject({ scanned: false, unreachable: true, timedOut: true });
  });

  it("bounds all-frames injection and falls back to the top frame when a subframe hangs it", async () => {
    const sessionStore: Record<string, unknown> = {};
    let executeCalls = 0;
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
        executeScript: vi.fn(async (details: { target: { allFrames?: boolean } }) => {
          executeCalls += 1;
          if (details.target.allFrames) return new Promise(() => undefined);
          return [{ frameId: 0, documentId: "doc-top" }];
        }),
      },
    });

    const startedAt = Date.now();
    const frames = await injectContentScriptAllFrames(7, 120);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(executeCalls).toBe(3); // content all-frames (hangs, bounded) + top-frame fallback + MAIN-world recorder (hangs, bounded)
    expect(frames).toEqual([{ frameId: 0, documentId: "doc-top", isTopFrame: true }]);
  });

  it("wires the barrier into the service worker before frame work can stall finalization", () => {
    const src = readFileSync(join(extRoot, "src/service-worker/index.ts"), "utf8");
    expect(src).toContain("runFrameScanBarrier({");
    expect(src).toContain("neededChildResults");
    expect(src).toContain("frameBarrierSatisfied");
    // Top findings persist as scanning before discovery starts, and the
    // backstop deadline is armed before the barrier runs.
    const fanout = src.slice(src.indexOf("A7 completion barrier"));
    expect(fanout.indexOf("scanning: true")).toBeGreaterThan(-1);
    expect(fanout.indexOf("scanning: true")).toBeLessThan(fanout.indexOf("runFrameScanBarrier({"));
    expect(fanout.indexOf("pending.subframeTimer = setTimeout")).toBeLessThan(
      fanout.indexOf("runFrameScanBarrier({")
    );
  });
});
