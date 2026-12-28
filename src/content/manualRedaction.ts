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
 * tab destroys the document and every cover with it. Covers carry no
 * default label: empty user text paints solid black with nothing on top,
 * and only text the user typed in the toolbar is shown. Covers are never
 * scan findings and never enter finding counts.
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

export type CoverTextAlign = "center" | "side";

export interface ManualCover {
  id: string;
  /** Document-coordinate rectangle captured when the cover was drawn. */
  docRect: Rect;
  /** Element under the cover centre, when one could be identified. */
  anchor: Element | null;
  /** Offset of the cover's top-left from the anchor's top-left. */
  anchorDx: number;
  anchorDy: number;
  /** Optional user text; empty = solid black, no label. */
  text: string;
  fontSize: number;
  textAlign: CoverTextAlign;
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
  // Toolbar text settings, applied live to every draft cover and to new
  // covers. Re-derived from the applied covers on each start(), so
  // cancelling also discards text edits.
  let coverText = "";
  let fontSize = 14;
  let textAlign: CoverTextAlign = "center";

  const mk = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls = "",
    text = ""
  ): HTMLElementTagNameMap[K] => {
    const el = root.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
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
      text: coverText.trim(),
      fontSize,
      textAlign,
    };
  }

  function syncDraftText(): void {
    draft?.forEach((cover) =>
      Object.assign(cover, { text: coverText.trim(), fontSize, textAlign })
    );
    renderDraft();
  }

  function renderDraft(): void {
    if (!layer || !draft || !labels) return;
    layer.replaceChildren();
    draft.forEach((cover, index) => {
      const r = clientRectOf(cover);
      const el = mk("div", "mr-cover");
      Object.assign(el.style, {
        left: `${r.x}px`,
        top: `${r.y}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
      if (cover.text) {
        el.setAttribute("data-align", cover.textAlign);
        const tag = mk("span", "", cover.text);
        tag.style.fontSize = `${cover.fontSize}px`;
        el.appendChild(tag);
      }
      const remove = mk("button", "mr-remove", "×");
      remove.type = "button";
      remove.setAttribute(
        "aria-label",
        `${labels?.removeCover} ${index + 1}`
      );
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        removeDraftCover(cover.id);
      });
      el.appendChild(remove);
      layer?.appendChild(el);
    });
    if (preview) layer.appendChild(preview);
    if (statusEl) {
      statusEl.textContent = labels.coverCount.replace("{count}", String(draft.length));
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !draft) return;
    if ((event.target as Element | null)?.closest?.(".mr-remove")) return;
    dragStart = { x: event.clientX, y: event.clientY };
    preview = mk("div", "mr-preview");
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
    Object.assign(preview.style, {
      left: `${x}px`,
      top: `${y}px`,
      width: `${Math.abs(event.clientX - dragStart.x)}px`,
      height: `${Math.abs(event.clientY - dragStart.y)}px`,
    });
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
    draft = dragStart = preview = layer = statusEl = null;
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

  // Reload / navigation / close: covers must not outlive the document.
  // They exist only in this closure, so dropping the references is the
  // whole cleanup — nothing was ever stored.
  function dropCovers(): void {
    covers = [];
    if (draft) closeEditor();
  }

  view?.addEventListener("pagehide", dropCovers);

  return {
    start(nextLabels: ManualRedactLabels): void {
      labels = nextLabels;
      if (draft) return; // already editing; keep the in-progress draft
      ({ text: coverText, fontSize, textAlign } = covers[0] ?? {
        text: "",
        fontSize: 14,
        textAlign: "center" as const,
      });
      draft = covers.map((cover) => ({ ...cover }));

      host = mk("div");
      host.setAttribute(MANUAL_COVER_ATTR, "");
      // Open shadow root: the page can already remove the host element, so
      // a closed root would add no protection — and open keeps the editor
      // inspectable and testable.
      const shadow = host.attachShadow({ mode: "open" });
      const style = mk("style");
      style.textContent = `
        :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; font: 14px system-ui, sans-serif; }
        .mr-layer { position: fixed; inset: 0; cursor: crosshair; touch-action: none; user-select: none; background: rgba(15, 23, 42, 0.18); }
        .mr-cover, .mr-preview { position: absolute; box-sizing: border-box; border: 2px dashed #f59e0b; }
        .mr-cover { display: flex; align-items: center; justify-content: center; overflow: hidden; background: #1a1a1a; color: #fff; font-weight: 600; line-height: 1.15; text-align: center; }
        .mr-cover[data-align="side"] { justify-content: flex-start; text-align: left; }
        .mr-cover span { padding: 2px 6px; overflow-wrap: anywhere; }
        .mr-remove { position: absolute; top: -12px; right: -12px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid #fff; background: #b91c1c; color: #fff; cursor: pointer; }
        .mr-preview { background: rgba(26,26,26,.75); }
        .mr-toolbar { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: min(92vw, 760px); padding: 10px 14px; background: #111827; color: #d1d5db; border-radius: 12px; box-shadow: 0 8px 30px #000a; }
        .mr-toolbar strong { color: #fff; }
        .mr-hint, .mr-text-controls { flex-basis: 100%; }
        .mr-hint, .mr-toolbar label { font-size: 12.5px; }
        .mr-toolbar :is(button, input, select) { padding: 7px 10px; border-radius: 8px; border: 1px solid #4b5563; background: #1f2937; color: #fff; font: inherit; }
        .mr-toolbar button { padding: 7px 14px; cursor: pointer; }
        .mr-toolbar label, .mr-text-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; }
        .mr-toolbar input { width: 150px; }
        .mr-toolbar button.mr-apply { background: #166534; border-color: #166534; font-weight: 700; }
        .mr-toolbar button:hover { filter: brightness(1.2); }
        .mr-toolbar :focus-visible, .mr-remove:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
      `;
      shadow.appendChild(style);

      layer = mk("div", "mr-layer");
      layer.addEventListener("pointerdown", onPointerDown);
      layer.addEventListener("pointermove", onPointerMove);
      layer.addEventListener("pointerup", onPointerUp);
      layer.addEventListener("pointercancel", onPointerUp);
      shadow.appendChild(layer);

      const toolbar = mk("div", "mr-toolbar");
      toolbar.setAttribute("role", "toolbar");
      toolbar.setAttribute("aria-label", labels.title);
      const title = mk("strong", "", labels.title);
      const hint = mk("span", "mr-hint", labels.instructions);
      statusEl = mk("span");
      statusEl.setAttribute("aria-live", "polite");
      const btn = (text: string, fn: () => void, cls = "") => {
        const b = mk("button", cls, text);
        b.type = "button";
        b.addEventListener("click", fn);
        return b;
      };
      const selectionBtn = btn(labels.coverSelection, () => coverSelection());
      const applyBtn = btn(labels.apply, () => applyDraft(), "mr-apply");
      const cancelBtn = btn(labels.cancel, () => cancelDraft());

      // Optional user text for the covers: empty = solid black, no label.
      const textControls = mk("div", "mr-text-controls");
      const field = (labelText: string, control: HTMLElement): HTMLElement => {
        const label = mk("label");
        label.append(labelText, control);
        return label;
      };
      const sel = (
        label: string,
        opts: readonly (readonly [string, string])[],
        value: string,
        fn: (value: string) => void
      ) => {
        const select = mk("select");
        select.setAttribute("aria-label", label);
        for (const [v, text] of opts) {
          const option = mk("option", "", text);
          option.value = v;
          select.appendChild(option);
        }
        select.value = value;
        select.addEventListener("change", () => fn(select.value));
        return select;
      };
      const textInput = mk("input");
      textInput.type = "text";
      textInput.maxLength = 80;
      textInput.value = coverText;
      textInput.placeholder = labels.textPlaceholder;
      textInput.setAttribute("aria-label", labels.addText);
      textInput.addEventListener("input", () => {
        coverText = textInput.value;
        syncDraftText();
      });
      textControls.append(
        field(labels.addText, textInput),
        field(
          labels.fontSize,
          sel(
            labels.fontSize,
            [10, 12, 14, 16, 20, 24, 32].map((n) => [String(n), `${n}px`] as const),
            String(fontSize),
            (value) => {
              fontSize = Number(value) || 14;
              syncDraftText();
            }
          )
        ),
        field(
          labels.alignment,
          sel(
            labels.alignment,
            [
              ["center", labels.alignCenter],
              ["side", labels.alignSide],
            ] as const,
            textAlign,
            (value) => {
              textAlign = value === "side" ? "side" : "center";
              syncDraftText();
            }
          )
        )
      );

      toolbar.append(title, selectionBtn, applyBtn, cancelBtn, statusEl, textControls, hint);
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
          label: cover.text,
          ...(cover.text
            ? { text: cover.text, fontSize: cover.fontSize, textAlign: cover.textAlign }
            : {}),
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
      dropCovers();
      view?.removeEventListener("pagehide", dropCovers);
    },
  };
}
