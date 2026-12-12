// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
/**
 * Item 1 — frame coverage: a hanging SAME-ORIGIN iframe reported
 * "All frames scanned (1/1)".
 *
 * traverseIframes counted any non-null contentDocument as read: a frame
 * hanging before commit exposes its initial about:blank document, and one
 * hanging after commit exposes a partial body — both were "complete".
 * The SW denominator was also derived (read + inaccessible) instead of
 * observed (framesSeen), so unaccounted frames shrank it to a false n/n,
 * and the compact bar showed the frame summaryLine mid-scan.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { traverseIframes } from "../src/content/normalization/iframe.js";
import { computeFrameCoverageReport } from "../src/service-worker/frameScanner.js";
import { renderState } from "../src/popup/popup.js";
import type { PopupState } from "../src/shared/types.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");

function frameDoc(opts: { href: string; readyState: string; html?: string }): Document {
  const doc = new DOMParser().parseFromString(opts.html ?? "<p>frame text</p>", "text/html");
  Object.defineProperty(doc, "readyState", { value: opts.readyState });
  Object.defineProperty(doc, "location", { value: { href: opts.href } });
  return doc;
}

function frameEl(opts: {
  src?: string;
  srcdoc?: boolean;
  doc: Document | null;
}): HTMLIFrameElement {
  const attrs = new Map<string, string>();
  if (opts.src !== undefined) attrs.set("src", opts.src);
  if (opts.srcdoc) attrs.set("srcdoc", "<p>srcdoc</p>");
  return {
    contentDocument: opts.doc,
    getAttribute: (name: string) => attrs.get(name) ?? null,
    hasAttribute: (name: string) => attrs.has(name),
    ownerDocument: document,
  } as unknown as HTMLIFrameElement;
}

/** The exact mapping content.ts sends the SW, so the report is end-to-end. */
function reportFor(frames: HTMLIFrameElement[]) {
  const result = traverseIframes(document, {
    nodeIds: new Map(),
    preCollectedFrames: frames,
  });
  const boundaries = result.boundaries
    .filter(
      (b) =>
        (b.kind === "cross-origin-frame" && b.status === "inaccessible") ||
        (b.kind === "iframe" && b.status === "partial" && b.skipReason !== undefined)
    )
    .map((b) => ({
      ...(b.skipReason ? { skipReason: b.skipReason } : {}),
      ...(b.origin ? { origin: b.origin } : {}),
      ...(b.fixable !== undefined ? { fixable: b.fixable } : {}),
    }));
  const report = computeFrameCoverageReport({
    domFramesSeen: result.framesSeen,
    sameOriginFramesRead: result.framesFullyRead,
    inaccessibleBoundaries: boundaries,
    injectedSubframesScanned: [],
  });
  return { result, report };
}

const goodFrame = () =>
  frameEl({
    src: "https://example.com/inner",
    doc: frameDoc({
      href: "https://example.com/inner",
      readyState: "complete",
      html: "<p>good@test.com</p>",
    }),
  });

describe("hanging same-origin frame coverage", () => {
  it("hanging before commit (initial about:blank doc, src set, loading) is Partial with the frame in the denominator", () => {
    const hanging = frameEl({
      src: "https://example.com/hanging",
      doc: frameDoc({ href: "about:blank", readyState: "loading", html: "" }),
    });
    const { result, report } = reportFor([goodFrame(), hanging]);
    expect(result.framesSeen).toBe(2);
    expect(result.framesFullyRead).toBe(1);
    expect(
      result.boundaries.some(
        (b) => b.status === "partial" && b.skipReason === "frame-scan-timeout"
      )
    ).toBe(true);
    expect(report.complete).toBe(false);
    expect(report.framesFound).toBe(2);
    expect(report.framesScanned).toBe(1);
    expect(report.summaryLine).toBe("Partial — 1 frame not scanned (1/2 covered)");
  });

  it("lazy placeholder (about:blank doc, readyState complete, src not started) is Partial, never scanned", () => {
    const lazy = frameEl({
      src: "https://example.com/below-fold",
      doc: frameDoc({ href: "about:blank", readyState: "complete", html: "" }),
    });
    const { result, report } = reportFor([lazy]);
    expect(result.framesFullyRead).toBe(0);
    expect(report.complete).toBe(false);
    expect(report.summaryLine).toContain("Partial — 1 frame not scanned (0/1 covered)");
  });

  it("partial-body hang (committed, still parsing) is Partial but its readable text is still extracted", () => {
    const hanging = frameEl({
      src: "https://example.com/inner",
      doc: frameDoc({
        href: "https://example.com/inner",
        readyState: "interactive",
        html: "<p>partial@test.com</p>",
      }),
    });
    const { result, report } = reportFor([hanging]);
    expect(result.framesFullyRead).toBe(0);
    // Findings in the partial body must not be lost with the verdict.
    expect(result.frameDocuments.map((d) => d.combined).join("\n")).toContain(
      "partial@test.com"
    );
    expect(report.complete).toBe(false);
    expect(report.summaryLine).toBe("Partial — 1 frame not scanned (0/1 covered)");
  });

  it("srcdoc complete, intended about:blank, and redirected frames are scanned (no false Partial)", () => {
    const srcdoc = frameEl({
      srcdoc: true,
      doc: frameDoc({
        href: "about:srcdoc",
        readyState: "complete",
        html: "<p>srcdoc@test.com</p>",
      }),
    });
    const intendedBlank = frameEl({
      doc: frameDoc({
        href: "about:blank",
        readyState: "complete",
        html: "<p>blank@test.com</p>",
      }),
    });
    const redirected = frameEl({
      src: "https://example.com/old",
      doc: frameDoc({
        href: "https://example.com/new",
        readyState: "complete",
        html: "<p>moved@test.com</p>",
      }),
    });
    const { result, report } = reportFor([srcdoc, intendedBlank, redirected]);
    expect(result.framesSeen).toBe(3);
    expect(result.framesFullyRead).toBe(3);
    expect(report.complete).toBe(true);
    expect(report.summaryLine).toBe("All frames scanned (3/3)");
  });

  it("cross-origin hang is still Partial", () => {
    const crossOrigin = frameEl({
      src: "https://billing.partner.example/pay",
      doc: null,
    });
    const { result } = reportFor([crossOrigin]);
    const report = computeFrameCoverageReport({
      domFramesSeen: result.framesSeen,
      sameOriginFramesRead: result.framesFullyRead,
      inaccessibleBoundaries: result.boundaries.map((b) => ({
        skipReason: b.skipReason,
        origin: b.origin,
        fixable: b.fixable,
      })),
      injectedSubframesScanned: [
        {
          frameId: 42,
          isTopFrame: false,
          origin: "https://billing.partner.example",
          tiny: false,
          scanned: false,
          timedOut: true,
        },
      ],
    });
    expect(report.complete).toBe(false);
    expect(report.summaryLine).toBe("Partial — 1 frame not scanned (0/1 covered)");
    expect(report.framesSkipped[0].reason).toBe("frame-scan-timeout");
  });

  it("all frames complete reports All frames scanned with correct n/n", () => {
    const { report } = reportFor([goodFrame(), goodFrame()]);
    expect(report.complete).toBe(true);
    expect(report.summaryLine).toBe("All frames scanned (2/2)");
  });

  it("the same element reached twice (inventory + nested walk) is one frame, not a false Partial", () => {
    const frame = goodFrame();
    const { result, report } = reportFor([frame, frame]);
    expect(result.framesSeen).toBe(1);
    expect(report.summaryLine).toBe("All frames scanned (1/1)");
  });

  it("two elements hosting one document stay in the denominator (unaccounted forces Partial)", () => {
    const shared = frameDoc({
      href: "https://example.com/inner",
      readyState: "complete",
      html: "<p>shared@test.com</p>",
    });
    const a = frameEl({ src: "https://example.com/inner", doc: shared });
    const b = frameEl({ src: "https://example.com/inner", doc: shared });
    const { result, report } = reportFor([a, b]);
    expect(result.framesSeen).toBe(2);
    expect(result.framesFullyRead).toBe(1);
    expect(report.complete).toBe(false);
    expect(report.framesFound).toBe(2);
    expect(report.summaryLine).toContain("Partial");
  });

  it("content sends the observed denominator and fully-read count; SW barrier does not wait on not-loaded frames", () => {
    const content = read("src/content/content.ts");
    expect(content).toContain("const domFramesSeen = iframeResult.framesSeen;");
    expect(content).toContain("sameOriginFramesRead: iframeResult.framesFullyRead");
    const sw = read("src/service-worker/index.ts");
    expect(sw).toContain('b.skipReason !== "frame-scan-timeout"');
  });
});

describe("compact bar mid-scan (popup + side panel share this controller)", () => {
  it("shows no final frame verdict while scanning, then the real summary", async () => {
    document.body.innerHTML = `
      <p id="coverage-status"></p>
      <p id="coverage-deferred"></p>
      <p id="scan-coverage-statement"></p>
      <p id="coverage-windows-detail"></p>
      <div id="coverage-warnings-banner"><span id="coverage-warnings-findings-count"></span>
        <ul id="coverage-warnings-list"></ul></div>
      <div id="protection-compact-stats"></div>
      <div id="protection-compact-coverage"></div>
      <div id="excepted-count-note"></div>
      <div id="skipped-profiles-summary"></div>`;
    const base: PopupState = {
      mode: "local",
      scanning: true,
      scanned: true,
      truncated: false,
      visibleChars: 500,
      findings: [],
      consentRequired: false,
      coverageStatus: "FULLY_SCANNED",
      frameCoverage: {
        framesFound: 1,
        framesScanned: 1,
        framesSkippedCount: 0,
        complete: true,
        summaryLine: "All frames scanned (1/1)",
      },
    };
    renderState(base);
    await vi.waitFor(() => {
      const text = document.getElementById("protection-compact-coverage")?.textContent ?? "";
      expect(text).toContain("Scanning");
      expect(text).not.toContain("All frames scanned");
    });

    renderState({ ...base, scanning: false });
    await vi.waitFor(() => {
      expect(document.getElementById("protection-compact-coverage")?.textContent).toBe(
        "All frames scanned (1/1)"
      );
    });
  });
});
