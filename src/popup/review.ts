// Full-screen document review.
//
// The popup's studio renders a page of text inside a ~360px column, so the words
// are about a tenth of natural size and a drawn redaction box lands on pixels
// nobody can read. This page shows the document at full size and puts every
// control in a side panel, which is the only way drawing is usable.
//
// It reuses the existing, verified pipeline: the popup stages the document and
// writes the session, this page reads it, and redaction goes back through the
// same POPUP_DOC_REDACT message an uploaded file uses. No second redaction
// implementation.

import { previewObjectUrl } from "../shared/docStore.js";
import { resolveStagedCrypto } from "../shared/docSandbox.js";
import { evaluateComplianceScore } from "../shared/complianceScore.js";
import { classifyDestination } from "../shared/destinationClassifier.js";
import { ensureInvokerPolyfill } from "../shared/webPlatformPolyfills.js";
import { openDialogSafely, verifyDescKey } from "./uxBlockers.js";
import { ensureDocSandboxReady } from "./docSandboxUi.js";
import type { DocKind, DocPageMeta, Finding, FindingCategory, Rect, RedactionStyle, RedactionOptions } from "../shared/types.js";
import { createFindingMenu } from "./findingMenu.js";
import { createMismatchBadge, createMismatchInfo, createRevealButton, sortMismatchesFirst } from "../ui/findings.js";
import { documentScopeKeyForName } from "../shared/findingExceptions.js";
import { loadSettings } from "../shared/settings.js";
import { applyTheme } from "../ui/theme.js";
import { t, type LanguageCode } from "../shared/i18n.js";

ensureInvokerPolyfill();

const SESSION_KEY = "reviewSession";

interface ReviewFinding {
  id: string;
  category: string;
  preview: string;
  pageIndex: number;
  rects: Rect[];
  custom: boolean;
  mismatch?: Finding["mismatch"];
}

interface ReviewSession {
  docId: string;
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
  pages: DocPageMeta[];
  /** The document's true length and where this pass started. */
  totalPages: number;
  pageOffset: number;
  /** True when a Word document was cut at the character cap. */
  truncated: boolean;
  /** Findings excepted by the user's Never block rules in this pass. */
  exceptedCount?: number;
  /** True when the bytes came from a screen capture rather than the original file. */
  degraded: boolean;
  source: "original" | "capture";
}

/**
 * Zoom levels, as a fraction of the page's real pixel size.
 *
 * "Fit" is not a fixed pixel width: the sheet is sized to the available stage,
 * so the same document is legible on a laptop and on a 4K monitor. The explicit
 * multiples are there because deciding whether a box covers the whole value is
 * the one judgement in this product that cannot be delegated to a thumbnail, and
 * at 200% nobody has to squint to make it.
 */
const ZOOM_FIT = 0;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3];
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

const el = <T extends HTMLElement>(id: string): T | null => (document.getElementById(id) as T | null);

const dom = {
  pages: el<HTMLDivElement>("pages"),
  stageStatus: el<HTMLParagraphElement>("stage-status"),
  docName: el<HTMLElement>("doc-name"),
  docPages: el<HTMLElement>("doc-pages"),
  notice: el<HTMLDivElement>("source-notice"),
  windowNotice: el<HTMLDivElement>("window-notice"),
  textLimitNotice: el<HTMLDivElement>("text-limit-notice"),
  findings: el<HTMLUListElement>("findings"),
  findingsCount: el<HTMLElement>("findings-count"),
  complianceCard: el<HTMLDivElement>("review-compliance-card"),
  complianceScore: el<HTMLSpanElement>("review-compliance-score"),
  complianceBand: el<HTMLSpanElement>("review-compliance-band"),
  complianceAction: el<HTMLSpanElement>("review-compliance-action"),
  complianceReason: el<HTMLParagraphElement>("review-compliance-reason"),
  complianceRules: el<HTMLDivElement>("review-compliance-rules"),
  selectAll: el<HTMLButtonElement>("select-all"),
  selectNone: el<HTMLButtonElement>("select-none"),
  clearDrawn: el<HTMLButtonElement>("clear-drawn"),
  undoDrawn: el<HTMLButtonElement>("undo-drawn"),
  style: el<HTMLSelectElement>("style"),
  stampRow: el<HTMLDivElement>("stamp-row"),
  stampText: el<HTMLInputElement>("stamp-text"),
  zoomOut: el<HTMLButtonElement>("zoom-out"),
  zoomIn: el<HTMLButtonElement>("zoom-in"),
  zoomFit: el<HTMLButtonElement>("zoom-fit"),
  zoomLabel: el<HTMLElement>("zoom-label"),
  actionStatus: el<HTMLParagraphElement>("action-status"),
  close: el<HTMLButtonElement>("close"),
  redact: el<HTMLButtonElement>("redact"),
  print: el<HTMLButtonElement>("print"),
  printVerifyDialog: el<HTMLDialogElement>("print-verify-dialog"),
  printVerifyDismiss: el<HTMLButtonElement>("print-verify-dismiss"),
  printVerifyUnderstood: el<HTMLButtonElement>("print-verify-understood"),
  confirm: el<HTMLDialogElement>("confirm"),
  confirmGo: el<HTMLButtonElement>("confirm-go"),
};

let session: ReviewSession | null = null;
let reviewLang: LanguageCode = "en";
let findings: ReviewFinding[] = [];
const selected = new Set<string>();
/** Per-page redraw, so a style change repaints every sheet. */
const redrawers: (() => void)[] = [];
/** Current zoom: ZOOM_FIT, or one of ZOOM_STEPS. */
let zoom = ZOOM_FIT;

function setActionStatus(text: string, isError = false): void {
  if (!dom.actionStatus) return;
  dom.actionStatus.textContent = text;
  dom.actionStatus.classList.toggle("review__status--error", isError);
}

function currentStyle(): RedactionStyle {
  return (dom.style?.value as RedactionStyle) || "blackout";
}

function stampLabel(): string {
  return dom.stampText?.value?.trim() || "[REDACTED]";
}

/** Paint one region in the current style, shared by every sheet. */
function paintRect(ctx: CanvasRenderingContext2D, rect: Rect): void {
  const style = currentStyle();
  if (style === "blackout") {
    ctx.fillStyle = "#000000";
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    return;
  }
  if (style === "whiteout") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    ctx.strokeStyle = "#cccccc";
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    return;
  }
  ctx.fillStyle = "#000000";
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.fillStyle = "#ffffff";
  const fontSize = Math.max(10, Math.min(rect.height * 0.7, 16));
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(stampLabel(), rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width - 4);
}

function renderFindingsList(): void {
  if (!dom.findings) return;
  dom.findings.replaceChildren();
  if (dom.findingsCount) dom.findingsCount.textContent = String(findings.length);

  if (findings.length > 0) {
    if (dom.complianceCard) dom.complianceCard.hidden = false;
    const destination = classifyDestination(undefined);
    const evaluation = evaluateComplianceScore(
      findings.map((f) => ({ category: f.category, confidence: 1.0, value: f.preview })),
      destination,
      "download"
    );
    if (dom.complianceScore) dom.complianceScore.textContent = String(evaluation.riskScore);
    if (dom.complianceBand) {
      dom.complianceBand.textContent = evaluation.riskBand;
      dom.complianceBand.className = "compliance-card__band";
      if (evaluation.riskBand === "CRITICAL") dom.complianceBand.classList.add("compliance-card__band--critical");
      else if (evaluation.riskBand === "HIGH") dom.complianceBand.classList.add("compliance-card__band--high");
      else if (evaluation.riskBand === "MEDIUM") dom.complianceBand.classList.add("compliance-card__band--medium");
      else if (evaluation.riskBand === "LOW") dom.complianceBand.classList.add("compliance-card__band--low");
      else dom.complianceBand.classList.add("compliance-card__band--informational");
    }
    if (dom.complianceAction) dom.complianceAction.textContent = `Action: ${evaluation.decision}`;
    if (dom.complianceReason) dom.complianceReason.textContent = evaluation.reason;
    if (dom.complianceRules) {
      dom.complianceRules.replaceChildren();
      for (const rule of evaluation.factors.appliedRules) {
        const pill = document.createElement("span");
        pill.className = "compliance-card__rule-pill";
        pill.textContent = rule;
        dom.complianceRules.appendChild(pill);
      }
      if (evaluation.factors.aiLeakageTriggered) {
        const pill = document.createElement("span");
        pill.className = "compliance-card__rule-pill";
        pill.textContent = "AI Leakage Rule";
        dom.complianceRules.appendChild(pill);
      }
    }
  } else {
    if (dom.complianceCard) dom.complianceCard.hidden = true;
  }
  const ordered = sortMismatchesFirst(findings);
  for (const finding of ordered) {
    const li = document.createElement("li");
    li.className = "finding";
    if (finding.mismatch) li.classList.add("finding--mismatch");
    li.classList.toggle("finding--report-only", !selected.has(finding.id));

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "finding__check";
    check.checked = selected.has(finding.id);
    check.addEventListener("change", () => {
      if (check.checked) selected.add(finding.id);
      else selected.delete(finding.id);
      li.classList.toggle("finding--report-only", !check.checked);
      if (dom.redact) dom.redact.disabled = selected.size === 0;
      for (const redraw of redrawers) redraw();
    });

    const label = document.createElement("label");
    label.className = "finding__main";
    const text = document.createElement("span");
    text.textContent = finding.preview;
    const meta = document.createElement("span");
    meta.className = "finding__severity";
    meta.textContent = finding.custom ? "Manual" : finding.category;
    label.append(text, meta);
    // The label is the hit target: a native checkbox at 14px is not clickable
    // enough to be a primary control on a large page.
    label.addEventListener("click", (e) => {
      e.preventDefault();
      check.checked = !check.checked;
      check.dispatchEvent(new Event("change"));
    });

    if (finding.mismatch) {
      const declared = finding.mismatch.declaredCategory.replace(/_/g, " ");
      label.append(createMismatchBadge(declared, null, reviewLang), createMismatchInfo(declared, null, reviewLang));
    }
    const reveal = createRevealButton(text, finding.preview, async () => {
      if (!session) return null;
      const resp = (await chrome.runtime.sendMessage({
        type: "OFFSCREEN_FINDING_VALUE", fileKey: session.fileKey, findingId: finding.id,
      })) as { ok?: boolean; value?: string } | undefined;
      return resp?.ok && typeof resp.value === "string" ? resp.value : null;
    });

    const menu = createFindingMenu({
      lang: reviewLang,
      category: finding.category as FindingCategory,
      preview: finding.preview,
      surface: "document",
      scopeKey: documentScopeKeyForName(session?.name),
      getValue: async () => {
        if (!session) return null;
        try {
          const resp = (await chrome.runtime.sendMessage({
            type: "OFFSCREEN_FINDING_VALUE",
            fileKey: session.fileKey,
            findingId: finding.id,
          })) as { ok?: boolean; value?: string } | undefined;
          return resp?.ok && typeof resp.value === "string" ? resp.value : null;
        } catch {
          return null;
        }
      },
      onStatus: (message, isError) => setActionStatus(message, isError),
      onCreateProfile: () => {
        try {
          window.open(chrome.runtime.getURL("popup.html"));
        } catch {
          setActionStatus("Open the GovernWorld popup, then Logic → Custom Name Profiles to create a profile.");
        }
      },
      onRuleSaved: () => {
        if (check.checked) {
          check.checked = false;
          check.dispatchEvent(new Event("change"));
        }
      },
    });
    li.append(check, label, reveal, menu);
    dom.findings.append(li);
  }
  if (dom.redact) dom.redact.disabled = selected.size === 0;
}

/**
 * Apply the current zoom to every sheet.
 *
 * The canvas backing store is left at the page's real pixel size and only its
 * CSS width changes, which is what keeps a drawn box correct: pointer
 * coordinates are converted through `getBoundingClientRect`, so the mapping
 * follows the displayed size rather than assuming one.
 */
function applyZoom(): void {
  if (!dom.pages || !session) return;
  for (const sheet of dom.pages.querySelectorAll<HTMLElement>(".review__sheet")) {
    const page = session.pages.find((p) => p.index === Number(sheet.dataset.pageIndex));
    if (!page) continue;
    if (zoom === ZOOM_FIT) {
      sheet.style.width = "";
      sheet.dataset.zoomMode = "fit";
    } else {
      sheet.style.width = `${Math.round(page.widthPx * zoom)}px`;
      sheet.dataset.zoomMode = "fixed";
    }
  }
  if (dom.zoomLabel) {
    dom.zoomLabel.textContent = zoom === ZOOM_FIT ? "Fit" : `${Math.round(zoom * 100)}%`;
  }
  if (dom.zoomOut) dom.zoomOut.disabled = zoom <= MIN_ZOOM;
  if (dom.zoomIn) dom.zoomIn.disabled = zoom >= MAX_ZOOM;
}

function setZoom(next: number): void {
  zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  applyZoom();
}

async function renderPages(): Promise<void> {
  if (!dom.pages || !session) return;
  dom.pages.replaceChildren();
  redrawers.length = 0;

  for (const page of session.pages) {
    const sheet = document.createElement("div");
    sheet.className = "review__sheet";
    // Carried on the element so a zoom change can find its page without
    // re-deriving the layout or rebuilding the sheets.
    sheet.dataset.pageIndex = String(page.index);

    const img = document.createElement("img");
    img.className = "review__pageimg";
    img.alt = `Page ${page.index + 1}`;
    // Prefer the real-resolution copy: this page exists so the words can be read
    // before deciding whether to redact them, and a 320px thumbnail scaled up is
    // not readable. A session staged by an older build has no such copy, so the
    // thumbnail remains a working fallback rather than a broken page.
    try {
      const url = (page.pageImageKey ? await previewObjectUrl(page.pageImageKey) : null) ??
        (await previewObjectUrl(page.previewKey));
      if (url) img.src = url;
      else img.alt = `Page ${page.index + 1} (preview unavailable)`;
    } catch {
      img.alt = `Page ${page.index + 1} (preview unavailable)`;
    }

    // The canvas is the full-resolution render and the drawing surface. The
    // image underneath is what the user reads, so it is the real-resolution
    // page copy when one was staged and the thumbnail only as a fallback.
    const canvas = document.createElement("canvas");
    canvas.className = "review__overlay";
    canvas.width = page.widthPx;
    canvas.height = page.heightPx;

    const redraw = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const finding of findings) {
        if (finding.pageIndex !== page.index) continue;
        if (!selected.has(finding.id)) continue;
        for (const rect of finding.rects) paintRect(ctx, rect);
      }
    };
    redrawers.push(redraw);
    redraw();

    // Drawing works in canvas pixels, converted from pointer position, so a
    // box stays correct at any zoom level or window size.
    let drawing = false;
    let startX = 0;
    let startY = 0;
    const toCanvas = (e: MouseEvent) => {
      const bounds = canvas.getBoundingClientRect();
      return {
        x: Math.round(((e.clientX - bounds.left) / bounds.width) * canvas.width),
        y: Math.round(((e.clientY - bounds.top) / bounds.height) * canvas.height),
      };
    };

    canvas.addEventListener("mousedown", (e) => {
      e.preventDefault();
      drawing = true;
      const { x, y } = toCanvas(e);
      startX = x;
      startY = y;
    });

    canvas.addEventListener("mousemove", (e) => {
      if (!drawing) return;
      const { x, y } = toCanvas(e);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      redraw();
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 3]);
      ctx.strokeRect(Math.min(startX, x), Math.min(startY, y), Math.abs(x - startX), Math.abs(y - startY));
      ctx.setLineDash([]);
    });

    const finish = (e: MouseEvent) => {
      if (!drawing) return;
      drawing = false;
      const { x, y } = toCanvas(e);
      const rect: Rect = {
        x: Math.min(startX, x),
        y: Math.min(startY, y),
        width: Math.abs(x - startX),
        height: Math.abs(y - startY),
      };
      // A 6px floor in canvas pixels: below that it is a click, not a drag.
      if (rect.width < 6 || rect.height < 6) {
        // A click toggles whatever box is under the pointer.
        const hit = findings.find(
          (f) =>
            f.pageIndex === page.index &&
            f.rects.some((r) => rect.x >= r.x && rect.x <= r.x + r.width && rect.y >= r.y && rect.y <= r.y + r.height)
        );
        if (hit) {
          if (selected.has(hit.id)) selected.delete(hit.id);
          else selected.add(hit.id);
          renderFindingsList();
          for (const redraw of redrawers) redraw();
        }
        return;
      }
      // The id prefix is part of the contract, not decoration: the worker
      // validates every selected id against the session and only accepts an id
      // it does not recognise if it starts with "custom:" or "user:". A drawn
      // box using any other prefix is rejected at redaction time with "The
      // selected findings are no longer available."
      const custom: ReviewFinding = {
        id: `custom:${Date.now()}:${Math.round(rect.x)}:${Math.round(rect.y)}`,
        category: "custom",
        preview: `Custom area (${Math.round(rect.width)}x${Math.round(rect.height)})`,
        pageIndex: page.index,
        rects: [rect],
        custom: true,
      };
      findings.push(custom);
      selected.add(custom.id);
      renderFindingsList();
      for (const redraw of redrawers) redraw();
    };

    canvas.addEventListener("mouseup", finish);
    canvas.addEventListener("mouseleave", () => {
      if (drawing) {
        drawing = false;
        redraw();
      }
    });

    sheet.append(img, canvas);
    dom.pages.append(sheet);
  }
  for (const redraw of redrawers) redraw();
  applyZoom();
}

function loadSessionFromStorage(value: unknown): ReviewSession | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.docId !== "string" || typeof v.fileKey !== "string" || typeof v.name !== "string") return null;
  if (!Array.isArray(v.pages)) return null;
  const pages = v.pages as DocPageMeta[];
  const pageOffset =
    typeof v.pageOffset === "number" && Number.isSafeInteger(v.pageOffset) && v.pageOffset >= 0 ? v.pageOffset : 0;
  return {
    docId: v.docId,
    fileKey: v.fileKey,
    name: v.name,
    mimeType: typeof v.mimeType === "string" ? v.mimeType : "application/octet-stream",
    kind: v.kind === "pdf" || v.kind === "docx" ? v.kind : "image",
    pages,
    totalPages:
      typeof v.totalPages === "number" && Number.isSafeInteger(v.totalPages) && v.totalPages >= 1
        ? v.totalPages
        : pages.length + pageOffset,
    pageOffset,
    truncated: v.truncated === true,
    exceptedCount:
      typeof v.exceptedCount === "number" && Number.isSafeInteger(v.exceptedCount) && v.exceptedCount > 0
        ? v.exceptedCount
        : 0,
    degraded: v.degraded === true,
    source: v.source === "capture" ? "capture" : "original",
  };
}

async function hydrateFromSession(): Promise<void> {
  try {
    const reviewSettings = await loadSettings();
    reviewLang = reviewSettings.language;
    applyTheme(reviewSettings.theme);
    if (reviewSettings.highContrast) {
      document.documentElement.setAttribute("data-high-contrast", "true");
      document.body?.setAttribute("data-high-contrast", "true");
    }
  } catch {
    reviewLang = "en";
  }
  session = null;
  findings = [];
  selected.clear();
  // Sandbox passcode lock: a locked sandbox shows nothing here, even if this
  // page was opened directly. Unlock from the extension popup, then reopen.
  if ((await resolveStagedCrypto().catch(() => null))?.mode === "locked") {
    if (dom.stageStatus) {
      dom.stageStatus.textContent =
        "The document sandbox is locked. Unlock it from the extension, then reopen this review.";
    }
    setActionStatus("Document sandbox locked.", true);
    if (dom.redact) dom.redact.disabled = true;
    return;
  }
  for (const redraw of redrawers) redraw();

  let raw: Record<string, unknown> = {};
  try {
    raw = await chrome.storage.session.get(SESSION_KEY);
  } catch (error) {
    setActionStatus(error instanceof Error ? error.message : "The document could not be read.", true);
    if (dom.redact) dom.redact.disabled = true;
    return;
  }

  // eslint-disable-next-line security/detect-object-injection
  session = loadSessionFromStorage(raw[SESSION_KEY]);
  if (!session) {
    if (dom.stageStatus) dom.stageStatus.textContent = "That document is no longer available. Reopen it from the extension.";
    setActionStatus("No document to review.", true);
    if (dom.redact) dom.redact.disabled = true;
    return;
  }
  if (dom.docName) dom.docName.textContent = session.name;
  if (dom.docPages) {
    // "pages 21-40 of 45" for a partial pass, "45 pages" for a whole one. The
    // same disclosure the popup makes, on the surface where the document is
    // actually read.
    const scanned = session.pages.length;
    const offset = session.pageOffset;
    dom.docPages.textContent =
      offset > 0 || offset + scanned < session.totalPages
        ? `pages ${offset + 1}\u2013${Math.min(offset + scanned, session.totalPages)} of ${session.totalPages}`
        : `${scanned} page${scanned === 1 ? "" : "s"}`;
  }
  if (dom.stageStatus) dom.stageStatus.textContent = "";

  // State the limit of the source, because a screen capture OCRs worse than
  // the original file and the user must know which one they are looking at.
  if (dom.notice) {
    if (session.degraded) {
      dom.notice.hidden = false;
      dom.notice.textContent =
        "This image was captured from the screen, so detail is limited by the size it was displayed at. Zoom the page in and re-capture for better recognition.";
      dom.notice.classList.add("review__notice--warn");
    } else {
      dom.notice.hidden = true;
    }
  }

  // Disclose a partial pass: pages outside this window were never scanned, so
  // nothing on this surface implies they were.
  if (dom.windowNotice) {
    const scanned = session.pages.length;
    const offset = session.pageOffset;
    if (offset > 0 || offset + scanned < session.totalPages) {
      const from = offset + 1;
      const to = Math.min(offset + scanned, session.totalPages);
      dom.windowNotice.hidden = false;
      dom.windowNotice.textContent = `This pass covers pages ${from}\u2013${to} of ${session.totalPages}. Pages outside this range were not scanned or redacted. Use "Start over" in the extension to scan a different range.`;
    } else {
      dom.windowNotice.hidden = true;
      dom.windowNotice.textContent = "";
    }
  }

  // Disclose a Word document cut at the reading cap. The pages past the cut
  // were never laid out, so nothing here implies they were read.
  if (dom.textLimitNotice) {
    if (session.truncated) {
      dom.textLimitNotice.hidden = false;
      dom.textLimitNotice.textContent = `This Word document is longer than the reading limit (200,000 characters). Only the text up to that limit was read and redacted; the rest was not scanned.`;
    } else {
      dom.textLimitNotice.hidden = true;
      dom.textLimitNotice.textContent = "";
    }
  }

  const exceptedNote = document.getElementById("excepted-count-note");
  if (exceptedNote) {
    const excepted = session.exceptedCount ?? 0;
    exceptedNote.textContent =
      excepted > 0 ? t(reviewLang, "excepted_count_note", { count: excepted }) : "";
    exceptedNote.hidden = excepted === 0;
  }

  for (const page of session.pages) {
    for (const f of page.findings as Finding[]) {
      findings.push({
        id: f.id,
        category: String(f.category),
        preview: String(f.preview ?? f.category),
        pageIndex: page.index,
        rects: f.rects.map((r) => ({ ...r })),
        custom: f.category === "custom",
        ...(f.mismatch ? { mismatch: f.mismatch } : {}),
      });
      if (f.selected !== false) selected.add(f.id);
    }
  }
  renderFindingsList();
  await renderPages();
}

function buildRequest(): { boxes: { pageIndex: number; rects: Rect[] }[]; findingIds: string[] } | null {
  if (!session) return null;
  const byPage = new Map<number, Rect[]>();
  const findingIds: string[] = [];
  for (const finding of findings) {
    if (!selected.has(finding.id)) continue;
    const list = byPage.get(finding.pageIndex) ?? [];
    list.push(...finding.rects);
    byPage.set(finding.pageIndex, list);
    findingIds.push(finding.id);
  }
  const boxes = Array.from(byPage.entries()).map(([pageIndex, rects]) => ({ pageIndex, rects }));
  return { boxes, findingIds };
}

/**
 * Ask the worker to redact.
 *
 * The worker answers `{ ok: false, error }` for a refusal, so the response is
 * treated as untrusted: a redaction that reports failure must never be reported
 * to the user as a saved file.
 */
async function sendRedactRequest(
  doc: ReviewSession,
  built: { boxes: { pageIndex: number; rects: Rect[] }[]; findingIds: string[] },
  options: RedactionOptions
): Promise<{ ok?: boolean; error?: string }> {
  try {
    return (await chrome.runtime.sendMessage({
      type: "POPUP_DOC_REDACT",
      requestId: crypto.randomUUID(),
      docId: doc.docId,
      fileKey: doc.fileKey,
      name: doc.name,
      mimeType: doc.mimeType,
      kind: doc.kind,
      boxes: built.boxes,
      findingIds: built.findingIds,
      options,
    })) as { ok?: boolean; error?: string };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function requestRedaction(): Promise<void> {
  if (!session) return;
  const built = buildRequest();
  if (!built || built.findingIds.length === 0) {
    setActionStatus("Select at least one area to redact.", true);
    return;
  }
  setActionStatus("Preparing your redacted copy...");
  if (dom.redact) dom.redact.disabled = true;
  const options: RedactionOptions = {
    style: currentStyle(),
    stampText: stampLabel(),
    padding: 2,
    fillColor: "#000000",
  };
  const reply = await sendRedactRequest(session, built, options);
  // The worker answers { ok: false, error } for a refusal. Treat the response
  // shape as untrusted: a redaction that reports failure must not read as a
  // saved file.
  if (reply?.ok === true) {
    setActionStatus("Saved. The original file was not changed.");
  } else {
    setActionStatus(reply?.error ? String(reply.error) : "The redaction could not be completed.", true);
  }
  if (dom.redact) dom.redact.disabled = selected.size === 0;
}

/** Next zoom step outward, or inward when already at the smallest one. */
function stepZoomOut(): void {
  if (zoom === ZOOM_FIT) {
    const stage = dom.pages?.parentElement?.clientWidth ?? 0;
    const widest = session?.pages.reduce((n, p) => Math.max(n, p.widthPx), 0) ?? 0;
    // Start from the widest page actually on screen, so "zoom out" from Fit
    // lands on a real readable scale instead of an arbitrary one.
    setZoom(widest > 0 && stage > 0 ? Math.min(MAX_ZOOM, stage / widest) : 1);
    return;
  }
  const below = ZOOM_STEPS.findLast((z) => z < zoom);
  setZoom(below ?? MIN_ZOOM);
}

function stepZoomIn(): void {
  if (zoom === ZOOM_FIT) {
    // One step past Fit would be a different number every window, so Fit zooms
    // to 100% (real pixels) and the explicit steps take it from there.
    setZoom(1);
    return;
  }
  const above = ZOOM_STEPS.find((z) => z > zoom);
  setZoom(above ?? MAX_ZOOM);
}

function requestPrintVerification(): Promise<boolean> {
  const dialog = dom.printVerifyDialog;
  const dismiss = dom.printVerifyDismiss;
  const understood = dom.printVerifyUnderstood;
  const desc = document.getElementById("print-verify-desc");
  if (!dialog || !dismiss || !understood) return Promise.resolve(false);
  if (desc) desc.textContent = t(reviewLang, verifyDescKey("document"));
  dismiss.textContent = t(reviewLang, "verify_cancel_export");
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (approved: boolean): void => {
      if (settled) return;
      settled = true;
      dismiss.removeEventListener("click", onDismiss);
      understood.removeEventListener("click", onUnderstood);
      dialog.removeEventListener("cancel", onDismiss);
      if (dialog.open) dialog.close();
      resolve(approved);
    };
    const onDismiss = (): void => finish(false);
    const onUnderstood = (): void => finish(true);
    dismiss.addEventListener("click", onDismiss);
    understood.addEventListener("click", onUnderstood);
    dialog.addEventListener("cancel", onDismiss);
    if (!openDialogSafely(dialog)) {
      finish(false);
    }
  });
}

function wire(): void {
  dom.print?.addEventListener("click", async () => {
    if (!session) return;
    if (!(await ensureDocSandboxReady(reviewLang))) return;
    if (!(await requestPrintVerification())) return;
    await chrome.runtime.sendMessage({
      type: "POPUP_DOC_PRINT",
      requestId: crypto.randomUUID(),
      fileKey: session.fileKey,
    });
  });
  dom.zoomOut?.addEventListener("click", stepZoomOut);
  dom.zoomIn?.addEventListener("click", stepZoomIn);
  dom.zoomFit?.addEventListener("click", () => {
    zoom = ZOOM_FIT;
    applyZoom();
  });
  dom.selectAll?.addEventListener("click", () => {
    for (const f of findings) selected.add(f.id);
    renderFindingsList();
    for (const redraw of redrawers) redraw();
  });
  dom.selectNone?.addEventListener("click", () => {
    selected.clear();
    renderFindingsList();
    for (const redraw of redrawers) redraw();
  });
  dom.clearDrawn?.addEventListener("click", () => {
    for (const id of [...selected]) {
      const finding = findings.find((f) => f.id === id);
      if (finding?.custom) selected.delete(id);
    }
    findings = findings.filter((f) => !f.custom);
    renderFindingsList();
    for (const redraw of redrawers) redraw();
  });
  dom.undoDrawn?.addEventListener("click", () => {
    for (let i = findings.length - 1; i >= 0; i--) {
      // eslint-disable-next-line security/detect-object-injection
      if (findings[i].custom) {
        // eslint-disable-next-line security/detect-object-injection
        selected.delete(findings[i].id);
        findings.splice(i, 1);
        break;
      }
    }
    renderFindingsList();
    for (const redraw of redrawers) redraw();
  });
  dom.style?.addEventListener("change", () => {
    if (dom.stampRow) dom.stampRow.hidden = currentStyle() !== "stamp";
    for (const redraw of redrawers) redraw();
  });
  dom.stampText?.addEventListener("input", () => {
    for (const redraw of redrawers) redraw();
  });
  dom.confirmGo?.addEventListener("click", () => {
    dom.confirm?.close();
    void requestRedaction();
  });
  dom.close?.addEventListener("click", () => window.close());

  // Ctrl/Cmd +/- and 0 are what a reader reaches for on a document, and the
  // same gesture must not scroll or zoom the browser instead.
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        stepZoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        stepZoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        zoom = ZOOM_FIT;
        applyZoom();
      }
    },
    { capture: true }
  );

  // The worker broadcasts progress and completion; reflect it here so the page
  // is not a silent black box while a redaction runs.
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    if (typeof raw !== "object" || raw === null) return;
    const message = raw as { type?: string; userMessage?: string; outputName?: string; problem?: string };
    if (message.type === "POPUP_DOC_STATUS" && message.problem) {
      setActionStatus(message.problem, true);
    } else if (message.type === "POPUP_DOC_ERROR" && message.userMessage) {
      setActionStatus(message.userMessage, true);
      if (dom.redact) dom.redact.disabled = false;
    } else if (message.type === "POPUP_DOC_DONE" && message.outputName) {
      setActionStatus(`Saved ${message.outputName}. The original was not changed.`);
      if (dom.redact) dom.redact.disabled = false;
    }
  });
}

wire();
void hydrateFromSession();
