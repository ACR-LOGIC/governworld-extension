// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { OverlayRect } from "./overlay.js";
import type { ManualRedactLabels, Rect } from "../shared/types.js";

/**
 * Manual live redaction ("custom editing"): the user draws cover boxes over
 * anything on the page — a picture, a name, a chart — and clicks Apply.
 *
 * Privacy contract (Dec 11 spec): covers live ONLY in this in-memory
 * controller for the lifetime of the current document. Nothing here is
 * written to storage, sent to the service worker, recorded in the audit
 * log, or visible to an administrator. Reload, navigation, or closing the
 * tab destroys the document and every cover with it. Covers are labelled
 * as manual covers, never as scan findings, and never enter finding counts.
 *
 * Positioning: each cover is stored in document coordinates and, when the
 * content under it can be identified, anchored to that element with a
 * relative offset. Scrolling moves the cover with the page; resize/layout
 * shifts move it with its anchor element. If the anchor leaves the DOM,
 * the document coordinates remain as the fallback.
 */

export const MANUAL_COVER_ATTR = "data-gw-manual-redact";
const MAX_MANUAL_COVERS = 200;
const MIN_COVER_SIZE = 8;

export interface ManualCover {
  id: string;
  /** Document-coordinate rectangle captured when the cover was drawn. */
  docRect: Rect;
  /** Element under the cover centre, when one could be identified. */
  anchor: Element | null;
  /** Offset of the cover's top-left from the anchor's top-left. */
  anchorDx: number;
  anchorDy: number;
}

export interface ManualRedactionController {
  start(labels: ManualRedactLabels): void;
  isEditing(): boolean;
  getCovers(): readonly ManualCover[];
  getOverlayRects(): OverlayRect[];
  /** Programmatic equivalent of finishing a drag (also used by tests). */
  addDraftCoverFromClientRect(rect: Rect): boolean;
  coverSelection(): number;
  removeDraftCover(id: string): void;
  applyDraft(): void;
  cancelDraft(): void;
  clear(): void;
  destroy(): void;
}

let coverSeq = 0;

export function createManualRedaction(
  root: Document,
  onChange: () => void
): ManualRedactionController {
  const view = root.defaultView;
  let labels: ManualRedactLabels | null = null;
  let covers: ManualCover[] = [];
  let draft: ManualCover[] | null = null;
  let host: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let preview: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let dragStart: { x: number; y: number } | null = null;

  const scrollX = () => view?.scrollX ?? 0;
  const scrollY = () => view?.scrollY ?? 0;

  function clientRectOf(cover: ManualCover): Rect {
    if (cover.anchor && cover.anchor.isConnected) {
      const a = cover.anchor.getBoundingClientRect();
      return {
        x: a.x + cover.anchorDx,
        y: a.y + cover.anchorDy,
        width: cover.docRect.width,
        height: cover.docRect.height,
      };
    }
    return {
      x: cover.docRect.x - scrollX(),
      y: cover.docRect.y - scrollY(),
      width: cover.docRect.width,
      height: cover.docRect.height,
    };
  }

  function anchorAt(clientX: number, clientY: number): Element | null {
    try {
      const els = root.elementsFromPoint?.(clientX, clientY) ?? [];
      for (const el of els) {
        if (host && (el === host || host.contains(el))) continue;
        if (el === root.documentElement || el === root.body) continue;
        return el;
      }
    } catch {
      // elementsFromPoint unavailable (tests, detached document): fall back
      // to document coordinates only.
    }
    return null;
  }

  function coverFromClientRect(rect: Rect): ManualCover {
    const anchor = anchorAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
    let anchorDx = 0;
    let anchorDy = 0;
    if (anchor) {
      const a = anchor.getBoundingClientRect();
      anchorDx = rect.x - a.x;
      anchorDy = rect.y - a.y;
    }
    coverSeq += 1;
    return {
      id: `manual_${coverSeq}`,
      docRect: {
        x: rect.x + scrollX(),
        y: rect.y + scrollY(),
        width: rect.width,
        height: rect.height,
      },
      anchor,
      anchorDx,
      anchorDy,
    };
  }

  function renderDraft(): void {
    if (!layer || !draft || !labels) return;
    layer.replaceChildren();
    draft.forEach((cover, index) => {
      const r = clientRectOf(cover);
      const el = root.createElement("div");
      el.className = "gw-mr-cover";
      el.setAttribute("data-cover-id", cover.id);
      el.style.left = `${r.x}px`;
      el.style.top = `${r.y}px`;
      el.style.width = `${r.width}px`;
      el.style.height = `${r.height}px`;
      const tag = root.createElement("span");
      tag.className = "gw-mr-tag";
      tag.textContent = labels?.coverLabel ?? "Manual cover";
      el.appendChild(tag);
      const remove = root.createElement("button");
      remove.type = "button";
      remove.className = "gw-mr-remove";
      remove.textContent = "×";
      remove.setAttribute(
        "aria-label",
        `${labels?.removeCover ?? "Remove manual cover"} ${index + 1}`
      );
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        removeDraftCover(cover.id);
      });
      el.appendChild(remove);
      layer?.appendChild(el);
    });
    if (preview) layer.appendChild(preview);
    if (statusEl && labels) {
      statusEl.textContent = labels.coverCount.replace("{count}", String(draft.length));
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !draft) return;
    if ((event.target as Element | null)?.closest?.(".gw-mr-remove")) return;
    dragStart = { x: event.clientX, y: event.clientY };
    preview = root.createElement("div");
    preview.className = "gw-mr-preview";
    layer?.appendChild(preview);
    try {
      layer?.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; move/up still fire on the layer.
    }
    event.preventDefault();
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragStart || !preview) return;
    const x = Math.min(dragStart.x, event.clientX);
    const y = Math.min(dragStart.y, event.clientY);
    preview.style.left = `${x}px`;
    preview.style.top = `${y}px`;
    preview.style.width = `${Math.abs(event.clientX - dragStart.x)}px`;
    preview.style.height = `${Math.abs(event.clientY - dragStart.y)}px`;
  }

  function onPointerUp(event: PointerEvent): void {
    if (!dragStart) return;
    const rect: Rect = {
      x: Math.min(dragStart.x, event.clientX),
      y: Math.min(dragStart.y, event.clientY),
      width: Math.abs(event.clientX - dragStart.x),
      height: Math.abs(event.clientY - dragStart.y),
    };
    dragStart = null;
    preview?.remove();
    preview = null;
    if (rect.width >= MIN_COVER_SIZE && rect.height >= MIN_COVER_SIZE) {
      addDraftCoverFromClientRect(rect);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && draft) {
      event.preventDefault();
      event.stopPropagation();
      cancelDraft();
    }
  }

  function onViewportChange(): void {
    if (draft) renderDraft();
  }

  function closeEditor(): void {
    draft = null;
    dragStart = null;
    preview = null;
    layer = null;
    statusEl = null;
    host?.remove();
    host = null;
    root.removeEventListener("keydown", onKeyDown, true);
    view?.removeEventListener("scroll", onViewportChange, true);
    view?.removeEventListener("resize", onViewportChange);
  }

  function addDraftCoverFromClientRect(rect: Rect): boolean {
    if (!draft || draft.length >= MAX_MANUAL_COVERS) return false;
    if (
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      rect.width < MIN_COVER_SIZE ||
      rect.height < MIN_COVER_SIZE
    ) {
      return false;
    }
    draft.push(coverFromClientRect(rect));
    renderDraft();
    return true;
  }

  function removeDraftCover(id: string): void {
    if (!draft) return;
    draft = draft.filter((cover) => cover.id !== id);
    renderDraft();
  }

  function coverSelection(): number {
    if (!draft || !view) return 0;
    const sel = view.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      if (statusEl && labels) statusEl.textContent = labels.noSelection;
      return 0;
    }
    let added = 0;
    for (const r of Array.from(sel.getRangeAt(0).getClientRects())) {
      if (r.width >= 1 && r.height >= 1) {
        // Selection rects can be thinner than a drawn box; pad to a
        // visible cover instead of rejecting them.
        const rect: Rect = {
          x: r.x - 2,
          y: r.y - 2,
          width: Math.max(r.width + 4, MIN_COVER_SIZE),
          height: Math.max(r.height + 4, MIN_COVER_SIZE),
        };
        if (addDraftCoverFromClientRect(rect)) added += 1;
      }
    }
    if (added === 0 && statusEl && labels) statusEl.textContent = labels.noSelection;
    return added;
  }

  function applyDraft(): void {
    if (!draft) return;
    covers = draft;
    closeEditor();
    onChange();
  }

  function cancelDraft(): void {
    if (!draft) return;
    closeEditor();
    onChange();
  }

  function clear(): void {
    const had = covers.length > 0 || draft !== null;
    covers = [];
    if (draft) closeEditor();
    if (had) onChange();
  }

  function onPageHide(): void {
    // Reload / navigation / close: the document is going away and covers
    // must not outlive it. They exist only in this closure, so dropping
    // the references is the whole cleanup — nothing was ever stored.
    covers = [];
    if (draft) closeEditor();
  }

  view?.addEventListener("pagehide", onPageHide);

  return {
    start(nextLabels: ManualRedactLabels): void {
      labels = nextLabels;
      if (draft) return; // already editing; keep the in-progress draft
      draft = covers.map((cover) => ({ ...cover }));

      host = root.createElement("div");
      host.setAttribute(MANUAL_COVER_ATTR, "");
      Object.assign(host.style, {
        position: "fixed",
        inset: "0",
        zIndex: "2147483647",
      } as Partial<CSSStyleDeclaration>);
      // Open shadow root: the page can already remove the host element, so
      // a closed root would add no protection — and open keeps the editor
      // inspectable and testable.
      const shadow = host.attachShadow({ mode: "open" });
      const style = root.createElement("style");
      style.textContent = `
        :host { all: initial; }
        .gw-mr-layer { position: fixed; inset: 0; cursor: crosshair; touch-action: none; user-select: none; background: rgba(15, 23, 42, 0.18); }
        .gw-mr-cover { position: absolute; box-sizing: border-box; background: #1a1a1a; border: 2px dashed #f59e0b; pointer-events: none; }
        .gw-mr-tag { position: absolute; left: 4px; bottom: 4px; color: #fff; font: 600 10px system-ui, sans-serif; letter-spacing: .04em; text-transform: uppercase; }
        .gw-mr-remove { position: absolute; top: -12px; right: -12px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid #fff; background: #b91c1c; color: #fff; font-size: 15px; line-height: 1; cursor: pointer; pointer-events: auto; }
        .gw-mr-preview { position: absolute; box-sizing: border-box; background: rgba(26,26,26,.75); border: 2px dashed #f59e0b; pointer-events: none; }
        .gw-mr-toolbar { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: min(92vw, 760px); padding: 10px 14px; background: #111827; color: #f9fafb; border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.45); font: 14px system-ui, sans-serif; }
        .gw-mr-toolbar strong { font-size: 15px; }
        .gw-mr-toolbar .gw-mr-hint { flex-basis: 100%; font-size: 12.5px; color: #d1d5db; }
        .gw-mr-toolbar button { padding: 7px 14px; border-radius: 8px; border: 1px solid #4b5563; background: #1f2937; color: #f9fafb; font: inherit; cursor: pointer; }
        .gw-mr-toolbar button.gw-mr-apply { background: #166534; border-color: #166534; font-weight: 700; }
        .gw-mr-toolbar button:hover { filter: brightness(1.2); }
        .gw-mr-toolbar button:focus-visible, .gw-mr-remove:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
        .gw-mr-status { font-size: 12.5px; color: #d1d5db; }
      `;
      shadow.appendChild(style);

      layer = root.createElement("div");
      layer.className = "gw-mr-layer";
      layer.addEventListener("pointerdown", onPointerDown);
      layer.addEventListener("pointermove", onPointerMove);
      layer.addEventListener("pointerup", onPointerUp);
      layer.addEventListener("pointercancel", onPointerUp);
      shadow.appendChild(layer);

      const toolbar = root.createElement("div");
      toolbar.className = "gw-mr-toolbar";
      toolbar.setAttribute("role", "toolbar");
      toolbar.setAttribute("aria-label", labels.title);
      const title = root.createElement("strong");
      title.textContent = labels.title;
      const hint = root.createElement("span");
      hint.className = "gw-mr-hint";
      hint.textContent = labels.instructions;
      statusEl = root.createElement("span");
      statusEl.className = "gw-mr-status";
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");

      const selectionBtn = root.createElement("button");
      selectionBtn.type = "button";
      selectionBtn.textContent = labels.coverSelection;
      selectionBtn.addEventListener("click", () => coverSelection());
      const applyBtn = root.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "gw-mr-apply";
      applyBtn.textContent = labels.apply;
      applyBtn.addEventListener("click", () => applyDraft());
      const cancelBtn = root.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.textContent = labels.cancel;
      cancelBtn.addEventListener("click", () => cancelDraft());

      toolbar.append(title, selectionBtn, applyBtn, cancelBtn, statusEl, hint);
      shadow.appendChild(toolbar);

      root.body?.appendChild(host);
      root.addEventListener("keydown", onKeyDown, true);
      view?.addEventListener("scroll", onViewportChange, { passive: true, capture: true });
      view?.addEventListener("resize", onViewportChange, { passive: true });
      renderDraft();
      applyBtn.focus();
    },
    isEditing: () => draft !== null,
    getCovers: () => covers,
    getOverlayRects(): OverlayRect[] {
      return covers.map((cover) => {
        const r = clientRectOf(cover);
        return {
          kind: "mask" as const,
          label: labels?.coverLabel ?? "Manual cover",
          placeholder: "[MANUAL]",
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        };
      });
    },
    addDraftCoverFromClientRect,
    coverSelection,
    removeDraftCover,
    applyDraft,
    cancelDraft,
    clear,
    destroy(): void {
      covers = [];
      if (draft) closeEditor();
      view?.removeEventListener("pagehide", onPageHide);
    },
  };
}
