// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateMessage } from "../src/shared/messages.js";
import { ALL_CATEGORIES } from "../src/shared/settings.js";
import type { WorkerMessage } from "../src/shared/types.js";

type ScanResultMessage = Extract<WorkerMessage, { type: "SCAN_RESULT" }>;
type Listener = (
  msg: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (r?: unknown) => void
) => boolean | void;

interface NameCandidate {
  candidateId?: string;
  value: string;
  source: string;
  start: number;
  end: number;
  confidence: number;
}

/**
 * A6 regression: Scan for Names "Add & Mask" on a table-cell candidate whose
 * value cannot be located in the extracted text segments (here the name is
 * split across inline elements, so no combined-text span exists) painted a
 * mask locally but never persisted. The promoted finding carried
 * startOffset/endOffset -1/-1, isFinding() rejected it, and
 * normalizeFindingArray() invalidated the ENTIRE SCAN_RESULT — so the
 * finding was never counted and was lost on popup reopen/rescan.
 */
describe("A6: Scan for Names Add & Mask persistence", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("promoted cell-only name persists in a valid SCAN_RESULT, is counted, and survives rescan", async () => {
    delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    const listeners: Listener[] = [];
    const sentMessages: WorkerMessage[] = [];
    const createdObservers: MutationObserver[] = [];
    const OrigMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class TrackedMutationObserver extends OrigMutationObserver {
      constructor(cb: MutationCallback) {
        super(cb);
        createdObservers.push(this);
      }
    } as typeof MutationObserver;

    const origGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function (): DOMRectList {
      const rect = {
        x: 10, y: 10, width: 100, height: 18,
        top: 10, left: 10, right: 110, bottom: 28, toJSON: () => ({}),
      } as DOMRect;
      const list = [rect] as unknown as DOMRectList & { item: (i: number) => DOMRect | null };
      list.item = (i: number) => (i === 0 ? rect : null);
      return list;
    };

    // Table-cell rect, mutable so the rescan phase can simulate the cell
    // scrolled above/left of the viewport (negative viewport coords).
    let cellRect = { x: 10, y: 40, width: 120, height: 20 };
    const origElementRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (): DOMRect {
      if (this.tagName === "TD") {
        return {
          ...cellRect,
          top: cellRect.y, left: cellRect.x,
          right: cellRect.x + cellRect.width, bottom: cellRect.y + cellRect.height,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origElementRect.call(this);
    };

    const prevChrome = (globalThis as Record<string, unknown>).chrome;
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        id: "test-extension-id",
        onMessage: {
          addListener(fn: Listener) { listeners.push(fn); },
          removeListener(fn: Listener) {
            const idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          },
        },
        sendMessage(msg: WorkerMessage) {
          sentMessages.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
      storage: {
        local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      },
    };

    cleanup = () => {
      for (const obs of createdObservers) obs.disconnect();
      globalThis.MutationObserver = OrigMutationObserver;
      Range.prototype.getClientRects = origGetClientRects;
      HTMLElement.prototype.getBoundingClientRect = origElementRect;
      (globalThis as Record<string, unknown>).chrome = prevChrome;
      delete (globalThis as Record<string, unknown>).__gwRedactionContentLoaded;
    };

    document.body.innerHTML = `
      <p>Patient SSN: 219-09-9999 verified.</p>
      <table>
        <tr><td>Patient</td><td><span>Car</span><span>los</span> <span>Tor</span><span>res</span></td></tr>
      </table>`;

    vi.resetModules();
    await import("../src/content/content.js");
    const handler = listeners[listeners.length - 1];
    expect(handler).toBeDefined();

    const call = (msg: unknown): Promise<unknown> =>
      new Promise((resolve) => {
        handler(msg, { id: "test-extension-id" } as chrome.runtime.MessageSender, resolve);
      });
    const scanResults = (): ScanResultMessage[] =>
      sentMessages.filter((m): m is ScanResultMessage => m.type === "SCAN_RESULT");

    await call({
      type: "SCAN_PAGE",
      requestId: "req-a6-1",
      sessionId: "sess-a6-1",
      mode: "local",
      settings: {
        enabledCategories: [...ALL_CATEGORIES],
        maxVisibleChars: 250_000,
        maxNodeChars: 20_000,
        maskPlaceholders: false,
        sessionTimeoutMs: 900_000,
      },
    });
    const initial = scanResults()[scanResults().length - 1];
    expect(initial).toBeDefined();
    expect(validateMessage(initial).ok).toBe(true);
    const initialCount = initial.findings.length;
    expect(initial.findings.some((f) => f.category === "ssn")).toBe(true);

    // Scan for Names: the split-across-elements cell name has no
    // combined-text span, so it arrives as a cell-only candidate (-1/-1).
    const namesResp = (await call({ type: "SCAN_FOR_NAMES_PASS" })) as {
      ok?: boolean;
      sessionId?: string;
      candidates?: NameCandidate[];
    };
    expect(namesResp.ok).toBe(true);
    const cellCandidate = (namesResp.candidates ?? []).find((c) => c.source === "table-cell");
    expect(cellCandidate).toBeDefined();
    expect(cellCandidate?.candidateId).toBeTruthy();
    expect(cellCandidate?.start).toBe(-1);
    expect(cellCandidate?.end).toBe(-1);

    // Add & Mask.
    const promoteResp = (await call({
      type: "PROMOTE_NAME_CANDIDATE",
      sessionId: namesResp.sessionId,
      candidateId: cellCandidate?.candidateId,
      start: cellCandidate?.start,
      end: cellCandidate?.end,
      confidence: cellCandidate?.confidence,
    })) as { ok?: boolean };
    expect(promoteResp.ok).toBe(true);

    // The emitted result must pass the worker's message validation (this is
    // what makes it persist in session / popup state and be counted), with
    // the promoted finding present, selected, and no negative offsets.
    const afterPromote = scanResults()[scanResults().length - 1];
    expect(afterPromote).not.toBe(initial);
    const validated = validateMessage(afterPromote);
    expect(validated.ok).toBe(true);
    expect(afterPromote.findings).toHaveLength(initialCount + 1);
    expect(afterPromote.stats.totalFindings).toBe(initialCount + 1);
    const promoted = afterPromote.findings.find((f) => f.nodeId === cellCandidate?.candidateId);
    expect(promoted).toBeDefined();
    expect(promoted?.category).toBe("possible_name");
    expect(promoted?.selected).toBe(true);
    expect(promoted?.startOffset).toBeGreaterThanOrEqual(0);
    expect(promoted?.endOffset).toBeGreaterThanOrEqual(promoted?.startOffset ?? 0);
    expect(promoted?.rects.length).toBeGreaterThan(0);

    // Re-running Scan for Names must not re-offer the promoted candidate.
    const namesResp2 = (await call({ type: "SCAN_FOR_NAMES_PASS" })) as {
      ok?: boolean;
      candidates?: NameCandidate[];
    };
    expect(namesResp2.ok).toBe(true);
    expect(
      (namesResp2.candidates ?? []).some((c) => c.candidateId === cellCandidate?.candidateId)
    ).toBe(false);

    // Mutation rescan with the cell scrolled out of the viewport (negative
    // rect): the promoted finding survives and the result still validates.
    cellRect = { x: -30, y: -50, width: 120, height: 20 };
    const div = document.createElement("div");
    div.textContent = "On-call doctor: dr.house@hospital.test";
    document.body.appendChild(div);

    await vi.waitFor(
      () => {
        const latest = scanResults()[scanResults().length - 1];
        expect(latest.findings.some((f) => f.category === "email")).toBe(true);
        expect(latest.findings.some((f) => f.nodeId === cellCandidate?.candidateId)).toBe(true);
        expect(validateMessage(latest).ok).toBe(true);
      },
      { timeout: 2500, interval: 40 }
    );
  });

  it("message validation still rejects negative finding offsets (gate not weakened)", () => {
    const result = validateMessage({
      type: "SCAN_RESULT",
      requestId: "req-a6-neg",
      sessionId: "sess-a6-neg",
      findings: [
        {
          id: "possible_name_tbl_0_0_1_promoted_x",
          category: "possible_name",
          confidence: 0.82,
          source: "local-rules",
          preview: "****** ******",
          nodeId: "tbl_0_0_1",
          startOffset: -1,
          endOffset: -1,
          rects: [{ x: 10, y: 40, width: 120, height: 20 }],
          selected: true,
        },
      ],
      stats: { visibleChars: 10, truncated: false },
    });
    expect(result.ok).toBe(false);
  });
});
