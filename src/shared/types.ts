// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { RedactionVerifyMethod } from "../document-pipeline/verify.js";
/**
 * Shared data model for the redaction extension.
 * These types cross every trust boundary (popup <-> service worker <-> content
 * script) and must stay plain JSON-serializable. Never attach DOM nodes or
 * runtime-only handles here.
 */

import type { CustomPattern, CommunityAccount, CommunityRule } from "./customPatterns";
import type { PatternTestResult, WizardAnalysis } from "./wizardAnalyzer";
import type { ImageCandidate } from "./messages";
import type { AccountView } from "./account";
import type { NotificationPreferences } from "./settings.js";
import type { AuditEvent } from "./audit.js";
import type { ParsedName } from "../content/detectors/nameParser.js";
import type { PriorityItem } from "./priorityItems.js";

export type FindingCategory =
  | "email"
  | "phone"
  | "ssn"
  | "dob"
  | "medical_record_number"
  | "member_id"
  | "npi"
  | "dea"
  | "mbi"
  | "address"
  | "payment_card"
  | "secrets"
  | "possible_name"
  | "custom"
  | "canadian_sin"
  | "uk_nhs"
  | "aadhaar"
  | "pan_india"
  | "australian_tfn"
  | "cpf"
  | "ip_address"
  | "username"
  | "bank_account"
  | "financial";

/**
 * Entity types the medical dictionary detector emits. They all share the
 * medical_record_number category, so category alone cannot tell a drug or
 * condition from an MRN; consumers that merge/filter medical findings must
 * match the whole set, not just "medical_term" — matching only that one
 * silently dropped conditions, medications and abbreviations (A8/B8).
 */
export function isMedicalEntityType(entityType: string | undefined): boolean {
  return (
    entityType === "medical_term" ||
    entityType === "medical_condition" ||
    entityType === "medication" ||
    entityType === "prescription" ||
    (typeof entityType === "string" &&
      (entityType.startsWith("medication:") || entityType.startsWith("medical_abbrev:")))
  );
}

export type FindingSource = "local-rules" | "local-model" | "gateway" | "attr" | "custom-pattern" | "selection";

/** Provenance carried by the unified local scan contract. */
export interface FindingProvenance {
  scanId?: string;
  jobId?: string;
  detectorId?: string;
  detectorVersion?: string;
  resourceVersion?: string;
  targetId?: string;
  pageId?: string;
  frameId?: number;
}

export type FindingReviewStatus = "unreviewed" | "reviewed" | "dismissed";
export type FindingPolicyAction = "allow" | "review" | "redact" | "block";
export type FindingUserDecision = "keep" | "deselect" | "manual-redaction";

/**
 * Why a finding is NOT hidden on the page after a scan (A3 UX-truth).
 * Every unselected finding must carry one of these (or be derivable as
 * "deselected") so the UI can label it left-visible-for-review instead of
 * silently leaving e.g. one name readable after masking.
 */
export type LeftVisibleReason =
  | "review-only"
  | "single-name-review"
  | "report-only-attribute"
  | "no-page-rect"
  | "deselected";

/** Document kinds the offscreen pipeline can process. */
export type DocKind = "pdf" | "image" | "docx";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Finding {
  id: string;
  category: FindingCategory;
  confidence: number; // 0..1
  source: FindingSource;
  /** Always masked, e.g. "j***@example.com". Never the raw value. */
  preview: string;
  /** Node id assigned by the content script's extraction pass. */
  nodeId: string;
  /**
   * Character offsets into the combined scan text. 0/0 is the "no text
   * span" sentinel for findings located by nodeId/rects only (promoted
   * table-cell names with no mappable segment, document custom areas);
   * negative offsets are never valid and fail message validation.
   */
  startOffset: number;
  endOffset: number;
  /** One or more page rectangles covered by this finding. */
  rects: Rect[];
  /** Minimized surrounding context, always masked. */
  contextPreview?: string;
  /**
   * Accessibility attribute this finding was found in (source === "attr").
   * The exact attribute name, e.g. "aria-label". Report-only findings are
   * never selectable for masking and never mutate the DOM.
   */
  attribute?: string;
  /** Specific PHI entity classification (e.g. "mrn", "diagnosis", "medication", "patient_name", "dob") */
  entityType?: string;
  /** Structured name components for possible_name findings (additive; never the raw value). */
  parsedName?: ParsedName;
  /** Browser frameId where this finding originated (0 = top frame, >0 = injected subframe). */
  frameId?: number;
  /** Optional provenance fields used by additive rescans and durable document jobs. */
  provenance?: FindingProvenance;
  reviewStatus?: FindingReviewStatus;
  policyAction?: FindingPolicyAction;
  userDecision?: FindingUserDecision;
  /** True when this finding was created by an additive pass rather than the initial scan. */
  additive?: boolean;
  /** True when the region was created manually and must survive detector rescans. */
  manualRedaction?: boolean;
  selected: boolean;
  /** Set when selected is false: why this finding stays visible (A3). */
  leftVisibleReason?: LeftVisibleReason;
}

export type RedactionStyle = "blackout" | "whiteout" | "stamp";
export type ClinicMode = "general" | "pediatrics" | "obgyn" | "geriatrics" | "urology";

export interface RedactionOptions {
  style?: RedactionStyle;
  stampText?: string;
  padding?: number;
  fillColor?: string;
  /**
   * Generate and stage the redacted copy but do not download it yet, so the
   * popup can run the pre-export verification after the redaction exists and
   * before anything leaves the extension (Item 8). The staged copy is then
   * exported through the pending-download path.
   */
  deferDownload?: boolean;
}

export type ScanMode = "local" | "cloud";

/**
 * Media provenance for a single visual-capture queue item sent from the content
 * script to the service worker. The service worker dispatches each item to the
 * offscreen OCR / PDF pipeline asynchronously after a DOM scan. No pixel data
 * is included — only URLs, pre-extracted data: URLs (small only), and rects.
 */
export interface VisualCaptureRequestItem {
  sourceId: string;
  sourceType: "image-ocr" | "canvas-ocr" | "video-frame-ocr" | "pdf-text" | "pdf-ocr" | "screenshot-ocr";
  cssSelector: string;
  elementTag: string;
  resourceUrl?: string;
  /**
   * Pre-extracted data: URL for untainted canvases and small inline data: images.
   * Must start with "data:image/" when set. Omitted for large images and cross-
   * origin assets so the message stays under MAX_MESSAGE_BYTES.
   */
  dataUrl?: string;
  cropRect?: { x: number; y: number; width: number; height: number };
  visibility: "VISIBLE_IN_VIEWPORT" | "VISIBLE_OUT_OF_VIEWPORT" | "HIDDEN_COLLAPSED_UI" | "HIDDEN_METADATA" | "UNVERIFIED_VISIBILITY";
}

/** A PDF resource that needs local parsing by the offscreen document-pipeline. */
export interface PdfExtractRequestItem {
  url: string;
  cssSelector: string;
  isTopLevel: boolean;
}

/**
 * Honest coverage classification for the scan session. Reported in scan stats
 * so the popup can display the correct status badge.
 *
 * INVARIANT: "NO_SENSITIVE_DATA_DETECTED" is only emitted when every discovered
 * content region was successfully inspected (deferredMediaCount===0 and no
 * unscannable regions). Any other outcome that conflates "couldn't inspect" with
 * "nothing found" violates the fail-closed architecture.
 */
export type ScanCoverageStatus =
  | "FULLY_SCANNED"
  | "PARTIALLY_SCANNED"
  | "UNSUPPORTED_CONTENT_PRESENT"
  | "BLOCKED_BY_BROWSER_SECURITY"
  | "NO_SENSITIVE_DATA_DETECTED"
  | "SCAN_FAILED";

export interface IncompleteWindowInfo {
  windowIndex: number;
  reason: string;
}

export type CoverageWarningCause =
  | "incomplete_window"
  | "truncated"
  | "cross_origin_iframe"
  | "closed_shadow_root"
  | "canvas_only"
  | "category_off";

export interface CoverageWarning {
  cause: CoverageWarningCause;
  count: number;
  detail?: string;
}

export interface ScanStats {
  visibleChars: number;
  /** Characters of accessibility-attribute text also analyzed. */
  attrChars?: number;
  truncated: boolean;
  /** Number of content windows actually scanned (chunked full-page scanning, P6/D4). */
  windowsScanned?: number;
  /** Total content windows extracted for the page (P6/D4). */
  windowsTotal?: number;
  /** Windows that could not be scanned (with 1-based index and plain-language reason). */
  incompleteWindows?: IncompleteWindowInfo[];
  /**
   * The findings list was capped to fit the runtime message limit.
   * totalFindings is the true match count; the popup reports partial results.
   */
  findingsTruncated?: boolean;
  totalFindings?: number;
  startedAt?: number;
  finishedAt?: number;
  /**
   * Visual media regions queued for async OCR / PDF extraction.
   * The service worker processes these after the DOM scan completes and merges
   * the resulting findings into a follow-up POPUP_STATE update.
   */
  visualQueue?: VisualCaptureRequestItem[];
  /** PDF URLs (embedded or top-level viewer) queued for local extraction. */
  pdfQueue?: PdfExtractRequestItem[];
  /**
   * Number of visual regions beyond the per-pass budget cap that were deferred.
   * When > 0 the popup shows a "Scan N more images" offer.
   */
  deferredMediaCount?: number;
  /** Honest coverage classification based on what was and was not inspected. */
  coverageStatus?: ScanCoverageStatus;
  /** Explicit unscannable or partially scanned region causes surfaced in the popup (C3). */
  coverageWarnings?: CoverageWarning[];
  /** Raw iframe count observed in top frame DOM (Item 6). */
  domFramesSeen?: number;
  /** Number of same-origin iframes directly traversed by top frame (Item 6). */
  sameOriginFramesRead?: number;
  /** Inaccessible iframe boundaries reported by top frame for SW frame-coverage reconciliation (Item 6). */
  frameBoundaries?: Array<{
    skipReason?: "cross-origin-no-permission" | "sandboxed-no-same-origin" | "about-blank-or-srcdoc" | "frame-scan-timeout";
    origin?: string;
    fixable?: boolean;
  }>;
  /** Honest multi-frame coverage summary computed by the SW (Item 6). */
  frameCoverage?: {
    framesFound: number;
    framesScanned: number;
    framesSkippedCount: number;
    complete: boolean;
    summaryLine: string;
  };
  /** Custom name profiles that were skipped during this scan with human-readable reasons (Item 2). */
  skippedProfiles?: string[];
  /**
   * Findings the user's Never block rules excepted in this scan. Disclosed
   * wherever counts/coverage are shown; excepted findings are never counted
   * as protected.
   */
  exceptedCount?: number;
}


/**
 * Typed message contract between extension contexts. Discriminated unions only;
 * every message is validated at runtime on arrival.
 */

export type PinnedTargetStatus = "unpinned" | "pinned" | "navigated" | "closed";

export interface ScannableTabSummary {
  tabId: number;
  title: string;
  url: string;
  domain: string;
  active: boolean;
  /** Browser-provided favicon URL when the tab exposes one; absent otherwise. */
  favIconUrl?: string;
}

export interface PinnedTargetInfo {
  status: PinnedTargetStatus;
  pinnedTabId: number | null;
  title?: string;
  url?: string;
  domain?: string;
  scannedUrl?: string;
  closedTitle?: string;
  closedDomain?: string;
  availableTabs: ScannableTabSummary[];
}

export type SupabasePairingState = "local_only" | "redeeming" | "paired" | "paired_offline";
export type OwningBackend = "supabase" | "azure";

/**
 * Labels for the in-page manual-redaction ("custom editing") toolbar.
 * Sent from the popup (which owns the UI language) through the worker to
 * the content script, so the content bundle needs no i18n dictionary.
 * Strings only — cover geometry/content never travels in a message.
 */
export interface ManualRedactLabels {
  title: string;
  instructions: string;
  apply: string;
  cancel: string;
  coverSelection: string;
  removeCover: string;
  coverLabel: string;
  coverCount: string;
  noSelection: string;
}

export type PopupMessage =
  | { type: "POPUP_SCAN"; requestId: string; mode: ScanMode; tabId?: number; selectedProfileIds?: string[] }
  | { type: "POPUP_SET_PRIORITY_ITEMS_SESSION"; requestId: string; items: PriorityItem[] }
  | { type: "POPUP_CLEAR_PRIORITY_ITEMS_SESSION"; requestId: string }
  | { type: "POPUP_PIN_TAB"; requestId: string; tabId: number | null; pinCurrent?: boolean }
  | { type: "POPUP_APPLY_MASKS"; requestId: string; findingIds: string[]; tabId?: number }
  | { type: "POPUP_REMOVE_MASKS"; requestId: string; tabId?: number }
  | { type: "POPUP_MANUAL_REDACT_START"; requestId: string; tabId?: number; labels: ManualRedactLabels }
  | { type: "POPUP_COPY_REDACTED"; requestId: string; findingIds: string[]; tabId?: number }
  | { type: "POPUP_CLEAR_DATA"; requestId: string; tabId?: number }
  | { type: "POPUP_GET_STATE"; requestId: string; tabId?: number }
  | { type: "POPUP_SET_MODE"; requestId: string; mode: ScanMode }
  | { type: "POPUP_DOC_PREVIEW"; requestId: string; fileKey: string; name: string; mimeType: string; kind: DocKind; pageOffset?: number; totalPages?: number; selectedProfileIds?: string[]; pageChunkSize?: "full" | 20 | 40 | 60 | 80 }
  | { type: "POPUP_DOC_SCAN_NAMES"; requestId: string; docId?: string; selectedProfileIds?: string[] }
  | { type: "POPUP_DOC_SCAN_MEDICAL"; requestId: string; docId?: string }
  /**
   * Count a document's pages before scanning it, so the popup can disclose its
   * real length and ask which window to scan. Renders and detects nothing.
   */
  | { type: "POPUP_DOC_COUNT"; requestId: string; fileKey: string; name: string; mimeType: string; kind: DocKind }
  | { type: "POPUP_DOC_REDACT"; requestId: string; docId: string; fileKey: string; name: string; mimeType: string; kind: DocKind; boxes: { pageIndex: number; rects: Rect[] }[]; findingIds: string[]; options?: RedactionOptions }
  | { type: "POPUP_DOC_CLEAR"; requestId: string; docId?: string; fileKey?: string }
  /**
   * Lift an image off the active page into the Document Studio. Used when a page
   * scan finds no text to read, which is what an image-only page looks like.
   */
  | { type: "POPUP_DOC_CAPTURE_IMAGE"; requestId: string; src: string; name: string }
  | { type: "POPUP_DOC_CANCEL"; requestId: string; docId?: string; fileKey?: string }
  | { type: "POPUP_GET_STAGED_STATS"; requestId: string }
  | { type: "POPUP_PURGE_STAGED_DATA"; requestId: string; includeIdleSession?: boolean }
  | { type: "POPUP_PENDING_DOWNLOADS_GET"; requestId: string }
  | { type: "POPUP_PENDING_DOWNLOAD_RETRY"; requestId: string; copyId: string }
  | { type: "POPUP_PENDING_DOWNLOAD_CANCEL"; requestId: string; copyId: string }
  | { type: "POPUP_PENDING_DOWNLOAD_DISCARD"; requestId: string; copyId: string }
  | { type: "POPUP_CONFIRM_FALLBACK_DOWNLOAD"; requestId: string; copyId: string; downloadId?: number }
  | { type: "POPUP_DOC_RESUME"; requestId: string; docId: string }
  /**
   * Opens the read-only print/PDF view for an already-redacted document. The
   * fileKey names a manifest in the shared store; the page loads the page
   * bitmaps itself, so no image crosses the message boundary.
   */
  | { type: "POPUP_DOC_PRINT"; requestId: string; fileKey: string }
  | {
      /**
       * The popup's actual delivery outcome for an artifact the worker could not
       * hand to the browser itself.
       *
       * The audit chain must record what happened to the user's file, not what
       * happened inside the worker. When the worker's own `chrome.downloads` call
       * fails and the popup takes over, only the popup knows whether the file
       * actually arrived - so the worker defers the audit record until this
       * arrives, and records "error" if it never does.
       */
      type: "POPUP_DOC_DELIVERY_REPORT";
      requestId: string;
      delivered: boolean;
    }
  | { type: "POPUP_EXPORT_AUDIT"; requestId: string }
  | { type: "POPUP_RECORD_AUDIT"; requestId: string; event: AuditEvent; failClosed?: boolean }
  | { type: "POPUP_UNDO_MASKS"; requestId: string; tabId?: number }
  | { type: "POPUP_SET_NOTIFICATIONS"; requestId: string; enabled: boolean }
  | { type: "POPUP_SET_NOTIFICATION_PREFS"; requestId: string; prefs: Partial<NotificationPreferences> }
  | { type: "POPUP_ACCOUNT_SAVE"; requestId: string; gatewayOrigin: string; apiKey: string }
  | { type: "POPUP_ACCOUNT_CLEAR"; requestId: string }
  | { type: "POPUP_ACCOUNT_PURCHASE"; requestId: string; planId: string }
  | { type: "POPUP_ACCOUNT_PORTAL"; requestId: string }
  | { type: "POPUP_MANAGEMENT_CHECK_RECOVERY"; requestId: string }
  | { type: "POPUP_WIZARD_ANALYZE"; requestId: string; positiveExamples: string[]; negativeExamples: string[] }
  | { type: "POPUP_WIZARD_TEST"; requestId: string; regex: string; sampleText: string }
  | { type: "POPUP_CUSTOM_PATTERNS_GET"; requestId: string }
  | { type: "POPUP_CUSTOM_PATTERN_SAVE"; requestId: string; pattern: CustomPattern }
  | { type: "POPUP_CUSTOM_PATTERN_DELETE"; requestId: string; patternId: string }
  | { type: "POPUP_COMMUNITY_ACCOUNT_GET"; requestId: string }
  | { type: "POPUP_COMMUNITY_ACCOUNT_LINK_FREE"; requestId: string }
  | { type: "POPUP_COMMUNITY_ACCOUNT_UNLINK"; requestId: string }
  | { type: "POPUP_COMMUNITY_CONTRIBUTE"; requestId: string; patternId: string }
  | { type: "POPUP_COMMUNITY_FETCH_COMMUNITY_RULES"; requestId: string }
  | { type: "POPUP_API_CONNECT"; requestId: string; apiUrl?: string; token?: string }
  | { type: "POPUP_API_DISCONNECT"; requestId: string }
  | { type: "POPUP_API_GET_STATUS"; requestId: string }
  | { type: "POPUP_API_SYNC_POLICY"; requestId: string }
  | { type: "POPUP_API_SUBMIT_LOGIC"; requestId: string; patternId: string }
  | { type: "POPUP_OAUTH_CONNECT"; requestId: string }
  | { type: "POPUP_OAUTH_CALLBACK"; requestId: string; code: string; state: string }
  | {
      type: "POPUP_OAUTH_STATUS";
      requestId: string;
      connected: boolean;
      message?: string;
      tenantId?: string;
      tenantName?: string;
      apiUrl?: string;
      capabilities?: string[];
    }
  | { type: "POPUP_MANAGEMENT_GET_STATUS"; requestId: string }
  | {
      type: "POPUP_MANAGEMENT_ENROLL";
      requestId: string;
      organizationId: string;
      organizationName?: string;
      employeeId: string;
      employeeEmail?: string;
      coordinatorUrl?: string;
    }
  | { type: "POPUP_MANAGEMENT_UNENROLL"; requestId: string }
  | { type: "POPUP_SYNC_MANAGED_POLICY"; requestId: string; force?: boolean }
  | { type: "SUPABASE_PAIR_REDEEM"; requestId: string; code: string; email?: string; confirmReplace?: boolean }
  | { type: "SUPABASE_PAIR_STATUS"; requestId: string }
  | { type: "SUPABASE_PAIR_UNPAIR"; requestId: string }
  | { type: "SUPABASE_POLICY_SYNC"; requestId: string; force?: boolean };

export interface ScanSettingsMessage {
  enabledCategories: FindingCategory[];
  maxVisibleChars: number;
  maxNodeChars: number;
  maskPlaceholders: boolean;
  /** Session timeout in milliseconds, or 0 for "never". */
  sessionTimeoutMs: number;
  confidenceThresholds?: Record<FindingCategory, number>;
  autoMaskSingleNames?: boolean;
  medicalDictionaryEnabled?: boolean;
  clinicMode?: ClinicMode;
  priorityItemsEnabled?: boolean;
  priorityItems?: PriorityItem[];
  /** Priority Items enabled but vault locked: they were NOT checked. */
  priorityItemsLocked?: boolean;
  alwaysScanNames?: boolean;
  alwaysScanMedicalTerms?: boolean;
  rescanOnNavigation?: boolean;
  /** Administrator-enforced categories: user Never block rules never except these. */
  protectedCategories?: FindingCategory[];
  windowChars?: number;
  windowOverlapChars?: number;
  maxTotalWindows?: number;
}

export type WorkerMessage =
  | { type: "SCAN_PAGE"; requestId: string; mode: ScanMode; sessionId: string; settings: ScanSettingsMessage; selectedProfileIds?: string[] }
  /**
   * Service-worker nudge after a same-document URL change (pushState /
   * replaceState / hash / back) on a tab that had an active scan session.
   * The content script's own history patch cannot see page-world
   * pushState calls from its isolated world, so the worker (which sees
   * every tabs.onUpdated URL change) asks it to re-run the navigation
   * rescan. The content script dedupes against a hash/popstate rescan it
   * already scheduled for the same URL.
   */
  | { type: "NAVIGATION_RESCAN"; requestId: string; mode: ScanMode; url: string; settings: ScanSettingsMessage; selectedProfileIds?: string[] }
  /**
   * Service-worker clear after a same-document URL change when the user
   * deliberately opted out of rescan-on-navigation. The worker clears its
   * stored session and the popup; this tells the content script to clear
   * its session/masks too, so painted masks never stand over a page the
   * popup honestly reports as unscanned (0/0). Page-world pushState is
   * invisible to the content script's isolated-world history patch, so
   * without this the mutation layer kept re-masking the new page.
   */
  | { type: "NAVIGATION_CLEAR"; requestId: string; url: string }
  | {
      type: "SCAN_PROGRESS";
      requestId: string;
      sessionId: string;
      windowsCompleted: number;
      windowsTotal: number;
      charsScanned: number;
      charsTotal: number;
      findingsSoFar: number;
    }
  | {
      type: "SCAN_RESULT_CHUNK";
      requestId: string;
      sessionId: string;
      chunkIndex: number;
      totalChunks: number;
      findings: Finding[];
    }
  | {
      type: "SCAN_RESULT";
      requestId: string;
      sessionId: string;
      findings: Finding[];
      stats: ScanStats;
      chunkIndex?: number;
      totalChunks?: number;
    }
  | { type: "CONTENT_ERROR"; requestId: string; sessionId: string; code: string; userMessage: string }
  | { type: "CONTENT_GET_NAME_DICTIONARIES"; requestId: string }
  | { type: "CONTENT_LOGIN_MODE_STATE"; requestId: string; active: boolean }
  /** Paste/submit guard fetching the unlocked Priority Items session (content → SW). */
  | { type: "CONTENT_GET_PRIORITY_ITEMS_SESSION"; requestId: string }
  /** Value-free ping that the Priority Items session changed; guards re-fetch (SW → content). */
  | { type: "PRIORITY_ITEMS_SESSION_CHANGED"; requestId: string }
  | { type: "CONTENT_GET_MEDICAL_DICTIONARY"; requestId: string }
  | { type: "CONTENT_GET_MEDICAL_PACKS"; requestId: string; clinicMode?: ClinicMode }
  | { type: "APPLY_MASKS"; requestId: string; sessionId: string; findingIds: string[] }
  | { type: "REMOVE_MASKS"; requestId: string; sessionId: string }
  | { type: "COPY_REDACTED_TEXT"; requestId: string; sessionId: string; findingIds: string[] }
  | { type: "COPY_REDACTED_TEXT_RESULT"; requestId: string; sessionId: string; text: string }
  | { type: "CONTEXT_REDACT_SELECTION"; requestId: string; selectionText?: string; settings?: ScanSettingsMessage }
  | { type: "CONTEXT_MASK_SELECTION"; requestId: string; selectionText?: string; settings?: ScanSettingsMessage }
  | { type: "MANUAL_REDACT_START"; requestId: string; labels: ManualRedactLabels }
  /** Async OCR/PDF findings from a visual-capture queue item (content → SW). */
  | { type: "SCAN_PAGE_VISUAL_RESULT"; requestId: string; sessionId: string; sourceId: string; findings: Finding[] }
  | { type: "CONTENT_SHOW_TOAST"; requestId: string; level?: "info" | "success" | "warning" | "danger"; title: string; message: string; durationMs?: number; actionLabel?: string }
  /** Coverage status broadcast from the SW to the popup after all async media results are merged. */
  | { type: "POPUP_SCAN_COVERAGE"; requestId: string; coverageStatus: string; deferredMediaCount: number };


export type ExtensionMessage = PopupMessage | WorkerMessage | PopupFromWorker;

/**
 * The three states a document redaction moves through, in order.
 *
 * They are deliberately distinct because they carry different guarantees:
 *   - detected:  values were found on the page. Nothing has been removed yet.
 *   - redacted:  an output artifact exists with boxes painted.
 *   - verified:  the output was re-read and the boxes confirmed covered.
 *
 * "Redacted" without "verified" is a claim about work done, not about the file.
 * Collapsing the two is how a redaction tool ends up confidently handing back a
 * document that still shows the value it promised to remove.
 */
export type DocRedactionStage = "detected" | "redacted" | "verified";

export interface PopupState {
  mode: ScanMode;
  operatingMode?: "LOCAL" | "MANAGE";
  scanning: boolean;
  findings: Finding[];
  scanned: boolean;
  truncated: boolean;
  /** True when the findings list was capped for transport; see ScanStats. */
  findingsTruncated?: boolean;
  totalFindings?: number;
  visibleChars: number;
  /**
   * Document-sized images on the page, reported only when a scan read no text.
   * A page that is an image has nothing else to offer, so the popup turns these
   * into a route into the Document Studio rather than reporting a false
   * all-clear.
   */
  imageCandidates?: ImageCandidate[];
  error?: { code: string; userMessage: string };
  consentRequired: boolean;
  sessionId?: string;
  /**
   * Honest classification of the completed scan, carried so the coverage panel
   * reports what was actually inspected. Absent when no scan has completed.
   */
  coverageStatus?: ScanCoverageStatus;
  /** Visual regions found beyond the per-pass budget that were not queued. */
  deferredMediaCount?: number;
  /** Number of DOM scan windows completed (P6/D4). */
  windowsScanned?: number;
  /** Total DOM scan windows discovered on the page (P6/D4). */
  windowsTotal?: number;
  /** Any windows that could not be scanned, named for honest reporting. */
  incompleteWindows?: IncompleteWindowInfo[];
  /** Explicit unscannable or partially scanned region causes surfaced in the popup (C3). */
  coverageWarnings?: CoverageWarning[];
  /** Honest multi-frame coverage summary computed by the SW (Item 6). */
  frameCoverage?: {
    framesFound: number;
    framesScanned: number;
    framesSkippedCount: number;
    complete: boolean;
    summaryLine: string;
  };
  /** Custom name profiles that were skipped during this scan with human-readable reasons (Item 2). */
  skippedProfiles?: string[];
  /** Findings excepted by the user's Never block rules; disclosed, not protected. */
  exceptedCount?: number;
  /** Explicit pinned scan target state and available scannable tabs (Task A2 / Decision D2). */
  pinnedTarget?: PinnedTargetInfo;
}

/** One processed document page for the review UI (thumbnails only, no raw text). */
export interface DocPageMeta {
  index: number;
  widthPx: number;
  heightPx: number;
  /**
   * Key of the scaled-down page image in the shared document store; the popup
   * resolves it to an object URL. Carrying the image itself would exceed
   * MAX_MESSAGE_BYTES and cause the whole message to be rejected.
   */
  previewKey: string;
  /**
   * Key of the real-resolution page image used by the full-screen review page.
   *
   * Optional because a session persisted by an older build has no such key, and
   * a restored session must still open; the review surface falls back to
   * `previewKey` when it is absent or its bytes have gone.
   */
  pageImageKey?: string;
  /** True when OCR ran on this page with low/empty token confidence (uncertain, never clean). */
  lowOcrConfidence?: boolean;
  findings: Finding[];
}

export type PopupFromWorker =
  | { type: "POPUP_STATE"; requestId: string; state: PopupState; chunkIndex?: number; totalChunks?: number }
  | {
      type: "POPUP_SCAN_PROGRESS";
      requestId: string;
      sessionId: string;
      windowsCompleted: number;
      windowsTotal: number;
      charsScanned: number;
      charsTotal: number;
      findingsSoFar: number;
    }
  | {
      type: "POPUP_STATE_CHUNK";
      requestId: string;
      sessionId: string;
      chunkIndex: number;
      totalChunks: number;
      findings: Finding[];
    }
  | { type: "POPUP_COPY_RESULT"; requestId: string; text: string }
  | {
      type: "POPUP_AUDIT_EXPORT";
      requestId: string;
      jsonl: string;
      signatureBase64: string;
      publicKeyJwk: JsonWebKey;
      exportedAt: string;
      eventCount: number;
    }
  | { type: "POPUP_UNDO_DONE"; requestId: string; canUndo: boolean }
  | {
      type: "POPUP_DOC_STATE";
      requestId: string;
      docId: string;
      name: string;
      fileKey: string;
      mimeType: string;
      kind: DocKind;
      pages: DocPageMeta[];
      /**
       * How many pages the document really has.
       *
       * Optional because a session persisted by an older build predates it and
       * must still restore; the popup then treats the scanned pages as the whole
       * document. When present it is what lets the studio say "pages 21-40 of
       * 47" instead of "20 pages" - the difference between a partial scan that
       * is disclosed and one that is implied to be complete.
       */
      totalPages?: number;
      /** 0-based index of the first page this pass scanned; 0 from the start. */
      pageOffset?: number;
      /**
       * True when a Word document exceeded the character cap and was cut short.
       * Optional because a session persisted by an older build predates it; the
       * popup then makes no claim about the text it did not read.
       */
      truncated?: boolean;
      /** Priority Items enabled but vault locked during this pass: not checked. */
      priorityItemsLocked?: boolean;
      /** Findings excepted by the user's Never block rules in this pass. */
      exceptedCount?: number;
      addedNameCandidates?: number;
      addedMedicalTerms?: number;
      error?: { code: string; userMessage: string };
    }
  | {
      type: "POPUP_PENDING_DOWNLOADS_STATE";
      requestId: string;
      downloads: Array<{
        copyId: string;
        fileKey: string;
        downloadId: number | null;
        filename: string;
        mimeType: string;
        bytes: number;
        createdAt: number;
        state: "pending" | "complete" | "interrupted";
        error?: string;
        canResume?: boolean;
        needsRetentionConfirm?: boolean;
      }>;
    }
  | {
      type: "POPUP_DOC_DONE";
      requestId: string;
      outputName: string;
      outputBytesBase64?: string;
      outputMimeType?: string;
      /**
       * Set when the redacted pages were staged for the print view. It is a
       * store key, not page content, so the message stays well inside the
       * runtime size budget. Absent means the print view is unavailable.
       */
      printFileKey?: string;
      /** Pending durable redacted download record id when managed by redactedDownloads. */
      pendingCopyId?: string;
      /** True when generation finished but export awaits user verification. */
      downloadDeferred?: boolean;
    }
  | {
      type: "POPUP_DOC_STATUS";
      requestId: string;
      stage: DocRedactionStage;
      /** How many regions were painted, for the "redacted" stage. */
      paintedRegions?: number;
      /** How many regions were confirmed covered, when the stage can be counted. */
      verifiedRegions?: number;
      checkedRegions?: number;
      /**
       * How the check was performed. Surfaced so the UI states exactly what was
       * confirmed instead of implying the file was fully inspected.
       */
      method?: RedactionVerifyMethod;
      /** Present when the stage could not be reached; user-facing text. */
      problem?: string;
    }
  /**
   * The worker staged an image lifted off the page and the popup should now
   * preview it. `degraded` marks a rendered capture rather than the original
   * file, where OCR quality is limited by what was on screen.
   */
  | {
      type: "POPUP_DOC_CAPTURE_READY";
      requestId: string;
      fileKey: string;
      name: string;
      mimeType: string;
      kind: "image";
      source: "original" | "capture";
      degraded: boolean;
    }
  | { type: "POPUP_DOC_ERROR"; requestId: string; code: string; userMessage: string }
  /**
   * The cheap page-count reply. It exists so the studio can ask which pages to
   * scan BEFORE the slow pass; without it a document longer than the cap was
   * silently truncated to its first pages and reported as complete.
   */
  | { type: "POPUP_DOC_COUNT_RESULT"; requestId: string; totalPages: number }
  | { type: "POPUP_NOTIFICATIONS_STATE"; requestId: string; granted: boolean }
  | { type: "POPUP_NOTIFICATION_PREFS_STATE"; requestId: string; prefs: NotificationPreferences; granted?: boolean }
  | {
      type: "POPUP_ACCOUNT_STATE";
      requestId: string;
      gatewayOrigin: string | null;
      linked: boolean;
      /**
       * True when a live API key credential is present in chrome.storage.session
       * this browser session. "linked" (metadata) can outlive the credential: on
       * a fresh browser start the account is still linked but no key is available
       * until the user re-enters it. Never implies the key is stored at rest.
       */
      credentialAvailable?: boolean;
      accountLabel?: string;
      /**
       * Server-decided organization identity: who is signed in, which org and
       * role, the subscription tier, and whether that role may change
       * organization settings.
       *
       * `canManage` is derived in `shared/account.ts` from the verified
       * bootstrap roles, never from anything the user supplied. The popup uses it
       * to choose between the settings form and the wall, and the worker
       * re-checks it before writing — the UI decision is not the control.
       */
      account?: AccountView;
      error?: { code: string; userMessage: string };
    }
  | { type: "POPUP_ACCOUNT_PURCHASE_URL"; requestId: string; url: string }
  | { type: "POPUP_ACCOUNT_PORTAL_URL"; requestId: string; url: string }
  | {
      type: "POPUP_OAUTH_STATUS";
      requestId: string;
      connected: boolean;
      message?: string;
      tenantId?: string;
      tenantName?: string;
      apiUrl?: string;
      capabilities?: string[];
    }
  | { type: "POPUP_WIZARD_ANALYSIS_RESULT"; requestId: string; proposals: WizardAnalysis[] }
  | { type: "POPUP_WIZARD_TEST_RESULT"; requestId: string; testResult: PatternTestResult[] }
  | { type: "POPUP_CUSTOM_PATTERNS_STATE"; requestId: string; patterns: CustomPattern[] }
  | { type: "POPUP_COMMUNITY_ACCOUNT_DETAILS_STATE"; requestId: string; account: CommunityAccount | null }
  | { type: "POPUP_COMMUNITY_CONTRIBUTE_RESULT"; requestId: string; success: boolean; ruleId?: string; error?: string }
  | { type: "POPUP_COMMUNITY_COMMUNITY_RULES_STATE"; requestId: string; rules: CommunityRule[]; error?: string }
  | {
      type: "POPUP_API_STATUS_STATE";
      requestId: string;
      connectionState: string;
      tenantId?: string;
      tenantName?: string;
      apiUrl: string;
      capabilities: string[];
      error?: string;
    }
  | {
      type: "POPUP_API_POLICY_STATE";
      requestId: string;
      success: boolean;
      policyId?: string;
      policyVersion?: string;
      rulesCount?: number;
      error?: string;
    }
  | {
      type: "POPUP_API_SUBMIT_RESULT";
      requestId: string;
      success: boolean;
      submissionId?: string;
      error?: string;
    }
  | {
      type: "POPUP_MANAGEMENT_STATUS_STATE";
      requestId: string;
      mode: "LOCAL" | "MANAGE";
      enrolled: boolean;
      organizationId?: string;
      organizationName?: string;
      employeeId?: string;
      employeeEmail?: string;
      deviceId?: string;
      appliedPolicyId?: string;
      appliedPolicyVersion?: number;
      lastSyncStatus?: string;
      error?: string;
    }
  | {
      type: "SUPABASE_PAIR_STATUS_STATE";
      requestId: string;
      pairingState: SupabasePairingState;
      owningBackend?: OwningBackend | null;
      organisationId?: string;
      organisationName?: string;
      seatId?: string;
      unlocked?: boolean;
      policyId?: string;
      policyVersion?: number;
      policyEnforced?: boolean;
      hasDrift?: boolean;
      driftedKeys?: string[];
      conflict?: {
        detected: boolean;
        existingBackend: OwningBackend;
        incomingBackend: OwningBackend;
        message: string;
      };
      revoked?: boolean;
      revokedNotice?: string;
      lastSyncAt?: string;
      lastHeartbeatAt?: string;
      error?: string;
    }
  | {
      type: "SUPABASE_PAIR_REDEEM_RESULT";
      requestId: string;
      ok: boolean;
      pairingState: SupabasePairingState;
      organisationId?: string;
      organisationName?: string;
      seatId?: string;
      unlocked?: boolean;
      policyVersion?: number;
      conflict?: boolean;
      browserFamily?: string;
      error?: string;
    }
  | {
      type: "POPUP_STAGED_STATS_STATE";
      requestId: string;
      stats: StagedStorageAudit;
      purged?: PurgeStagedDataResult;
    };

export interface StagedStorageAudit {
  totalKeys: number;
  totalBytes: number;
  liveKeys: number;
  liveBytes: number;
  orphanKeys: number;
  orphanBytes: number;
  hasInFlightJob: boolean;
}

export interface PurgeStagedDataResult {
  deletedKeys: number;
  deletedBytes: number;
  preservedLiveSession: boolean;
  remaining: StagedStorageAudit;
}

export const MESSAGE_TYPES = new Set<string>([
  "POPUP_SCAN",
  "POPUP_SET_PRIORITY_ITEMS_SESSION",
  "POPUP_CLEAR_PRIORITY_ITEMS_SESSION",
  "POPUP_PIN_TAB",
  "POPUP_APPLY_MASKS",
  "POPUP_REMOVE_MASKS",
  "POPUP_MANUAL_REDACT_START",
  "POPUP_COPY_REDACTED",
  "POPUP_CLEAR_DATA",
  "POPUP_GET_STATE",
  "POPUP_SET_MODE",
  "POPUP_DOC_PREVIEW",
  "POPUP_DOC_SCAN_NAMES",
  "POPUP_DOC_SCAN_MEDICAL",
  "POPUP_DOC_COUNT",
  "POPUP_DOC_COUNT_RESULT",
  "POPUP_DOC_REDACT",
  "POPUP_DOC_CLEAR",
  "POPUP_DOC_CANCEL",
  "POPUP_DOC_PRINT",
  "POPUP_DOC_STATUS",
  "POPUP_DOC_DELIVERY_REPORT",
  "SCAN_PAGE",
  "NAVIGATION_RESCAN",
  "NAVIGATION_CLEAR",
  "SCAN_PROGRESS",
  "SCAN_RESULT_CHUNK",
  "SCAN_RESULT",
  "CONTENT_ERROR",
  "CONTENT_GET_NAME_DICTIONARIES",
  "CONTENT_LOGIN_MODE_STATE",
  "CONTENT_GET_PRIORITY_ITEMS_SESSION",
  "PRIORITY_ITEMS_SESSION_CHANGED",
  "CONTENT_GET_MEDICAL_DICTIONARY",
  "CONTENT_GET_MEDICAL_PACKS",
  "APPLY_MASKS",
  "REMOVE_MASKS",
  "COPY_REDACTED_TEXT",
  "COPY_REDACTED_TEXT_RESULT",
  "CONTEXT_REDACT_SELECTION",
  "CONTEXT_MASK_SELECTION",
  "MANUAL_REDACT_START",
  "POPUP_STATE",
  "POPUP_SCAN_PROGRESS",
  "POPUP_STATE_CHUNK",
  "POPUP_COPY_RESULT",
  "POPUP_DOC_STATE",
  "POPUP_DOC_DONE",
  "POPUP_DOC_ERROR",
  "POPUP_DOC_CLEAR",
  "POPUP_DOC_STATUS",
  "POPUP_DOC_CAPTURE_IMAGE",
  "POPUP_DOC_CAPTURE_READY",
  "POPUP_DOC_DELIVERY_REPORT",
  "POPUP_EXPORT_AUDIT",
  "POPUP_RECORD_AUDIT",
  "POPUP_AUDIT_EXPORT",
  "POPUP_UNDO_MASKS",
  "POPUP_UNDO_DONE",
  "POPUP_SET_NOTIFICATIONS",
  "POPUP_SET_NOTIFICATION_PREFS",
  "POPUP_ACCOUNT_SAVE",
  "POPUP_ACCOUNT_CLEAR",
  "POPUP_ACCOUNT_PURCHASE",
  "POPUP_ACCOUNT_PORTAL",
  "POPUP_NOTIFICATIONS_STATE",
  "POPUP_NOTIFICATION_PREFS_STATE",
  "POPUP_ACCOUNT_STATE",
  "POPUP_ACCOUNT_PURCHASE_URL",
  "POPUP_ACCOUNT_PORTAL_URL",
  "POPUP_WIZARD_ANALYZE",
  "POPUP_WIZARD_TEST",
  "POPUP_CUSTOM_PATTERNS_GET",
  "POPUP_CUSTOM_PATTERN_SAVE",
  "POPUP_CUSTOM_PATTERN_DELETE",
  "POPUP_COMMUNITY_ACCOUNT_GET",
  "POPUP_COMMUNITY_ACCOUNT_LINK_FREE",
  "POPUP_COMMUNITY_ACCOUNT_UNLINK",
  "POPUP_COMMUNITY_CONTRIBUTE",
  "POPUP_COMMUNITY_FETCH_COMMUNITY_RULES",
  "POPUP_WIZARD_ANALYSIS_RESULT",
  "POPUP_WIZARD_TEST_RESULT",
  "POPUP_CUSTOM_PATTERNS_STATE",
  "POPUP_COMMUNITY_ACCOUNT_DETAILS_STATE",
  "POPUP_COMMUNITY_CONTRIBUTE_RESULT",
  "POPUP_COMMUNITY_COMMUNITY_RULES_STATE",
  "POPUP_API_CONNECT",
  "POPUP_API_DISCONNECT",
  "POPUP_API_GET_STATUS",
  "POPUP_API_SYNC_POLICY",
  "POPUP_API_SUBMIT_LOGIC",
  "POPUP_OAUTH_CONNECT",
  "POPUP_OAUTH_CALLBACK",
  "POPUP_OAUTH_STATUS",
  "POPUP_API_STATUS_STATE",
  "POPUP_API_POLICY_STATE",
  "POPUP_API_SUBMIT_RESULT",
  "POPUP_MANAGEMENT_GET_STATUS",
  "POPUP_MANAGEMENT_ENROLL",
  "POPUP_MANAGEMENT_UNENROLL",
  "POPUP_SYNC_MANAGED_POLICY",
  "POPUP_MANAGEMENT_CHECK_RECOVERY",
  "POPUP_MANAGEMENT_STATUS_STATE",
  "SUPABASE_PAIR_REDEEM",
  "SUPABASE_PAIR_STATUS",
  "SUPABASE_PAIR_UNPAIR",
  "SUPABASE_POLICY_SYNC",
  "SUPABASE_PAIR_STATUS_STATE",
  "SUPABASE_PAIR_REDEEM_RESULT",
  // Multi-format acquisition pipeline messages (Layer 2–5 async OCR/PDF results)
  "SCAN_PAGE_VISUAL_RESULT",
  "CONTENT_SHOW_TOAST",
  "POPUP_SCAN_COVERAGE",
  "POPUP_GET_STAGED_STATS",
  "POPUP_PURGE_STAGED_DATA",
  "POPUP_STAGED_STATS_STATE",
  "POPUP_PENDING_DOWNLOADS_GET",
  "POPUP_PENDING_DOWNLOAD_RETRY",
  "POPUP_PENDING_DOWNLOAD_CANCEL",
  "POPUP_PENDING_DOWNLOAD_DISCARD",
  "POPUP_CONFIRM_FALLBACK_DOWNLOAD",
  "POPUP_DOC_RESUME",
  "POPUP_PENDING_DOWNLOADS_STATE",
]);

export const MAX_MESSAGE_BYTES = 64 * 1024;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
