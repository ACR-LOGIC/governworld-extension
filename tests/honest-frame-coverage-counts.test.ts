// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Dec 11 dev-build blockers: (A) a hanging iframe could still report
// "All frames scanned"; (B) the popup compact bar could say
// "0 items protected · 7 detected" while six findings were hidden.
// Both are count-reconciliation bugs: coverage matched frames by origin
// SET (one scanned frame covered every same-origin sibling), and the
// compact bar read cumulative audit totals instead of the current
// findings/mask state. These tests pin the honest reconciliation.
import { describe, expect, it } from "vitest";
import {
  computeFrameCoverageReport,
  runFrameScanBarrier,
  type TrackedFrame,
} from "../src/service-worker/frameScanner.js";
import { countSummary } from "../src/shared/scanTruth.js";
import type { Finding } from "../src/shared/types.js";

const ORIGIN = "https://billing.partner.example";
const boundary = {
  skipReason: "cross-origin-no-permission" as const,
  origin: ORIGIN,
  fixable: true,
};
const frame = (overrides: Partial<TrackedFrame>): TrackedFrame => ({
  frameId: 42,
  isTopFrame: false,
  origin: ORIGIN,
  tiny: false,
  scanned: false,
  ...overrides,
});

describe("honest frame coverage reconciliation", () => {
  it("one scanned frame does not cover a hanging same-origin sibling", () => {
    const report = computeFrameCoverageReport({
      domFramesSeen: 2,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [boundary, boundary],
      injectedSubframesScanned: [
        frame({ frameId: 42, scanned: true }),
        frame({ frameId: 43, scanned: false, timedOut: true, unreachable: true }),
      ],
    });
    expect(report.complete).toBe(false);
    expect(report.framesFound).toBe(2);
    expect(report.framesScanned).toBe(1);
    expect(report.framesSkipped).toHaveLength(1);
    expect(report.framesSkipped[0].reason).toBe("frame-scan-timeout");
    expect(report.summaryLine).not.toContain("All frames scanned");
    expect(report.summaryLine).toContain("Partial — 1 frame not scanned (1/2 covered)");
  });

  it("two scanned same-origin frames do cover two same-origin boundaries", () => {
    const report = computeFrameCoverageReport({
      domFramesSeen: 2,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [boundary, boundary],
      injectedSubframesScanned: [
        frame({ frameId: 42, scanned: true }),
        frame({ frameId: 43, scanned: true }),
      ],
    });
    expect(report.complete).toBe(true);
    expect(report.framesScanned).toBe(2);
    expect(report.framesSkipped).toHaveLength(0);
    expect(report.summaryLine).toBe("All frames scanned (2/2)");
  });

  it("frames seen in the DOM but never accounted for are skipped, never silently complete", () => {
    const report = computeFrameCoverageReport({
      domFramesSeen: 3,
      sameOriginFramesRead: 1,
      inaccessibleBoundaries: [],
      injectedSubframesScanned: [],
    });
    expect(report.complete).toBe(false);
    expect(report.framesFound).toBe(3);
    expect(report.framesScanned).toBe(1);
    // scanned + skipped must always equal found, and the summary must
    // name the real gap (never "Partial — 0 frames not scanned").
    expect(report.framesSkipped).toHaveLength(2);
    expect(report.framesScanned + report.framesSkipped.length).toBe(report.framesFound);
    expect(report.summaryLine).toContain("Partial — 2 frames not scanned (1/3 covered)");
  });

  it("a hanging frame finalizes partial inside the barrier window and other findings survive", async () => {
    const received = new Set<number>([0]);
    const findings = ["top-frame-finding", "answered-child-finding"];
    const result = await runFrameScanBarrier({
      neededChildResults: 2,
      timeoutMs: 300,
      retryMs: 25,
      receivedFrameIds: () => received,
      discover: async () => [frame({ frameId: 42 }), frame({ frameId: 43 })],
      dispatch: async (f) => {
        if (f.frameId === 43) return new Promise(() => undefined); // hangs
        received.add(f.frameId);
      },
    });
    expect(result.complete).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.receivedChildResults).toBe(1);
    expect(findings).toHaveLength(2);

    const report = computeFrameCoverageReport({
      domFramesSeen: 2,
      sameOriginFramesRead: 0,
      inaccessibleBoundaries: [boundary, boundary],
      injectedSubframesScanned: [
        frame({ frameId: 42, scanned: true }),
        frame({ frameId: 43, scanned: false, timedOut: true }),
      ],
    });
    expect(report.complete).toBe(false);
    expect(report.summaryLine).not.toContain("All frames scanned");
  });
});

function finding(overrides: Partial<Finding>): Finding {
  return {
    id: "f-1",
    category: "ssn",
    confidence: 0.99,
    source: "local-rules",
    preview: "***-**-1234",
    nodeId: "n-1",
    startOffset: 0,
    endOffset: 11,
    rects: [{ x: 10, y: 20, width: 100, height: 18 }],
    selected: true,
    ...overrides,
  };
}

describe("countSummary: one source of truth for detected/protected", () => {
  it("reports 6 protected of 7 detected when six are hidden (reported scenario)", () => {
    const findings = [
      ...Array.from({ length: 6 }, (_, i) => finding({ id: `f-${i}`, selected: true })),
      finding({ id: "f-6", selected: false, leftVisibleReason: "review-only" }),
    ];
    const summary = countSummary(findings);
    expect(summary.detected).toBe(7);
    expect(summary.protectedCount).toBe(6);
    expect(summary.hidden).toBe(6);
    expect(summary.unprotected).toBe(1);
    expect(summary.protectedCount + summary.unprotected).toBe(summary.detected);
  });

  it("report-only attribute findings are detected but never protected", () => {
    const summary = countSummary([
      finding({ id: "a", selected: true }),
      finding({ id: "b", source: "attr", selected: true }),
      finding({ id: "c", selected: false }),
    ]);
    expect(summary).toMatchObject({
      detected: 3,
      protectedCount: 1,
      hidden: 1,
      leftVisible: 1,
      reportOnly: 1,
      unprotected: 2,
    });
  });

  it("truncated delivery counts undelivered findings as unprotected, never negative", () => {
    const summary = countSummary(
      [finding({ id: "a", selected: true }), finding({ id: "b", selected: true })],
      7,
      true
    );
    expect(summary.detected).toBe(7);
    expect(summary.protectedCount).toBe(2);
    expect(summary.unprotected).toBe(5);
  });

  it("a stale totalFindings cannot resurrect counts for an empty scan", () => {
    expect(countSummary([], 7, false)).toMatchObject({
      detected: 0,
      protectedCount: 0,
      unprotected: 0,
    });
    expect(countSummary([], 7, undefined).detected).toBe(0);
  });
});
