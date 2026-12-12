// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { CanonicalDocument, CanonicalSegment, BoundaryInfo } from "./types.js";
import { buildCanonicalDocument } from "./canonical.js";
import { getAccessibleShadowRoot } from "./shadow.js";

export interface IframeTraversalResult {
  frameDocuments: CanonicalDocument[];
  boundaries: BoundaryInfo[];
  /**
   * Every frame element reached, including cross-origin and not-yet-navigated
   * ones. Coverage needs the total to know what went unread; a page whose
   * framesPresent exceeds the readable count must not report complete.
   */
  framesSeen: number;
  /**
   * Frames whose document had finished loading when read. A hanging frame's
   * partial text is still extracted into `frameDocuments` (findings in it
   * must not be lost), but it is NOT counted here: coverage denominators
   * use this, so a frame that never finished loading can never be reported
   * as scanned.
   */
  framesFullyRead: number;
}

/**
 * Depth cap for frame recursion. Frames nest arbitrarily deep in principle; the
 * cap is what stops a self-referencing or pathological frame tree from
 * hanging the scan.
 */
const MAX_FRAME_DEPTH = 10;

/**
 * Every IFRAME/FRAME in this tree, descending into open *and* closed shadow
 * roots. A frame hosted by a web component is not in `querySelectorAll`, and
 * a frame inside another frame is not in the caller's tree at all — both were
 * invisible to the previous implementation, which read only the top level.
 */
function collectFrames(node: Node, out: HTMLIFrameElement[], depth = 0): void {
  if (depth > MAX_FRAME_DEPTH) return;

  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
        out.push(el as HTMLIFrameElement);
      }
      const shadow = getAccessibleShadowRoot(el);
      if (shadow) collectFrames(shadow, out, depth + 1);
    }
    collectFrames(child, out, depth + 1);
  }
}

/**
 * Extract every same-origin frame reachable from `root`, at any nesting depth
 * and through shadow roots, into a flat list.
 *
 * Flat rather than a tree: the caller concatenates each entry's `combined`
 * into one scan string, so a frame inside a frame is just another entry. Each
 * document therefore carries only its own text and its own fully-qualified
 * segment ids, which is what makes the concatenation offsets correct.
 */
export function traverseIframes(
  root: Document | Element | ShadowRoot,
  options: {
    maxVisibleChars?: number;
    maxNodeChars?: number;
    nodeIds: Map<string, Node>;
    preCollectedFrames?: HTMLIFrameElement[];
  }
): IframeTraversalResult {
  const frameDocuments: CanonicalDocument[] = [];
  const boundaries: BoundaryInfo[] = [];

  // A frame can be reachable twice (a SPA reusing a node, or the same document
  // hosted under two elements). Extracting it twice would duplicate its text
  // and double every finding inside it.
  const visited = new Set<Document>();
  // The same ELEMENT can also be reached twice: the inventory pass
  // pre-collects nested same-origin frames, and walking the parent frame's
  // document collects them again. That is one frame, not two — counting it
  // twice would inflate the coverage denominator and force a false Partial
  // on every nested-frame page. Two DIFFERENT elements hosting one document
  // still count as two seen frames (one read, one unaccounted → Partial).
  const visitedElements = new Set<HTMLIFrameElement>();
  let framesSeen = 0;
  let framesFullyRead = 0;

  const walk = (container: Document | Element | ShadowRoot, depth: number, idPrefix: string): void => {
    if (depth > MAX_FRAME_DEPTH) return;

    const frames: HTMLIFrameElement[] = [];
    if (depth === 0 && options.preCollectedFrames) {
      frames.push(...options.preCollectedFrames);
    } else {
      collectFrames(container, frames, depth);
    }

    for (const el of frames) {
      if (visitedElements.has(el)) continue;
      visitedElements.add(el);
      framesSeen++;
      let frameDoc: Document | null = null;
      try {
        frameDoc = el.contentDocument;
      } catch {
        frameDoc = null;
      }

      // `contentDocument` is null for a cross-origin frame, a sandboxed frame
      // without allow-same-origin, or an unnavigated about:blank/srcdoc frame.
      // Classify the exact reason so coverage reporting is honest about what
      // is fixable (host permission / match_origin_as_fallback) vs unfixable
      // (sandbox without allow-same-origin).
      if (!frameDoc) {
        const meta = classifyInaccessibleIframe(el);
        boundaries.push({
          kind: "cross-origin-frame",
          status: "inaccessible",
          nodeId: `iframe_boundary_${boundaries.length}`,
          frameId: `${idPrefix}frame_${frameDocuments.length}`,
          skipReason: meta.skipReason,
          ...(meta.origin ? { origin: meta.origin } : {}),
          fixable: meta.fixable,
        });
        continue;
      }
      if (visited.has(frameDoc)) continue;
      visited.add(frameDoc);

      const frameId = `${idPrefix}frame_${frameDocuments.length}`;
      const segmentPrefix = `${frameId}_`;
      const frameNodeIds = new Map<string, Node>();

      const canonical = buildCanonicalDocument({
        root: frameDoc,
        sourceKind: "web-dom",
        maxVisibleChars: options.maxVisibleChars,
        maxNodeChars: options.maxNodeChars,
        nodeIds: frameNodeIds,
      });

      frameNodeIds.forEach((node, id) => {
        options.nodeIds.set(`${segmentPrefix}${id}`, node);
      });

      const segments: CanonicalSegment[] = canonical.segments.map((seg) => ({
        ...seg,
        frameId,
        nodeId: `${segmentPrefix}${seg.nodeId}`,
      }));

      // A readable document is not a finished one. A same-origin frame
      // hanging before commit exposes its initial about:blank document, and
      // one hanging after commit exposes a partial body — both used to be
      // counted "complete", reporting "All frames scanned (1/1)" over a
      // frame nobody read. The partial text above is still extracted (its
      // findings count), but the boundary is partial/timeout so coverage
      // forces Partial with this frame in the denominator.
      if (isFrameDocumentFullyLoaded(el, frameDoc)) {
        framesFullyRead++;
        boundaries.push({
          kind: "iframe",
          status: "complete",
          nodeId: `iframe_boundary_${boundaries.length}`,
          frameId,
        });
      } else {
        const origin = frameSrcOrigin(el);
        boundaries.push({
          kind: "iframe",
          status: "partial",
          nodeId: `iframe_boundary_${boundaries.length}`,
          frameId,
          skipReason: "frame-scan-timeout",
          ...(origin ? { origin } : {}),
          fixable: true,
        });
      }

      frameDocuments.push({
        ...canonical,
        segments,
        boundaries: [],
      });

      // Nested frames follow this one in the flat list, so the caller sees a
      // consistent depth-first order and each entry stays independently
      // extractable.
      walk(frameDoc, depth + 1, segmentPrefix);
    }
  };

  walk(root instanceof Document ? root : root.ownerDocument ?? root, 0, "");

  return { frameDocuments, boundaries, framesSeen, framesFullyRead };
}

/**
 * True only when the frame's document is the finished document the frame was
 * meant to show:
 * - `readyState` must be "complete" (a partial body still parsing is a hang
 *   or a slow load, never a finished read);
 * - a frame with a real `src` whose document is still the initial
 *   about:blank/about:srcdoc placeholder has not committed its navigation
 *   (hanging before commit, or lazy-loaded and not started) — the empty
 *   placeholder must not pass as the frame's content.
 * Legitimate placeholders stay complete: srcdoc frames, no-src/about:/
 * javascript: frames whose readable document IS the intended content.
 * A committed navigation that landed on a different real URL (redirect,
 * script navigation) is complete — only the placeholder mismatch is a lie.
 */
export function isFrameDocumentFullyLoaded(
  iframe: HTMLIFrameElement,
  frameDoc: Document
): boolean {
  if (frameDoc.readyState !== "complete") return false;
  if (iframe.hasAttribute("srcdoc")) return true;
  const rawSrc = (iframe.getAttribute("src") || "").trim().toLowerCase();
  if (
    rawSrc === "" ||
    rawSrc.startsWith("about:") ||
    rawSrc.startsWith("javascript:") ||
    rawSrc.startsWith("data:") ||
    rawSrc.startsWith("vbscript:")
  ) {
    return true;
  }
  let docHref = "";
  try {
    docHref = frameDoc.location?.href || frameDoc.URL || "";
  } catch {
    docHref = "";
  }
  const normalized = docHref.trim().toLowerCase();
  return normalized !== "" && normalized !== "about:blank" && normalized !== "about:srcdoc";
}

function frameSrcOrigin(iframe: HTMLIFrameElement): string | undefined {
  const rawSrc = (iframe.getAttribute("src") || "").trim();
  if (!rawSrc) return undefined;
  try {
    const parsed = new URL(rawSrc, iframe.ownerDocument?.location?.href || "https://localhost");
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export function isFrameAccessible(iframe: HTMLIFrameElement): boolean {
  try {
    return iframe.contentDocument !== null;
  } catch {
    return false;
  }
}

export function classifyInaccessibleIframe(iframe: HTMLIFrameElement): {
  skipReason: "cross-origin-no-permission" | "sandboxed-no-same-origin" | "about-blank-or-srcdoc";
  origin?: string;
  fixable: boolean;
} {
  if (iframe.hasAttribute("sandbox")) {
    const tokens = (iframe.getAttribute("sandbox") || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!tokens.includes("allow-same-origin")) {
      return { skipReason: "sandboxed-no-same-origin", fixable: false };
    }
  }
  const rawSrc = (iframe.getAttribute("src") || "").trim();
  if (
    iframe.hasAttribute("srcdoc") ||
    rawSrc === "" ||
    rawSrc.toLowerCase().startsWith("about:") ||
    rawSrc.toLowerCase().startsWith("blob:")
  ) {
    return { skipReason: "about-blank-or-srcdoc", fixable: true };
  }
  try {
    const parsed = new URL(rawSrc, iframe.ownerDocument?.location?.href || "https://localhost");
    return {
      skipReason: "cross-origin-no-permission",
      origin: parsed.origin,
      fixable: true,
    };
  } catch {
    return { skipReason: "cross-origin-no-permission", fixable: true };
  }
}