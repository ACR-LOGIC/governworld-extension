// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 6: Multi-frame injection, frameId-addressed routing, and honest frame coverage.
//
// Invariants:
// - Cross-origin iframes can only be scanned by injecting content.js into the frame
//   itself (allFrames: true + host permission for the frame origin), never by reading
//   iframe.contentDocument from the top frame.
// - Every SW -> frame message targets an explicit { frameId } (never broadcast when
//   addressing a specific frame).
// - Frame maps live in chrome.storage.session so SW termination does not lose them.
// - Coverage reporting counts framesFound, framesScanned, and framesSkipped with
//   explicit reasons (cross-origin — no host permission for <origin>, sandboxed
//   without allow-same-origin, about:blank/srcdoc, frame scan timeout). Never
//   claims complete when any frame was skipped.
// - A7: every frame operation is bounded. A slow frame gets the full barrier
//   window to become reachable and answer; a hanging frame can only consume
//   that window, after which the scan finalizes partial with whatever frames
//   (always including the top frame) already answered. No frame operation may
//   stall a scan until the 60s whole-scan timeout discards every finding.

import type { FrameSkipReason } from "../content/normalization/types.js";

const FRAME_MAP_PREFIX = "frames:";

/** Bound on one all-frames injection attempt (a hanging frame must not stall it). */
export const FRAME_INJECT_TIMEOUT_MS = 4_000;
/** Bound on one frame PING probe; probes run in parallel, so this is per frame. */
export const FRAME_PROBE_TIMEOUT_MS = 2_000;
/**
 * Total completion-barrier window after the top frame reports inaccessible
 * iframes: discovery (inject + probe) and child scans retry inside this
 * window, then the scan finalizes — complete only if every needed child
 * answered, otherwise honestly partial with the findings already collected.
 */
export const FRAME_SCAN_BARRIER_TIMEOUT_MS = 6_000;
/** Pause between barrier discovery retries while a frame is still loading. */
export const FRAME_BARRIER_RETRY_MS = 500;

export class FrameTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = "FrameTimeoutError";
  }
}

/**
 * Race a frame operation against a hard bound. The underlying Chrome call is
 * not cancellable, but its late settlement is observed by the race handlers,
 * so it can neither stall the caller nor surface as an unhandled rejection.
 */
export async function withFrameTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new FrameTimeoutError(label, Math.max(0, timeoutMs));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new FrameTimeoutError(label, timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface TrackedFrame {
  frameId: number;
  documentId?: string;
  isTopFrame: boolean;
  origin?: string;
  href?: string;
  tiny?: boolean;
  scanned?: boolean;
  /** Probe/dispatch could not reach the frame (still loading, navigated, or hung). */
  unreachable?: boolean;
  /** The frame was expected to answer a scan but the barrier window expired first. */
  timedOut?: boolean;
}

export interface SkippedFrameEntry {
  reason: FrameSkipReason;
  origin?: string;
  fixable: boolean;
  label: string;
}

export interface FrameCoverageReport {
  framesFound: number;
  framesScanned: number;
  framesSkipped: SkippedFrameEntry[];
  complete: boolean;
  summaryLine: string;
}

export function frameMapKey(tabId: number): string {
  return `${FRAME_MAP_PREFIX}${tabId}`;
}

export async function saveTabFrameMap(tabId: number, frames: TrackedFrame[]): Promise<void> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.session?.set) {
      await chrome.storage.session.set({ [frameMapKey(tabId)]: frames });
    }
  } catch {
    // Best-effort session persistence
  }
}

/**
 * Forget every tracked frame for a tab. A new scan session must start
 * from an empty map: a scanned frame left over from a previous page/scan
 * would otherwise cover a hanging same-origin frame in the new scan and
 * resurrect a false "All frames scanned".
 */
export async function clearTabFrameMap(tabId: number): Promise<void> {
  await saveTabFrameMap(tabId, []);
}

export async function loadTabFrameMap(tabId: number): Promise<TrackedFrame[]> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.session?.get) {
      const key = frameMapKey(tabId);
      const raw = await chrome.storage.session.get(key);
      // eslint-disable-next-line security/detect-object-injection
      const arr = raw[key];
      if (Array.isArray(arr)) return arr as TrackedFrame[];
    }
  } catch {
    // ignore
  }
  return [];
}

/**
 * Send a message to a specific frame inside a tab using { frameId }.
 * Addressing by frameId prevents broadcast races where the first responder wins.
 */
export async function sendToFrame<T = unknown>(
  tabId: number,
  frameId: number,
  message: unknown,
  timeoutMs?: number
): Promise<T> {
  const operation = chrome.tabs.sendMessage(tabId, message, { frameId }) as Promise<T>;
  return timeoutMs === undefined
    ? await operation
    : await withFrameTimeout(operation, timeoutMs, `Message to frame ${frameId}`);
}

/**
 * Inject content.js across all frames the extension has permission to reach in `tabId`,
 * falling back to top-frame injection if `allFrames` is unsupported in a minimal host.
 * Returns the list of frames where injection succeeded (with frameId + documentId).
 */
export async function injectContentScriptAllFrames(
  tabId: number,
  timeoutMs: number = FRAME_INJECT_TIMEOUT_MS
): Promise<TrackedFrame[]> {
  let results: Array<{ frameId?: number; documentId?: string }> | undefined;
  try {
    const raw = await withFrameTimeout(
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["content.js"],
      }),
      timeoutMs,
      "All-frames content-script injection"
    );
    if (Array.isArray(raw)) {
      results = raw as Array<{ frameId?: number; documentId?: string }>;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Retry top-frame-only when the host rejected allFrames itself, or when a
    // hanging subframe consumed the injection bound: the top frame must still
    // become scannable so its findings are never held hostage by one frame.
    // Permission/scheme errors (e.g. file:// access denied) fail fast.
    if (!(err instanceof FrameTimeoutError) && !/allFrames|invalid.*target/i.test(msg)) {
      throw err;
    }
    const raw = await withFrameTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"],
      }),
      timeoutMs,
      "Top-frame content-script injection"
    );
    if (Array.isArray(raw)) {
      results = raw as Array<{ frameId?: number; documentId?: string }>;
    }
  }

  // Best-effort MAIN-world closed-shadow recorder for roots created after
  // injection (SPA navigation). Pre-existing roots stay unmarked; Chromium
  // scans those via chrome.dom regardless. Unsupported world = no-op.
  try {
    await withFrameTimeout(
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["main-world-shadow-recorder.js"],
        world: "MAIN",
      } as Parameters<typeof chrome.scripting.executeScript>[0]),
      timeoutMs,
      "MAIN-world recorder injection"
    );
  } catch { /* recorder unsupported here */ }

  const frames: TrackedFrame[] = [];
  const seenIds = new Set<number>();
  if (results && results.length > 0) {
    for (const r of results) {
      const fid = typeof r.frameId === "number" ? r.frameId : 0;
      if (seenIds.has(fid)) continue;
      seenIds.add(fid);
      frames.push({
        frameId: fid,
        ...(typeof r.documentId === "string" ? { documentId: r.documentId } : {}),
        isTopFrame: fid === 0,
      });
    }
  } else {
    frames.push({ frameId: 0, isTopFrame: true });
  }

  await saveTabFrameMap(tabId, frames);
  return frames;
}

/**
 * Probe each injected frame with PING ({ frameId }) to collect its origin/href
 * and filter out 1x1 tracking frames.
 */
export async function probeInjectedFrames(
  tabId: number,
  frames: TrackedFrame[],
  timeoutMs: number = FRAME_PROBE_TIMEOUT_MS
): Promise<TrackedFrame[]> {
  // Parallel and individually bounded: sequential unbounded PINGs let one
  // hanging frame stall the whole scan, and silently dropping a frame that
  // had not finished loading made the scan finalize "complete" without it.
  // Unreachable frames are retained (scanned: false) so the barrier can retry
  // them and coverage can report them instead of forgetting they exist.
  const probed = await Promise.all(
    frames.map(async (frame): Promise<TrackedFrame> => {
      try {
        const resp = (await sendToFrame<{
          ok?: boolean;
          isTopFrame?: boolean;
          href?: string;
          origin?: string;
          tiny?: boolean;
        }>(tabId, frame.frameId, { type: "PING" }, timeoutMs)) ?? {};
        if (!resp.ok) {
          return { ...frame, scanned: false, unreachable: true };
        }
        return {
          ...frame,
          isTopFrame: resp.isTopFrame ?? frame.frameId === 0,
          ...(typeof resp.href === "string" ? { href: resp.href } : {}),
          ...(typeof resp.origin === "string" ? { origin: resp.origin } : {}),
          tiny: resp.tiny === true,
          scanned: false,
          unreachable: false,
        };
      } catch (err) {
        return {
          ...frame,
          scanned: false,
          unreachable: true,
          ...(err instanceof FrameTimeoutError ? { timedOut: true } : {}),
        };
      }
    })
  );
  await saveTabFrameMap(tabId, probed);
  return probed;
}

export interface FrameScanBarrierOptions {
  /** Child-frame results required before the scan may call itself complete. */
  neededChildResults: number;
  timeoutMs?: number;
  retryMs?: number;
  /**
   * One discovery attempt (inject + probe), returning candidate child frames.
   * Called again while needed frames are undiscovered or a dispatch failed —
   * a slow frame that was absent/unreachable on the first attempt gets the
   * whole barrier window to appear. Receives the remaining barrier budget.
   */
  discover: (remainingMs: number) => Promise<TrackedFrame[]>;
  /**
   * Start one child scan. The promise settles when the child acknowledges
   * (for SCAN_PAGE that is after it scans); the barrier never awaits it
   * inline, it only watches for rejection so a failed dispatch is retried.
   */
  dispatch: (frame: TrackedFrame, remainingMs: number) => Promise<unknown>;
  /** Frame ids whose SCAN_RESULT has been received so far (live view). */
  receivedFrameIds: () => ReadonlySet<number>;
  /** Abort the barrier early (e.g. a newer scan superseded this session). */
  shouldStop?: () => boolean;
  onDiscovered?: (frames: TrackedFrame[]) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface FrameScanBarrierResult {
  /** True only when every needed child answered inside the window. */
  complete: boolean;
  timedOut: boolean;
  neededChildResults: number;
  receivedChildResults: number;
  dispatchedFrameIds: number[];
  discoveredFrameIds: number[];
  elapsedMs: number;
}

/**
 * Completion barrier for cross-origin subframe scans (A7).
 *
 * Before this, completion was decided by whichever frames happened to be
 * reachable on the first inject/probe attempt: a slow frame was dropped and
 * the scan finalized without it (~543ms "complete", finding lost), while a
 * hanging frame blocked the unbounded probe so nothing finalized until the
 * 60s whole-scan timeout discarded even the top frame's findings.
 *
 * The barrier instead waits a bounded window, retrying discovery/dispatch
 * for frames that are still loading, and always returns by the deadline so
 * the caller can finalize with whatever answered — partial, never zero
 * because one frame hung.
 */
export async function runFrameScanBarrier(
  options: FrameScanBarrierOptions
): Promise<FrameScanBarrierResult> {
  const timeoutMs = options.timeoutMs ?? FRAME_SCAN_BARRIER_TIMEOUT_MS;
  const retryMs = options.retryMs ?? FRAME_BARRIER_RETRY_MS;
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  const needed = Math.max(0, options.neededChildResults);
  const dispatched = new Map<number, "pending" | "failed" | "done">();
  const discovered = new Set<number>();

  const receivedChildResults = (): number =>
    [...options.receivedFrameIds()].filter((fid) => fid > 0).length;
  const isSatisfied = (): boolean => {
    if (receivedChildResults() < needed) return false;
    // Every frame we actually dispatched to must also have answered; an
    // extra discovered frame may hold findings the boundary count missed.
    const received = options.receivedFrameIds();
    return [...dispatched.keys()].every((fid) => received.has(fid));
  };
  const result = (complete: boolean): FrameScanBarrierResult => ({
    complete,
    timedOut: !complete,
    neededChildResults: needed,
    receivedChildResults: receivedChildResults(),
    dispatchedFrameIds: [...dispatched.keys()],
    discoveredFrameIds: [...discovered],
    elapsedMs: Math.max(0, now() - startedAt),
  });

  if (needed === 0) return result(true);

  while (now() < deadline && !(options.shouldStop?.() ?? false)) {
    if (isSatisfied()) return result(true);

    const received = options.receivedFrameIds();
    const pendingCount = [...dispatched.entries()].filter(
      ([fid, state]) => state === "pending" && !received.has(fid)
    ).length;
    const hasFailedDispatch = [...dispatched.entries()].some(
      ([fid, state]) => state === "failed" && !received.has(fid)
    );
    // Rediscover only when more frames are needed than are already in
    // flight, or a dispatch failed (frame was still loading): re-injecting
    // on every poll while scans run would churn the page for nothing.
    const needsDiscovery =
      hasFailedDispatch || receivedChildResults() + pendingCount < needed;

    if (needsDiscovery) {
      const remainingMs = Math.max(0, deadline - now());
      let frames: TrackedFrame[] = [];
      try {
        frames = await withFrameTimeout(
          options.discover(remainingMs),
          remainingMs,
          "Frame discovery"
        );
      } catch {
        frames = [];
      }
      if (options.shouldStop?.() ?? false) break;
      options.onDiscovered?.(frames);
      for (const frame of frames) {
        if (frame.frameId <= 0 || frame.isTopFrame || frame.tiny) continue;
        discovered.add(frame.frameId);
        if (received.has(frame.frameId)) continue;
        const state = dispatched.get(frame.frameId);
        if (state === "pending" || state === "done") continue;
        dispatched.set(frame.frameId, "pending");
        const dispatchRemainingMs = Math.max(0, deadline - now());
        void (async () => {
          try {
            await options.dispatch(frame, dispatchRemainingMs);
            if (dispatched.get(frame.frameId) === "pending") {
              dispatched.set(frame.frameId, "done");
            }
          } catch {
            if (dispatched.get(frame.frameId) === "pending") {
              dispatched.set(frame.frameId, "failed");
            }
          }
        })();
      }
      if (isSatisfied()) return result(true);
    }

    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(retryMs, remainingMs));
  }

  return result(isSatisfied());
}

export function describeSkipReason(reason: FrameSkipReason, origin?: string): { label: string; fixable: boolean } {
  switch (reason) {
    case "cross-origin-no-permission":
      return {
        label: origin
          ? `Cross-origin frame (${origin}) — no host permission (grant site access to scan)`
          : "Cross-origin frame — no host permission (grant site access to scan)",
        fixable: true,
      };
    case "sandboxed-no-same-origin":
      return {
        label: "Sandboxed iframe without allow-same-origin — browser blocks content-script injection",
        fixable: false,
      };
    case "about-blank-or-srcdoc":
      return {
        label: "Unnavigated about:blank or srcdoc iframe — requires match_origin_as_fallback",
        fixable: true,
      };
    case "frame-scan-timeout":
      return {
        label: origin
          ? `Frame (${origin}) did not finish scanning in time — coverage is partial, scan again`
          : "Frame did not finish scanning in time — coverage is partial, scan again",
        fixable: true,
      };
  }
}

/**
 * Compute an honest frame coverage report by reconciling every discovered iframe
 * against the frames actually scanned (same-origin DOM traversal + injected cross-origin subframes).
 */
export function computeFrameCoverageReport(input: {
  /** Total iframe elements observed in the top document (+ nested same-origin frames). */
  domFramesSeen: number;
  /** Same-origin frames whose DOM was extracted directly by the top frame. */
  sameOriginFramesRead: number;
  /** Inaccessible iframe boundaries reported by top-frame DOM traversal. */
  inaccessibleBoundaries: Array<{
    skipReason?: FrameSkipReason;
    origin?: string;
    fixable?: boolean;
  }>;
  /** Non-tiny cross-origin subframes successfully injected and scanned by the SW via frameId. */
  injectedSubframesScanned: TrackedFrame[];
}): FrameCoverageReport {
  // Per-frame accounting, never per-origin sets: two iframes can share an
  // origin, and one scanned frame must not "cover" a hanging same-origin
  // sibling. Each scanned frame covers exactly one boundary, consumed
  // from a multiset keyed by origin (Dec 11 blocker: the origin-set match
  // reported "All frames scanned (2/2)" with one frame timed out).
  const countByOrigin = (frames: TrackedFrame[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const f of frames) {
      if (typeof f.origin !== "string") continue;
      counts.set(f.origin, (counts.get(f.origin) ?? 0) + 1);
    }
    return counts;
  };
  const consume = (counts: Map<string, number>, origin: string): boolean => {
    const available = counts.get(origin) ?? 0;
    if (available <= 0) return false;
    counts.set(origin, available - 1);
    return true;
  };
  const scannedByOrigin = countByOrigin(
    input.injectedSubframesScanned.filter(
      (f) => !f.isTopFrame && !f.tiny && f.scanned === true
    )
  );
  // Frames the barrier gave up on: their boundary is a timeout, not a
  // permission problem, and must be labelled as such (partial, retryable).
  const timedOutByOrigin = countByOrigin(
    input.injectedSubframesScanned.filter(
      (f) => !f.isTopFrame && f.timedOut === true && f.scanned !== true
    )
  );

  // Count how many inaccessible cross-origin boundaries were actually covered by SW frame injection
  let coveredByInjection = 0;
  const framesSkipped: SkippedFrameEntry[] = [];

  for (const boundary of input.inaccessibleBoundaries) {
    let reason: FrameSkipReason = boundary.skipReason ?? "cross-origin-no-permission";
    if (
      reason === "cross-origin-no-permission" &&
      boundary.origin &&
      consume(scannedByOrigin, boundary.origin)
    ) {
      coveredByInjection += 1;
      continue;
    }
    if (boundary.origin && consume(timedOutByOrigin, boundary.origin)) {
      reason = "frame-scan-timeout";
    }
    const desc = describeSkipReason(reason, boundary.origin);
    framesSkipped.push({
      reason,
      ...(boundary.origin ? { origin: boundary.origin } : {}),
      fixable: boundary.fixable ?? desc.fixable,
      label: desc.label,
    });
  }

  const framesFound = Math.max(
    input.domFramesSeen,
    input.sameOriginFramesRead + coveredByInjection + framesSkipped.length
  );
  const framesScanned = Math.min(framesFound, input.sameOriginFramesRead + coveredByInjection);
  // Frames the DOM saw but no boundary/scanned frame accounts for are
  // skipped frames, named as such: scanned + skipped === found always,
  // so the summary can never read "Partial — 0 frames not scanned" and
  // an unaccounted frame can never hide inside a "complete" verdict.
  const unaccounted = framesFound - framesScanned - framesSkipped.length;
  for (let i = 0; i < unaccounted; i++) {
    const desc = describeSkipReason("frame-scan-timeout");
    framesSkipped.push({ reason: "frame-scan-timeout", fixable: desc.fixable, label: desc.label });
  }
  const complete = framesSkipped.length === 0 && framesScanned === framesFound;

  const summaryLine =
    framesFound === 0
      ? "Full page scanned (no embedded frames)"
      : complete
        ? `All frames scanned (${framesScanned}/${framesFound})`
        : `Partial — ${framesSkipped.length} frame${framesSkipped.length === 1 ? "" : "s"} not scanned (${framesScanned}/${framesFound} covered)`;

  return {
    framesFound,
    framesScanned,
    framesSkipped,
    complete,
    summaryLine,
  };
}
