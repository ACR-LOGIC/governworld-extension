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
//   without allow-same-origin, about:blank/srcdoc). Never claims complete when any
//   frame was skipped.

import type { FrameSkipReason } from "../content/normalization/types.js";

const FRAME_MAP_PREFIX = "frames:";

export interface TrackedFrame {
  frameId: number;
  documentId?: string;
  isTopFrame: boolean;
  origin?: string;
  href?: string;
  tiny?: boolean;
  scanned?: boolean;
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
  message: unknown
): Promise<T> {
  return (await chrome.tabs.sendMessage(tabId, message, { frameId })) as T;
}

/**
 * Inject content.js across all frames the extension has permission to reach in `tabId`,
 * falling back to top-frame injection if `allFrames` is unsupported in a minimal host.
 * Returns the list of frames where injection succeeded (with frameId + documentId).
 */
export async function injectContentScriptAllFrames(tabId: number): Promise<TrackedFrame[]> {
  let results: Array<{ frameId?: number; documentId?: string }> | undefined;
  try {
    const raw = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["content.js"],
    });
    if (Array.isArray(raw)) {
      results = raw as Array<{ frameId?: number; documentId?: string }>;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Only retry without allFrames if the host rejected the allFrames parameter itself;
    // permission/scheme errors (e.g. file:// access denied) must fail fast without a duplicate call.
    if (!/allFrames|invalid.*target/i.test(msg)) {
      throw err;
    }
    const raw = await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"],
    });
    if (Array.isArray(raw)) {
      results = raw as Array<{ frameId?: number; documentId?: string }>;
    }
  }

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
  frames: TrackedFrame[]
): Promise<TrackedFrame[]> {
  const probed: TrackedFrame[] = [];
  for (const frame of frames) {
    try {
      const resp = (await sendToFrame<{
        ok?: boolean;
        isTopFrame?: boolean;
        href?: string;
        origin?: string;
        tiny?: boolean;
      }>(tabId, frame.frameId, { type: "PING" })) ?? {};
      if (resp.ok) {
        probed.push({
          ...frame,
          isTopFrame: resp.isTopFrame ?? frame.frameId === 0,
          ...(typeof resp.href === "string" ? { href: resp.href } : {}),
          ...(typeof resp.origin === "string" ? { origin: resp.origin } : {}),
          tiny: resp.tiny === true,
          scanned: false,
        });
      }
    } catch {
      // Frame navigated away or became unreachable
    }
  }
  await saveTabFrameMap(tabId, probed);
  return probed;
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
  const scannedOrigins = new Set(
    input.injectedSubframesScanned
      .filter((f) => !f.isTopFrame && !f.tiny && f.scanned === true && typeof f.origin === "string")
      .map((f) => f.origin!)
  );

  // Count how many inaccessible cross-origin boundaries were actually covered by SW frame injection
  let coveredByInjection = 0;
  const framesSkipped: SkippedFrameEntry[] = [];

  for (const boundary of input.inaccessibleBoundaries) {
    const reason: FrameSkipReason = boundary.skipReason ?? "cross-origin-no-permission";
    if (reason === "cross-origin-no-permission" && boundary.origin && scannedOrigins.has(boundary.origin)) {
      coveredByInjection += 1;
      continue;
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
