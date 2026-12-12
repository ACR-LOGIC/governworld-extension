// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { OVERLAY_ATTR } from "./extract.js";
import type { Rect } from "../shared/types.js";

/**
 * Non-destructive overlay layer for candidate highlights and applied masks.
 * Lives in a shadow root so page CSS cannot interfere and vice versa.
 * This only overlays pixels in the browser; it never modifies the page's DOM
 * or server state, and is always removed when the scan session ends.
 */

/**
 * One painted rectangle. Exported so callers describe overlays with a real type
 * rather than an inline literal that can drift from the one used here.
 */
export interface OverlayRect extends Rect {
  kind: "highlight" | "mask";
  label: string;
  /** When set, the mask block renders this label in white on top (e.g. [SSN]). */
  placeholder?: string;
  /**
   * Grouped mask unit (Item 3 parity): a wrapped occurrence paints one
   * sub-rect per line inside ONE overlay element, so visible mask units
   * equal selected findings instead of counting line fragments. The
   * item's own x/y/width/height is the union bounds of the sub-rects;
   * only the sub-rects are painted black, never the gap between lines.
   */
  subRects?: Rect[];
  /** Finding this mask unit belongs to, when it paints a scan finding. */
  findingId?: string;
}

export interface OverlayController {
  render(items: OverlayRect[]): void;
  setBlocking(blocking: boolean): void;
  clear(): void;
  destroy(): void;
  setRecalculator?(fn: () => OverlayRect[] | void): void;
  isConnected?(): boolean;
  getRenderedCount?(): number;
}

const HIGHLIGHT_COLOR = "rgba(255, 193, 7, 0.35)";
const HIGHLIGHT_BORDER = "2px solid rgba(255, 152, 0, 0.9)";
const MASK_COLOR = "#1a1a1a";
const MASK_BORDER = "1px solid #000";

/** Caps the longest placeholder so tiny spans degrade gracefully instead of overflowing. */
const MAX_PLACEHOLDER_WIDTH = 120;

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  pointer-events: none;
}
.gw-ov-layer {
  position: fixed;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.gw-ov-rect {
  position: absolute;
  box-sizing: border-box;
  pointer-events: none;
}
.gw-ov-rect[data-kind="mask"] {
  background-color: ${MASK_COLOR};
  border: ${MASK_BORDER};
}
.gw-ov-rect[data-kind="highlight"] {
  background-color: ${HIGHLIGHT_COLOR};
  border: ${HIGHLIGHT_BORDER};
  border-radius: 2px;
}
.gw-ov-layer[data-blocking="true"] > .gw-ov-rect[data-kind="mask"] {
  pointer-events: auto;
}
.gw-ov-rect.gw-ov-unit {
  background-color: transparent;
  border: none;
  pointer-events: none;
}
.gw-ov-sub {
  position: absolute;
  box-sizing: border-box;
  pointer-events: none;
  background-color: ${MASK_COLOR};
  border: ${MASK_BORDER};
}
.gw-ov-layer[data-blocking="true"] .gw-ov-sub {
  pointer-events: auto;
}
.gw-ov-rect[data-has-placeholder="true"],
.gw-ov-sub[data-has-placeholder="true"] {
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  white-space: nowrap;
  color: #fff;
  font-family: "Segoe UI", system-ui, sans-serif;
  font-weight: 600;
  font-size: 10px;
  line-height: 1;
  letter-spacing: 0.04em;
  text-align: center;
  text-transform: uppercase;
}
`;

export function createOverlay(
  root: Document,
  onRecalculate?: () => OverlayRect[] | void
): OverlayController {
  const existing = root.querySelector(`body > [${OVERLAY_ATTR}]`);
  if (existing) existing.remove();

  const host = root.createElement("div");
  host.setAttribute(OVERLAY_ATTR, "");
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483646",
    pointerEvents: "none",
  } as Partial<CSSStyleDeclaration>);

  const shadow = host.attachShadow({ mode: "closed" });
  const styleEl = root.createElement("style");
  styleEl.textContent = OVERLAY_STYLES;
  shadow.appendChild(styleEl);

  const layer = root.createElement("div");
  layer.className = "gw-ov-layer";
  layer.setAttribute("data-blocking", "false");
  shadow.appendChild(layer);

  let rects: OverlayRect[] = [];
  let blocking = false;
  let raf = 0;
  let destroyed = false;
  let recalculator: (() => OverlayRect[] | void) | undefined = onRecalculate;

  const applyStyle = (el: HTMLElement, rect: OverlayRect) => {
    el.className = "gw-ov-rect";
    el.style.left = `${rect.x}px`;
    el.style.top = `${rect.y}px`;
    el.style.width = `${rect.width}px`;
    el.style.height = `${rect.height}px`;
    el.setAttribute("data-kind", rect.kind);
    el.setAttribute("data-label", rect.label);
    if (rect.findingId) el.setAttribute("data-finding-id", rect.findingId);
    if (rect.subRects && rect.subRects.length > 1) {
      // One element per mask unit; sub-rects positioned relative to the
      // unit bounds so the group moves/removes as a single mask.
      el.classList.add("gw-ov-unit");
      rect.subRects.forEach((sub, i) => {
        const subEl = root.createElement("div");
        subEl.className = "gw-ov-sub";
        subEl.style.left = `${sub.x - rect.x}px`;
        subEl.style.top = `${sub.y - rect.y}px`;
        subEl.style.width = `${sub.width}px`;
        subEl.style.height = `${sub.height}px`;
        if (i === 0 && rect.kind === "mask" && rect.placeholder) {
          subEl.setAttribute("data-has-placeholder", "true");
          subEl.style.maxWidth = `${Math.max(sub.width, MAX_PLACEHOLDER_WIDTH)}px`;
          subEl.textContent = rect.placeholder;
        }
        el.appendChild(subEl);
      });
      return;
    }
    if (rect.kind === "mask" && rect.placeholder) {
      el.setAttribute("data-has-placeholder", "true");
      el.style.maxWidth = `${Math.max(rect.width, MAX_PLACEHOLDER_WIDTH)}px`;
      el.textContent = rect.placeholder;
    }
  };

  const paint = () => {
    if (destroyed) return;
    if (rects.length > 0 && !host.isConnected && root.body) {
      root.body.appendChild(host);
    }
    const vw = Math.max(
      1,
      root.defaultView?.innerWidth ||
        root.documentElement?.clientWidth ||
        (typeof window !== "undefined" ? window.innerWidth : 0) ||
        1024
    );
    const vh = Math.max(
      1,
      root.defaultView?.innerHeight ||
        root.documentElement?.clientHeight ||
        (typeof window !== "undefined" ? window.innerHeight : 0) ||
        768
    );
    const fragment = root.createDocumentFragment();
    for (const rect of rects) {
      if (
        !Number.isFinite(rect.x) ||
        !Number.isFinite(rect.y) ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height) ||
        rect.width <= 0 ||
        rect.height <= 0
      ) {
        continue;
      }
      if (rect.x + rect.width < 0 || rect.y + rect.height < 0 || rect.x > vw || rect.y > vh) {
        continue; // off-viewport; skip
      }
      const el = root.createElement("div");
      applyStyle(el, rect);
      fragment.appendChild(el);
    }
    layer.replaceChildren(fragment);
  };

  const schedulePaint = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      paint();
    });
  };

  const schedule = () => {
    if (rects.length === 0) return;
    schedulePaint();
  };

  const triggerRecalculate = () => {
    if (recalculator) {
      try {
        const updated = recalculator();
        if (Array.isArray(updated)) {
          rects = updated;
        }
      } catch {
        // Safe fallback if target nodes detached
      }
    }
  };

  const onScroll = () => {
    triggerRecalculate();
    schedule();
  };
  const onResize = () => {
    triggerRecalculate();
    schedule();
  };

  root.defaultView?.addEventListener("scroll", onScroll, { passive: true, capture: true });
  root.defaultView?.addEventListener("resize", onResize, { passive: true });

  const observer = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => {
        triggerRecalculate();
        schedule();
      })
    : null;
  observer?.observe(root.body);

  root.body.appendChild(host);

  return {
    render(items) {
      rects = items;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      paint();
    },
    setBlocking(value: boolean) {
      blocking = value;
      layer.setAttribute("data-blocking", value ? "true" : "false");
      paint();
    },
    setRecalculator(fn) {
      recalculator = fn;
    },
    isConnected() {
      return !destroyed && host.isConnected;
    },
    getRenderedCount() {
      return layer.childElementCount;
    },
    clear() {
      rects = [];
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      layer.replaceChildren();
    },
    destroy() {
      destroyed = true;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      root.defaultView?.removeEventListener("scroll", onScroll, true);
      root.defaultView?.removeEventListener("resize", onResize);
      observer?.disconnect();
      host.remove();
    },
  };
}