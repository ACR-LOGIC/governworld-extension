import { sanitizeErrorForLog } from "../shared/errorSanitizer.js";
import { markGuardArmed } from "../shared/guardArmedTabs.js";
import { ensureInvokerPolyfill } from "../shared/webPlatformPolyfills.js";
// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { validateMessage } from "../shared/messages.js";
import { authoritativeFindingCount, countSummary, leftVisibleLabelKey } from "../shared/scanTruth.js";
import { previewObjectUrl } from "../shared/docStore.js";
import {
  ensureDocSandboxReady,
  isDocSandboxLockedForUi,
  lockDocSandboxNow,
  docSandboxLockButtonVisible,
} from "./docSandboxUi.js";
import { docSandboxString } from "./docSandboxStrings.js";
import { docStoreFile, docDeleteByPrefix, docGetStagedStats, getStagedFileKey, markDocumentStaged, clearStagedMarker } from "../shared/docDb.js";
import type { PurgeStagedDataResult, StagedStorageAudit } from "../shared/types.js";
import {
  ALL_CATEGORIES,
  loadSettings,
  loadPairingState,
  saveSettings,
  resetSettings,
  PRESET_CATEGORIES,
  PRESET_LABELS,
  type PresetId,
  type ProtectionMode,
  type Settings,
  type LanguageCode,
  type FontSizeScale,
  type SessionTimeoutOption,
  DEFAULT_NOTIFICATION_PREFS,
  downgradeCoverageForReducedChecking,
  isNotificationPrivacyMode,
  type NotificationPreferences,
} from "../shared/settings.js";
import {
  loadEnterprisePolicy,
  resolveEffectiveProtection,
  type EffectiveProtection,
} from "../shared/enterprisePolicy.js";
import {
  loadManagementEnrollment,
} from "../shared/managedPolicy.js";
import { isFeatureUnlockedForUser } from "../shared/policyOwnership.js";
import { detectBrowserFamily } from "../shared/browserFamily.js";
import { buildDuplicateBrowserConflictMessage } from "../shared/multiBrowserLicensing.js";
import { loadLocalLifecycleState } from "../service-worker/heartbeatService.js";
import { isTrustedPolicyPublicKeyConfigured, validateApiUrl } from "../api/config.js";
import { isValidEightDigitPairingCode, redeemSupabasePairingCode } from "../api/supabasePairing.js";
import {
  ALWAYS_ON_ORIGINS,
  describeProtectionState,
  queryAlwaysOnCapability,
  type AlwaysOnCapability,
} from "../shared/siteAccess.js";
import {
  AUDIT_KEY,
  auditAccessForPairingStatus,
  clearAuditLogIfAllowed,
  recordAudit,
  type AuditAccess,
  type AuditEvent,
} from "../shared/audit.js";
import {
  DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE,
  isDocumentPipelineSupported,
} from "../shared/platform.js";
import {
  loadSitePolicies,
  saveSitePolicies,
  saveSitePolicy,
  deleteSitePolicy,
  toggleSitePolicy,
  parseSitePolicy,
  type SitePolicy,
  type PolicyScope,
  type PolicyAction,
} from "../shared/policyStudio.js";
import { evaluateComplianceScore, type ComplianceAction } from "../shared/complianceScore.js";
import { classifyDestination } from "../shared/destinationClassifier.js";
import {
  BUNDLED_OCR_LANGUAGES,
  OCR_LANGUAGE_OPTIONS,
  isSupportedOcrLanguageSelection,
} from "../shared/ocrLanguages.js";
import {
  MAX_RULE_CLAUSES,
  OPERATOR_LABELS,
  RULE_BUILDER_TEMPLATES,
  RULE_FIELDS,
  buildCustomPatternFromRuleSpec,
  evaluateRulePreview,
  getAllowedOperators,
  getFieldMeta,
  type RuleAction,
  type RuleBuilderSpec,
  type RuleClause,
  type RuleField,
  type RuleJoin,
  type RuleOperator,
} from "../shared/ruleBuilder.js";
import { DICTIONARY_STATUS_STORAGE_KEY } from "../content/detectors/nameDictionaries.js";
import {
  deleteCustomNameProfile,
  ensureDefaultCustomNameProfile,
  loadCustomNameProfiles,
  resolveDocumentProfilePromptChoice,
  selectableProfilesForDocumentPrompt,
  upsertCustomNameProfile,
  type CustomNameProfile,
  type ProfileRunMode,
  type ProfileSchedule,
} from "../shared/nameProfiles.js";
import { PrivateVault, type VaultStorage } from "../shared/privateVault.js";
import type { PriorityItem, PriorityAction, PriorityMatchMode } from "../shared/priorityItems.js";
import {
  loadCommunityPackSources,
  removeCommunityPackSource,
  saveCommunityPackSource,
  toHttpsOriginPattern,
  type CommunityPackSource,
} from "../service-worker/communityPackService.js";
import { t, applyI18nToDom, getCategoryLabel, getDisplayCategoryLabel, getPresetLabel } from "../shared/i18n.js";
import { loginModeSessionKey } from "../shared/loginMode.js";
import { createFindingMenu } from "./findingMenu.js";
import {
  billingVisibility,
  canAdvanceFromProposals,
  findSettingsControlMatches,
  isCurrentTabInvisible,
  openDialogSafely,
  signOutVisible,
  verifyDescKey,
  wizardExamplesHintKey,
  wizardPatternProblem,
  wizardProposalHeadingKey,
  type ExportKind,
} from "./uxBlockers.js";
import {
  documentScopeKeyForName,
  loadFindingExceptions,
  pageScopeKeyForUrl,
  removeFindingException,
} from "../shared/findingExceptions.js";
import { MAX_DOC_PAGES, MAX_DOC_BYTES, MAX_DOC_BYTES_LABEL, MAX_DOCX_CHARS, resolvePageWindow, pageWindowLabel } from "../shared/docLimits.js";
import type { AccountView } from "../shared/account.js";
import type {
  DocKind,
  Finding,
  FindingCategory,
  PopupState,
  PopupMessage,
  ScanMode,
  DocPageMeta,
  PopupFromWorker,
  Rect,
  RedactionStyle,
} from "../shared/types.js";
import type { ParsedName } from "../content/detectors/nameParser.js";
import { CURRENT_EXTENSION_VERSION } from "../api/config.js";
import { loadCustomPatterns, saveCustomPattern, saveCustomPatterns, parseCustomPattern, type CustomPattern } from "../shared/customPatterns.js";
import { inferLocationRule, type SelectionSample } from "../shared/locationAwareWizard.js";
import { parseSampleLines, type WizardAnalysis } from "../shared/wizardAnalyzer.js";
import type { ImageCandidate } from "../shared/messages.js";

export function isInternalExtensionUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.startsWith("chrome-extension://") ||
    url.startsWith("moz-extension://") ||
    url.startsWith("safari-web-extension://") ||
    url.startsWith("chrome://") ||
    url.startsWith("edge://") ||
    url.startsWith("about:") ||
    url.startsWith("view-source:") ||
    (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function" && url.startsWith(chrome.runtime.getURL("")))
  );
}

/**
 * A tab GovernWorld can actually act on: an identified web page or optional local file:// tab.
 * Internal extension pages and the extension's own URLs are never eligible.
 */
export function isScannableTab(tab: chrome.tabs.Tab | undefined): tab is chrome.tabs.Tab {
  if (!tab?.id || !tab.url) return false;
  if (isInternalExtensionUrl(tab.url)) return false;
  return (
    tab.url.startsWith("http://") ||
    tab.url.startsWith("https://") ||
    tab.url.startsWith("file://")
  );
}

/**
 * Resolve the web page the user is looking at. Only a real web page is ever
 * returned: the earlier version fell back to the focused tab after filtering
 * extension URLs out, so one of our own pages could be returned as a scan
 * target. Callers already treat undefined as "nothing to act on".
 */
export async function getActiveWebTab(): Promise<chrome.tabs.Tab | undefined> {
  const [focusedTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (isScannableTab(focusedTab)) {
    return focusedTab;
  }
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (isScannableTab(currentTab)) {
    return currentTab;
  }
  const allTabs = await chrome.tabs.query({});
  return allTabs.find((t) => t.active && isScannableTab(t));
}

export async function ensureContentScriptReady(tabId: number): Promise<boolean> {
  // Fix A1: remember armed tabs so the worker re-injects the input guard
  // after a reload/navigation instead of protection dropping silently.
  const rememberArmed = async (): Promise<void> => {
    try {
      const tab = await chrome.tabs.get(tabId);
      await markGuardArmed(tabId, tab?.url);
    } catch {
      await markGuardArmed(tabId);
    }
  };
  try {
    const response = (await chrome.tabs.sendMessage(tabId, { type: "PING" })) as { ok?: boolean } | undefined;
    if (response?.ok) {
      await rememberArmed();
      return true;
    }
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      await new Promise((resolve) => setTimeout(resolve, 80));
      await rememberArmed();
      return true;
    } catch (error) {
      console.warn(`[governworld] Unable to dynamically inject content script on tab ${tabId}:`, sanitizeErrorForLog(error));
      return false;
    }
  }
  return false;
}


export let currentLang: LanguageCode = "en";
export let currentWebTabUrl: string | undefined = undefined;

/**
 * The last scan state seen by the popup.
 *
 * Declared here because both `renderState` and the image-capture flow need it:
 * a capture clears the scan surface, and it has to know which mode was in use
 * to leave the popup in a valid state rather than inventing one.
 */
let lastState: PopupState | null = null;
/**
 * Session that produced the candidates in the shared second-pass panel
 * (#scan-for-names-results, reused for names and medical terms). The
 * panel is only honest while that session is the live one: a navigation
 * clear, a new scan, or a relevant toggle must take the stale candidates
 * (and their Add & Mask offsets) off screen, and promotes carry this id
 * so the content script can reject a stale panel outright.
 */
let secondPassSessionId: string | null = null;

export function clearSecondPassPanel(): void {
  secondPassSessionId = null;
  if (typeof document === "undefined") return;
  const panel = document.getElementById("scan-for-names-results");
  if (panel) {
    panel.hidden = true;
    delete panel.dataset.sessionId;
  }
  document.getElementById("scan-for-names-list")?.replaceChildren();
}
const pendingStateChunks = new Map<
  string,
  { sessionId: string; totalChunks: number; chunks: Map<number, Finding[]> }
>();

export const CATEGORY_LABELS: Record<string, string> = {
  email: "Email address",
  phone: "US phone number",
  ssn: "Social Security number (SSN / ITIN)",
  dob: "Date of birth",
  medical_record_number: "Medical record number (MRN)",
  member_id: "Member / patient ID",
  npi: "Provider NPI",
  dea: "DEA registration",
  mbi: "Medicare Beneficiary ID (MBI)",
  address: "US street address",
  payment_card: "Payment card (Luhn)",
  secrets: "API keys & secrets",
  possible_name: "Possible name",
  canadian_sin: "Canadian SIN",
  uk_nhs: "UK NHS Number",
  aadhaar: "Indian Aadhaar",
  pan_india: "Indian PAN Card",
  australian_tfn: "Australian TFN",
  cpf: "Brazilian CPF",
  ip_address: "IP address",
  username: "Username / login",
  bank_account: "Bank account / routing number",
  financial: "Salary / compensation",
  custom: "Custom pattern",
};

export const HEALTHCARE_CATEGORIES: FindingCategory[] = [
  "medical_record_number",
  "member_id",
  "npi",
  "dea",
  "mbi",
  "ssn",
  "dob",
  "address",
  "phone",
  "email",
  "possible_name",
  "uk_nhs",
  "ip_address",
];

export const INTERNATIONAL_CATEGORIES: FindingCategory[] = [
  "canadian_sin",
  "uk_nhs",
  "aadhaar",
  "pan_india",
  "australian_tfn",
  "cpf",
  "email",
  "phone",
  "address",
  "dob",
  "possible_name",
  "payment_card",
];

export const FINANCIAL_CATEGORIES: FindingCategory[] = [
  "payment_card",
  "ssn",
  "canadian_sin",
  "pan_india",
  "australian_tfn",
  "cpf",
  "bank_account",
  "financial",
  "address",
  "phone",
  "email",
];

function confidenceLabel(confidence: number): string {
  if (confidence >= 0.9) return "High";
  if (confidence >= 0.7) return "Medium";
  return "Low";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function requestId(): string {
  return crypto.randomUUID();
}

/**
 * Stage the chosen file for the worker to read.
 *
 * `markDocumentStaged` runs BEFORE the write, not after: the worker's
 * install-time purge empties the whole store, and if it started first it would
 * delete a document the popup had already written. Marking first means the purge
 * sees a staged document and skips, whichever of the two runs first.
 */
async function storeFile(fileKey: string, bytes: ArrayBuffer): Promise<void> {
  // Sandbox passcode lock: first upload sets the passcode + security
  // questions; a locked sandbox must be unlocked before anything is staged.
  if (!(await ensureDocSandboxReady(currentLang, { requireSetup: true }))) {
    throw new Error(docSandboxString(currentLang, "doc_sandbox_locked_status"));
  }
  await markDocumentStaged(fileKey);
  await docStoreFile(fileKey, bytes);
  void refreshStagedStorageAudit();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
}

async function deleteFile(fileKey: string, options?: { keepRedacted?: boolean }): Promise<void> {
  // Default keepRedacted: clearing/replacing the staged original must never
  // retire a waiting redacted copy before its download is confirmed (A5).
  await docDeleteByPrefix(fileKey, { keepRedacted: options?.keepRedacted !== false });
  void refreshStagedStorageAudit();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
}

function formatStagedByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

let lastStagedStats: StagedStorageAudit = {
  totalKeys: 0,
  totalBytes: 0,
  liveKeys: 0,
  liveBytes: 0,
  orphanKeys: 0,
  orphanBytes: 0,
  hasInFlightJob: false,
};

function renderStagedStorageAudit(stats: StagedStorageAudit, purged?: PurgeStagedDataResult): void {
  lastStagedStats = stats;
  const summaryEl = document.getElementById("doc-staged-summary");
  const confirmMsgEl = document.getElementById("doc-staged-confirm-msg");
  if (summaryEl) {
    summaryEl.setAttribute("data-total-keys", String(stats.totalKeys));
    summaryEl.setAttribute("data-total-bytes", String(stats.totalBytes));
    summaryEl.setAttribute("data-live-keys", String(stats.liveKeys));
    summaryEl.setAttribute("data-orphan-keys", String(stats.orphanKeys));
    if (stats.totalKeys <= 0) {
      summaryEl.textContent = t(currentLang, "doc_staged_zero");
    } else if (stats.liveKeys > 0 && stats.orphanKeys <= 0) {
      summaryEl.textContent = t(currentLang, "doc_staged_live_only", {
        keys: String(stats.totalKeys),
        size: formatStagedByteSize(stats.totalBytes),
      });
    } else if (stats.liveKeys <= 0 && stats.orphanKeys > 0) {
      summaryEl.textContent = t(currentLang, "doc_staged_orphan_only", {
        keys: String(stats.totalKeys),
        size: formatStagedByteSize(stats.totalBytes),
      });
    } else {
      summaryEl.textContent = t(currentLang, "doc_staged_mixed", {
        keys: String(stats.totalKeys),
        size: formatStagedByteSize(stats.totalBytes),
        liveKeys: String(stats.liveKeys),
        liveSize: formatStagedByteSize(stats.liveBytes),
        orphanKeys: String(stats.orphanKeys),
        orphanSize: formatStagedByteSize(stats.orphanBytes),
      });
    }
  }
  if (confirmMsgEl && purged) {
    confirmMsgEl.hidden = false;
    if (purged.remaining.totalKeys <= 0) {
      confirmMsgEl.textContent = t(currentLang, "doc_purge_done_zero", {
        deletedKeys: String(purged.deletedKeys),
        deletedSize: formatStagedByteSize(purged.deletedBytes),
      });
    } else {
      confirmMsgEl.textContent = t(currentLang, "doc_purge_done_live_kept", {
        deletedKeys: String(purged.deletedKeys),
        deletedSize: formatStagedByteSize(purged.deletedBytes),
        liveKeys: String(purged.remaining.liveKeys),
        liveSize: formatStagedByteSize(purged.remaining.liveBytes),
      });
    }
  }
}

type PendingDownloadView = {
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
};

let pendingDownloadPollTimer: ReturnType<typeof setInterval> | null = null;
let lastPendingDownloads: PendingDownloadView[] = [];

function stopPendingDownloadPolling(): void {
  if (pendingDownloadPollTimer !== null) {
    clearInterval(pendingDownloadPollTimer);
    pendingDownloadPollTimer = null;
  }
}

async function pollPendingDownloadBytes(): Promise<void> {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (typeof chrome === "undefined" || !chrome.downloads?.search) return;
  const active = lastPendingDownloads.filter((d) => d.state === "pending" && d.downloadId !== null);
  if (active.length === 0) {
    stopPendingDownloadPolling();
    return;
  }
  for (const dl of active) {
    try {
      const items = await chrome.downloads.search({ id: dl.downloadId! });
      const item = items?.[0];
      if (!item) continue;
      const progressEl = document.querySelector(`[data-pending-progress="${CSS.escape(dl.copyId)}"]`);
      if (progressEl && item.totalBytes > 0) {
        const pct = Math.min(100, Math.round((item.bytesReceived / item.totalBytes) * 100));
        progressEl.textContent = ` (${formatStagedByteSize(item.bytesReceived)} / ${formatStagedByteSize(item.totalBytes)} · ${pct}%)`;
      }
      if (item.state === "complete" || item.state === "interrupted") {
        void chrome.runtime.sendMessage({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
      }
    } catch {
      // Ignore transient poll errors
    }
  }
}

function renderPendingDownloads(downloads: PendingDownloadView[]): void {
  lastPendingDownloads = downloads;
  const banner = document.getElementById("pending-downloads-banner");
  const list = document.getElementById("pending-downloads-list");
  if (!banner || !list) return;

  if (!downloads || downloads.length === 0) {
    banner.hidden = true;
    list.replaceChildren();
    stopPendingDownloadPolling();
    return;
  }

  banner.hidden = false;
  const titleEl = document.getElementById("pending-downloads-title");
  if (titleEl) {
    titleEl.textContent =
      downloads.length === 1
        ? "Redacted copy waiting — download it when you are ready"
        : `${downloads.length} redacted copies waiting — download them when you are ready`;
  }
  list.replaceChildren();

  // Show local storage usage (Item 1: chrome.storage.local.getBytesInUse + navigator.storage.estimate)
  const storageEl = document.getElementById("pending-downloads-storage");
  if (storageEl) {
    void (async () => {
      const parts: string[] = [];
      try {
        if (typeof chrome !== "undefined" && typeof chrome.storage?.local?.getBytesInUse === "function") {
          const used = await chrome.storage.local.getBytesInUse(null);
          if (typeof used === "number" && Number.isFinite(used)) {
            parts.push(`Meta: ${formatStagedByteSize(used)}`);
          }
        }
      } catch {
        // Ignore
      }
      try {
        if (typeof navigator !== "undefined" && typeof navigator.storage?.estimate === "function") {
          const est = await navigator.storage.estimate();
          if (typeof est.usage === "number" && Number.isFinite(est.usage)) {
            parts.push(`IDB: ${formatStagedByteSize(est.usage)}`);
          }
        }
      } catch {
        // Ignore
      }
      storageEl.textContent = parts.join(" · ");
    })();
  }

  for (const dl of downloads) {
    const li = document.createElement("li");
    li.className = "pending-download-item";

    const info = document.createElement("div");
    info.className = "pending-download-item__info";
    const strong = document.createElement("strong");
    strong.textContent = dl.filename;
    const meta = document.createElement("span");
    meta.className = "footnote";
    const statusLabel =
      dl.state === "interrupted"
        ? `Interrupted (${dl.error ?? "recoverable"} — copy preserved)`
        : dl.downloadId === null
          ? "Saved on this device, waiting for you to download it"
          : "Waiting for download to finish";
    meta.textContent = ` · ${formatStagedByteSize(dl.bytes)} · ${statusLabel}`;
    const progress = document.createElement("span");
    progress.className = "footnote";
    progress.setAttribute("data-pending-progress", dl.copyId);
    info.append(strong, meta, progress);
    if (dl.needsRetentionConfirm) {
      const warn = document.createElement("p");
      warn.className = "footnote";
      warn.textContent = t(currentLang, "residue_290");
      info.appendChild(warn);
    }

    const actions = document.createElement("div");
    actions.className = "pending-download-item__actions";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "btn btn--primary btn--sm";
    retryBtn.textContent = dl.canResume ? "Resume download" : dl.downloadId === null ? "Download" : "Retry download";
    retryBtn.setAttribute("data-pending-export", dl.copyId);
    retryBtn.addEventListener("click", () => {
      void (async () => {
        if (!(await ensureDocSandboxReady(currentLang))) return;
        if (!(await requestExportVerification("document"))) return;
        void chrome.runtime.sendMessage({ type: "POPUP_PENDING_DOWNLOAD_RETRY", requestId: requestId(), copyId: dl.copyId }).catch(() => undefined);
      })();
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn--ghost btn--sm";
    cancelBtn.textContent = t(currentLang, "residue_252");
    cancelBtn.hidden = dl.state !== "pending";
    cancelBtn.addEventListener("click", () => {
      void chrome.runtime.sendMessage({ type: "POPUP_PENDING_DOWNLOAD_CANCEL", requestId: requestId(), copyId: dl.copyId }).catch(() => undefined);
    });

    const discardBtn = document.createElement("button");
    discardBtn.type = "button";
    discardBtn.className = "btn btn--ghost btn--sm";
    discardBtn.textContent = t(currentLang, "residue_259");
    discardBtn.setAttribute("data-pending-discard", dl.copyId);
    discardBtn.addEventListener("click", () => {
      void (async () => {
        if (!(await requestConfirmAction("Discard this saved redacted copy? It cannot be recovered."))) return;
        void chrome.runtime.sendMessage({ type: "POPUP_PENDING_DOWNLOAD_DISCARD", requestId: requestId(), copyId: dl.copyId }).catch(() => undefined);
      })();
    });

    actions.append(retryBtn, cancelBtn, discardBtn);
    li.append(info, actions);
    list.appendChild(li);
  }

  const hasActivePending = downloads.some((d) => d.state === "pending" && d.downloadId !== null);
  if (hasActivePending && pendingDownloadPollTimer === null) {
    pendingDownloadPollTimer = setInterval(() => void pollPendingDownloadBytes(), 1000);
    window.addEventListener("unload", stopPendingDownloadPolling, { once: true });
  } else if (!hasActivePending) {
    stopPendingDownloadPolling();
  }
}

/**
 * Render the waiting banner straight from durable storage (A5). The worker
 * broadcast alone was unreliable: the popup requested pending downloads
 * mid-init, thousands of lines before its runtime.onMessage listener was
 * registered, so the reply arrived with no listener and the banner never
 * appeared — even with a copy seeded in storage. Reading
 * chrome.storage.local directly (same origin, survives worker shutdown)
 * makes the indicator render whenever a copy is staged.
 */
async function renderPendingDownloadsFromStorage(): Promise<PendingDownloadView[]> {
  try {
    const raw = await chrome.storage.local.get("pendingRedactedDownloads");
    const arr = raw.pendingRedactedDownloads;
    const downloads = Array.isArray(arr)
      ? (arr.filter(
          (d): d is PendingDownloadView =>
            typeof d === "object" &&
            d !== null &&
            typeof (d as PendingDownloadView).copyId === "string" &&
            typeof (d as PendingDownloadView).filename === "string"
        ) as PendingDownloadView[])
      : [];
    renderPendingDownloads(
      downloads.map((d) => ({
        ...d,
        needsRetentionConfirm: Date.now() - d.createdAt > 7 * 24 * 60 * 60 * 1000,
      }))
    );
    return downloads;
  } catch {
    return lastPendingDownloads;
  }
}

let pendingStorageListenerWired = false;
function wirePendingDownloadsStorageListener(): void {
  if (pendingStorageListenerWired) return;
  pendingStorageListenerWired = true;
  try {
    chrome.storage?.onChanged?.addListener((changes, area) => {
      if (area === "local" && changes.pendingRedactedDownloads) {
        void renderPendingDownloadsFromStorage();
      }
    });
  } catch {
    // Storage events are a refresh hint; direct renders still cover open.
  }
}

/**
 * Resume/delete/export popup on return to a staged document (partial #8).
 * The workspace stays hidden behind it until Resume, which also unlocks the
 * worker-side sandbox lock set when the worker timed out.
 */
function showDocResumeDialog(doc: { docId: string; fileKey: string; name: string }): void {
  const dialog = document.getElementById("doc-resume-dialog") as HTMLDialogElement | null;
  if (!dialog || dialog.open) return;
  // Passcode first: Resume/Delete/Export are only offered once the sandbox
  // is unlocked. Delete stays available without unlocking via Purge staged
  // data, which needs no key.
  void (async () => {
    if (!(await ensureDocSandboxReady(currentLang))) {
      const workspace = document.getElementById("doc-workspace") as HTMLElement | null;
      if (workspace) workspace.hidden = true;
      setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
      return;
    }
    showDocResumeDialogUnlocked(doc);
  })();
}

function showDocResumeDialogUnlocked(doc: { docId: string; fileKey: string; name: string }): void {
  const dialog = document.getElementById("doc-resume-dialog") as HTMLDialogElement | null;
  if (!dialog || dialog.open) return;
  const nameEl = document.getElementById("doc-resume-name");
  if (nameEl) nameEl.textContent = doc.name;
  const workspace = document.getElementById("doc-workspace") as HTMLElement | null;
  if (workspace) workspace.hidden = true;
  const resumeBtn = document.getElementById("doc-resume-btn") as HTMLButtonElement | null;
  const deleteBtn = document.getElementById("doc-resume-delete-btn") as HTMLButtonElement | null;
  const exportBtn = document.getElementById("doc-resume-export-btn") as HTMLButtonElement | null;
  const pending = lastPendingDownloads.find((d) => d.fileKey === doc.fileKey);
  if (exportBtn) {
    exportBtn.disabled = !pending;
    exportBtn.title = pending ? `Download ${pending.filename}` : "Redact the document first to export a copy";
    exportBtn.onclick = () => {
      if (!pending) return;
      void (async () => {
        if (!(await ensureDocSandboxReady(currentLang))) return;
        if (!(await requestExportVerification("document"))) return;
        void chrome.runtime.sendMessage({
        type: "POPUP_PENDING_DOWNLOAD_RETRY",
        requestId: requestId(),
        copyId: pending.copyId,
        }).catch(() => undefined);
      })();
    };
  }
  if (resumeBtn) {
    resumeBtn.onclick = () => {
      void chrome.runtime.sendMessage({ type: "POPUP_DOC_RESUME", requestId: requestId(), docId: doc.docId }).catch(() => undefined);
      dialog.close();
      if (workspace) workspace.hidden = false;
    };
  }
  if (deleteBtn) {
    deleteBtn.onclick = () => {
      void (async () => {
        if (!(await requestConfirmAction("Delete this staged document? This cannot be undone."))) return;
      void chrome.runtime.sendMessage({
        type: "POPUP_DOC_CLEAR",
        requestId: requestId(),
        docId: doc.docId,
        fileKey: doc.fileKey,
      }).catch(() => undefined);
      dialog.close();
      // Keeps any waiting redacted copy; Discard on its banner deletes that.
        clearDocUi({ keepRedacted: true });
        void renderPendingDownloadsFromStorage();
      })();
    };
  }
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

async function refreshStagedStorageAudit(): Promise<void> {
  try {
    const [rawStats, stagedMarkerKey] = await Promise.all([
      docGetStagedStats().catch(() => ({ keyCount: 0, totalBytes: 0, byPrefix: {} })),
      getStagedFileKey().catch(() => null),
    ]);
    const liveSet = new Set<string>();
    if (stagedMarkerKey) liveSet.add(stagedMarkerKey);
    let liveKeys = 0;
    let liveBytes = 0;
    let orphanKeys = 0;
    let orphanBytes = 0;
    for (const [prefix, entry] of Object.entries(rawStats.byPrefix)) {
      if (liveSet.has(prefix)) {
        liveKeys += entry.keyCount;
        liveBytes += entry.bytes;
      } else {
        orphanKeys += entry.keyCount;
        orphanBytes += entry.bytes;
      }
    }
    renderStagedStorageAudit({
      totalKeys: rawStats.keyCount,
      totalBytes: rawStats.totalBytes,
      liveKeys,
      liveBytes,
      orphanKeys,
      orphanBytes,
      hasInFlightJob: false,
    });
  } catch {
    // best-effort local snapshot before SW authoritative response
  }
  void sendMessage({
    type: "POPUP_GET_STAGED_STATS",
    requestId: requestId(),
  }).catch(() => undefined);
}

/** Web Speech API Speech Synthesis and Screen Reader Live Region for audio announcements */
export function speakAnnouncement(text: string, settings?: Settings): void {
  // Update dedicated ARIA live region for screen reader accessibility
  let liveRegion = document.getElementById("sr-announcements");
  if (!liveRegion) {
    liveRegion = document.createElement("div");
    liveRegion.id = "sr-announcements";
    liveRegion.className = "visually-hidden";
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");
    document.body.appendChild(liveRegion);
  }
  liveRegion.textContent = "";
  liveRegion.textContent = text;

  if (!settings?.speechAnnouncements) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const langMap: Record<LanguageCode, string> = {
      en: "en-US",
      es: "es-ES",
      fr: "fr-FR",
      de: "de-DE",
      ja: "ja-JP",
      pt: "pt-BR",
      zh: "zh-CN",
    };
    utterance.lang = langMap[settings.language] || "en-US";
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Non-blocking catch
  }
}

export function applyUiLanguage(lang: LanguageCode): void {
  currentLang = lang;
  // Kept in sync so a synchronous renderer (the account surface) reads the same
  // language instead of falling back to English.
  uiLanguage = lang;
  document.documentElement.lang = lang;
  applyI18nToDom(document, lang);

  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement | null;
  if (presetSelect) {
    Array.from(presetSelect.options).forEach((opt) => {
      opt.textContent = getPresetLabel(lang, opt.value);
    });
  }
}

export function applyAccessibilitySettings(settings: Settings): void {
  const root = document.documentElement;
  const body = document.body;

  root.setAttribute("data-font-size", settings.fontSize);
  body.setAttribute("data-font-size", settings.fontSize);

  root.setAttribute("data-high-contrast", String(settings.highContrast));
  body.setAttribute("data-high-contrast", String(settings.highContrast));

  root.setAttribute("data-dyslexia", String(settings.dyslexiaMode));
  body.setAttribute("data-dyslexia", String(settings.dyslexiaMode));

  root.setAttribute("data-reduced-motion", String(settings.reducedMotion));
  body.setAttribute("data-reduced-motion", String(settings.reducedMotion));

  // Handle Verbose ARIA Mode
  const scanBtn = document.getElementById("scan-btn");
  const applyMasksBtn = document.getElementById("apply-masks-btn");
  const docDropzone = document.getElementById("doc-dropzone");
  const docRedactBtn = document.getElementById("doc-redact-btn");

  if (settings.ariaVerboseMode) {
    scanBtn?.setAttribute(
      "aria-label",
      "Scan current webpage for protected health information, financial data, and personal identifiers"
    );
    applyMasksBtn?.setAttribute(
      "aria-label",
      "Applies non-destructive visual privacy overlays over sensitive text on the active page"
    );
    docDropzone?.setAttribute(
      "aria-label",
      "Upload PDF, Word document, or image to redact sensitive data locally with pixel-level verification"
    );
    docRedactBtn?.setAttribute(
      "aria-label",
      "Permanently redacts selected sensitive findings into a flattened downloadable file copy"
    );
  } else {
    scanBtn?.setAttribute("aria-label", "Scan Page (Alt+Shift+S)");
    applyMasksBtn?.setAttribute("aria-label", "Apply selected masks");
    docDropzone?.setAttribute("aria-label", "Document upload dropzone");
    docRedactBtn?.setAttribute("aria-label", "Redact selected and download");
  }
}

/**
 * After a category/threshold change, immediately re-judge the displayed scan
 * verdict against the new settings: a stored Full/Clean must downgrade to
 * Partial with the unchecked categories named, without a rescan. The worker
 * does the same in buildPopupState and pushes fresh state; this keeps the
 * open popup honest in the same tick as the toggle.
 */
export function refreshCoverageAfterSettingsChange(settings: {
  enabledCategories: FindingCategory[];
  confidenceThresholds?: Record<FindingCategory, number>;
}): void {
  if (!lastState || !lastState.scanned) return;
  const coverage = downgradeCoverageForReducedChecking(
    lastState.coverageStatus,
    lastState.coverageWarnings,
    settings
  );
  lastState = {
    ...lastState,
    coverageStatus: coverage.coverageStatus,
    coverageWarnings: coverage.coverageWarnings,
  };
  renderCoverage(lastState);
  void refreshReviewTelemetry(lastState);
}

export async function renderCategories(settings: {
  enabledCategories: FindingCategory[];
  lockedCategories?: FindingCategory[];
  language?: LanguageCode;
}): Promise<void> {
  const list = document.getElementById("category-list") as HTMLFieldSetElement | null;
  if (!list) return;
  const lang = settings.language || currentLang || "en";
  const locked = new Set<FindingCategory>(settings.lockedCategories ?? []);
  // The sidepanel transform moves the "Protection Categories" heading into a
  // <legend> inside this fieldset. replaceChildren() would delete it and leave
  // the generated sidepanel with an unlabelled checkbox group.
  const legend = list.querySelector(":scope > legend");
  list.replaceChildren();
  if (legend) list.appendChild(legend);
  for (const category of ALL_CATEGORIES) {
    const label = el("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.value = category;
    check.checked = settings.enabledCategories.includes(category);
    check.setAttribute("role", "switch");
    check.setAttribute("aria-checked", check.checked ? "true" : "false");
    if (locked.has(category)) {
      // Admin-mandated: visible but not switchable. Enforcement does not rely
      // on this attribute — the change handler below re-adds locked
      // categories and the content guard merges them independently.
      check.disabled = true;
      check.title = t(lang, "managed_lock_notice");
    }
    const span = el("span", undefined, getCategoryLabel(lang, category));
    label.append(check, span);
    check.addEventListener("change", async () => {
      if (check.disabled) {
        check.checked = true;
        return;
      }
      check.setAttribute("aria-checked", check.checked ? "true" : "false");
      const current = await loadSettings();
      const priorPreset = presetForCategories(current.enabledCategories);
      const set = new Set(current.enabledCategories);
      if (check.checked) set.add(category);
      else set.delete(category);
      // A locked category can never be removed, even programmatically.
      for (const mandated of (await loadEnterprisePolicy()).enforcedCategories) set.add(mandated);
      const next = ALL_CATEGORIES.filter((c) => set.has(c));
      await saveSettings({ ...current, enabledCategories: next });
      clearSecondPassPanel();
      clearDocSecondPassStatus();
      refreshCoverageAfterSettingsChange({ ...current, enabledCategories: next });
      await renderCategories({ enabledCategories: next, language: current.language });
      if (priorPreset !== "custom") {
        await recordAudit({
          ts: new Date().toISOString(),
          action: "preset_overridden",
          presetId: priorPreset,
          enabledCategories: next,
          outcome: "ok",
        });
      }
    });
    list.appendChild(label);
  }
  updatePresetSelector(settings.enabledCategories);

  const thresholdCatSelect = document.getElementById("threshold-category-select") as HTMLSelectElement | null;
  const thresholdValSelect = document.getElementById("threshold-value-select") as HTMLSelectElement | null;
  if (thresholdCatSelect) {
    const prevCat = (thresholdCatSelect.value as FindingCategory) || "email";
    thresholdCatSelect.replaceChildren();
    for (const category of ALL_CATEGORIES) {
      const opt = document.createElement("option");
      opt.value = category;
      opt.textContent = getCategoryLabel(lang, category);
      thresholdCatSelect.appendChild(opt);
    }
    thresholdCatSelect.value = ALL_CATEGORIES.includes(prevCat) ? prevCat : "email";
    if (thresholdValSelect) {
      const storedSettings = await loadSettings();
      const currentThresh = storedSettings.confidenceThresholds[thresholdCatSelect.value as FindingCategory] ?? 0;
      thresholdValSelect.value = String(currentThresh);
    }
  }
}

/** The preset whose category set exactly matches the given set, else "custom". */
export function presetForCategories(enabledCategories: FindingCategory[]): PresetId {
  let matchedPreset: PresetId = "custom";
  for (const [presetId, categories] of Object.entries(PRESET_CATEGORIES)) {
    const presetSet = new Set(categories);
    const enabledSet = new Set(enabledCategories);
    if (presetSet.size === enabledSet.size && [...presetSet].every((c) => enabledSet.has(c))) {
      matchedPreset = presetId as PresetId;
      break;
    }
  }
  return matchedPreset;
}

function updatePresetSelector(enabledCategories: FindingCategory[]): void {
  const select = document.getElementById("preset-select") as HTMLSelectElement | null;
  if (!select) return;
  select.value = presetForCategories(enabledCategories);
}

export async function applyPreset(presetId: PresetId): Promise<void> {
  if (presetId === "custom") return;
  // eslint-disable-next-line security/detect-object-injection
  const categories = PRESET_CATEGORIES[presetId];
  if (!categories) return;
  const current = await loadSettings();
  const previousPreset = presetForCategories(current.enabledCategories);
  // Admin-mandated categories survive preset switches.
  const enforced = (await loadEnterprisePolicy()).enforcedCategories;
  const merged = ALL_CATEGORIES.filter((c) => categories.includes(c) || enforced.includes(c));
  await saveSettings({ ...current, enabledCategories: merged });
  clearSecondPassPanel();
  clearDocSecondPassStatus();
  refreshCoverageAfterSettingsChange({ ...current, enabledCategories: merged });
  await renderCategories({ enabledCategories: merged, language: current.language });
  if (previousPreset !== presetId) {
    await recordAudit({
      ts: new Date().toISOString(),
      action: "preset_applied",
      presetId,
      enabledCategories: merged,
      outcome: "ok",
    });
  }
}

export async function applyCategoryFilter(categories: FindingCategory[]): Promise<void> {
  const current = await loadSettings();
  const valid = ALL_CATEGORIES.filter((c) => categories.includes(c));
  const enforced = (await loadEnterprisePolicy()).enforcedCategories;
  const merged = ALL_CATEGORIES.filter((c) => valid.includes(c) || enforced.includes(c));
  await saveSettings({ ...current, enabledCategories: merged });
  clearSecondPassPanel();
  clearDocSecondPassStatus();
  refreshCoverageAfterSettingsChange({ ...current, enabledCategories: merged });
  await renderCategories({ enabledCategories: merged, language: current.language });
}

function updateComplianceScorecard(
  cardEl: HTMLElement | null,
  scoreEl: HTMLElement | null,
  bandEl: HTMLElement | null,
  actionEl: HTMLElement | null,
  reasonEl: HTMLElement | null,
  rulesEl: HTMLElement | null,
  findings: Array<{ category: string; confidence?: number; preview?: string; count?: number; selected?: boolean; source?: string }>,
  url?: string,
  action: ComplianceAction = "view"
): void {
  if (!cardEl || !scoreEl || !bandEl || !actionEl || !reasonEl || !rulesEl) return;
  if (!findings || findings.length === 0) {
    cardEl.hidden = true;
    return;
  }

  const destination = classifyDestination(url);
  const evaluation = evaluateComplianceScore(
    findings.map((f: any) => ({ category: f.entityType || f.category, confidence: f.confidence, value: f.preview })),
    destination,
    action
  );

  cardEl.hidden = false;
  scoreEl.textContent = String(evaluation.riskScore);

  bandEl.textContent = evaluation.riskBand;
  bandEl.className = "compliance-card__band";
  if (evaluation.riskBand === "CRITICAL") {
    bandEl.classList.add("compliance-card__band--critical");
  } else if (evaluation.riskBand === "HIGH") {
    bandEl.classList.add("compliance-card__band--high");
  } else if (evaluation.riskBand === "MEDIUM") {
    bandEl.classList.add("compliance-card__band--medium");
  } else if (evaluation.riskBand === "LOW") {
    bandEl.classList.add("compliance-card__band--low");
  } else {
    bandEl.classList.add("compliance-card__band--informational");
  }

  // A2: the policy decision alone ("Action: BLOCK") must never read as
  // "protected" while findings are still visible on the page.
  const truth = countSummary(findings as Finding[]);
  actionEl.textContent =
    truth.leftVisible > 0
      ? `Action: ${evaluation.decision} · ${truth.hidden} hidden · ${truth.leftVisible} left visible — not yet hidden`
      : `Action: ${evaluation.decision} · ${truth.hidden} hidden on the page`;
  reasonEl.textContent = evaluation.reason;

  rulesEl.replaceChildren();
  for (const rule of evaluation.factors.appliedRules) {
    const pill = document.createElement("span");
    pill.className = "compliance-card__rule-pill";
    pill.textContent = rule;
    rulesEl.appendChild(pill);
  }
  if (evaluation.factors.aiLeakageTriggered) {
    const pill = document.createElement("span");
    pill.className = "compliance-card__rule-pill";
    pill.textContent = t(currentLang, "residue_246");
    rulesEl.appendChild(pill);
  }
  if (destination.isAi) {
    const pill = document.createElement("span");
    pill.className = "compliance-card__rule-pill";
    pill.textContent = `AI: ${destination.serviceName || destination.hostname}`;
    rulesEl.appendChild(pill);
  } else if (destination.category === "TRUSTED_INTERNAL") {
    const pill = document.createElement("span");
    pill.className = "compliance-card__rule-pill";
    pill.textContent = `EHR: ${destination.serviceName || destination.hostname}`;
    rulesEl.appendChild(pill);
  }
}

function nameDetailText(p: ParsedName): string {
  const parts: string[] = [];
  if (p.prefix) parts.push(`Title: ${p.prefix}`);
  if (p.first) parts.push(`First: ${p.first}`);
  if (p.middle.length) parts.push(`Middle: ${p.middle.join(", ")}`);
  if (p.last) parts.push(`Last: ${p.last}`);
  if (p.suffix) parts.push(`Suffix: ${p.suffix}`);
  if (p.credentials.length) parts.push(`Credentials: ${p.credentials.join(", ")}`);
  if (p.gender) parts.push(`Gender: ${p.gender}`);
  if (p.age != null) parts.push(`Age: ${p.age}`);
  if (p.dob) parts.push(`DOB: ${p.dob}`);
  return parts.join(" · ");
}

export function applyFindingsFilter(query: string): void {
  const list = document.getElementById("findings-list") as HTMLUListElement | null;
  if (!list) return;
  const term = query.trim().toLowerCase();
  for (const child of Array.from(list.children)) {
    const li = child as HTMLElement;
    if (!term) {
      li.hidden = false;
    } else {
      const hay = li.dataset.searchText ?? (li.textContent ?? "").toLowerCase();
      li.hidden = !hay.includes(term);
    }
  }
}

/**
 * Settings → Protection: every Never block rule, with its justification,
 * scope and match, removable. No invisible permanent exceptions.
 */
export async function renderExceptionRules(): Promise<void> {
  const list = document.getElementById("exceptions-list");
  const empty = document.getElementById("exceptions-empty");
  if (!list) return;
  const rules = await loadFindingExceptions();
  list.replaceChildren();
  if (empty) empty.hidden = rules.length > 0;
  for (const rule of rules) {
    const li = el("li", "finding exception-rule");
    const meta = el("div", "exception-rule__meta");
    const categoryLabel = getDisplayCategoryLabel(currentLang, rule.category);
    const title = el(
      "strong",
      undefined,
      rule.match === "value"
        ? t(currentLang, "exception_match_value", { preview: rule.valuePreview ?? categoryLabel })
        : t(currentLang, "exception_match_category", { category: categoryLabel })
    );
    const scopeText =
      rule.scope === "page"
        ? t(currentLang, "exception_scope_page", { place: rule.scopeKey ?? "" })
        : t(currentLang, "exception_scope_general");
    const justificationText = t(currentLang, `just_${rule.justification.replace(/-/g, "_")}`);
    const detail = el(
      "span",
      "footnote",
      `${categoryLabel} · ${scopeText} · ${justificationText}${rule.note ? ` · ${rule.note}` : ""}`
    );
    meta.append(title, detail);
    const removeBtn = el("button", "btn btn--ghost btn--sm", t(currentLang, "settings_exceptions_remove"));
    removeBtn.type = "button";
    removeBtn.setAttribute("aria-label", `${t(currentLang, "settings_exceptions_remove")}: ${title.textContent}`);
    removeBtn.addEventListener("click", () => {
      void (async () => {
        await removeFindingException(rule.id);
        await renderExceptionRules();
      })();
    });
    li.append(meta, removeBtn);
    list.appendChild(li);
  }
}

function setFindingMenuStatus(message: string): void {
  const statusEl = document.getElementById("status");
  if (statusEl) statusEl.textContent = message;
  const summaryEl = document.getElementById("scan-summary");
  if (summaryEl) summaryEl.hidden = false;
}

function openProfileCreation(): void {
  document.querySelector<HTMLButtonElement>('[data-tab="logic"]')?.click();
  const accordion = document.getElementById("name-profiles-accordion") as HTMLDetailsElement | null;
  if (accordion) accordion.open = true;
  document.getElementById("np-name-input")?.focus();
}

async function fetchPageFindingValue(findingId: string): Promise<string | null> {
  try {
    const pinnedId = lastState?.pinnedTarget?.pinnedTabId;
    const tabId = typeof pinnedId === "number" ? pinnedId : (await getActiveWebTab())?.id;
    if (typeof tabId !== "number") return null;
    const resp = (await chrome.tabs.sendMessage(
      tabId,
      { type: "FINDING_ACTION_VALUE", findingId },
      { frameId: 0 }
    )) as { ok?: boolean; value?: string } | undefined;
    return resp?.ok && typeof resp.value === "string" ? resp.value : null;
  } catch {
    return null;
  }
}

async function fetchDocumentFindingValue(fileKey: string, findingId: string): Promise<string | null> {
  try {
    const resp = (await chrome.runtime.sendMessage({
      type: "OFFSCREEN_FINDING_VALUE",
      fileKey,
      findingId,
    })) as { ok?: boolean; value?: string } | undefined;
    return resp?.ok && typeof resp.value === "string" ? resp.value : null;
  } catch {
    return null;
  }
}

export function renderFindings(findings: Finding[]): void {
  const list = document.getElementById("findings-list") as HTMLUListElement | null;
  const count = document.getElementById("results-count") as HTMLSpanElement | null;
  const applyBtn = document.getElementById("apply-masks-btn") as HTMLButtonElement | null;
  const copyBtn = document.getElementById("copy-redacted-btn") as HTMLButtonElement | null;
  const filterBar = document.getElementById("findings-filter-bar") as HTMLElement | null;
  const filterInput = document.getElementById("findings-filter-input") as HTMLInputElement | null;
  if (!list || !count || !applyBtn) return;

  const summary = countSummary(findings, lastState?.totalFindings, lastState?.findingsTruncated);
  count.textContent = t(currentLang, "findings_detected_count", { count: summary.detected });

  const updateSelectionControls = (selectedCount: number): void => {
    applyBtn.textContent =
      selectedCount > 0 ? `${t(currentLang, "apply_masks_btn")} (${selectedCount})` : t(currentLang, "apply_masks_btn");
    applyBtn.disabled = findings.length === 0 || selectedCount === 0;
    if (copyBtn) copyBtn.disabled = findings.length === 0 || selectedCount === 0;
  };

  let selected = 0;
  let selectable = 0;
  const fragment = document.createDocumentFragment();
  for (const finding of findings) {
    const reportOnly = finding.source === "attr";
    if (!reportOnly) selectable += 1;
    if (finding.selected) selected += 1;
    const item = el("li", "finding");
    if (reportOnly) {
      item.classList.add("finding--report-only");
    } else {
      item.classList.add("finding--interactive");
      if (finding.selected) item.classList.add("finding--selected");
    }
    const categoryText = getDisplayCategoryLabel(currentLang, finding.category, finding.entityType);
    item.dataset.searchText = `${categoryText} ${finding.category} ${finding.entityType ?? ""} ${finding.preview} ${finding.contextPreview ?? ""}`.toLowerCase();

    let check: HTMLInputElement | null = null;
    if (!reportOnly) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "finding__check";
      checkbox.value = finding.id;
      checkbox.checked = finding.selected;
      checkbox.setAttribute("aria-checked", finding.selected ? "true" : "false");
      checkbox.setAttribute("aria-label", `Select ${getDisplayCategoryLabel(currentLang, finding.category, finding.entityType)} finding`);
      checkbox.addEventListener("change", () => {
        checkbox.setAttribute("aria-checked", checkbox.checked ? "true" : "false");
        item.classList.toggle("finding--selected", checkbox.checked);
        const checked = [...list.querySelectorAll("input[type='checkbox']:checked")].map(
          (c) => (c as HTMLInputElement).value
        );
        updateSelectionControls(checked.length);
        void sendMessage({ type: "POPUP_APPLY_MASKS", requestId: requestId(), findingIds: checked });
      });
      item.addEventListener("click", (e) => {
        if (e.target === checkbox) return;
        checkbox.checked = !checkbox.checked;
        checkbox.dispatchEvent(new Event("change"));
      });
      check = checkbox;
    }

    const main = el("div", "finding__main");
    const head = el("div", "finding__head");
    const category = el("div", "finding__category", categoryText);
    head.append(category);
    if (finding.entityType && finding.entityType !== finding.category) {
      const entityBadge = el("span", "finding__badge-attr", finding.entityType.toUpperCase());
      head.append(entityBadge);
    }
    if (reportOnly) {
      const attrBadge = el(
        "span",
        "finding__badge-attr",
        `Attribute${finding.attribute ? ` · ${finding.attribute}` : ""} — report only`
      );
      head.append(attrBadge);
    } else {
      const severity = el("span", "finding__severity", confidenceLabel(finding.confidence));
      severity.dataset.level = confidenceLabel(finding.confidence).toLowerCase();
      head.append(severity);
    }
    // A3: every finding not hidden on the page is labelled left-visible
    // with its reason — a name must never just stay readable unexplained.
    const leftVisibleKey = leftVisibleLabelKey(finding);
    if (leftVisibleKey) {
      const visibleBadge = el("span", "finding__badge-attr", t(currentLang, leftVisibleKey));
      visibleBadge.dataset.leftVisible = finding.leftVisibleReason ?? "deselected";
      head.append(visibleBadge);
    }
    const preview = el("div", "finding__preview", finding.preview);
    const meta = el("div", "finding__meta");
    const confidence = el("span", "finding__confidence", `${Math.round(finding.confidence * 100)}% confidence`);
    meta.append(confidence);
    if (finding.contextPreview) {
      const ctxSpan = el("span", "finding__confidence", `Context: ${finding.contextPreview}`);
      meta.append(ctxSpan);
    }
    if (finding.category === "possible_name" && finding.parsedName) {
      const detail = el("div", "finding__name-detail", nameDetailText(finding.parsedName));
      meta.append(detail);
    }
    main.append(head, preview, meta);

    item.classList.add("finding--has-menu");
    const menu = createFindingMenu({
      lang: currentLang,
      category: finding.category,
      preview: finding.preview,
      surface: "page",
      scopeKey: pageScopeKeyForUrl(lastState?.pinnedTarget?.url ?? currentWebTabUrl),
      getValue: () => fetchPageFindingValue(finding.id),
      onStatus: setFindingMenuStatus,
      onCreateProfile: openProfileCreation,
      onRuleSaved: () => {
        // The rule applies from the next scan/paste; this finding is no
        // longer selected for masking and the exception is disclosed.
        if (check?.checked) {
          check.checked = false;
          check.dispatchEvent(new Event("change"));
        }
        void renderExceptionRules();
      },
    });
    if (check) item.append(check, main, menu);
    else {
      main.style.paddingLeft = "0";
      item.append(main, menu);
    }
    fragment.appendChild(item);
  }
  list.replaceChildren(fragment);

  if (filterBar) {
    const showFilter = findings.length > 3;
    filterBar.hidden = !showFilter;
    if (!showFilter && filterInput) filterInput.value = "";
  }
  if (filterInput && filterInput.value) {
    applyFindingsFilter(filterInput.value);
  }

  updateSelectionControls(selected);
  const hasFindings = findings.length > 0;
  const toggleAllBtn = document.getElementById("toggle-all-findings-btn") as HTMLButtonElement | null;
  const exportFindingsBtn = document.getElementById("export-findings-btn") as HTMLButtonElement | null;
  const undoMasksBtn = document.getElementById("undo-masks-btn") as HTMLButtonElement | null;
  const removeMasksBtn = document.getElementById("remove-masks-btn") as HTMLButtonElement | null;
  const exportMenu = document.getElementById("export-format-menu") as HTMLElement | null;
  if (toggleAllBtn) toggleAllBtn.disabled = selectable === 0;
  if (exportFindingsBtn) exportFindingsBtn.disabled = !hasFindings;
  if (undoMasksBtn) undoMasksBtn.disabled = !hasFindings;
  if (removeMasksBtn) removeMasksBtn.disabled = !hasFindings;
  if (!hasFindings && exportMenu) exportMenu.hidden = true;
}

/**
 * Offer the page's images to the Document Studio when a scan read no text.
 *
 * A page that is an image has nothing to scan, and the honest report is
 * "nothing to read" - but that alone is a dead end, because the document the
 * user cares about is right there in pixels and OCR already exists. Each image
 * becomes a button that hands the file to the studio, where the ordinary
 * review, redaction and download flow applies unchanged.
 *
 * The colour states the honest limit: green means the original file will be
 * read at full resolution, amber means only a rendered capture is possible, so
 * what is scanned is bounded by the viewport and the current zoom. A user
 * redactioning a scan needs to know which one they are getting.
 */
function renderImageCapture(candidates: ImageCandidate[] | undefined): void {
  const panel = document.getElementById("image-capture") as HTMLElement | null;
  const options = document.getElementById("image-capture-options") as HTMLElement | null;
  if (!panel || !options) return;
  if (!candidates || candidates.length === 0) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  options.textContent = "";
  for (const candidate of candidates) {
    // A same-origin image can be read directly. A cross-origin one cannot,
    // because the extension holds no host permissions, so it falls back to
    // capturing the page - and the button says so rather than implying the
    // original is being read.
    const fullResolution = candidate.sameOrigin;
    const button = document.createElement("button");
    button.type = "button";
    // Assigned rather than templated: the DOM contract test discovers
    // runtime-created classes by scanning this file for literals, and a
    // template literal hides the two variants from it.
    const qualityClass = fullResolution ? "image-capture__btn--ok" : "image-capture__btn--warn";
    button.className = "image-capture__btn " + qualityClass;
    button.setAttribute(
      "aria-label",
      `${t(currentLang, fullResolution ? "image_capture_full" : "image_capture_screen")}: ${candidate.width}x${candidate.height}`
    );

    const badge = document.createElement("span");
    badge.className = "image-capture__badge";
    badge.textContent = t(currentLang, fullResolution ? "image_capture_full" : "image_capture_screen");

    const size = document.createElement("span");
    size.className = "image-capture__size";
    size.textContent = `${candidate.width}x${candidate.height}`;

    button.append(badge, size);
    if (!fullResolution) {
      const note = document.createElement("span");
      note.className = "footnote";
      note.textContent = t(currentLang, "image_capture_capture_note");
      button.append(note);
    }
    button.addEventListener("click", () => {
      void startImageCapture(candidate);
    });
    options.append(button);
  }
}

async function startImageCapture(candidate: ImageCandidate): Promise<void> {
  // Capturing an image stages it in the sandbox, so the same setup/unlock
  // gate as an upload applies before anything is captured.
  if (!(await ensureDocSandboxReady(currentLang, { requireSetup: true }))) {
    setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
    return;
  }
  // Capture opens the Document Studio, so the panel and any scan results are
  // cleared first: leaving a "0 findings, scan complete" summary above a
  // document under review would be exactly the confusing overlap this feature
  // exists to remove.
  clearDocUi();
  setDocStatus(t(currentLang, "doc_processing"), false);
  showDocProgress();
  lastState = null;
  renderState(clearScanStateForCapture());
  // The capture lands in the Document tab now — the only home for documents.
  document.querySelector<HTMLButtonElement>('.tab-btn[data-tab="document"]')?.click();
  try {
    await sendDocMessage({
      type: "POPUP_DOC_CAPTURE_IMAGE",
      requestId: requestId(),
      src: candidate.src,
      name: "page-image.png",
    });
  } catch {
    // sendDocMessage has already surfaced the failure in the status line.
  }
}

/** Reset the scan surface so a capture starts from a clean, honest state. */
function clearScanStateForCapture(): PopupState {
  return {
    mode: lastState?.mode ?? "local",
    scanning: false,
    findings: [],
    scanned: false,
    truncated: false,
    visibleChars: 0,
    consentRequired: false,
  };
}

/** True when a completed scan read no text, which is the only case that offers capture. */
function nothingToReadOrAbsent(state: PopupState): boolean {
  return !state.scanned || state.visibleChars === 0 || (state.visibleChars < 300 && state.findings.length === 0);
}

let lastAccountView: AccountView | null = null;
let lastOperatingMode: "LOCAL" | "MANAGE" = "LOCAL";
let lastPaired = false;

function createProfileSilhouetteSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2");
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "7");
  circle.setAttribute("r", "4");
  svg.append(path, circle);
  return svg;
}

function syncProfilePopoverSummary(): void {
  const lang = currentLang;
  const view = lastAccountView;
  const connected = view?.connected === true;
  const isManaged = lastOperatingMode === "MANAGE";
  const badge = document.getElementById("mode-badge") as HTMLSpanElement | null;
  const avatarBtn = document.getElementById("profile-avatar-btn");
  const avatarInitials = document.getElementById("profile-avatar-initials");
  const popoverAvatar = document.getElementById("profile-popover-avatar");
  const popoverName = document.getElementById("profile-popover-name");
  const popoverSubtitle = document.getElementById("profile-popover-subtitle");
  const popoverMode = document.getElementById("profile-popover-mode");
  const profileSignoutBtn = document.getElementById("profile-signout-btn") as HTMLButtonElement | null;
  // Item 8: Sign Out only when signed in/linked — never for local-only
  // users, and not hidden merely because the install is managed.
  if (profileSignoutBtn) profileSignoutBtn.hidden = !signOutVisible(connected);

  if (badge) {
    if (isManaged) {
      badge.textContent = "MANAGE";
      badge.classList.add("badge--managed");
      badge.classList.remove("badge--cloud");
    } else {
      badge.textContent = "LOCAL";
      badge.classList.remove("badge--managed");
      badge.classList.remove("badge--cloud");
    }
  }

  if (connected && view?.userEmail) {
    const initials = view.userEmail.slice(0, 2).toUpperCase();
    const modeAttr = isManaged ? "managed" : "linked";
    if (avatarInitials) avatarInitials.textContent = initials;
    if (popoverAvatar) {
      popoverAvatar.textContent = initials;
      popoverAvatar.dataset.mode = modeAttr;
    }
    if (popoverName) popoverName.textContent = view.userEmail;
    if (popoverSubtitle) popoverSubtitle.textContent = view.tenantName ?? view.tenantId ?? t(lang, "profile_linked_workspace");
    if (popoverMode) {
      popoverMode.textContent = isManaged ? t(lang, "profile_mode_managed") : t(lang, "profile_mode_linked");
      popoverMode.dataset.mode = modeAttr;
    }
    avatarBtn?.classList.add("profile-avatar-btn--linked");
    avatarBtn?.classList.toggle("profile-avatar-btn--managed", isManaged);
    avatarBtn?.classList.remove("profile-avatar-btn--local");
  } else if (isManaged) {
    if (avatarInitials) avatarInitials.replaceChildren(createProfileSilhouetteSvg());
    if (popoverAvatar) {
      popoverAvatar.textContent = "M";
      popoverAvatar.dataset.mode = "managed";
    }
    if (popoverName) popoverName.textContent = t(lang, "profile_managed_title");
    if (popoverSubtitle) popoverSubtitle.textContent = t(lang, "profile_managed_subtitle");
    if (popoverMode) {
      popoverMode.textContent = t(lang, "profile_mode_managed");
      popoverMode.dataset.mode = "managed";
    }
    avatarBtn?.classList.remove("profile-avatar-btn--linked");
    avatarBtn?.classList.remove("profile-avatar-btn--local");
    avatarBtn?.classList.add("profile-avatar-btn--managed");
  } else {
    if (avatarInitials) avatarInitials.replaceChildren(createProfileSilhouetteSvg());
    if (popoverAvatar) {
      popoverAvatar.textContent = "L";
      popoverAvatar.dataset.mode = "local";
    }
    if (popoverName) popoverName.textContent = t(lang, "profile_local_title");
    if (popoverSubtitle) popoverSubtitle.textContent = t(lang, "profile_local_subtitle");
    if (popoverMode) {
      popoverMode.textContent = t(lang, "profile_mode_local");
      popoverMode.dataset.mode = "local";
    }
    avatarBtn?.classList.remove("profile-avatar-btn--linked");
    avatarBtn?.classList.remove("profile-avatar-btn--managed");
    avatarBtn?.classList.add("profile-avatar-btn--local");
  }
}

function renderPinnedTarget(state: PopupState): void {
  const titleEl = document.getElementById("pinned-target-title");
  const domainEl = document.getElementById("pinned-target-domain");
  const selectEl = document.getElementById("pinned-tab-select") as HTMLSelectElement | null;
  const warningEl = document.getElementById("pinned-target-warning");
  const warningTextEl = document.getElementById("pinned-target-warning-text");
  const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement | null;
  const applyMasksBtn = document.getElementById("apply-masks-btn") as HTMLButtonElement | null;

  const pt = state.pinnedTarget;
  if (!pt) return;

  if (pt.url) {
    currentWebTabUrl = pt.url;
  }

  if (titleEl && domainEl) {
    if (pt.pinnedTabId !== null && pt.title) {
      titleEl.textContent = pt.title;
      domainEl.textContent = pt.domain ? `(${pt.domain})` : "";
    } else {
      titleEl.textContent = t(currentLang, "pinned_target_none");
      domainEl.textContent = "";
    }
  }

  if (selectEl) {
    selectEl.replaceChildren();
    const placeholderOpt = document.createElement("option");
    placeholderOpt.value = "";
    placeholderOpt.textContent = t(currentLang, "pinned_target_select_placeholder");
    selectEl.appendChild(placeholderOpt);
    for (const tab of pt.availableTabs) {
      const opt = document.createElement("option");
      opt.value = String(tab.tabId);
      opt.textContent = tab.domain ? `${tab.title} (${tab.domain})` : tab.title;
      selectEl.appendChild(opt);
    }
    selectEl.value = pt.pinnedTabId !== null ? String(pt.pinnedTabId) : "";
  }

  // Item 8: when no tab is visible at all (side panel before a toolbar-icon
  // click / site-access grant), say so plainly with the exact action, and
  // offer the grant button right here — in every protection mode.
  const pinGrantBtn = document.getElementById("pin-grant-access-btn") as HTMLButtonElement | null;
  const tabInvisible = isCurrentTabInvisible(pt.pinnedTabId, pt.availableTabs.length);
  if (pinGrantBtn) pinGrantBtn.hidden = !tabInvisible;

  if (warningEl && warningTextEl) {
    if (tabInvisible) {
      warningEl.hidden = false;
      warningEl.setAttribute("data-reason", "tab-invisible");
      warningTextEl.textContent = t(currentLang, "pin_invisible_explain");
    } else if (pt.status === "unpinned") {
      warningEl.hidden = false;
      warningEl.setAttribute("data-reason", "unpinned");
      warningTextEl.textContent = t(currentLang, "pinned_warn_unpinned");
    } else if (pt.status === "navigated") {
      warningEl.hidden = false;
      warningEl.setAttribute("data-reason", "navigated");
      warningTextEl.textContent = t(currentLang, "pinned_warn_navigated", {
        domain: pt.domain || pt.url || "new page",
      });
    } else if (pt.status === "closed") {
      warningEl.hidden = false;
      warningEl.setAttribute("data-reason", "closed");
      warningTextEl.textContent = t(currentLang, "pinned_warn_closed", {
        title: pt.closedTitle || pt.closedDomain || "previous tab",
      });
    } else {
      warningEl.hidden = true;
      warningEl.removeAttribute("data-reason");
      warningTextEl.textContent = "";
    }
  }

  const noTargetPinned = pt.pinnedTabId === null;
  if (scanBtn) {
    scanBtn.disabled = state.scanning || noTargetPinned;
  }
  if (applyMasksBtn) {
    applyMasksBtn.disabled = noTargetPinned;
  }
}

/**
 * Best-effort read of one tab's stored worker scan session.
 *
 * Sessions live in `chrome.storage.session` under the worker's key
 * (`scan:<tabId>`, SESSION_KEY_PREFIX in src/service-worker/index.ts) with
 * `scannedAt`, `scanning`, `findings`, and `stats.totalFindings`. A malformed
 * or absent value is "no session", never an error to surface.
 */
async function readTabScanSession(tabId: number): Promise<{
  scanning?: boolean;
  scannedAt?: number;
  findings?: unknown[];
  stats?: { totalFindings?: number };
} | null> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return null;
    const key = `scan:${tabId}`;
    const raw = (await chrome.storage.session.get(key)) as Record<string, unknown>;
    // eslint-disable-next-line security/detect-object-injection
    const value = raw?.[key];
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    if (typeof v.scannedAt !== "number") return null;
    const stats = v.stats && typeof v.stats === "object" ? (v.stats as { totalFindings?: number }) : undefined;
    return {
      scanning: v.scanning === true,
      scannedAt: v.scannedAt,
      findings: Array.isArray(v.findings) ? v.findings : undefined,
      stats,
    };
  } catch {
    return null;
  }
}

/**
 * Tab Scan Status (Protection): one honest row per open scannable tab.
 *
 * The tab list comes from the worker's pinned-target snapshot
 * (`state.pinnedTarget.availableTabs`). Scan state for the pinned tab comes
 * from the live popup state; for every other tab it comes from that tab's
 * stored worker session. A tab with no stored session has not been scanned —
 * nothing here implies tabs are scanned automatically. There is no stored
 * failure signal for non-current tabs, so "Scan Failed" is only shown for the
 * pinned tab, when its live state carries an error.
 */
async function renderTabScanStatus(state: PopupState): Promise<void> {
  const listEl = document.getElementById("tab-scan-list") as HTMLUListElement | null;
  const emptyEl = document.getElementById("tab-scan-empty") as HTMLParagraphElement | null;
  if (!listEl) return;
  const pt = state.pinnedTarget;
  const tabs = pt?.availableTabs ?? [];
  if (emptyEl) emptyEl.hidden = tabs.length > 0;
  listEl.replaceChildren();
  const mode: ScanMode = state.mode;
  for (const tab of tabs) {
    const isPinnedTab = pt?.pinnedTabId === tab.tabId;
    let statusKey = "tab_scan_not_scanned";
    let tone = "muted";
    let tabScanning = false;
    let lastScanText = "";
    let findingCount: number | null = null;
    if (isPinnedTab) {
      tabScanning = state.scanning;
      if (state.scanning) {
        statusKey = "tab_scan_scanning";
        tone = "warn";
      } else if (state.error) {
        statusKey = "tab_scan_failed";
        tone = "error";
      } else if (state.scanned) {
        statusKey = "tab_scan_scanned";
        tone = "ok";
        findingCount = authoritativeFindingCount(state.findings, state.totalFindings, state.findingsTruncated);
      }
    } else {
      const session = await readTabScanSession(tab.tabId);
      if (session?.scanning) {
        tabScanning = true;
        statusKey = "tab_scan_scanning";
        tone = "warn";
      } else if (session) {
        statusKey = "tab_scan_scanned";
        tone = "ok";
        findingCount = session.stats?.totalFindings ?? session.findings?.length ?? 0;
        if (session.scannedAt) {
          lastScanText = new Date(session.scannedAt).toLocaleString([], {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });
        }
      }
    }

    const item = document.createElement("li");
    item.className = "tab-scan-item";
    if (isPinnedTab) item.classList.add("tab-scan-item--pinned");
    if (tab.active) item.classList.add("tab-scan-item--active");

    const icon = document.createElement("span");
    icon.className = "tab-scan-item__icon";
    icon.setAttribute("aria-hidden", "true");
    if (tab.favIconUrl && /^(https?:|chrome:\/\/favicon\/)/.test(tab.favIconUrl)) {
      const img = document.createElement("img");
      img.className = "tab-scan-item__favicon";
      img.alt = "";
      img.src = tab.favIconUrl;
      icon.appendChild(img);
    } else {
      icon.textContent = (tab.domain || tab.title || "?").slice(0, 1).toUpperCase();
    }

    const main = document.createElement("div");
    main.className = "tab-scan-item__main";
    const title = document.createElement("span");
    title.className = "tab-scan-item__title";
    title.textContent = tab.title;
    const domain = document.createElement("span");
    domain.className = "tab-scan-item__domain";
    domain.textContent = tab.domain;
    main.append(title, domain);

    const meta = document.createElement("div");
    meta.className = "tab-scan-item__meta";
    const badge = document.createElement("span");
    badge.className = "tab-scan-item__status";
    badge.dataset.tone = tone;
    badge.textContent = t(currentLang, statusKey);
    meta.appendChild(badge);
    if (isPinnedTab) {
      const pin = document.createElement("span");
      pin.className = "tab-scan-item__pin";
      pin.textContent = t(currentLang, "tab_scan_pinned");
      meta.appendChild(pin);
    }
    if (findingCount !== null) {
      const count = document.createElement("span");
      count.className = "count-badge";
      count.textContent = String(findingCount);
      count.title = t(currentLang, "findings_title");
      meta.appendChild(count);
    }
    if (lastScanText) {
      const last = document.createElement("span");
      last.className = "tab-scan-item__last";
      last.textContent = `${t(currentLang, "tab_scan_last_scan")}: ${lastScanText}`;
      meta.appendChild(last);
    }
    if (!tabScanning) {
      const scanBtn = document.createElement("button");
      scanBtn.type = "button";
      scanBtn.className = "btn btn--ghost btn--sm";
      scanBtn.textContent = t(currentLang, "tab_scan_scan_btn");
      scanBtn.addEventListener("click", () => {
        // Pin first so the scan, the findings, and the masks all bind to
        // this tab; the scan itself carries the tab id explicitly.
        void sendMessage({ type: "POPUP_PIN_TAB", requestId: requestId(), tabId: tab.tabId });
        void sendMessage({ type: "POPUP_SCAN", requestId: requestId(), mode, tabId: tab.tabId });
        // Return to Protection tab if scanning from Settings -> About & Diagnostics
        const protBtn = document.getElementById("tab-btn-protection") as HTMLButtonElement | null;
        if (document.getElementById("tab-protection")?.hidden) {
          protBtn?.click();
        }
      });
      meta.appendChild(scanBtn);
    }

    item.append(icon, main, meta);
    listEl.appendChild(item);
  }
}

export function renderState(state: PopupState): void {
  // Second-pass candidates belong to one session only. A cleared
  // (navigation opt-out) or scanning state, or a different session id,
  // means the panel's candidates and offsets describe a page that is no
  // longer shown — clear them instead of leaving Add & Mask buttons
  // armed with stale offsets beside an honest 0/0.
  const boundSessionId =
    secondPassSessionId ??
    document.getElementById("scan-for-names-results")?.dataset.sessionId ??
    null;
  if (!state.scanned || state.scanning || (boundSessionId !== null && boundSessionId !== "" && state.sessionId !== boundSessionId)) {
    clearSecondPassPanel();
  }
  // Keep the displayed verdict reachable for refreshCoverageAfterSettingsChange
  // (a category toggle re-judges it without a rescan). Unscanned placeholder
  // states do not replace a real session.
  if (state.scanned) lastState = state;
  const status = document.getElementById("status") as HTMLParagraphElement | null;
  const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement | null;
  const resultsSection = document.getElementById("results-section") as HTMLElement | null;
  const cloudNotice = document.getElementById("cloud-notice") as HTMLParagraphElement | null;
  const summary = document.getElementById("scan-summary") as HTMLElement | null;
  const summaryChars = document.getElementById("summary-chars") as HTMLElement | null;

  lastOperatingMode = state.operatingMode === "MANAGE" ? "MANAGE" : "LOCAL";
  syncProfilePopoverSummary();
  renderPinnedTarget(state);

  const liveScanVal = document.getElementById("live-scan-value");
  if (liveScanVal) {
    if (state.scanning) {
      liveScanVal.textContent = t(currentLang, "status_val_scanning");
      liveScanVal.setAttribute("data-tone", "warn");
    } else if (state.error) {
      liveScanVal.textContent = t(currentLang, "status_val_check_page");
      liveScanVal.setAttribute("data-tone", "warn");
    } else if (state.scanned) {
      const authoritativeCount = authoritativeFindingCount(state.findings, state.totalFindings, state.findingsTruncated);
      if (authoritativeCount > 0) {
        liveScanVal.textContent = t(currentLang, "status_val_found", { count: authoritativeCount });
        liveScanVal.setAttribute("data-tone", "warn");
      } else {
        liveScanVal.textContent = t(currentLang, "status_val_clean");
        liveScanVal.removeAttribute("data-tone");
      }
    } else {
      liveScanVal.textContent = t(currentLang, "status_val_ready");
      liveScanVal.setAttribute("data-tone", "muted");
    }
  }
  if (scanBtn) {
    const noTargetPinned = state.pinnedTarget !== undefined && state.pinnedTarget.pinnedTabId === null;
    scanBtn.disabled = state.scanning || noTargetPinned;
    scanBtn.textContent = state.scanning ? t(currentLang, "scanning_btn") : t(currentLang, "scan_page_btn");
  }

  if (summary && status && summaryChars) {
    summary.hidden = !(state.scanning || state.scanned || Boolean(state.error));
    if (state.error) {
      status.textContent = state.error.userMessage;
      status.classList.add("status--error");
      summaryChars.textContent = "";
    } else if (state.scanning) {
      status.textContent = t(currentLang, "status_scanning_text");
      status.classList.remove("status--error");
      summaryChars.textContent = "";
    } else if (state.scanned) {
      summaryChars.textContent = t(currentLang, "status_chars_analyzed", { count: state.visibleChars.toLocaleString() });
      // A scan that examined no text at all must not be reported as a success.
      // The overwhelmingly common cause is a page that *is* an image - a
      // letterhead scan, a rendered PDF, a screenshot - where the only text on
      // the page is inside pixels, so textContent is legitimately empty. Saying
      // "Completed securely on-device" there reads as a clean bill of health for
      // a document full of PII, and the user has no way to guess that "0
      // characters" means "nothing was checked". Point them at OCR instead.
      const nothingToRead = state.visibleChars === 0;
      const hasCoverageWarnings = Boolean(state.coverageWarnings && state.coverageWarnings.length > 0);
      status.textContent = nothingToRead
        ? t(currentLang, "status_no_text_found")
        : state.truncated || hasCoverageWarnings
          ? t(currentLang, "status_partial_results")
          : t(currentLang, "status_completed_securely");
      status.classList.toggle("status--error", nothingToRead);
    } else {
      status.textContent = "";
      status.classList.remove("status--error");
    }
    // The offer only makes sense when there is genuinely nothing to read and
    // the page actually has an image worth lifting. A page with real text keeps
    // its normal results and no capture panel.
    renderImageCapture(nothingToReadOrAbsent(state) ? state.imageCandidates : undefined);
  } else {
    // The summary itself is collapsed (clearing a session, or a capture handing
    // over to the Document Studio), so the capture panel must go with it rather
    // than lingering with stale dimensions.
    renderImageCapture(undefined);
  }

  if (resultsSection) {
    const showResults = state.scanned && state.findings.length > 0;
    resultsSection.hidden = !showResults;
    if (showResults) {
      renderFindings(state.findings);
      updateComplianceScorecard(
        document.getElementById("scan-compliance-card"),
        document.getElementById("scan-compliance-score"),
        document.getElementById("scan-compliance-band"),
        document.getElementById("scan-compliance-action"),
        document.getElementById("scan-compliance-reason"),
        document.getElementById("scan-compliance-rules"),
        state.findings,
        currentWebTabUrl,
        "view"
      );
    } else {
      renderFindings([]);
      const card = document.getElementById("scan-compliance-card");
      if (card) card.hidden = true;
      const exportMenu = document.getElementById("export-format-menu") as HTMLElement | null;
      if (exportMenu) exportMenu.hidden = true;
    }
  }

  if (cloudNotice) {
    cloudNotice.hidden = state.mode !== "cloud" || !state.consentRequired;
    if (!cloudNotice.hidden) {
      cloudNotice.textContent = t(currentLang, "cloud_notice_text");
    }
  }

  // Scan Complete banner: the honest 0-findings variant of a real scan only.
  // A scan that read no text at all (visibleChars === 0) must never render as
  // clean, and an unscanned/error state shows no banner at all.
  const banner = document.getElementById("scan-result-banner") as HTMLElement | null;
  const bannerText = document.getElementById("scan-result-banner-text") as HTMLElement | null;
  if (banner && bannerText) {
    const summary = countSummary(state.findings, state.totalFindings, state.findingsTruncated);
    const showBanner = state.scanned && !state.error && state.visibleChars > 0;
    banner.hidden = !showBanner;
    if (showBanner) {
      banner.dataset.tone = summary.detected > 0 ? "findings" : "clean";
      bannerText.textContent =
        summary.detected === 0
          ? t(currentLang, "scan_banner_clean")
          : summary.leftVisible > 0
            ? t(currentLang, "scan_banner_left_visible", {
                hidden: summary.hidden,
                visible: summary.leftVisible,
              })
            : t(currentLang, "scan_banner_hidden", { count: summary.hidden });
    }
  }

  // Page Masking jump-tile subtitle: live finding state, never a stale claim.
  const maskingTileSub = document.getElementById("tool-tile-page-masking-sub") as HTMLElement | null;
  if (maskingTileSub) {
    const authoritativeCount = authoritativeFindingCount(state.findings, state.totalFindings, state.findingsTruncated);
    maskingTileSub.textContent =
      state.scanned && authoritativeCount > 0
        ? t(currentLang, "tool_tile_page_masking_ready", { count: authoritativeCount })
        : t(currentLang, "tool_tile_page_masking_none");
  }

  const localRadio = document.getElementById("mode-local") as HTMLInputElement | null;
  const cloudRadio = document.getElementById("mode-cloud") as HTMLInputElement | null;
  if (localRadio && localRadio.checked !== (state.mode === "local")) localRadio.checked = state.mode === "local";
  if (cloudRadio && cloudRadio.checked !== (state.mode === "cloud")) cloudRadio.checked = state.mode === "cloud";

  renderCoverage(state);
  void renderTabScanStatus(state);
  void refreshReviewTelemetry(state);
}

async function refreshReviewTelemetry(currentState?: PopupState | null): Promise<void> {
  const findingsCountEl = document.getElementById("review-findings-count");
  const protectedCountEl = document.getElementById("review-protected-count");
  const pagesCountEl = document.getElementById("review-pages-count");
  const activityEmpty = document.getElementById("activity-empty");
  const activityList = document.getElementById("activity-list");

  let events: AuditEvent[] = [];
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const stored = (await chrome.storage.local.get(AUDIT_KEY)) as Record<string, unknown>;
      // eslint-disable-next-line security/detect-object-injection
      const raw = stored?.[AUDIT_KEY];
      if (Array.isArray(raw)) {
        events = raw.filter((e): e is AuditEvent => Boolean(e && typeof e === "object" && "action" in e));
      }
    }
  } catch {
    // Ignore storage read errors in restricted unit-test contexts
  }

  const sumCounts = (counts?: Record<string, number>): number =>
    counts ? Object.values(counts).reduce((acc, n) => acc + (typeof n === "number" ? n : 0), 0) : 0;

  let totalFindings = 0;
  let totalProtected = 0;
  let totalPages = 0;

  for (const ev of events) {
    const count = sumCounts(ev.counts);
    if (ev.action === "page_scan_completed") {
      totalFindings += count;
      totalPages += 1;
    } else if (ev.action === "doc_previewed") {
      totalFindings += count;
      totalPages += ev.pages ?? 1;
    } else if (
      ev.action === "masks_applied" ||
      ev.action === "selection_redacted" ||
      ev.action === "selection_masked" ||
      ev.action === "doc_redacted" ||
      ev.action === "policy_enforced"
    ) {
      totalProtected += Math.max(count, ev.action === "doc_redacted" ? 1 : 0);
      if (ev.action === "doc_redacted") totalPages += ev.pages ?? 1;
    }
  }

  const stateToUse = currentState ?? lastState;
  if (events.length === 0 && stateToUse?.scanned) {
    const summary = countSummary(stateToUse.findings, stateToUse.totalFindings, stateToUse.findingsTruncated);
    totalFindings = summary.detected;
    totalProtected = summary.protectedCount;
    totalPages = 1;
  }

  if (findingsCountEl) findingsCountEl.textContent = String(totalFindings);
  if (protectedCountEl) protectedCountEl.textContent = String(totalProtected);
  if (pagesCountEl) pagesCountEl.textContent = String(totalPages);

  // Compact Protection bar: current page only, from the one count summary
  // over the same findings/mask state every other surface uses. It used to
  // show the cumulative audit totals above, and auto-masks painted on scan
  // wrote no masks_applied event — "0 items protected · 7 detected" beside
  // six hidden findings (Dec 11 blocker). The cumulative Recent Protection
  // tiles keep their audit-log semantics; this bar never mixes the two.
  const compactStatsEl = document.getElementById("protection-compact-stats");
  if (compactStatsEl) {
    const summary = stateToUse?.scanned
      ? countSummary(stateToUse.findings, stateToUse.totalFindings, stateToUse.findingsTruncated)
      : { protectedCount: 0, detected: 0 };
    compactStatsEl.textContent = `${summary.protectedCount} item${summary.protectedCount === 1 ? "" : "s"} protected · ${summary.detected} detected`;
  }
  const compactCovEl = document.getElementById("protection-compact-coverage");
  if (compactCovEl && stateToUse) {
    // Reduced checking (category off / threshold raised) outranks the frame
    // summary: "All frames scanned" must never read as a full-coverage
    // verdict while a class of data was not checked.
    const categoryOff = stateToUse.coverageWarnings?.some((w) => w.cause === "category_off");
    if (stateToUse.scanning) {
      // Mid-scan there is no verdict: the stored frameCoverage is the
      // previous scan's (or a preliminary partial reconciliation), and
      // showing its summaryLine here claimed "All frames scanned" while
      // frames were still hanging. Same rule renderCoverage applies.
      // This controller backs both the popup and the side panel.
      compactCovEl.textContent = `Coverage: ${t(currentLang, "status_val_scanning")}`;
    } else if (categoryOff || stateToUse.coverageStatus === "PARTIALLY_SCANNED") {
      compactCovEl.textContent = t(currentLang, "residue_257");
    } else if (stateToUse.frameCoverage && !stateToUse.frameCoverage.complete) {
      compactCovEl.textContent = stateToUse.frameCoverage.summaryLine;
    } else if (stateToUse.frameCoverage && stateToUse.frameCoverage.framesFound > 0) {
      compactCovEl.textContent = stateToUse.frameCoverage.summaryLine;
    } else {
      const covStatus = stateToUse.coverageStatus;
      compactCovEl.textContent =
        covStatus === "FULLY_SCANNED"
          ? "Coverage: Full"
          : covStatus === "NO_SENSITIVE_DATA_DETECTED"
            ? "Coverage: Clean"
            : stateToUse.scanned
              ? "Coverage: Scanned"
              : "Coverage: Ready";
    }
  }
  const exceptedNoteEl = document.getElementById("excepted-count-note");
  if (exceptedNoteEl && stateToUse) {
    const excepted = stateToUse.exceptedCount ?? 0;
    exceptedNoteEl.textContent =
      excepted > 0 ? t(currentLang, "excepted_count_note", { count: excepted }) : "";
    exceptedNoteEl.hidden = excepted === 0;
  }
  const skippedProfilesEl = document.getElementById("skipped-profiles-summary");
  if (skippedProfilesEl && stateToUse) {
    if (stateToUse.skippedProfiles && stateToUse.skippedProfiles.length > 0) {
      skippedProfilesEl.textContent = stateToUse.skippedProfiles.join(" · ");
      skippedProfilesEl.hidden = false;
    } else {
      skippedProfilesEl.textContent = "";
      skippedProfilesEl.hidden = true;
    }
  }

  if (activityList && activityEmpty) {
    activityList.replaceChildren();
    const recent = events.toReversed().slice(0, 12);
    activityEmpty.hidden = recent.length > 0;
    const actionKeys: Record<string, string> = {
      page_scan_completed: "activity_action_page_scan_completed",
      masks_applied: "activity_action_masks_applied",
      masks_removed: "activity_action_masks_removed",
      selection_redacted: "activity_action_selection_redacted",
      selection_masked: "activity_action_selection_masked",
      doc_previewed: "activity_action_doc_previewed",
      doc_redacted: "activity_action_doc_redacted",
      doc_cleared: "activity_action_doc_cleared",
      session_cleared: "activity_action_session_cleared",
      preset_applied: "activity_action_preset_applied",
      preset_overridden: "activity_action_preset_overridden",
      account_linked: "activity_action_account_linked",
      policy_created: "activity_action_policy_created",
      policy_deleted: "activity_action_policy_deleted",
      policy_enforced: "activity_action_policy_enforced",
    };

    for (const ev of recent) {
      const li = document.createElement("li");
      li.className = "activity-item";

      const main = document.createElement("div");
      main.className = "activity-item__main";

      const title = document.createElement("span");
      title.className = "activity-item__title";
      const key = actionKeys[ev.action];
      title.textContent = key ? t(currentLang, key) : ev.action;

      const meta = document.createElement("span");
      meta.className = "activity-item__meta";
      const timeStr = ev.ts ? new Date(ev.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      const parts = [ev.host, ev.pages ? `${ev.pages}p` : "", timeStr].filter(Boolean);
      meta.textContent = parts.join(" · ");

      main.append(title, meta);

      const badge = document.createElement("span");
      badge.className = "count-badge";
      const n = sumCounts(ev.counts);
      badge.textContent = n > 0 ? String(n) : ev.outcome.toUpperCase();

      li.append(main, badge);
      activityList.appendChild(li);
    }
  }
}

/**
 * Report what the scan actually inspected.
 *
 * The panel previously shipped five hardcoded green ticks that no code ever
 * updated: a page with a cross-origin frame, a DRM video or a truncated DOM
 * showed the same "everything covered" panel as a fully clean scan. The worker
 * computes an honest `coverageStatus`; this is where it becomes visible.
 *
 * Only `FULLY_SCANNED` and `NO_SENSITIVE_DATA_DETECTED` are green. Everything
 * else is amber or red, because "we could not read some of this" and "this is
 * clean" are different claims and only one of them is safe to imply.
 */
function renderCoverage(state: PopupState): void {
  const el = document.getElementById("coverage-status");
  const deferred = document.getElementById("coverage-deferred");
  const scanCoverageEl = document.getElementById("scan-coverage-statement");
  const windowsDetailEl = document.getElementById("coverage-windows-detail");
  const warningsBannerEl = document.getElementById("coverage-warnings-banner");
  const warningsListEl = document.getElementById("coverage-warnings-list");
  const warningsCountEl = document.getElementById("coverage-warnings-findings-count");

  if (deferred) {
    const count = state.deferredMediaCount ?? 0;
    deferred.hidden = count <= 0;
    if (count > 0) deferred.textContent = t(currentLang, "coverage_deferred", { count: String(count) });
  }

  if (!el) return;

  // No completed scan, or a scan still running: there is no verdict to show.
  if (!state.scanned || state.scanning || state.error) {
    el.hidden = true;
    el.textContent = "";
    el.removeAttribute("data-tone");
    if (scanCoverageEl) {
      scanCoverageEl.hidden = true;
      scanCoverageEl.textContent = "";
      scanCoverageEl.classList.remove("status--error");
    }
    if (windowsDetailEl) {
      windowsDetailEl.hidden = true;
      windowsDetailEl.textContent = "";
      windowsDetailEl.removeAttribute("data-tone");
    }
    if (warningsBannerEl) {
      warningsBannerEl.hidden = true;
    }
    if (warningsListEl) {
      warningsListEl.replaceChildren();
    }
    return;
  }

  el.hidden = false;
  const verdict = coverageVerdict(state);
  el.textContent = verdict.text;
  el.setAttribute("data-tone", verdict.tone);

  let statement = "";
  let statementWarn = false;
  if (state.incompleteWindows && state.incompleteWindows.length > 0) {
    const reasons = state.incompleteWindows.map((w) => `Window ${w.windowIndex}: ${w.reason}`).join("; ");
    statement = t(currentLang, "coverage_windows_incomplete", {
      scanned: String(state.windowsScanned ?? 0),
      total: String(state.windowsTotal ?? 0),
      reasons,
    });
    statementWarn = true;
  } else if ((state.windowsTotal ?? 0) > 0 && !state.truncated) {
    statement = t(currentLang, "coverage_windows_complete", {
      scanned: String(state.windowsScanned ?? state.windowsTotal),
      total: String(state.windowsTotal),
      chars: state.visibleChars.toLocaleString(),
    });
  } else if (state.truncated) {
    statement = t(currentLang, "status_partial_results");
    statementWarn = true;
  }

  if (scanCoverageEl) {
    scanCoverageEl.hidden = statement.length === 0;
    scanCoverageEl.textContent = statement;
    scanCoverageEl.classList.toggle("status--error", statementWarn);
  }
  if (windowsDetailEl) {
    windowsDetailEl.hidden = statement.length === 0;
    windowsDetailEl.textContent = statement;
    if (statementWarn) windowsDetailEl.setAttribute("data-tone", "warn");
    else windowsDetailEl.removeAttribute("data-tone");
  }

  const effectiveWarnings: import("../shared/types.js").CoverageWarning[] =
    state.coverageWarnings && state.coverageWarnings.length > 0
      ? [...state.coverageWarnings]
      : state.incompleteWindows && state.incompleteWindows.length > 0
        ? [
            {
              cause: "incomplete_window",
              count: state.incompleteWindows.length,
              detail: state.incompleteWindows.map((w) => `Window ${w.windowIndex}: ${w.reason}`).join("; "),
            },
          ]
        : state.truncated
          ? [{ cause: "truncated", count: 1 }]
          : [];

  if (warningsBannerEl && warningsListEl) {
    warningsListEl.replaceChildren();
    if (effectiveWarnings.length === 0) {
      warningsBannerEl.hidden = true;
    } else {
      warningsBannerEl.hidden = false;
      if (warningsCountEl) {
        const findingTotal = authoritativeFindingCount(state.findings, state.totalFindings, state.findingsTruncated);
        warningsCountEl.textContent = t(currentLang, "coverage_warning_findings_badge", {
          count: String(findingTotal),
        });
      }
      for (const w of effectiveWarnings) {
        const li = document.createElement("li");
        li.className = "coverage-warning-banner__item";
        li.setAttribute("data-cause", w.cause);
        if (w.cause === "incomplete_window") {
          li.textContent = t(currentLang, "coverage_warn_incomplete_window", {
            count: String(w.count),
            detail: w.detail || "",
          });
        } else if (w.cause === "truncated") {
          li.textContent = t(currentLang, "coverage_warn_truncated");
        } else if (w.cause === "cross_origin_iframe") {
          li.textContent = t(currentLang, "coverage_warn_cross_origin_iframe", {
            count: String(w.count),
          });
        } else if (w.cause === "closed_shadow_root") {
          li.textContent = t(currentLang, "coverage_warn_closed_shadow_root", {
            count: String(w.count),
          });
        } else if (w.cause === "canvas_only") {
          li.textContent = t(currentLang, "coverage_warn_canvas_only", {
            count: String(w.count),
          });
        } else if (w.cause === "category_off") {
          li.textContent = t(currentLang, "coverage_warn_category_off", {
            detail: w.detail || "",
          });
        }
        warningsListEl.appendChild(li);
      }
    }
  }
}

type CoverageTone = "ok" | "warn" | "error";

function coverageVerdict(state: PopupState): { text: string; tone: CoverageTone } {
  // Truncation is an independent signal of incompleteness and is checked before
  // any status: findings past the character cap were never looked for, so no
  // worker verdict can make a truncated scan read as clean.
  if (state.truncated) {
    return { text: t(currentLang, "coverage_status_partial"), tone: "warn" };
  }
  // Defense in depth: a category_off warning means checking was reduced, so
  // the verdict is Partial even if a stale Full/Clean status slipped through.
  if (state.coverageWarnings?.some((w) => w.cause === "category_off")) {
    return { text: t(currentLang, "coverage_status_partial"), tone: "warn" };
  }

  switch (state.coverageStatus) {
    case "FULLY_SCANNED":
      return { text: t(currentLang, "coverage_status_full"), tone: "ok" };
    case "NO_SENSITIVE_DATA_DETECTED":
      return {
        text: t(currentLang, authoritativeFindingCount(state.findings, state.totalFindings, state.findingsTruncated) > 0 ? "coverage_status_full" : "coverage_status_clean"),
        tone: "ok",
      };
    case "PARTIALLY_SCANNED":
      return { text: t(currentLang, "coverage_status_partial"), tone: "warn" };
    case "UNSUPPORTED_CONTENT_PRESENT":
      return { text: t(currentLang, "coverage_status_unsupported"), tone: "warn" };
    case "BLOCKED_BY_BROWSER_SECURITY":
      return { text: t(currentLang, "coverage_status_blocked"), tone: "error" };
    case "SCAN_FAILED":
      return { text: t(currentLang, "coverage_status_failed"), tone: "error" };
    default:
      // No verdict reached us: a session from an older build, or a value the
      // worker's storage guard rejected. Say so rather than assuming clean.
      return { text: t(currentLang, "coverage_status_unknown"), tone: "warn" };
  }
}

function safeRuntimeUrl(path: string): string {
  return typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function"
    ? chrome.runtime.getURL(path)
    : path;
}

async function sendMessage(message: PopupMessage): Promise<unknown> {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.sendMessage !== "function") {
    return null;
  }
  return chrome.runtime.sendMessage(message);
}

/**
 * Send a Document Studio message and surface anything the worker refuses.
 *
 * The worker answers with `{ ok: false, error }` for a dispatch failure - a
 * rejected sender, a message that failed validation, or a failed local-storage
 * purge. Every document call site fired and forgot the reply, so those failures
 * reached the user as no feedback at all: the popup sat on "Scanning document
 * on this device." forever with nothing to indicate the request was refused.
 */
async function sendDocMessage(message: PopupMessage): Promise<void> {
  try {
    const response = (await sendMessage(message)) as { ok?: boolean; error?: unknown } | undefined;
    if (response && response.ok === false) {
      hideDocProgress();
      setDocStatus(typeof response.error === "string" ? response.error : "The document could not be processed.", true);
    }
  } catch (error) {
    hideDocProgress();
    setDocStatus(error instanceof Error ? error.message : "The document could not be processed.", true);
  }
}

function currentSelectedIds(state: PopupState): string[] {
  return state.findings.filter((f) => f.selected).map((f) => f.id);
}

async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("clipboard unavailable");
  }
}

function findingsToCsv(findings: Finding[]): string {
  const headers = [
    "Category",
    "Preview",
    "Confidence",
    "Source",
    "Attribute",
    "Page",
    "Start Offset",
    "End Offset",
    "Rect Count",
    "Name Title",
    "Name First",
    "Name Middle",
    "Name Last",
    "Name Suffix",
    "Name Credentials",
    "Name Gender",
    "Name Age",
    "Name DOB",
  ];
  const rows = findings.map((f) => {
    const pageMatch = f.nodeId.match(/^doc:(\d+):/);
    const page = pageMatch ? parseInt(pageMatch[1], 10) + 1 : "N/A";
    const p = f.parsedName;
    const middle = p?.middle?.join("; ") ?? "";
    const credentials = p?.credentials?.join("; ") ?? "";
    return [
      getDisplayCategoryLabel(currentLang, f.category, f.entityType),
      `"${f.preview.replace(/"/g, '""')}"`,
      `${Math.round(f.confidence * 100)}%`,
      f.source,
      f.attribute ? `"${f.attribute}"` : "",
      page.toString(),
      f.startOffset.toString(),
      f.endOffset.toString(),
      f.rects.length.toString(),
      `"${(p?.prefix ?? "").replace(/"/g, '""')}"`,
      `"${(p?.first ?? "").replace(/"/g, '""')}"`,
      `"${middle.replace(/"/g, '""')}"`,
      `"${(p?.last ?? "").replace(/"/g, '""')}"`,
      `"${(p?.suffix ?? "").replace(/"/g, '""')}"`,
      `"${credentials.replace(/"/g, '""')}"`,
      `"${(p?.gender ?? "").replace(/"/g, '""')}"`,
      `${p?.age ?? ""}`,
      `"${(p?.dob ?? "").replace(/"/g, '""')}"`,
    ];
  });
  return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
}

function findingsToJson(findings: Finding[]): string {
  const exportData = {
    exportedAt: new Date().toISOString(),
    totalFindings: findings.length,
    findings: findings.map((f) => ({
      id: f.id,
      category: f.category,
      categoryLabel: getDisplayCategoryLabel(currentLang, f.category, f.entityType),
      confidence: f.confidence,
      source: f.source,
      attribute: f.attribute ?? null,
      preview: f.preview,
      nodeId: f.nodeId,
      startOffset: f.startOffset,
      endOffset: f.endOffset,
      rectCount: f.rects.length,
      contextPreview: f.contextPreview ?? null,
      parsedName: f.parsedName ?? null,
    })),
  };
  return JSON.stringify(exportData, null, 2);
}

async function exportFindings(findings: Finding[], format: "csv" | "json"): Promise<void> {
  const content = format === "csv" ? findingsToCsv(findings) : findingsToJson(findings);
  const mimeType = format === "csv" ? "text/csv" : "application/json";
  const extension = format === "csv" ? "csv" : "json";
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `governworld-findings-${new Date().toISOString().split("T")[0]}.${extension}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** In-app confirmation for destructive actions (native confirm is banned). */
async function requestConfirmAction(message: string): Promise<boolean> {
  const dialog = document.getElementById("confirm-action-dialog") as HTMLDialogElement | null;
  const desc = document.getElementById("confirm-action-desc");
  const cancel = document.getElementById("confirm-action-cancel") as HTMLButtonElement | null;
  const confirmBtn = document.getElementById("confirm-action-confirm") as HTMLButtonElement | null;
  if (!dialog || !desc || !cancel || !confirmBtn) return false;
  desc.textContent = message;
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (approved: boolean): void => {
      if (settled) return;
      settled = true;
      cancel.removeEventListener("click", onCancel);
      confirmBtn.removeEventListener("click", onConfirm);
      dialog.removeEventListener("cancel", onCancel);
      if (dialog.open) dialog.close();
      resolve(approved);
    };
    const onCancel = (): void => finish(false);
    const onConfirm = (): void => finish(true);
    cancel.addEventListener("click", onCancel);
    confirmBtn.addEventListener("click", onConfirm);
    dialog.addEventListener("cancel", onCancel);
    // Item 8: never let showModal throw InvalidStateError into the caller.
    if (!openDialogSafely(dialog)) finish(false);
  });
}

/**
 * Every extension-controlled output must pass this explicit acknowledgment.
 * Item 8: copy matches the actual export kind, the dialog is open-guarded
 * (an already-open dialog can no longer kill the export silently with
 * InvalidStateError), listeners are removed on settle instead of
 * accumulating, and a dialog that cannot open surfaces verify_failed
 * instead of dying silently. "I understand" stays the acknowledgment.
 */
async function requestExportVerification(kind: ExportKind = "document"): Promise<boolean> {
  const dialog = document.getElementById("verify-dialog") as HTMLDialogElement | null;
  const dismiss = document.getElementById("verify-dismiss") as HTMLButtonElement | null;
  const understood = document.getElementById("verify-understood") as HTMLButtonElement | null;
  const desc = document.getElementById("verify-dialog-desc");
  if (!dialog || !dismiss || !understood) {
    setDocStatus(t(currentLang, "verify_failed"), true);
    return false;
  }
  if (desc) desc.textContent = t(currentLang, verifyDescKey(kind));
  dismiss.textContent = t(currentLang, "verify_cancel_export");
  return await new Promise<boolean>((resolve) => {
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
      setDocStatus(t(currentLang, "verify_failed"), true);
      const statusEl = document.getElementById("status");
      if (statusEl) statusEl.textContent = t(currentLang, "verify_failed");
      finish(false);
    }
  });
}

interface DocUiState {
  docId: string;
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
  pages: DocPageMeta[];
  /**
   * The document's true length and where this pass started. A windowed pass
   * must be able to say "pages 21-40 of 45" rather than "20 pages", so a
   * partial scan can never be mistaken for a whole one.
   */
  totalPages?: number;
  pageOffset?: number;
  /** True when a Word document was cut at the character cap. */
  truncated?: boolean;
  /** Priority Items enabled but vault locked for this pass: not checked. */
  priorityItemsLocked?: boolean;
  /** Findings excepted by the user's Never block rules in this pass. */
  exceptedCount?: number;
  /**
   * True when the bytes came from a screen capture rather than the original
   * file, so OCR quality is bounded by the on-screen size. Carried into the
   * review surface so it can say so instead of implying a full read.
   */
  degraded?: boolean;
  source?: "original" | "capture";
}

function detectDocKind(file: File, bytes: ArrayBuffer): DocKind {
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  const header = new Uint8Array(bytes.slice(0, 12));
  // eslint-disable-next-line security/detect-object-injection
  const startsWith = (...signature: number[]) => signature.every((value, index) => header[index] === value);
  if (name.endsWith(".pdf") || mime === "application/pdf") {
    if (!name.endsWith(".pdf") || (mime && mime !== "application/pdf") || !startsWith(0x25, 0x50, 0x44, 0x46, 0x2d)) throw new Error("Invalid PDF file.");
    return "pdf";
  }
  if (name.endsWith(".docx") || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    if (!name.endsWith(".docx") || (mime && mime !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document") || !startsWith(0x50, 0x4b, 0x03, 0x04)) throw new Error("Invalid DOCX file.");
    return "docx";
  }
  const isPng = startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const isJpeg = startsWith(0xff, 0xd8, 0xff);
  const isWebp = startsWith(0x52, 0x49, 0x46, 0x46) && header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50;
  if (isPng || isJpeg || isWebp) return "image";
  throw new Error("Unsupported file type.");
}

let lastDoc: DocUiState | null = null;
const selectedDocFindingIds = new Set<string>();
let currentStudioTool: "draw" | "erase" = "draw";

/** Document whose second-pass (names/medical) status line is showing. */
let docSecondPassStatusDocId: string | null = null;

/**
 * Take a stale document second-pass status ("Medical terms scan found N
 * additional terms…") off screen when its document/session ends or a
 * relevant toggle changes. Only clears a status this binding owns, so
 * unrelated status lines are untouched.
 */
function clearDocSecondPassStatus(): void {
  if (docSecondPassStatusDocId === null) return;
  docSecondPassStatusDocId = null;
  setDocStatus("", false);
}

/**
 * Write a document-studio status line and reveal it.
 *
 * The message goes into `#doc-status-text` (the `<p>` the markup provides);
 * writing it to the `#doc-status` wrapper instead left the paragraph empty.
 * The wrapper ships with `hidden`, and nothing used to lift it, so every
 * status and every failure - including "no sensitive values were found" - was
 * rendered into a display:none element. An empty message hides the block again
 * so a stale "Scanning document on this device." does not outlive the run.
 */
function setDocStatus(message: string, isError: boolean): void {
  const status = document.getElementById("doc-status") as HTMLElement | null;
  if (!status) return;
  const text = document.getElementById("doc-status-text") as HTMLElement | null;
  if (text) {
    text.textContent = message;
  } else {
    status.textContent = message;
  }
  // The child sets its own colour, so the error colour has to reach it too.
  status.classList.toggle("status--error", isError);
  text?.classList.toggle("status--error", isError);
  status.hidden = message.length === 0;
}

/**
 * Hand the current document to the full-screen review page.
 *
 * The session is written to `chrome.storage.session` rather than sent as a
 * message, for the same reason document bytes never travel in one: the page
 * metadata for a long document is far larger than a runtime message may be.
 * The review page reads the store directly, exactly as redact.html reads
 * redacted pages.
 */
async function openFullScreenReview(
  doc: DocUiState,
  degraded: boolean,
  source: "original" | "capture"
): Promise<void> {
  const record = {
    docId: doc.docId,
    fileKey: doc.fileKey,
    name: doc.name,
    mimeType: doc.mimeType,
    kind: doc.kind,
    pages: doc.pages.map((p) => ({
      ...p,
      findings: p.findings.map((f) => ({
        ...f,
        selected: selectedDocFindingIds.has(f.id),
      })),
    })),
    // The review page shows the document at full size, so it is also where a
    // user decides whether the scan covered the document. It needs the same
    // window facts the popup has, or it would imply a partial pass was whole.
    totalPages: doc.totalPages ?? doc.pages.length,
    pageOffset: doc.pageOffset ?? 0,
    truncated: doc.truncated === true,
    exceptedCount: doc.exceptedCount ?? 0,
    degraded,
    source,
  };
  try {
    await chrome.storage.session.set({ reviewSession: record });
  } catch (error) {
    setDocStatus(
      error instanceof Error ? error.message : "The document could not be opened for review.",
      true
    );
    return;
  }
  const url = safeRuntimeUrl("review.html");
  let opened = false;
  try {
    await chrome.tabs.create({ url, active: true });
    opened = true;
  } catch {
    opened = false;
  }
  if (!opened) {
    setDocStatus("Review could not be opened in a tab.", true);
  }
}

/** Reveal the Document Studio progress row for work that is actually running. */
function showDocProgress(): void {
  const progress = document.getElementById("doc-progress") as HTMLDivElement | null;
  if (progress) progress.hidden = false;
}

/** Hide the progress row once a run has finished, failed, or been cancelled. */
function hideDocProgress(): void {
  const progress = document.getElementById("doc-progress") as HTMLDivElement | null;
  if (progress) progress.hidden = true;
}

/**
 * True when the worker reported that a redaction could NOT be verified.
 *
 * `renderDocStage` surfaces that as an error, but the subsequent
 * `POPUP_DOC_DONE` used to overwrite it with a plain success line — so a file
 * whose boxes were measured as uncovered was reported to the user as safely
 * redacted. The failure must survive the success message.
 */
let docVerificationProblem = false;

/**
 * Last known UI language, so a synchronous render never has to await settings.
 *
 * `t()` already falls back to English for an unknown key, so the initial value is
 * safe. `initPopup` sets the real value once storage resolves, and the account
 * surface re-renders whenever a message arrives.
 */
let uiLanguage: LanguageCode = "en";

/** Current UI language, or "en" before settings have loaded. */
function accountLanguage(): LanguageCode {
  return uiLanguage;
}

function renderDocStage(message: Extract<PopupFromWorker, { type: "POPUP_DOC_STATUS" }>): void {
  const progress = document.getElementById("doc-progress") as HTMLDivElement | null;
  const progressText = document.getElementById("doc-progress-text") as HTMLSpanElement | null;
  if (!progress) return;

  if (message.problem) {
    docVerificationProblem = true;
    setDocStatus(message.problem, true);
    return;
  }

  progress.hidden = false;
  if (!progressText) return;
  if (message.stage === "detected") {
    progressText.textContent = t(currentLang, "doc_processing");
  } else if (message.stage === "redacted") {
    progressText.textContent =
      typeof message.paintedRegions === "number"
        ? `${message.paintedRegions} region${message.paintedRegions === 1 ? "" : "s"} blacked out`
        : "";
  } else {
    const verified = message.verifiedRegions ?? 0;
    const checked = message.checkedRegions ?? 0;
    const how = message.method === "page-pixels" ? "page bitmaps" : "the saved file";
    progressText.textContent = checked > 0 ? `${verified} of ${checked} regions confirmed in ${how}` : "";
  }
}

function resetDocStages(): void {
  const progress = document.getElementById("doc-progress") as HTMLDivElement | null;
  const progressText = document.getElementById("doc-progress-text") as HTMLSpanElement | null;
  if (progress) progress.hidden = true;
  if (progressText) progressText.textContent = t(currentLang, "doc_processing");
  // Cleared per run: otherwise one unverified redaction would suppress the
  // success message of every later, correctly verified one.
  docVerificationProblem = false;
}

/**
 * A file that has been staged and is waiting for its page count.
 *
 * The count pass sits between "user picks a file" and "scan it", because the
 * window the user is about to choose depends on how long the document really
 * is. Until the count arrives there is nothing to scan, so nothing is.
 */
let pendingCountFile: { fileKey: string; name: string; mimeType: string; kind: DocKind; degraded?: boolean } | null = null;

/**
 * Page count of the document whose window is being chosen.
 *
 * It is held separately from `pendingCountFile` because the chooser is also
 * opened from the rescan button for a document that is already loaded, where
 * there is no pending count - only a document whose length is known.
 */
let windowTotalPages = 1;

/**
 * Count the staged document's pages, then let the user choose the window if it
 * does not fit in one pass.
 *
 * This replaces a silent failure: a 45-page document used to be rendered as
 * its first 20 pages and then described as "20 pages", which is a complete
 * scan that never happened. The count is cheap - it parses the document and
 * renders nothing - and it is also a fail-fast, so a corrupt or encrypted file
 * is rejected in about a second instead of after a minute of work.
 */
let activeDocFileKey: string | null = null;
let activeDocRequestId: string | null = null;
const cancelledDocTokens = new Set<string>();

function startCount(fileKey: string, name: string, mimeType: string, kind: DocKind, degraded = false): void {
  pendingCountFile = { fileKey, name, mimeType, kind, degraded };
  activeDocFileKey = fileKey;
  cancelledDocTokens.delete(fileKey);
  resetDocStages();
  setDocStatus("Scanning document on this device…", false);
  showDocProgress();
  const reqId = requestId();
  activeDocRequestId = reqId;
  void sendDocMessage({ type: "POPUP_DOC_COUNT", requestId: reqId, fileKey, name, mimeType, kind });
}

function getSelectedProfileIdsFromBar(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>("#selected-profiles-bar input[type='checkbox']:checked")]
    .map((el) => el.value)
    .filter(Boolean);
}

/**
 * Answer to the document-open profile prompt (V6), consumed by the next
 * startPreview. Null means no prompt answer is pending and the profile bar
 * selection applies, exactly as before the prompt existed.
 */
let docProfilePromptChoice: string[] | null = null;

/**
 * Ask which saved profile applies to the document just opened, then continue
 * to the scan. Only profiles set to run "only if selected" are offered —
 * they are the ones that otherwise stay invisible in the Document tab (the
 * only selector was the profile bar on the Protection tab). When no such
 * profile exists there is no choice to make, so the scan starts at once.
 * Dismissing (button or Escape) never blocks: the scan proceeds with the
 * current profile-bar selection. "No profile" is an explicit empty choice.
 */
async function promptForDocumentProfile(continuation: () => void): Promise<void> {
  let selectable: CustomNameProfile[] = [];
  try {
    selectable = selectableProfilesForDocumentPrompt(await loadCustomNameProfiles());
  } catch {
    selectable = [];
  }
  const dialog = document.getElementById("doc-profile-prompt-dialog") as HTMLDialogElement | null;
  const options = document.getElementById("doc-profile-prompt-options");
  if (selectable.length === 0 || !dialog || !options || dialog.open) {
    continuation();
    return;
  }
  const selectableIds = selectable.map((p) => p.id);
  const fallbackIds = getSelectedProfileIdsFromBar();
  options.replaceChildren();
  for (const profile of selectable) {
    const label = document.createElement("label");
    label.className = "selected-profile-chip";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = profile.id;
    cb.checked = fallbackIds.includes(profile.id);
    const span = document.createElement("span");
    span.textContent = t(currentLang, "doc_profile_prompt_include", { name: profile.name });
    label.append(cb, span);
    options.appendChild(label);
  }
  let answered = false;
  const answer = (choice: string[] | null): void => {
    if (answered) return;
    answered = true;
    docProfilePromptChoice = resolveDocumentProfilePromptChoice(choice, selectableIds, fallbackIds);
    if (dialog.open) dialog.close();
    continuation();
  };
  const useBtn = document.getElementById("doc-profile-prompt-use-btn") as HTMLButtonElement | null;
  const noneBtn = document.getElementById("doc-profile-prompt-none-btn") as HTMLButtonElement | null;
  const dismissBtn = document.getElementById("doc-profile-prompt-dismiss-btn") as HTMLButtonElement | null;
  if (useBtn) {
    useBtn.onclick = () =>
      answer(
        [...options.querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked")].map(
          (el) => el.value
        )
      );
  }
  if (noneBtn) noneBtn.onclick = () => answer([]);
  if (dismissBtn) dismissBtn.onclick = () => answer(null);
  dialog.oncancel = () => answer(null);
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

/** Scan one window of the staged document. */
let documentChunkModeSetting: Settings["documentChunkMode"] = 20;

function documentPageLimit(totalPages: number): number {
  return documentChunkModeSetting === "full" ? Math.max(1, totalPages) : documentChunkModeSetting;
}

function startPreview(pageOffset: number, totalPages?: number): void {
  const pending = pendingCountFile;
  pendingCountFile = null;
  if (!pending) return;
  const { fileKey, name, mimeType, kind, degraded } = pending;
  activeDocFileKey = fileKey;
  cancelledDocTokens.delete(fileKey);
  resetDocStages();
  showDocProgress();
  beginDocSession({ fileKey, name, mimeType, kind, degraded });
  const reqId = requestId();
  activeDocRequestId = reqId;
  const selectedProfileIds = docProfilePromptChoice ?? getSelectedProfileIdsFromBar();
  docProfilePromptChoice = null;
  void sendDocMessage({
    type: "POPUP_DOC_PREVIEW",
    requestId: reqId,
    fileKey,
    name,
    mimeType,
    kind,
    pageOffset,
    ...(totalPages !== undefined ? { totalPages } : {}),
    ...(selectedProfileIds.length > 0 ? { selectedProfileIds } : {}),
    pageChunkSize: documentChunkModeSetting,
  });
}

/**
 * Show the page-window chooser for a document longer than one pass covers.
 *
 * `from` seeds the first page of the proposed window so a re-scan continues
 * where the last pass stopped instead of offering the same pages again.
 */
function openWindowDialog(totalPages: number, from: number): void {
  const dialog = document.getElementById("doc-window-dialog") as HTMLDialogElement | null;
  const desc = document.getElementById("doc-window-desc") as HTMLElement | null;
  const fromInput = document.getElementById("doc-window-from") as HTMLInputElement | null;
  const toInput = document.getElementById("doc-window-to") as HTMLInputElement | null;
  const error = document.getElementById("doc-window-error") as HTMLElement | null;
  if (!dialog) return;

  const proposed = resolvePageWindow(totalPages, from, documentPageLimit(totalPages));
  if (desc) desc.textContent = t(currentLang, "doc_window_desc", { total: String(totalPages), max: String(documentPageLimit(totalPages)) });
  if (fromInput) fromInput.value = String(proposed.from);
  if (toInput) toInput.value = String(proposed.to);
  if (error) error.hidden = true;
  dialog.showModal();
}

/** Read and validate the dialog's range, or explain why it cannot be used. */
function readWindowChoice(totalPages: number): number | null {
  const fromInput = document.getElementById("doc-window-from") as HTMLInputElement | null;
  const toInput = document.getElementById("doc-window-to") as HTMLInputElement | null;
  const error = document.getElementById("doc-window-error") as HTMLElement | null;
  const from = Number(fromInput?.value);
  const to = Number(toInput?.value);
  const valid =
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    from >= 1 &&
    to >= from &&
    to <= totalPages &&
    to - from + 1 <= documentPageLimit(totalPages);
  if (!valid) {
    // The message names the actual bounds rather than "invalid input": a user
    // who typed 21-40 for a 22-page document needs to know which end is wrong.
    if (error) {
      error.textContent = t(currentLang, "doc_window_invalid", { total: String(totalPages), max: String(documentPageLimit(totalPages)) });
      error.hidden = false;
    }
    return null;
  }
  if (error) error.hidden = true;
  return resolvePageWindow(totalPages, from, documentPageLimit(totalPages)).offset;
}

/**
 * Say, persistently, that this pass covered part of the document.
 *
 * It hides itself when the pass covers everything, so the common case is
 * unchanged; and it names the exact range, because "some pages were not
 * scanned" is not something anyone can act on.
 */
function renderWindowWarning(totalPages: number, pageOffset: number, scanned: number): void {
  const banner = document.getElementById("doc-window-warning") as HTMLElement | null;
  const text = document.getElementById("doc-window-warning-text") as HTMLElement | null;
  if (!banner || !text) return;
  const window = resolvePageWindow(totalPages, pageOffset + 1, documentPageLimit(totalPages));
  // A full pass needs no banner, and neither does a document whose count never
  // arrived: "pages 1-20 of 20" is the whole document, and claiming otherwise
  // would be a false alarm - the exact failure this banner exists to prevent.
  if (!window.windowed) {
    banner.hidden = true;
    text.textContent = "";
    return;
  }
  banner.hidden = false;
  text.textContent = t(currentLang, "doc_window_warning", {
    from: String(window.from),
    to: String(Math.min(window.to, pageOffset + scanned)),
    total: String(window.total),
  });
}

function hideWindowWarning(): void {
  const banner = document.getElementById("doc-window-warning") as HTMLElement | null;
  const text = document.getElementById("doc-window-warning-text") as HTMLElement | null;
  if (banner) banner.hidden = true;
  if (text) text.textContent = "";
}

/**
 * Disclose that a Word document was cut at the character cap.
 *
 * A Word file has no pages of its own: mammoth returns one text blob and the
 * cap slices it. Everything past the cut is never laid out, never read and
 * never redacted, and the page count that remains is the count of the part that
 * was read. Without this the user is told a shorter document than the one they
 * opened - the same false completeness the page cap had.
 */
function renderTextLimitWarning(truncated: boolean): void {
  const banner = document.getElementById("doc-text-limit-warning") as HTMLElement | null;
  const text = document.getElementById("doc-text-limit-warning-text") as HTMLElement | null;
  if (!banner || !text) return;
  if (!truncated) {
    banner.hidden = true;
    text.textContent = "";
    return;
  }
  banner.hidden = false;
  text.textContent = t(currentLang, "doc_text_limit_warning", {
    chars: MAX_DOCX_CHARS.toLocaleString(),
  });
}

/**
 * Disclose that Priority Items were not checked in this document pass
 * because the vault was locked. Without this, a finished redaction implies
 * the user's own priority values were searched when they could not be.
 */
function renderPriorityLockedWarning(locked: boolean): void {
  const banner = document.getElementById("doc-priority-locked-warning") as HTMLElement | null;
  const text = document.getElementById("doc-priority-locked-warning-text") as HTMLElement | null;
  if (!banner || !text) return;
  if (!locked) {
    banner.hidden = true;
    text.textContent = "";
    return;
  }
  banner.hidden = false;
  text.textContent = t(currentLang, "residue_274");
}

const overlayRedrawers: (() => void)[] = [];

export function redrawAllOverlays(): void {
  for (const redraw of overlayRedrawers) {
    try {
      redraw();
    } catch {
      // Ignored
    }
  }
}

function updateDocRedactBtn(): void {
  const redactBtn = document.getElementById("doc-redact-btn") as HTMLButtonElement | null;
  if (redactBtn) {
    redactBtn.disabled = selectedDocFindingIds.size === 0;
  }
}

function renderDocFindings(): void {
  const list = document.getElementById("doc-findings") as HTMLUListElement | null;
  const countBadge = document.getElementById("doc-findings-count") as HTMLSpanElement | null;
  const docCard = document.getElementById("doc-compliance-card");
  const docScore = document.getElementById("doc-compliance-score");
  const docBand = document.getElementById("doc-compliance-band");
  const docAction = document.getElementById("doc-compliance-action");
  const docReason = document.getElementById("doc-compliance-reason");
  const docRules = document.getElementById("doc-compliance-rules");
  if (!list) return;
  list.replaceChildren();
  if (!lastDoc) {
    if (countBadge) countBadge.textContent = "0";
    if (docCard) docCard.hidden = true;
    updateDocRedactBtn();
    return;
  }
  const totalFindings = lastDoc.pages.reduce((n, p) => n + p.findings.length, 0);
  if (countBadge) countBadge.textContent = `${totalFindings} detected`;
  const docExceptedEl = document.getElementById("doc-excepted-count-note");
  if (docExceptedEl) {
    const excepted = lastDoc.exceptedCount ?? 0;
    docExceptedEl.textContent =
      excepted > 0 ? t(currentLang, "excepted_count_note", { count: excepted }) : "";
    docExceptedEl.hidden = excepted === 0;
  }

  const allDocFindings = lastDoc.pages.flatMap((p) => p.findings);
  updateComplianceScorecard(
    docCard,
    docScore,
    docBand,
    docAction,
    docReason,
    docRules,
    allDocFindings,
    undefined,
    "download"
  );

  for (const page of lastDoc.pages) {
    for (const finding of page.findings) {
      const item = el("li", "finding");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "finding__check";
      check.checked = selectedDocFindingIds.has(finding.id);
      check.setAttribute("aria-checked", check.checked ? "true" : "false");
      check.setAttribute("aria-label", `Select ${getDisplayCategoryLabel(currentLang, finding.category, finding.entityType)} finding on page ${page.index + 1}`);
      check.addEventListener("change", () => {
        check.setAttribute("aria-checked", check.checked ? "true" : "false");
        finding.selected = check.checked;
        if (check.checked) selectedDocFindingIds.add(finding.id);
        else selectedDocFindingIds.delete(finding.id);
        updateDocRedactBtn();
        redrawAllOverlays();
      });

      const main = el("div", "finding__main");
      const head = el("div", "finding__head");
      const category = el("div", "finding__category", getDisplayCategoryLabel(currentLang, finding.category, finding.entityType));
      head.append(category);
      if (finding.category === "custom") {
        const customBadge = el("span", "finding__badge-attr", "Drawn Box");
        head.append(customBadge);
      }
      const preview = el("div", "finding__preview", finding.preview);
      const meta = el("div", "finding__meta");
      const confidence = el("div", "finding__confidence", `${confidenceLabel(finding.confidence)} (${Math.round(finding.confidence * 100)}%)`);
      meta.append(confidence);
      main.append(head, preview, meta);

      const context = el("div", "finding__context", `Page ${page.index + 1} — ${finding.contextPreview ?? ""}`);
      item.classList.add("finding--has-menu");
      const docForMenu = lastDoc;
      const menu = createFindingMenu({
        lang: currentLang,
        category: finding.category,
        preview: finding.preview,
        surface: "document",
        scopeKey: documentScopeKeyForName(docForMenu.name),
        getValue: () => fetchDocumentFindingValue(docForMenu.fileKey, finding.id),
        onStatus: (message) => setDocStatus(message, false),
        onCreateProfile: openProfileCreation,
        onRuleSaved: () => {
          if (check.checked) {
            check.checked = false;
            check.dispatchEvent(new Event("change"));
          }
          void renderExceptionRules();
        },
      });
      item.append(check, main, menu, context);
      list.appendChild(item);
    }
  }
  updateDocRedactBtn();
}

/**
 * Open a document session as soon as a preview is requested.
 *
 * The POPUP_DOC_STATE handler drops the first reply unless `lastDoc` already
 * describes the same document, and `lastDoc` was otherwise only ever assigned
 * inside `renderDoc` — which that same handler is the only caller of. Without
 * this, the guard could never be satisfied, so selecting a document left the
 * popup waiting on "Scanning document on this device…" with the Document Studio
 * never appearing. The worker assigns the real `docId` in its reply, which the
 * handler then copies in; the placeholder is matched on `fileKey`.
 */
function beginDocSession(seed: {
  fileKey: string;
  name: string;
  mimeType: string;
  kind: DocKind;
  /** True for a screen capture, whose OCR quality is bounded by what was shown. */
  degraded?: boolean;
}): void {
  lastDoc = {
    docId: "",
    fileKey: seed.fileKey,
    name: seed.name,
    mimeType: seed.mimeType,
    kind: seed.kind,
    pages: [],
    degraded: seed.degraded === true,
  };
  selectedDocFindingIds.clear();
  overlayRedrawers.length = 0;
  clearDocSecondPassStatus();
}

/**
 * Point a page thumbnail at its persisted preview bitmap.
 *
 * The rendered page image is stored in the shared document store and referenced
 * by key, because a base64 page preview is far larger than a runtime message may
 * be. A missing preview degrades to alt text rather than breaking the studio.
 */
async function loadPreviewInto(img: HTMLImageElement, page: DocPageMeta): Promise<void> {
  try {
    const url = await previewObjectUrl(page.previewKey);
    if (url) {
      img.src = url;
      return;
    }
  } catch {
    // Fall through to the degraded state below.
  }
  img.alt = `Page ${page.index + 1} (preview unavailable)`;
}

/**
 * "47 pages", or "pages 21-40 of 47" for a partial pass.
 *
 * The distinction is the whole point: a window that covered a third of a
 * document must never be labelled as if it were the document.
 */
function pageCountLabel(state: DocUiState): string {
  const scanned = state.pages.length;
  const total = state.totalPages ?? scanned;
  const offset = state.pageOffset ?? 0;
  if (offset > 0 || offset + scanned < total) {
    return `pages ${offset + 1}\u2013${Math.min(offset + scanned, total)} of ${total}`;
  }
  return `${scanned} page${scanned === 1 ? "" : "s"}`;
}

function renderDoc(state: DocUiState): void {
  lastDoc = state;
  selectedDocFindingIds.clear();
  overlayRedrawers.length = 0;
  for (const page of state.pages) {
    for (const finding of page.findings) {
      if (finding.selected !== false) {
        selectedDocFindingIds.add(finding.id);
      }
    }
  }

  const workspace = document.getElementById("doc-workspace") as HTMLElement | null;
  const thumbs = document.getElementById("doc-thumbs") as HTMLElement | null;
  const docFilename = document.getElementById("doc-filename") as HTMLElement | null;
  const docPageCount = document.getElementById("doc-page-count") as HTMLElement | null;
  const docStyleSelect = document.getElementById("doc-style-select") as HTMLSelectElement | null;
  const docStampText = document.getElementById("doc-stamp-text") as HTMLInputElement | null;

  if (docFilename) docFilename.textContent = state.name;
  // "Pages 21-40 of 45" when a pass is partial, "47 pages" when it is the whole
  // document. The old text was always the latter - it described the pages that
  // happened to be rendered, which is how a 20-page window of a 45-page
  // document read as a complete scan.
  if (docPageCount) docPageCount.textContent = pageCountLabel(state);
  renderWindowWarning(state.totalPages ?? state.pages.length, state.pageOffset ?? 0, state.pages.length);
  renderTextLimitWarning(state.truncated === true);
  renderPriorityLockedWarning(state.priorityItemsLocked === true);
  if (workspace) workspace.hidden = false;

  if (thumbs) {
    thumbs.replaceChildren();
    for (const page of state.pages) {
      const wrapper = el("div", "doc-thumb-wrapper");
      wrapper.setAttribute("title", "Click a finding to toggle, or drag to draw a custom redaction box");

      const img = document.createElement("img");
      img.alt = `Page ${page.index + 1}`;
      img.loading = "lazy";
      // The preview image is not carried in the message; it is persisted in the
      // shared document store and referenced by key, so it resolves asynchronously.
      void loadPreviewInto(img, page);

      const canvas = document.createElement("canvas");
      canvas.className = "doc-thumb-canvas";
      canvas.width = page.widthPx;
      canvas.height = page.heightPx;

      const redraw = () => {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const style = (docStyleSelect?.value as RedactionStyle) || "blackout";
        const stampLabel = docStampText?.value?.trim() || "[REDACTED]";

        for (const finding of page.findings) {
          if (!selectedDocFindingIds.has(finding.id)) continue;
          for (const rect of finding.rects) {
            if (style === "blackout") {
              ctx.fillStyle = "#000000";
              ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
            } else if (style === "whiteout") {
              ctx.fillStyle = "#ffffff";
              ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
              ctx.strokeStyle = "#cccccc";
              ctx.lineWidth = 1;
              ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
            } else if (style === "stamp") {
              ctx.fillStyle = "#000000";
              ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
              ctx.fillStyle = "#ffffff";
              const fontSize = Math.max(10, Math.min(rect.height * 0.7, 16));
              ctx.font = `bold ${fontSize}px sans-serif`;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(stampLabel, rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width - 4);
            }
          }
        }
      };

      overlayRedrawers.push(redraw);
      redraw();

      let isDrawing = false;
      let startX = 0;
      let startY = 0;

      const getCoords = (e: MouseEvent) => {
        const bounds = canvas.getBoundingClientRect();
        const scaleX = canvas.width / bounds.width;
        const scaleY = canvas.height / bounds.height;
        return {
          x: Math.round((e.clientX - bounds.left) * scaleX),
          y: Math.round((e.clientY - bounds.top) * scaleY),
        };
      };

      canvas.addEventListener("mousedown", (e) => {
        if (currentStudioTool === "draw") {
          isDrawing = true;
          const { x, y } = getCoords(e);
          startX = x;
          startY = y;
        }
      });

      canvas.addEventListener("mousemove", (e) => {
        if (!isDrawing) return;
        const { x, y } = getCoords(e);
        redraw();
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.strokeStyle = "#00ffff";
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 2]);
          ctx.strokeRect(
            Math.min(startX, x),
            Math.min(startY, y),
            Math.abs(x - startX),
            Math.abs(y - startY)
          );
          ctx.setLineDash([]);
        }
      });

      const finishDraw = (e: MouseEvent) => {
        if (!isDrawing) return;
        isDrawing = false;
        const { x, y } = getCoords(e);
        const rx = Math.min(startX, x);
        const ry = Math.min(startY, y);
        const rw = Math.abs(x - startX);
        const rh = Math.abs(y - startY);

        if (rw < 8 || rh < 8) {
          const clickedFinding = page.findings.find((f) =>
            f.rects.some((r) => rx >= r.x && rx <= r.x + r.width && ry >= r.y && ry <= r.y + r.height)
          );
          if (clickedFinding) {
            if (selectedDocFindingIds.has(clickedFinding.id)) {
              selectedDocFindingIds.delete(clickedFinding.id);
            } else {
              selectedDocFindingIds.add(clickedFinding.id);
            }
            renderDocFindings();
            redrawAllOverlays();
          }
          return;
        }

        const customFinding: Finding = {
          // The `custom:` prefix is a contract, not decoration. The worker
          // validates every selected id against the session and only tolerates
          // one it does not recognise when it starts with `custom:` or
          // `user:`, so a bare UUID here was rejected at redaction time with
          // "The selected findings are no longer available." - after the user
          // had already drawn the box and seen it in the findings list.
          id: `custom:${requestId()}`,
          category: "custom",
          confidence: 1.0,
          source: "local-rules",
          preview: `Custom Area (${rw}x${rh})`,
          nodeId: `doc:${page.index}:custom`,
          startOffset: 0,
          endOffset: 0,
          rects: [{ x: rx, y: ry, width: rw, height: rh }],
          selected: true,
        };

        page.findings.push(customFinding);
        selectedDocFindingIds.add(customFinding.id);
        renderDocFindings();
        redrawAllOverlays();
      };

      canvas.addEventListener("mouseup", finishDraw);
      canvas.addEventListener("mouseleave", () => {
        if (isDrawing) {
          isDrawing = false;
          redraw();
        }
      });

      wrapper.append(img, canvas);
      thumbs.appendChild(wrapper);
    }
  }

  renderDocFindings();
}

function buildDocBoxes(): { pageIndex: number; rects: Rect[] }[] {
  if (!lastDoc) return [];
  const byPage = new Map<number, Rect[]>();
  for (const page of lastDoc.pages) {
    for (const finding of page.findings) {
      if (!selectedDocFindingIds.has(finding.id)) continue;
      const list = byPage.get(page.index) ?? [];
      list.push(...finding.rects);
      byPage.set(page.index, list);
    }
  }
  return Array.from(byPage.entries()).map(([pageIndex, rects]) => ({ pageIndex, rects }));
}

function clearDocUi(options?: { keepRedacted?: boolean }): void {
  const workspace = document.getElementById("doc-workspace") as HTMLElement | null;
  const thumbs = document.getElementById("doc-thumbs") as HTMLElement | null;
  const list = document.getElementById("doc-findings") as HTMLUListElement | null;
  const redactBtn = document.getElementById("doc-redact-btn") as HTMLButtonElement | null;
  const fileKeyToDelete = lastDoc?.fileKey ?? activeDocFileKey;
  if (fileKeyToDelete) void deleteFile(fileKeyToDelete, options).catch(() => undefined);
  if (!options?.keepRedacted) {
    activeDocFileKey = null;
    activeDocRequestId = null;
    void clearStagedMarker().catch(() => undefined);
  }
  lastDoc = null;
  selectedDocFindingIds.clear();
  overlayRedrawers.length = 0;
  // No document loaded: a second-pass status for the old one must not stand.
  docSecondPassStatusDocId = null;
  setDocStatus("", false);
  if (workspace) workspace.hidden = true;
  if (thumbs) thumbs.replaceChildren();
  if (list) list.replaceChildren();
  if (redactBtn) redactBtn.disabled = true;
  // A window warning for a document that is no longer loaded would claim
  // something about nothing.
  hideWindowWarning();
  const textLimitBanner = document.getElementById("doc-text-limit-warning") as HTMLElement | null;
  const textLimitText = document.getElementById("doc-text-limit-warning-text") as HTMLElement | null;
  if (textLimitBanner) textLimitBanner.hidden = true;
  if (textLimitText) textLimitText.textContent = "";
  renderPriorityLockedWarning(false);
}

/** Wire tab navigation and contextual guidance links. */
function initTabs(): { switchTab: (tabId: string) => void; switchSettingsPage: (pageId: string) => void } {
  const tabButtons = document.querySelectorAll<HTMLButtonElement>(".tab-btn");
  const tabPanels = document.querySelectorAll<HTMLElement>(".tab-panel");
  // Settings is a dedicated view behind the profile menu, not a fourth tab:
  // remember the primary tab to return to, and hide the tab bar while it is open.
  let lastPrimaryTab = "protection";
  const appEl = document.getElementById("app");

  function switchTab(tabId: string): void {
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === tabId;
      btn.classList.toggle("tab-btn--active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      btn.tabIndex = isActive ? 0 : -1;
    });
    tabPanels.forEach((panel) => {
      const isActive = panel.id === `tab-${tabId}`;
      panel.hidden = !isActive;
      panel.classList.toggle("tab-panel--active", isActive);
    });
    if (tabId !== "settings") lastPrimaryTab = tabId;
    appEl?.classList.toggle("settings-view-open", tabId === "settings");
  }

  tabButtons.forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      const tabId = btn.dataset.tab;
      if (tabId) switchTab(tabId);
    });
    btn.addEventListener("keydown", (e) => {
      let nextIdx = idx;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabButtons.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabButtons.length - 1;
      else return;
      e.preventDefault();
      // eslint-disable-next-line security/detect-object-injection
      const nextBtn = tabButtons[nextIdx];
      const tabId = nextBtn?.dataset.tab;
      if (nextBtn && tabId) {
        switchTab(tabId);
        nextBtn.focus();
      }
    });
  });

  const contextualGuideDialog = document.getElementById("contextual-guide-dialog") as HTMLDialogElement | null;
  const contextualGuideTitle = document.getElementById("contextual-guide-title") as HTMLHeadingElement | null;
  const contextualGuideBody = document.getElementById("contextual-guide-body") as HTMLDivElement | null;
  const contextualGuideOpenAbout = document.getElementById("contextual-guide-open-about") as HTMLButtonElement | null;
  const contextualGuideClose = document.getElementById("contextual-guide-close") as HTMLButtonElement | null;
  const contextualGuideCloseX = document.getElementById("contextual-guide-close-x") as HTMLButtonElement | null;
  let activeGuideId: string | null = null;
  let lastGuideTrigger: HTMLElement | null = null;

  const closeContextualGuide = (): void => {
    contextualGuideDialog?.close();
    lastGuideTrigger?.focus();
  };
  contextualGuideClose?.addEventListener("click", closeContextualGuide);
  contextualGuideCloseX?.addEventListener("click", closeContextualGuide);

  contextualGuideOpenAbout?.addEventListener("click", () => {
    contextualGuideDialog?.close();
    switchTab("settings");
    switchSettingsPage("about");
    const guidesDetails = document.getElementById("about-guides-details") as HTMLDetailsElement | null;
    if (guidesDetails) guidesDetails.open = true;
    if (activeGuideId) {
      const targetEl = document.getElementById(activeGuideId);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        targetEl.classList.remove("guide-card--highlight");
        void targetEl.offsetWidth;
        targetEl.classList.add("guide-card--highlight");
      }
    }
  });

  const helpLinks = document.querySelectorAll<HTMLElement>("[data-guide]");
  helpLinks.forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const guideId = link.getAttribute("data-guide");
      if (!guideId) return;
      activeGuideId = guideId;
      lastGuideTrigger = link;
      const guidesDetails = document.getElementById("about-guides-details") as HTMLDetailsElement | null;
      if (guidesDetails) guidesDetails.open = true;
      const targetEl = document.getElementById(guideId);
      if (targetEl) {
        targetEl.classList.remove("guide-card--highlight");
        void targetEl.offsetWidth;
        targetEl.classList.add("guide-card--highlight");
      }
      if (contextualGuideDialog && contextualGuideTitle && contextualGuideBody && targetEl) {
        const heading = targetEl.querySelector("h4");
        contextualGuideTitle.textContent = heading?.textContent ?? "Feature Guide";
        contextualGuideBody.replaceChildren();
        for (const child of Array.from(targetEl.childNodes)) {
          if (child === heading) continue;
          contextualGuideBody.appendChild(child.cloneNode(true));
        }
        if (typeof contextualGuideDialog.showModal === "function") {
          contextualGuideDialog.showModal();
          return;
        }
      }
      switchTab("settings");
      switchSettingsPage("about");
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  const settingsNavBtns = document.querySelectorAll<HTMLButtonElement>(".settings-nav-btn");
  const settingsPages = document.querySelectorAll<HTMLElement>(".settings-page");

  function switchSettingsPage(pageId: string, scrollIntoView = false): void {
    let activePage: HTMLElement | null = null;
    settingsNavBtns.forEach((btn) => {
      const isActive = btn.dataset.settingsPage === pageId;
      btn.classList.toggle("settings-nav-btn--active", isActive);
      if (isActive) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    settingsPages.forEach((page) => {
      const isActive = page.dataset.settingsPage === pageId;
      page.hidden = !isActive;
      page.classList.toggle("settings-page--active", isActive);
      if (isActive) activePage = page;
    });
    if (scrollIntoView && activePage) {
      const target = activePage as HTMLElement;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      const heading = target.querySelector<HTMLElement>("h3, h2");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }
  }

  switchSettingsPage("profile");

  settingsNavBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const pageId = btn.dataset.settingsPage;
      if (pageId) switchSettingsPage(pageId, true);
    });
  });

  // Settings search: filter the section list by the text inside each
  // settings page, so a setting can be found by name without opening
  // every section. Clearing the search restores the full list.
  const settingsSearchInput = document.getElementById("settings-search-input") as HTMLInputElement | null;
  const settingsSearchEmpty = document.getElementById("settings-search-empty") as HTMLElement | null;
  const settingsSearchResults = document.getElementById("settings-search-results") as HTMLElement | null;
  // Item 8: search locates individual controls, not only the section list.
  // Refs are built from labelled controls inside each settings page; a
  // result opens its section, scrolls to the control, highlights it, and
  // focuses it when focusable. No control-count claim is made anywhere.
  const collectSettingsControls = (): Array<{ pageId: string; controlId: string; label: string }> => {
    const refs: Array<{ pageId: string; controlId: string; label: string }> = [];
    settingsPages.forEach((page) => {
      const pageId = page.dataset.settingsPage ?? "";
      page
        .querySelectorAll<HTMLElement>("label, button, summary, h3, h4, select, input, textarea")
        .forEach((el) => {
          const label = (el.textContent ?? "").trim().replace(/\s+/g, " ");
          if (!label || label.length > 120) return;
          const controlId =
            el.id ||
            (el as HTMLLabelElement).htmlFor ||
            el.querySelector<HTMLElement>("[id]")?.id ||
            "";
          if (!controlId) return;
          refs.push({ pageId, controlId, label });
        });
    });
    return refs;
  };
  settingsSearchInput?.addEventListener("input", () => {
    const query = settingsSearchInput.value.trim().toLowerCase();
    let anyVisible = false;
    settingsNavBtns.forEach((btn) => {
      const pageId = btn.dataset.settingsPage;
      const page = pageId
        ? Array.from(settingsPages).find((el) => el.dataset.settingsPage === pageId) ?? null
        : null;
      const haystack = `${btn.textContent ?? ""} ${page?.textContent ?? ""}`.toLowerCase();
      const visible = query.length === 0 || haystack.includes(query);
      btn.hidden = !visible;
      if (visible) anyVisible = true;
    });
    const matches = findSettingsControlMatches(collectSettingsControls(), query).slice(0, 12);
    if (settingsSearchResults) {
      settingsSearchResults.replaceChildren();
      for (const match of matches) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn--ghost btn--sm settings-search-result";
        btn.textContent = match.label;
        btn.dataset.pageId = match.pageId;
        btn.dataset.controlId = match.controlId;
        btn.addEventListener("click", () => {
          switchSettingsPage(match.pageId);
          const target = document.getElementById(match.controlId) as HTMLElement | null;
          if (!target) return;
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          target.classList.add("settings-search-highlight");
          setTimeout(() => target.classList.remove("settings-search-highlight"), 2400);
          if (typeof target.focus === "function") target.focus({ preventScroll: true });
        });
        settingsSearchResults.appendChild(btn);
      }
    }
    if (settingsSearchEmpty) {
      settingsSearchEmpty.hidden = query.length === 0 || anyVisible || matches.length > 0;
    }
  });

  document.getElementById("settings-back-btn")?.addEventListener("click", () => {
    switchTab(lastPrimaryTab);
  });

  const coverageDetailsBtn = document.getElementById("coverage-details-btn");
  coverageDetailsBtn?.addEventListener("click", () => {
    switchTab("settings");
    switchSettingsPage("privacy");
  });

  return { switchTab, switchSettingsPage };
}

export interface ProtectionStatusSnapshot {
  settings: Settings;
  policy: import("../shared/enterprisePolicy.js").EnterprisePolicy;
  effective: EffectiveProtection;
  capability: AlwaysOnCapability;
}

/** Load the full protection picture: user settings, admin policy, site access. */
export async function loadProtectionStatus(): Promise<ProtectionStatusSnapshot> {
  const [settings, policy, capability] = await Promise.all([
    loadSettings(),
    loadEnterprisePolicy(),
    queryAlwaysOnCapability(),
  ]);
  return { settings, policy, effective: resolveEffectiveProtection(settings, policy), capability };
}

/** Request optional site access for always-on. False when denied or unavailable. */
export async function requestSiteAccess(): Promise<boolean> {
  try {
    if (typeof chrome === "undefined" || !chrome.permissions?.request) return false;
    return await chrome.permissions.request({ origins: [...ALWAYS_ON_ORIGINS] });
  } catch {
    return false;
  }
}

function setModeToggle(el: HTMLInputElement | null, checked: boolean, disabled: boolean): void {
  if (!el) return;
  el.checked = checked;
  el.setAttribute("aria-checked", checked ? "true" : "false");
  el.disabled = disabled;
}

/**
 * Keep the Protection Quick Tools Paste Shield mode selector in sync with the
 * effective protection mode — the same source as the Settings toggles, so a
 * managed-policy lock applies identically here.
 */
function syncPasteModeSelector(mode: ProtectionMode, locked: boolean, waitingForAccess = false): void {
  document.querySelectorAll<HTMLButtonElement>("[data-paste-mode]").forEach((btn) => {
    const isActive = btn.dataset.pasteMode === mode;
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    btn.classList.toggle("paste-mode-btn--active", isActive);
    btn.disabled = locked;
    if (locked) btn.title = t(currentLang, "managed_lock_notice");
    else btn.removeAttribute("title");
  });
  // Keep the Paste Shield tool-tile subtitle on the same live mode.
  const tileSub = document.getElementById("tool-tile-paste-shield-sub") as HTMLElement | null;
  if (tileSub) {
    tileSub.textContent = t(
      currentLang,
      // Item 8 honesty: never claim always-on protection before site access
      // is actually granted.
      waitingForAccess
        ? "status_val_waiting"
        : mode === "always-on"
          ? "paste_mode_always"
          : mode === "off"
            ? "paste_mode_off"
            : "status_val_this_tab"
    );
  }
}

/**
 * Render the honest protection state across the popup and side panel (they
 * share this controller). The banner names the verified mode: "always on"
 * appears ONLY with proof (registration possible AND site access granted);
 * otherwise it names the missing piece. A locked enterprise policy disables
 * the mode controls so no toggle can override it.
 */
export async function refreshProtectionStatus(): Promise<ProtectionStatusSnapshot> {
  const snapshot = await loadProtectionStatus();
  const { settings, policy, effective, capability } = snapshot;
  const lang = settings.language;
  const state = describeProtectionState(effective.mode, capability);

  const stateKey =
    state === "off"
      ? "protection_state_off"
      : state === "always-on-active"
        ? "protection_state_always_on"
        : state === "always-on-waiting-access"
          ? "protection_state_waiting"
          : "protection_state_this_tab";

  const banner = document.getElementById("scanner-shield-status");
  const label = document.getElementById("scanner-shield-label");
  if (label) label.textContent = t(lang, stateKey);
  if (banner) {
    banner.classList.toggle("shield-banner--inactive", state === "off" || state === "always-on-waiting-access");
  }

  const stateLine = document.getElementById("protection-state");
  if (stateLine) stateLine.textContent = t(lang, stateKey);

  const livePasteVal = document.getElementById("live-paste-value");
  if (livePasteVal) {
    if (state === "off") {
      livePasteVal.textContent = t(lang, "status_val_off");
      livePasteVal.setAttribute("data-tone", "muted");
    } else if (state === "always-on-waiting-access") {
      livePasteVal.textContent = t(lang, "status_val_waiting");
      livePasteVal.setAttribute("data-tone", "warn");
    } else if (state === "always-on-active") {
      livePasteVal.textContent = t(lang, "status_val_always_on");
      livePasteVal.removeAttribute("data-tone");
    } else {
      livePasteVal.textContent = t(lang, "status_val_this_tab");
      livePasteVal.removeAttribute("data-tone");
    }
  }

  const docsSupported = isDocumentPipelineSupported();
  const liveDocsVal = document.getElementById("live-docs-value");
  if (liveDocsVal) {
    liveDocsVal.textContent = docsSupported ? t(lang, "status_val_ready") : t(lang, "status_val_chromium_only");
    if (docsSupported) liveDocsVal.removeAttribute("data-tone");
    else liveDocsVal.setAttribute("data-tone", "muted");
  }
  const diagDocVal = document.getElementById("diag-doc-value");
  const diagOcrVal = document.getElementById("diag-ocr-value");
  if (!docsSupported) {
    if (diagDocVal) diagDocVal.textContent = t(lang, "status_val_chromium_only");
    if (diagOcrVal) diagOcrVal.textContent = t(lang, "status_val_chromium_only");
  }
  const diagVersionVal = document.getElementById("diag-version-value");
  if (diagVersionVal) {
    const manifestVer = typeof chrome !== "undefined" ? chrome.runtime?.getManifest?.()?.version : undefined;
    diagVersionVal.textContent = manifestVer || CURRENT_EXTENSION_VERSION;
  }

  const detectedBrowser = detectBrowserFamily();
  const diagBrowserVal = document.getElementById("diag-browser-family-value");
  if (diagBrowserVal) {
    diagBrowserVal.textContent =
      detectedBrowser.version && detectedBrowser.version !== "unknown"
        ? `${detectedBrowser.displayName} ${detectedBrowser.version}`
        : detectedBrowser.displayName;
  }

  const diagHeartbeatVal = document.getElementById("diag-heartbeat-value");
  if (diagHeartbeatVal) {
    const [enrollment, lifecycle] = await Promise.all([
      loadManagementEnrollment(),
      loadLocalLifecycleState(),
    ]);
    if (!enrollment || enrollment.management_mode !== "MANAGE") {
      diagHeartbeatVal.textContent = t(lang, "diag_heartbeat_local");
    } else if (enrollment.subscription_lapsed) {
      diagHeartbeatVal.textContent = t(currentLang, "residue_272");
    } else if (lifecycle.state === "offline_clean_shutdown") {
      diagHeartbeatVal.textContent = t(currentLang, "residue_271");
    } else if (lifecycle.last_heartbeat_at) {
      diagHeartbeatVal.textContent = `Online ✓ (${lifecycle.last_heartbeat_at.slice(11, 19)} UTC)`;
    } else {
      diagHeartbeatVal.textContent = t(currentLang, "residue_268");
    }
  }

  const managedNotice = document.getElementById("managed-lock-notice");
  if (managedNotice) {
    managedNotice.hidden = !effective.locked;
    if (effective.locked) managedNotice.textContent = t(lang, "managed_lock_notice");
  }

  setModeToggle(
    document.getElementById("paste-guard-toggle") as HTMLInputElement | null,
    effective.mode !== "off",
    effective.locked
  );
  setModeToggle(
    document.getElementById("always-on-toggle") as HTMLInputElement | null,
    effective.mode === "always-on",
    effective.locked
  );

  const grantBtn = document.getElementById("grant-access-btn") as HTMLButtonElement | null;
  if (grantBtn) {
    // Item 8: a grant path exists in this-tab mode too, not only always-on.
    grantBtn.hidden = effective.mode === "off" || capability.siteAccessGranted;
  }

  const isLocked = effective.locked;

  // Lock admin-mandated sections when under managed policy
  const categoriesLocked = isLocked && !isFeatureUnlockedForUser("enabledCategories", policy);
  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement | null;
  if (presetSelect) {
    presetSelect.disabled = categoriesLocked;
    if (categoriesLocked) presetSelect.title = t(lang, "managed_lock_notice");
    else presetSelect.removeAttribute("title");
  }

  for (const btnId of ["cat-filter-all", "cat-filter-health", "cat-filter-intl", "cat-filter-finance", "cat-filter-none"]) {
    const btn = document.getElementById(btnId) as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = categoriesLocked;
      if (categoriesLocked) btn.title = t(lang, "managed_lock_notice");
      else btn.removeAttribute("title");
    }
  }

  const thresholdsLocked = isLocked && !isFeatureUnlockedForUser("confidenceThresholds", policy);
  for (const elId of ["threshold-category-select", "threshold-value-select", "threshold-apply-all-btn"]) {
    const el = document.getElementById(elId) as HTMLSelectElement | HTMLButtonElement | null;
    if (el) {
      el.disabled = thresholdsLocked;
      if (thresholdsLocked) el.title = t(lang, "managed_lock_notice");
      else el.removeAttribute("title");
    }
  }

  const autoMaskEl = document.getElementById("auto-mask-single-names-toggle") as HTMLInputElement | null;
  if (autoMaskEl) {
    const autoMaskLocked = isLocked && !isFeatureUnlockedForUser("autoMaskSingleNames", policy);
    autoMaskEl.disabled = autoMaskLocked;
    if (autoMaskLocked) autoMaskEl.title = t(lang, "managed_lock_notice");
    else autoMaskEl.removeAttribute("title");
  }

  for (const wizId of ["open-wizard-btn-2", "open-wizard-examples-btn"]) {
    const openWiz = document.getElementById(wizId) as HTMLButtonElement | null;
    if (openWiz) {
      const customLocked = isLocked && !isFeatureUnlockedForUser("customRules", policy);
      openWiz.disabled = customLocked;
      if (customLocked) openWiz.title = t(lang, "managed_lock_notice");
      else openWiz.removeAttribute("title");
    }
  }

  await renderCategories({
    enabledCategories: effective.enabledCategories,
    lockedCategories: effective.lockedCategories,
    language: lang,
  });
  lastOperatingMode = policy.managed ? "MANAGE" : (lastState?.operatingMode === "MANAGE" ? "MANAGE" : "LOCAL");
  syncProfilePopoverSummary();
  syncPasteModeSelector(effective.mode, isLocked, state === "always-on-waiting-access");
  return snapshot;
}

/** Shared popup/panel bootstrap. */
export async function initPopup(): Promise<void> {
  ensureInvokerPolyfill();
  const { switchTab, switchSettingsPage } = initTabs();

  const isSidePanelContext =
    window.location.pathname.toLowerCase().includes("sidepanel") ||
    new URLSearchParams(window.location.search).get("view") === "sidepanel" ||
    window.innerHeight > 600;
  document.documentElement.dataset.surface = isSidePanelContext ? "sidepanel" : "popup";

  const openSidePanelHeaderBtn = document.getElementById("open-side-panel-btn") as HTMLButtonElement | null;
  if (openSidePanelHeaderBtn) {
    openSidePanelHeaderBtn.hidden = isSidePanelContext;
  }

  let currentWindowId: number | undefined;
  try {
    if (typeof chrome !== "undefined" && chrome.windows?.getCurrent) {
      const win = await chrome.windows.getCurrent();
      currentWindowId = win?.id;
    }
  } catch {
    // Ignore in unit-test environments without chrome.windows
  }

  const settings = await loadSettings();
  documentChunkModeSetting = settings.documentChunkMode;
  currentLang = settings.language;
  uiLanguage = settings.language;
  applyUiLanguage(settings.language);
  applyAccessibilitySettings(settings);
  await refreshProtectionStatus();
  await refreshReviewTelemetry();

  // First-Run Welcome Card (wired to settings.disclosureAcknowledged)
  const welcomeCard = document.getElementById("first-run-welcome") as HTMLElement | null;
  const welcomeDismissBtn = document.getElementById("welcome-dismiss-btn") as HTMLButtonElement | null;
  const welcomeAlwaysOnBtn = document.getElementById("welcome-always-on-btn") as HTMLButtonElement | null;
  if (welcomeCard) {
    welcomeCard.hidden = settings.disclosureAcknowledged === true;
  }
  welcomeDismissBtn?.addEventListener("click", async () => {
    if (welcomeCard) welcomeCard.hidden = true;
    const current = await loadSettings();
    await saveSettings({ ...current, disclosureAcknowledged: true });
  });
  welcomeAlwaysOnBtn?.addEventListener("click", async () => {
    const granted = await requestSiteAccess();
    const current = await loadSettings();
    if (granted) {
      await saveSettings({
        ...current,
        disclosureAcknowledged: true,
        protectionMode: "always-on",
        pasteGuardEnabled: true,
      });
    } else {
      await saveSettings({ ...current, disclosureAcknowledged: true });
      switchTab("settings");
      switchSettingsPage("protection");
    }
    if (welcomeCard) welcomeCard.hidden = true;
    await refreshProtectionStatus();
  });

  // Circular Profile Avatar & Popover
  const profileAvatarBtn = document.getElementById("profile-avatar-btn") as HTMLButtonElement | null;
  const profilePopover = document.getElementById("profile-popover") as HTMLElement | null;
  const setPopoverOpen = (open: boolean): void => {
    if (!profilePopover || !profileAvatarBtn) return;
    profilePopover.hidden = !open;
    profileAvatarBtn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  profileAvatarBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const nextOpen = Boolean(profilePopover?.hidden);
    setPopoverOpen(nextOpen);
  });
  document.addEventListener("click", (e) => {
    if (!profilePopover || profilePopover.hidden) return;
    const target = e.target as Node | null;
    if (target && !profilePopover.contains(target) && target !== profileAvatarBtn && !profileAvatarBtn?.contains(target)) {
      setPopoverOpen(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && profilePopover && !profilePopover.hidden) {
      setPopoverOpen(false);
      profileAvatarBtn?.focus();
    }
  });
  document.getElementById("profile-goto-account-btn")?.addEventListener("click", () => {
    setPopoverOpen(false);
    switchTab("settings");
    switchSettingsPage("profile");
  });
  document.getElementById("profile-goto-settings-btn")?.addEventListener("click", () => {
    // Item 8: distinct from Profile & Account — Settings opens Protection.
    setPopoverOpen(false);
    switchTab("settings");
    switchSettingsPage("protection");
  });
  document.getElementById("profile-help-btn")?.addEventListener("click", () => {
    setPopoverOpen(false);
    switchTab("settings");
    switchSettingsPage("about");
    const guidesDetails = document.getElementById("about-guides-details") as HTMLDetailsElement | null;
    if (guidesDetails) guidesDetails.open = true;
  });
  document.getElementById("profile-goto-about-btn")?.addEventListener("click", () => {
    setPopoverOpen(false);
    switchTab("settings");
    switchSettingsPage("about");
  });
  document.getElementById("profile-signout-btn")?.addEventListener("click", async () => {
    setPopoverOpen(false);
    if (!(await requestConfirmAction(t(currentLang, "signout_confirm")))) return;
    const statusEl = document.getElementById("account-status");
    try {
      await chrome.runtime.sendMessage({ type: "POPUP_ACCOUNT_CLEAR", requestId: requestId() });
      lastAccountView = null;
      syncProfilePopoverSummary();
      if (statusEl) statusEl.textContent = t(currentLang, "signout_done");
    } catch {
      if (statusEl) statusEl.textContent = t(currentLang, "signout_failed");
    }
  });

  // Live Paste Shield pill shortcut
  document.getElementById("live-paste-pill")?.addEventListener("click", async () => {
    const snap = await loadProtectionStatus();
    if (snap.effective.mode === "always-on" && !snap.capability.siteAccessGranted) {
      await requestSiteAccess();
      await refreshProtectionStatus();
      return;
    }
    switchTab("settings");
    switchSettingsPage("protection");
  });

  // Protection footer "Learn more →" opens the in-extension privacy page,
  // the same target as the Privacy settings links (privacy-link,
  // aboutPrivacyLink below). It never points at the external marketing URL.
  const protectionFooterLearnMore = document.getElementById(
    "protection-footer-learn-more"
  ) as HTMLAnchorElement | null;
  if (protectionFooterLearnMore) {
    protectionFooterLearnMore.href = safeRuntimeUrl("privacy.html");
    protectionFooterLearnMore.target = "_blank";
    protectionFooterLearnMore.rel = "noopener noreferrer";
  }

  document.getElementById("scan-banner-details-btn")?.addEventListener("click", () => {
    const banner = document.getElementById("scan-result-banner") as HTMLElement | null;
    const hasFindings = banner?.dataset.tone === "findings";
    if (hasFindings) {
      const target = document.getElementById("results-section");
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      document.getElementById("apply-masks-btn")?.focus({ preventScroll: true });
    } else {
      switchTab("settings");
      switchSettingsPage("about");
      document.getElementById("tab-scan-status")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  // Protection tool tiles (now housed in Settings -> Protection): jump cleanly.
  document.getElementById("tool-tile-paste-shield")?.addEventListener("click", () => {
    const selector = document.querySelector(".paste-mode-selector") as HTMLElement | null;
    selector?.scrollIntoView({ behavior: "smooth", block: "center" });
    const activeMode = document.querySelector<HTMLButtonElement>(".paste-mode-btn--active");
    (activeMode ?? document.querySelector<HTMLButtonElement>("[data-paste-mode]"))?.focus({
      preventScroll: true,
    });
  });
  document.getElementById("tool-tile-page-masking")?.addEventListener("click", () => {
    switchTab("protection");
    const resultsSection = document.getElementById("results-section") as HTMLElement | null;
    if (resultsSection && !resultsSection.hidden) {
      resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
      document.getElementById("apply-masks-btn")?.focus({ preventScroll: true });
    } else {
      const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement | null;
      scanBtn?.scrollIntoView({ behavior: "smooth", block: "center" });
      scanBtn?.focus({ preventScroll: true });
    }
  });
  document.getElementById("tool-tile-more-tools")?.addEventListener("click", () => {
    const more = document.getElementById("quick-tools-more") as HTMLDetailsElement | null;
    if (!more) return;
    more.open = !more.open;
    more.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  try {
    const tab = await getActiveWebTab();
    if (tab?.url) currentWebTabUrl = tab.url;
  } catch {
    // Ignored in headless/test environments
  }

  const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement | null;
  const findingsFilterInput = document.getElementById("findings-filter-input") as HTMLInputElement | null;
  findingsFilterInput?.addEventListener("input", () => {
    applyFindingsFilter(findingsFilterInput.value);
  });
  const clearDataBtn = document.getElementById("clear-data-btn") as HTMLButtonElement | null;
  const applyMasksBtn = document.getElementById("apply-masks-btn") as HTMLButtonElement | null;
  const removeMasksBtn = document.getElementById("remove-masks-btn") as HTMLButtonElement | null;
  const copyRedactedBtn = document.getElementById("copy-redacted-btn") as HTMLButtonElement | null;
  const copyDialog = document.getElementById("copy-dialog") as HTMLDialogElement | null;
  const copyCancel = document.getElementById("copy-cancel") as HTMLButtonElement | null;
  const copyConfirm = document.getElementById("copy-confirm") as HTMLButtonElement | null;
  const localRadio = document.getElementById("mode-local") as HTMLInputElement | null;
  const cloudRadio = document.getElementById("mode-cloud") as HTMLInputElement | null;

  const hasRuntimeGetUrl = typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function";

  const privacyLink = document.getElementById("privacy-link") as HTMLAnchorElement | null;
  if (privacyLink) {
    const privacyUrl = hasRuntimeGetUrl ? chrome.runtime.getURL("privacy.html") : "privacy.html";
    privacyLink.href = privacyUrl;
    privacyLink.target = "_blank";
    privacyLink.rel = "noopener noreferrer";
  }

  const termsLink = document.getElementById("terms-link") as HTMLAnchorElement | null;
  if (termsLink) {
    const termsUrl = hasRuntimeGetUrl ? chrome.runtime.getURL("legal.html") : "legal.html";
    termsLink.href = termsUrl;
    termsLink.target = "_blank";
    termsLink.rel = "noopener noreferrer";
  }

  const aboutPrivacyLink = document.getElementById("about-privacy-link") as HTMLAnchorElement | null;
  if (aboutPrivacyLink) {
    if (hasRuntimeGetUrl) {
      aboutPrivacyLink.href = chrome.runtime.getURL("privacy.html");
    } else {
      aboutPrivacyLink.href = "privacy.html";
    }
    aboutPrivacyLink.target = "_blank";
    aboutPrivacyLink.rel = "noopener noreferrer";
  }

  const docFile = document.getElementById("doc-file-input") as HTMLInputElement | null;
  const docRedactBtn = document.getElementById("doc-redact-btn") as HTMLButtonElement | null;
  const docOpenReviewBtn = document.getElementById("doc-open-review-btn") as HTMLButtonElement | null;
  const docClearBtn = document.getElementById("doc-clear-btn") as HTMLButtonElement | null;
  const docConfirmDialog = document.getElementById("doc-confirm-dialog") as HTMLDialogElement | null;
  const docCancel = document.getElementById("doc-cancel") as HTMLButtonElement | null;
  const docConfirm = document.getElementById("doc-confirm") as HTMLButtonElement | null;
  const printBar = document.getElementById("doc-print-bar") as HTMLElement | null;
  const docPrintBtn = document.getElementById("doc-print-btn") as HTMLButtonElement | null;

  /** Store key of the last verified redaction, if one is still staged. */
  let lastPrintFileKey: string | null = null;

  const pinnedTabSelect = document.getElementById("pinned-tab-select") as HTMLSelectElement | null;
  const pinCurrentTabBtn = document.getElementById("pin-current-tab-btn") as HTMLButtonElement | null;

  pinnedTabSelect?.addEventListener("change", () => {
    const rawVal = pinnedTabSelect.value;
    const nextTabId = rawVal ? Number(rawVal) : null;
    void sendMessage({
      type: "POPUP_PIN_TAB",
      requestId: requestId(),
      tabId: nextTabId && Number.isSafeInteger(nextTabId) && nextTabId > 0 ? nextTabId : null,
    });
  });

  document.getElementById("pin-grant-access-btn")?.addEventListener("click", async () => {
    await requestSiteAccess();
    await refreshProtectionStatus();
    void sendMessage({ type: "POPUP_GET_STATE", requestId: requestId() });
  });

  pinCurrentTabBtn?.addEventListener("click", () => {
    void sendMessage({
      type: "POPUP_PIN_TAB",
      requestId: requestId(),
      tabId: null,
      pinCurrent: true,
    });
  });

  scanBtn?.addEventListener("click", async () => {
    const pt = lastState?.pinnedTarget;
    if (pt && pt.pinnedTabId === null) {
      return;
    }
    scanBtn.disabled = true;
    clearSecondPassPanel();
    const current = await loadSettings();
    speakAnnouncement(t(current.language, "speech_scan_start"), current);
    const mode: ScanMode = lastState?.mode ?? current.mode;
    const selectedProfileIds = Array.from(
      document.querySelectorAll<HTMLInputElement>("#selected-profiles-bar input[type='checkbox']:checked")
    )
      .map((cb) => cb.value)
      .filter(Boolean);
    const profilePayload = selectedProfileIds.length > 0 ? { selectedProfileIds } : {};
    if (pt && typeof pt.pinnedTabId === "number") {
      if (pt.url) currentWebTabUrl = pt.url;
      void sendMessage({ type: "POPUP_SCAN", requestId: requestId(), mode, tabId: pt.pinnedTabId, ...profilePayload });
      return;
    }
    const targetTab = await getActiveWebTab();
    if (targetTab?.id) {
      if (targetTab.url) currentWebTabUrl = targetTab.url;
      void sendMessage({ type: "POPUP_SCAN", requestId: requestId(), mode, tabId: targetTab.id, ...profilePayload });
    } else {
      void sendMessage({ type: "POPUP_SCAN", requestId: requestId(), mode, ...profilePayload });
    }
  });

  clearDataBtn?.addEventListener("click", async () => {
    void sendMessage({ type: "POPUP_CLEAR_DATA", requestId: requestId() });
    const current = await loadSettings();
    speakAnnouncement(t(current.language, "speech_session_cleared"), current);
  });

  document.getElementById("open-side-panel-btn")?.addEventListener("click", async () => {
    try {
      if (typeof chrome !== "undefined" && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
        const windowId = currentWindowId ?? (await chrome.windows.getCurrent()).id;
        if (windowId != null) {
          await chrome.sidePanel.open({ windowId });
          return;
        }
      }
      // Cross-browser fallback for Firefox/Safari/older Chromium without sidePanel API
      if (typeof chrome !== "undefined" && chrome.windows && typeof chrome.windows.create === "function") {
        await chrome.windows.create({
          url: safeRuntimeUrl("sidepanel.html"),
          type: "popup",
          width: 440,
          height: 680,
        });
      } else if (typeof chrome !== "undefined" && chrome.tabs && typeof chrome.tabs.create === "function") {
        await chrome.tabs.create({ url: safeRuntimeUrl("sidepanel.html") });
      }
    } catch {
      try {
        window.open(safeRuntimeUrl("sidepanel.html"), "_blank");
      } catch {
        // Ignored
      }
    }
  });

  applyMasksBtn?.addEventListener("click", async () => {
    if (!lastState) return;
    const ids = currentSelectedIds(lastState);
    void sendMessage({ type: "POPUP_APPLY_MASKS", requestId: requestId(), findingIds: ids });
    const current = await loadSettings();
    speakAnnouncement(t(current.language, "speech_masks_applied", { count: ids.length }), current);
    if (current.autoCopySanitized && ids.length > 0) {
      // Item 8: auto-copy is the user's standing opt-in setting, so Apply no
      // longer stacks a verify modal on every click (with an unexplained
      // Dismiss). Manual Copy Redacted keeps the per-export gate. The status
      // line says plainly that sanitized text was copied and why.
      void sendMessage({ type: "POPUP_COPY_REDACTED", requestId: requestId(), findingIds: ids });
      const statusEl = document.getElementById("status");
      if (statusEl) statusEl.textContent = t(current.language, "verify_desc_copy");
    }
  });

  removeMasksBtn?.addEventListener("click", async () => {
    void sendMessage({ type: "POPUP_REMOVE_MASKS", requestId: requestId() });
    const current = await loadSettings();
    speakAnnouncement(t(current.language, "speech_masks_removed"), current);
  });

  document.getElementById("manual-redact-btn")?.addEventListener("click", async () => {
    const current = await loadSettings();
    const lang = current.language;
    await sendMessage({
      type: "POPUP_MANUAL_REDACT_START",
      requestId: requestId(),
      labels: {
        title: t(lang, "manual_redact_title"),
        instructions: t(lang, "manual_redact_instructions"),
        apply: t(lang, "manual_redact_apply"),
        cancel: t(lang, "manual_redact_cancel"),
        coverSelection: t(lang, "manual_redact_cover_selection"),
        removeCover: t(lang, "manual_redact_remove_cover"),
        coverLabel: t(lang, "manual_redact_cover_label"),
        coverCount: t(lang, "manual_redact_cover_count"),
        noSelection: t(lang, "manual_redact_no_selection"),
      },
    });
    // The editor lives on the page; get the ephemeral popup out of the
    // way so the user can draw. The side panel stays open.
    if (!isSidePanelContext) window.close();
  });

  document.getElementById("undo-masks-btn")?.addEventListener("click", () => {
    void sendMessage({ type: "POPUP_UNDO_MASKS", requestId: requestId() });
  });

  // Item 8: one modal per decision — Copy goes straight to the verify
  // dialog with copy-specific copy instead of stacking copy-dialog + verify.
  copyRedactedBtn?.addEventListener("click", async () => {
    if (!lastState || currentSelectedIds(lastState).length === 0) return;
    if (!(await requestExportVerification("copy"))) return;
    const ids = currentSelectedIds(lastState);
    void sendMessage({ type: "POPUP_COPY_REDACTED", requestId: requestId(), findingIds: ids });
    const current = await loadSettings();
    speakAnnouncement(t(current.language, "speech_copied_redacted"), current);
  });
  copyCancel?.addEventListener("click", () => copyDialog?.close());
  copyConfirm?.addEventListener("click", () => copyDialog?.close());

  // Select / Deselect all findings in scanner
  const toggleAllFindingsBtn = document.getElementById("toggle-all-findings-btn") as HTMLButtonElement | null;
  toggleAllFindingsBtn?.addEventListener("click", () => {
    if (!lastState || lastState.findings.length === 0) return;
    const anyUnselected = lastState.findings.some((f) => !f.selected && f.source !== "attr");
    const findingIds = anyUnselected
      ? lastState.findings.filter((f) => f.source !== "attr").map((f) => f.id)
      : [];
    void sendMessage({ type: "POPUP_APPLY_MASKS", requestId: requestId(), findingIds });
  });

  const exportBtn = document.getElementById("export-findings-btn") as HTMLButtonElement | null;
  const exportFormatMenu = document.getElementById("export-format-menu") as HTMLElement | null;
  const exportCsvBtn = document.getElementById("export-csv-btn") as HTMLButtonElement | null;
  const exportJsonBtn = document.getElementById("export-json-btn") as HTMLButtonElement | null;
  const exportCancelBtn = document.getElementById("export-cancel-btn") as HTMLButtonElement | null;

  exportBtn?.addEventListener("click", () => {
    if (!lastState || lastState.findings.length === 0) return;
    if (exportFormatMenu) {
      exportFormatMenu.hidden = !exportFormatMenu.hidden;
    }
  });
  exportCsvBtn?.addEventListener("click", async () => {
    if (exportFormatMenu) exportFormatMenu.hidden = true;
    if (!lastState || lastState.findings.length === 0) return;
    if (!(await requestExportVerification("findings"))) return;
    await exportFindings(lastState.findings, "csv");
  });
  exportJsonBtn?.addEventListener("click", async () => {
    if (exportFormatMenu) exportFormatMenu.hidden = true;
    if (!lastState || lastState.findings.length === 0) return;
    if (!(await requestExportVerification("findings"))) return;
    await exportFindings(lastState.findings, "json");
  });
  exportCancelBtn?.addEventListener("click", () => {
    if (exportFormatMenu) exportFormatMenu.hidden = true;
  });

  docFile?.addEventListener("change", async () => {
    const file = docFile.files?.[0];
    if (!file) return;
    if (file.size > MAX_DOC_BYTES) {
      setDocStatus(t(currentLang, "doc_too_large", { size: MAX_DOC_BYTES_LABEL }), true);
      return;
    }
    const fileKey = requestId();
    try {
      const bytes = await file.arrayBuffer();
      const kind: DocKind = detectDocKind(file, bytes);
      const mimeType =
        file.type ||
        (kind === "pdf" ? "application/pdf" : kind === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "image/png");
      await storeFile(fileKey, bytes);
      docFile.value = "";
      // Count first, then scan: the count is what lets a document longer than
      // one pass offer the user a choice of pages instead of silently losing
      // everything past the cap.
      startCount(fileKey, file.name, mimeType, kind);
    } catch (error) {
      await deleteFile(fileKey).catch(() => undefined);
      docFile.value = "";
      setDocStatus(error instanceof Error ? error.message : "Could not read this file.", true);
    }
  });

  // Document Style & OCR Language Selectors
  const docStyleSelect = document.getElementById("doc-style-select") as HTMLSelectElement | null;
  const docStampContainer = document.getElementById("doc-stamp-container") as HTMLDivElement | null;
  const docStampText = document.getElementById("doc-stamp-text") as HTMLInputElement | null;
  const docStampPresets = document.getElementById("doc-stamp-presets") as HTMLSelectElement | null;
  const docOcrLangSelect = document.getElementById("doc-ocr-language-select") as HTMLSelectElement | null;
  const ocrLangSelect = document.getElementById("ocr-language-select") as HTMLSelectElement | null;

  const syncOcrLanguage = async (val: string) => {
    if (ocrLangSelect && ocrLangSelect.value !== val) ocrLangSelect.value = val;
    if (docOcrLangSelect && docOcrLangSelect.value !== val) docOcrLangSelect.value = val;
    const current = await loadSettings();
    await saveSettings({ ...current, ocrLanguage: val });
  };

  // Populate the language selectors from the bundled set at runtime, and drop any
  // option whose data is not in the package. Deriving single-language options from
  // BUNDLED_OCR_LANGUAGES and combined bilingual options (spa+eng) from
  // OCR_LANGUAGE_OPTIONS guarantees the selector can never advertise a language
  // the extension cannot read offline.
  for (const select of [ocrLangSelect, docOcrLangSelect]) {
    if (!select) continue;
    const currentValue = select.value;
    const singleOpts = BUNDLED_OCR_LANGUAGES.map((lang) => {
      const opt = document.createElement("option");
      opt.value = lang.code;
      opt.textContent = `${lang.label} (${lang.code})`;
      return opt;
    });
    const combinedOpts = OCR_LANGUAGE_OPTIONS
      .filter((optDef) => optDef.components.length > 1)
      .map((optDef) => {
        const opt = document.createElement("option");
        opt.value = optDef.code;
        opt.textContent = optDef.label;
        return opt;
      });
    select.replaceChildren(...singleOpts, ...combinedOpts);
    const wanted = settings.ocrLanguage || "eng";
    select.value = isSupportedOcrLanguageSelection(wanted) ? wanted : currentValue || "eng";
    select.addEventListener("change", () => void syncOcrLanguage(select.value));
  }

  if (docStyleSelect) {
    docStyleSelect.value = settings.defaultRedactionStyle || "blackout";
    docStyleSelect.addEventListener("change", () => {
      if (docStampContainer) {
        docStampContainer.hidden = docStyleSelect.value !== "stamp";
      }
      redrawAllOverlays();
    });
  }

  if (docStampPresets && docStampText) {
    docStampPresets.addEventListener("change", () => {
      docStampText.value = docStampPresets.value;
      redrawAllOverlays();
    });
  }

  if (docStampText) {
    docStampText.value = settings.defaultStampText || "[REDACTED]";
    docStampText.addEventListener("input", () => {
      redrawAllOverlays();
    });
  }

  // Document Studio Canvas Tools
  const toolDrawBox = document.getElementById("tool-draw-box") as HTMLButtonElement | null;
  const toolClearCustom = document.getElementById("tool-clear-custom") as HTMLButtonElement | null;
  const toolToggleAllDoc = document.getElementById("tool-toggle-all-doc") as HTMLButtonElement | null;
  const toolSaveLocationRule = document.getElementById("tool-save-location-rule") as HTMLButtonElement | null;
  const docLocationRuleStatus = document.getElementById("doc-location-rule-status") as HTMLParagraphElement | null;

  toolDrawBox?.addEventListener("click", () => {
    currentStudioTool = "draw";
    toolDrawBox.classList.add("tool-btn--active");
  });

  const docScanNamesBtn = document.getElementById("doc-scan-names-btn") as HTMLButtonElement | null;
  docScanNamesBtn?.addEventListener("click", () => {
    if (!lastDoc || !lastDoc.docId) {
      setDocStatus("Preview a document first before scanning for additional names.", true);
      return;
    }
    showDocProgress();
    const pText = document.getElementById("doc-progress-text");
    if (pText) pText.textContent = t(currentLang, "residue_282");
    const selectedProfileIds = getSelectedProfileIdsFromBar();
    void sendDocMessage({
      type: "POPUP_DOC_SCAN_NAMES",
      requestId: requestId(),
      docId: lastDoc.docId,
      ...(selectedProfileIds.length > 0 ? { selectedProfileIds } : {}),
    });
  });

  const docScanMedicalBtn = document.getElementById("doc-scan-medical-btn") as HTMLButtonElement | null;
  docScanMedicalBtn?.addEventListener("click", () => {
    if (!lastDoc || !lastDoc.docId) {
      setDocStatus("Preview a document first before scanning for medical terms.", true);
      return;
    }
    showDocProgress();
    const pText = document.getElementById("doc-progress-text");
    if (pText) pText.textContent = t(currentLang, "residue_283");
    void sendDocMessage({
      type: "POPUP_DOC_SCAN_MEDICAL",
      requestId: requestId(),
      docId: lastDoc.docId,
    });
  });

  toolSaveLocationRule?.addEventListener("click", () => {
    if (!lastDoc) return;
    const samples: SelectionSample[] = [];
    for (const page of lastDoc.pages) {
      for (const finding of page.findings) {
        if (finding.category === "custom" && finding.rects.length > 0) {
          const rect = finding.rects[0];
          if (rect) {
            samples.push({
              pageNumber: page.index + 1,
              pageWidth: page.widthPx,
              pageHeight: page.heightPx,
              rect,
            });
          }
        }
      }
    }
    const analysis = inferLocationRule(samples);
    if (docLocationRuleStatus) {
      docLocationRuleStatus.hidden = false;
      if (!analysis.eligible || !analysis.rule) {
        docLocationRuleStatus.textContent = analysis.reasons.join(" ");
        return;
      }
      const rulePattern: CustomPattern = {
        id: crypto.randomUUID(),
        name: `Document Region (${Math.round(analysis.rule.region.x * 100)}%, ${Math.round(analysis.rule.region.y * 100)}%)`,
        category: "custom",
        confidence: analysis.rule.confidence,
        createdAt: new Date().toISOString(),
        source: "local",
        contributionStatus: "local_only",
        strategy: "location",
        location: analysis.rule,
      };
      void chrome.runtime.sendMessage({
        type: "POPUP_CUSTOM_PATTERN_SAVE",
        requestId: requestId(),
        pattern: rulePattern,
      });
      docLocationRuleStatus.textContent = `Saved reusable Location Rule (${Math.round(analysis.rule.confidence * 100)}% consistency across ${samples.length} boxes).`;
    }
  });

  toolClearCustom?.addEventListener("click", () => {
    if (!lastDoc) return;
    for (const page of lastDoc.pages) {
      page.findings = page.findings.filter((f) => {
        if (f.category === "custom") {
          selectedDocFindingIds.delete(f.id);
          return false;
        }
        return true;
      });
    }
    renderDocFindings();
    redrawAllOverlays();
  });

  toolToggleAllDoc?.addEventListener("click", () => {
    if (!lastDoc) return;
    const allFindings = lastDoc.pages.flatMap((p) => p.findings);
    const anyUnselected = allFindings.some((f) => !selectedDocFindingIds.has(f.id));
    if (anyUnselected) {
      for (const f of allFindings) {
        selectedDocFindingIds.add(f.id);
        f.selected = true;
      }
    } else {
      selectedDocFindingIds.clear();
      for (const f of allFindings) {
        f.selected = false;
      }
    }
    renderDocFindings();
    redrawAllOverlays();
  });

  docRedactBtn?.addEventListener("click", () => {
    if (!lastDoc || selectedDocFindingIds.size === 0) return;
    // Item 8: one modal per decision, in the right order. Confirm creates
    // the redacted copy (staged, not downloaded); verification runs after
    // the redaction exists and before export (see POPUP_DOC_DONE).
    if (!openDialogSafely(docConfirmDialog)) {
      setDocStatus(t(currentLang, "verify_failed"), true);
    }
  });

  docCancel?.addEventListener("click", () => docConfirmDialog?.close());

  // Opens the read-only print view in a tab. The button is only revealed after a
  // redaction reported a staged print handle, so there is always a document to
  // show; the guard here covers the case where the staged pages were since
  // cleared from the store.
  docPrintBtn?.addEventListener("click", () => {
    if (!lastPrintFileKey) return;
    void (async () => {
      if (!(await ensureDocSandboxReady(currentLang))) return;
      if (await requestExportVerification("document")) {
        await sendDocMessage({ type: "POPUP_DOC_PRINT", requestId: requestId(), fileKey: lastPrintFileKey });
      }
    })();
  });

  // Opens the full-screen review surface.
  //
  // The studio in a 360px popup renders a page of text at roughly a tenth of
  // its natural size, so drawing a box over it means drawing blind, and the
  // thumbnail is too small to check the words at all. review.html shows the
  // document at full size with every control beside it. It is opened from a
  // click handler, which is the gesture a popup needs to open a tab at all.
  docOpenReviewBtn?.addEventListener("click", () => {
    if (!lastDoc || lastDoc.pages.length === 0) {
      setDocStatus("Preview the document first, then open review.", true);
      return;
    }
    void (async () => {
      if (!(await ensureDocSandboxReady(currentLang))) {
        setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
        return;
      }
      await openFullScreenReview(lastDoc!, lastDoc!.degraded === true, lastDoc!.source === "capture" ? "capture" : "original");
    })();
  });

  docConfirm?.addEventListener("click", async () => {
    docConfirmDialog?.close();
    if (!lastDoc) return;
    if (!(await ensureDocSandboxReady(currentLang))) {
      setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
      return;
    }
    const boxes = buildDocBoxes();
    const ids = [...selectedDocFindingIds];
    if (boxes.length === 0) return;
    setDocStatus("Preparing redacted copy…", false);
    const current = await loadSettings();
    const style = (docStyleSelect?.value as RedactionStyle) || current.defaultRedactionStyle || "blackout";
    const stampText = docStampText?.value?.trim() || current.defaultStampText || "[REDACTED]";
    void sendDocMessage({
      type: "POPUP_DOC_REDACT",
      requestId: requestId(),
      docId: lastDoc.docId,
      fileKey: lastDoc.fileKey,
      name: lastDoc.name,
      mimeType: lastDoc.mimeType,
      kind: lastDoc.kind,
      boxes,
      findingIds: ids,
      options: {
        style,
        stampText,
        padding: current.maskPadding,
        fillColor: current.maskColor,
        deferDownload: true,
      },
    });
  });

  docClearBtn?.addEventListener("click", async () => {
    if (!(await requestConfirmAction("Start over and delete this document job? This cannot be undone."))) return;
    const targetDocId = lastDoc?.docId || undefined;
    const targetFileKey = lastDoc?.fileKey ?? activeDocFileKey ?? undefined;
    if (targetDocId || targetFileKey) {
      void sendDocMessage({
        type: "POPUP_DOC_CLEAR",
        requestId: requestId(),
        ...(targetDocId ? { docId: targetDocId } : {}),
        ...(targetFileKey ? { fileKey: targetFileKey } : {}),
      });
    }
    clearDocUi();
    setDocStatus("", false);
  });

  const docCancelBtn = document.getElementById("doc-cancel-btn") as HTMLButtonElement | null;

  docCancelBtn?.addEventListener("click", () => {
    const targetFileKey = lastDoc?.fileKey || pendingCountFile?.fileKey || activeDocFileKey || undefined;
    const targetDocId = lastDoc?.docId || undefined;
    const targetRequestId = activeDocRequestId || undefined;
    if (targetFileKey) cancelledDocTokens.add(targetFileKey);
    if (targetDocId) cancelledDocTokens.add(targetDocId);
    if (targetRequestId) cancelledDocTokens.add(targetRequestId);
    pendingCountFile = null;
    if (targetDocId || targetFileKey) {
      void sendDocMessage({
        type: "POPUP_DOC_CANCEL",
        requestId: requestId(),
        ...(targetDocId ? { docId: targetDocId } : {}),
        ...(targetFileKey ? { fileKey: targetFileKey } : {}),
      });
    }
    hideDocProgress();
    clearDocUi();
    setDocStatus("Document processing cancelled.", false);
    void refreshStagedStorageAudit();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
  });

  const docSandboxLockBtn = document.getElementById("doc-sandbox-lock-btn") as HTMLButtonElement | null;
  const refreshDocSandboxLockBtn = (): void => {
    void (async () => {
      const visible = await docSandboxLockButtonVisible();
      if (docSandboxLockBtn) docSandboxLockBtn.hidden = !visible;
    })();
  };
  docSandboxLockBtn?.addEventListener("click", () => {
    void (async () => {
      await lockDocSandboxNow();
      refreshDocSandboxLockBtn();
      const workspace = document.getElementById("doc-workspace") as HTMLElement | null;
      if (workspace) workspace.hidden = true;
      setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
    })();
  });
  if (docSandboxLockBtn) docSandboxLockBtn.textContent = docSandboxString(currentLang, "doc_sandbox_lock_now_btn");
  refreshDocSandboxLockBtn();

  const docPurgeStagedBtn = document.getElementById("doc-purge-staged-btn") as HTMLButtonElement | null;
  const docPurgeConfirmBar = document.getElementById("doc-purge-confirm-bar") as HTMLElement | null;
  const docPurgeConfirmYes = document.getElementById("doc-purge-confirm-yes") as HTMLButtonElement | null;
  const docPurgeConfirmNo = document.getElementById("doc-purge-confirm-no") as HTMLButtonElement | null;
  const docStagedConfirmMsg = document.getElementById("doc-staged-confirm-msg") as HTMLElement | null;

  docPurgeStagedBtn?.addEventListener("click", () => {
    if (docStagedConfirmMsg) {
      docStagedConfirmMsg.hidden = true;
      docStagedConfirmMsg.textContent = "";
    }
    if (docPurgeConfirmBar) {
      docPurgeConfirmBar.hidden = false;
    }
  });

  docPurgeConfirmNo?.addEventListener("click", () => {
    if (docPurgeConfirmBar) {
      docPurgeConfirmBar.hidden = true;
    }
  });

  docPurgeConfirmYes?.addEventListener("click", () => {
    if (docPurgeConfirmBar) {
      docPurgeConfirmBar.hidden = true;
    }
    const docProgressEl = document.getElementById("doc-progress");
    const isInFlight = Boolean(docProgressEl && !docProgressEl.hidden);
    if (!isInFlight) {
      clearDocUi();
      setDocStatus("", false);
    }
    void sendDocMessage({
      type: "POPUP_PURGE_STAGED_DATA",
      requestId: requestId(),
      includeIdleSession: !isInFlight,
    });
  });

  void refreshStagedStorageAudit();
  wirePendingDownloadsStorageListener();
  void renderPendingDownloadsFromStorage();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);

  // ── Page-window chooser (documents longer than one pass) ────────────────
  const windowDialog = document.getElementById("doc-window-dialog") as HTMLDialogElement | null;
  const windowConfirm = document.getElementById("doc-window-confirm") as HTMLButtonElement | null;
  const windowCancel = document.getElementById("doc-window-cancel") as HTMLButtonElement | null;

  windowConfirm?.addEventListener("click", () => {
    const pending = pendingCountFile;
    if (!pending) return;
    // The document's length was learned from the worker's count; the choice is
    // validated against it, then converted to the offset the pipeline wants.
    const offset = readWindowChoice(windowTotalPages);
    if (offset === null) return;
    windowDialog?.close();
    startPreview(offset, windowTotalPages);
  });

  windowCancel?.addEventListener("click", () => {
    pendingCountFile = null;
    windowDialog?.close();
    hideDocProgress();
    clearDocUi();
    setDocStatus("Document scanning cancelled. Pick a file to start again.", false);
  });

  // Re-choose the window for a document already loaded, continuing after the
  // pass that just finished rather than offering the same pages again.
  const windowRescan = document.getElementById("doc-window-rescan-btn") as HTMLButtonElement | null;
  windowRescan?.addEventListener("click", () => {
    const doc = lastDoc;
    if (!doc) return;
    const total = doc.totalPages ?? doc.pages.length;
    if (total <= documentPageLimit(total)) return;
    pendingCountFile = { fileKey: doc.fileKey, name: doc.name, mimeType: doc.mimeType, kind: doc.kind };
    openWindowDialog(total, (doc.pageOffset ?? 0) + doc.pages.length + 1);
  });

  const persistHandoff = async (items: Record<string, unknown>): Promise<void> => {
    try {
      await chrome.storage?.local?.set(items);
    } catch {
      // Ignore storage persistence errors during handoff
    }
  };

  const triggerDocumentSelection = async (): Promise<void> => {
    if (!isDocumentPipelineSupported()) {
      setDocStatus(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE, true);
      return;
    }
    if (
      !isSidePanelContext &&
      typeof chrome !== "undefined" &&
      chrome.sidePanel?.open &&
      currentWindowId !== undefined
    ) {
      const handoffWrite = persistHandoff({ docHandoffPending: { timestamp: Date.now() } });
      try {
        await chrome.sidePanel.open({ windowId: currentWindowId });
        await handoffWrite;
        window.close();
        return;
      } catch (err) {
        console.warn("[GovernWorld] SidePanel doc handoff fallback:", sanitizeErrorForLog(err));
        try {
          await chrome.storage?.local?.remove("docHandoffPending");
        } catch {
          // Ignore cleanup error
        }
        docFile?.click();
        setDocStatus(t(currentLang, "doc_picker_fallback_hint"), false);
        return;
      }
    }
    docFile?.click();
  };
  const dropzone = document.getElementById("doc-dropzone") as HTMLDivElement | null;
  if (dropzone && docFile) {
    if (!isDocumentPipelineSupported()) {
      setDocStatus(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE, false);
    }
    const handleDroppedFile = async (file: File): Promise<void> => {
      if (!isDocumentPipelineSupported()) {
        setDocStatus(DOCUMENT_PIPELINE_UNAVAILABLE_MESSAGE, true);
        return;
      }
      if (file.size > MAX_DOC_BYTES) {
        setDocStatus(t(currentLang, "doc_too_large", { size: MAX_DOC_BYTES_LABEL }), true);
        return;
      }
      const fileKey = requestId();
      try {
        const bytes = await file.arrayBuffer();
        const kind: DocKind = detectDocKind(file, bytes);
        const mimeType =
          file.type ||
          (kind === "pdf" ? "application/pdf" : kind === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "image/png");
        await storeFile(fileKey, bytes);
        // Same count-then-window flow the file picker uses, so a dropped
        // document can never take a path the picked one does not.
        startCount(fileKey, file.name, mimeType, kind);
      } catch (error) {
        await deleteFile(fileKey).catch(() => undefined);
        setDocStatus(error instanceof Error ? error.message : "Could not read this file.", true);
      }
    };
    dropzone.addEventListener("click", (e) => {
      if (e.target === docFile) return;
      void triggerDocumentSelection();
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("doc-dropzone--active");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("doc-dropzone--active");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("doc-dropzone--active");
      const file = e.dataTransfer?.files?.[0];
      if (file) void handleDroppedFile(file);
    });
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        void triggerDocumentSelection();
      }
    });
  }

  // Explicit Choose File button: the same file-picker entry point as
  // clicking the dropzone, for keyboard and screen-reader users.
  document.getElementById("doc-choose-file-btn")?.addEventListener("click", () => {
    docFile?.click();
  });

  localRadio?.addEventListener("change", () => {
    void sendMessage({ type: "POPUP_SET_MODE", requestId: requestId(), mode: "local" });
  });
  cloudRadio?.addEventListener("change", () => {
    void sendMessage({ type: "POPUP_SET_MODE", requestId: requestId(), mode: "cloud" });
  });

  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement | null;
  presetSelect?.addEventListener("change", async () => {
    const presetId = presetSelect.value as PresetId;
    await applyPreset(presetId);
  });

  // Category Filter Buttons
  document.getElementById("cat-filter-all")?.addEventListener("click", () => void applyCategoryFilter(ALL_CATEGORIES));
  document.getElementById("cat-filter-health")?.addEventListener("click", () => void applyCategoryFilter(HEALTHCARE_CATEGORIES));
  document.getElementById("cat-filter-intl")?.addEventListener("click", () => void applyCategoryFilter(INTERNATIONAL_CATEGORIES));
  document.getElementById("cat-filter-finance")?.addEventListener("click", () => void applyCategoryFilter(FINANCIAL_CATEGORIES));
  document.getElementById("cat-filter-none")?.addEventListener("click", () => void applyCategoryFilter([]));

  const placeholderToggle = document.getElementById("placeholder-toggle") as HTMLInputElement | null;
  if (placeholderToggle) {
    placeholderToggle.checked = settings.maskPlaceholders;
    placeholderToggle.setAttribute("aria-checked", placeholderToggle.checked ? "true" : "false");
    placeholderToggle.addEventListener("change", async () => {
      placeholderToggle.setAttribute("aria-checked", placeholderToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, maskPlaceholders: placeholderToggle.checked });
    });
  }

  const autoMaskSingleNamesToggle = document.getElementById("auto-mask-single-names-toggle") as HTMLInputElement | null;
  if (autoMaskSingleNamesToggle) {
    autoMaskSingleNamesToggle.checked = settings.autoMaskSingleNames;
    autoMaskSingleNamesToggle.setAttribute("aria-checked", autoMaskSingleNamesToggle.checked ? "true" : "false");
    autoMaskSingleNamesToggle.addEventListener("change", async () => {
      autoMaskSingleNamesToggle.setAttribute("aria-checked", autoMaskSingleNamesToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, autoMaskSingleNames: autoMaskSingleNamesToggle.checked });
    });
  }

  const medicalDictionaryToggle = document.getElementById("medical-dictionary-toggle") as HTMLInputElement | null;
  if (medicalDictionaryToggle) {
    medicalDictionaryToggle.checked = settings.medicalDictionaryEnabled;
    medicalDictionaryToggle.setAttribute("aria-checked", medicalDictionaryToggle.checked ? "true" : "false");
    medicalDictionaryToggle.addEventListener("change", async () => {
      medicalDictionaryToggle.setAttribute("aria-checked", medicalDictionaryToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, medicalDictionaryEnabled: medicalDictionaryToggle.checked });
      clearSecondPassPanel();
      clearDocSecondPassStatus();
    });
  }

  const alwaysScanNamesToggle = document.getElementById("always-scan-names-toggle") as HTMLInputElement | null;
  if (alwaysScanNamesToggle) {
    alwaysScanNamesToggle.checked = settings.alwaysScanNames;
    alwaysScanNamesToggle.setAttribute("aria-checked", alwaysScanNamesToggle.checked ? "true" : "false");
    alwaysScanNamesToggle.addEventListener("change", async () => {
      alwaysScanNamesToggle.setAttribute("aria-checked", alwaysScanNamesToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, alwaysScanNames: alwaysScanNamesToggle.checked });
      clearSecondPassPanel();
    });
  }

  const alwaysScanMedicalTermsToggle = document.getElementById("always-scan-medical-terms-toggle") as HTMLInputElement | null;
  if (alwaysScanMedicalTermsToggle) {
    alwaysScanMedicalTermsToggle.checked = settings.alwaysScanMedicalTerms;
    alwaysScanMedicalTermsToggle.setAttribute("aria-checked", alwaysScanMedicalTermsToggle.checked ? "true" : "false");
    alwaysScanMedicalTermsToggle.addEventListener("change", async () => {
      alwaysScanMedicalTermsToggle.setAttribute("aria-checked", alwaysScanMedicalTermsToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, alwaysScanMedicalTerms: alwaysScanMedicalTermsToggle.checked });
      clearSecondPassPanel();
      clearDocSecondPassStatus();
    });
  }

  const documentChunkModeSelect = document.getElementById("document-chunk-mode-select") as HTMLSelectElement | null;
  if (documentChunkModeSelect) {
    documentChunkModeSelect.value = String(settings.documentChunkMode);
    documentChunkModeSelect.addEventListener("change", async () => {
      const value = documentChunkModeSelect.value === "full" ? "full" : Number(documentChunkModeSelect.value);
      if (value !== "full" && value !== 20 && value !== 40 && value !== 60 && value !== 80) return;
      documentChunkModeSetting = value;
      const current = await loadSettings();
      await saveSettings({ ...current, documentChunkMode: value });
    });
  }

  const clinicModeSelect = document.getElementById("clinic-mode-select") as HTMLSelectElement | null;
  if (clinicModeSelect) {
    clinicModeSelect.value = settings.clinicMode;
    clinicModeSelect.addEventListener("change", async () => {
      const current = await loadSettings();
      await saveSettings({ ...current, clinicMode: clinicModeSelect.value as Settings["clinicMode"] });
      clearSecondPassPanel();
      clearDocSecondPassStatus();
    });
  }

  const pasteGuardToggle = document.getElementById("paste-guard-toggle") as HTMLInputElement | null;
  const alwaysOnToggle = document.getElementById("always-on-toggle") as HTMLInputElement | null;
  const grantAccessBtn = document.getElementById("grant-access-btn") as HTMLButtonElement | null;

  /** Persist a user mode change; locked policies reject it before storage. */
  async function saveUserMode(mode: ProtectionMode): Promise<void> {
    const policy = await loadEnterprisePolicy();
    if (policy.managed && !policy.userCanDisable) return;
    const current = await loadSettings();
    await saveSettings({ ...current, protectionMode: mode, pasteGuardEnabled: mode !== "off" });
    await refreshProtectionStatus();
  }

  if (pasteGuardToggle) {
    pasteGuardToggle.addEventListener("change", async () => {
      if (pasteGuardToggle.disabled) {
        await refreshProtectionStatus();
        return;
      }
      if (!pasteGuardToggle.checked) {
        const alwaysOn = document.getElementById("always-on-toggle") as HTMLInputElement | null;
        if (alwaysOn) setModeToggle(alwaysOn, false, alwaysOn.disabled);
        await saveUserMode("off");
        return;
      }
      const wantAlwaysOn =
        (document.getElementById("always-on-toggle") as HTMLInputElement | null)?.checked === true;
      if (wantAlwaysOn) {
        const granted = await requestSiteAccess();
        await saveUserMode(granted ? "always-on" : "this-tab");
      } else {
        await saveUserMode("this-tab");
      }
    });
  }

  if (alwaysOnToggle) {
    alwaysOnToggle.addEventListener("change", async () => {
      if (alwaysOnToggle.disabled) {
        await refreshProtectionStatus();
        return;
      }
      if (!alwaysOnToggle.checked) {
        const current = await loadSettings();
        await saveUserMode(current.protectionMode === "off" ? "off" : "this-tab");
        return;
      }
      // Checked: access first, mode second. A denied prompt leaves this-tab
      // armed rather than a dead always-on selection.
      const granted = await requestSiteAccess();
      if (granted) {
        await saveUserMode("always-on");
      } else {
        await refreshProtectionStatus();
      }
    });
  }

  grantAccessBtn?.addEventListener("click", async () => {
    await requestSiteAccess();
    // The worker arms a pending always-on request on the permission-added
    // event; refresh here so the banner reflects the grant immediately.
    await refreshProtectionStatus();
  });

  // Protection Quick Tools: Paste Shield mode selector. The same three modes
  // as the Settings toggles (this-tab / always-on / off), writing through the
  // same saveUserMode path so a managed-policy lock applies identically.
  document.querySelectorAll<HTMLButtonElement>("[data-paste-mode]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.pasteMode;
      if (mode !== "this-tab" && mode !== "always-on" && mode !== "off") return;
      if (btn.disabled) return;
      if (mode === "always-on") {
        const granted = await requestSiteAccess();
        await saveUserMode(granted ? "always-on" : "this-tab");
      } else {
        await saveUserMode(mode);
      }
    });
  });

  // --- General & Appearance Controls ---
  const langSelect = document.getElementById("lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.value = settings.language;
    langSelect.addEventListener("change", async () => {
      const newLang = langSelect.value as LanguageCode;
      const current = await loadSettings();
      const updated = { ...current, language: newLang };
      await saveSettings(updated);
      applyUiLanguage(newLang);
      await refreshProtectionStatus();
      if (lastState) {
        renderState(lastState);
      } else {
        await refreshReviewTelemetry();
      }
      await checkOfficeManagerPairingStatus();
      syncProfilePopoverSummary();
      speakAnnouncement(t(newLang, "speech_settings_saved"), updated);
    });
  }

  const fontSizeSelect = document.getElementById("font-size-select") as HTMLSelectElement | null;
  if (fontSizeSelect) {
    fontSizeSelect.value = settings.fontSize;
    fontSizeSelect.addEventListener("change", async () => {
      const newSize = fontSizeSelect.value as FontSizeScale;
      const current = await loadSettings();
      const updated = { ...current, fontSize: newSize };
      await saveSettings(updated);
      applyAccessibilitySettings(updated);
      speakAnnouncement(t(updated.language, "speech_settings_saved"), updated);
    });
  }

  const highContrastToggle = document.getElementById("high-contrast-toggle") as HTMLInputElement | null;
  if (highContrastToggle) {
    highContrastToggle.checked = settings.highContrast;
    highContrastToggle.setAttribute("aria-checked", settings.highContrast ? "true" : "false");
    highContrastToggle.addEventListener("change", async () => {
      highContrastToggle.setAttribute("aria-checked", highContrastToggle.checked ? "true" : "false");
      const current = await loadSettings();
      const updated = { ...current, highContrast: highContrastToggle.checked };
      await saveSettings(updated);
      applyAccessibilitySettings(updated);
      speakAnnouncement(t(updated.language, "speech_settings_saved"), updated);
    });
  }

  const dyslexiaToggle = document.getElementById("dyslexia-toggle") as HTMLInputElement | null;
  if (dyslexiaToggle) {
    dyslexiaToggle.checked = settings.dyslexiaMode;
    dyslexiaToggle.setAttribute("aria-checked", settings.dyslexiaMode ? "true" : "false");
    dyslexiaToggle.addEventListener("change", async () => {
      dyslexiaToggle.setAttribute("aria-checked", dyslexiaToggle.checked ? "true" : "false");
      const current = await loadSettings();
      const updated = { ...current, dyslexiaMode: dyslexiaToggle.checked };
      await saveSettings(updated);
      applyAccessibilitySettings(updated);
      speakAnnouncement(t(updated.language, "speech_settings_saved"), updated);
    });
  }

  const reducedMotionToggle = document.getElementById("reduced-motion-toggle") as HTMLInputElement | null;
  if (reducedMotionToggle) {
    reducedMotionToggle.checked = settings.reducedMotion;
    reducedMotionToggle.setAttribute("aria-checked", settings.reducedMotion ? "true" : "false");
    reducedMotionToggle.addEventListener("change", async () => {
      reducedMotionToggle.setAttribute("aria-checked", reducedMotionToggle.checked ? "true" : "false");
      const current = await loadSettings();
      const updated = { ...current, reducedMotion: reducedMotionToggle.checked };
      await saveSettings(updated);
      applyAccessibilitySettings(updated);
      speakAnnouncement(t(updated.language, "speech_settings_saved"), updated);
    });
  }

  // --- Accessibility & Assistive Tools Controls ---
  const speechToggle = document.getElementById("speech-toggle") as HTMLInputElement | null;
  if (speechToggle) {
    speechToggle.checked = settings.speechAnnouncements;
    speechToggle.setAttribute("aria-checked", settings.speechAnnouncements ? "true" : "false");
    speechToggle.addEventListener("change", async () => {
      speechToggle.setAttribute("aria-checked", speechToggle.checked ? "true" : "false");
      const current = await loadSettings();
      const updated = { ...current, speechAnnouncements: speechToggle.checked };
      await saveSettings(updated);
      speakAnnouncement(t(updated.language, "speech_settings_saved"), updated);
    });
  }

  const verboseAriaToggle = document.getElementById("verbose-aria-toggle") as HTMLInputElement | null;
  if (verboseAriaToggle) {
    verboseAriaToggle.checked = settings.ariaVerboseMode;
    verboseAriaToggle.setAttribute("aria-checked", settings.ariaVerboseMode ? "true" : "false");
    verboseAriaToggle.addEventListener("change", async () => {
      verboseAriaToggle.setAttribute("aria-checked", verboseAriaToggle.checked ? "true" : "false");
      const current = await loadSettings();
      const updated = { ...current, ariaVerboseMode: verboseAriaToggle.checked };
      await saveSettings(updated);
    });
  }

  // --- Mask Padding & Color Controls ---
  const maskPaddingSelect = document.getElementById("mask-padding-select") as HTMLSelectElement | null;
  if (maskPaddingSelect) {
    maskPaddingSelect.value = String(settings.maskPadding);
    maskPaddingSelect.addEventListener("change", async () => {
      const pad = parseInt(maskPaddingSelect.value, 10) ?? 4;
      const current = await loadSettings();
      await saveSettings({ ...current, maskPadding: pad });
    });
  }

  const maskColorSelect = document.getElementById("mask-color-select") as HTMLSelectElement | null;
  if (maskColorSelect) {
    maskColorSelect.value = settings.maskColor;
    maskColorSelect.addEventListener("change", async () => {
      const current = await loadSettings();
      await saveSettings({ ...current, maskColor: maskColorSelect.value });
    });
  }

  // --- Proactive Protection & Context Menus Controls ---
  const contextMenusToggle = document.getElementById("context-menus-toggle") as HTMLInputElement | null;
  if (contextMenusToggle) {
    contextMenusToggle.checked = settings.contextMenusEnabled;
    contextMenusToggle.setAttribute("aria-checked", settings.contextMenusEnabled ? "true" : "false");
    contextMenusToggle.addEventListener("change", async () => {
      contextMenusToggle.setAttribute("aria-checked", contextMenusToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, contextMenusEnabled: contextMenusToggle.checked });
    });
  }

  // --- Auto-Copy & Session Timeout Controls ---
  const autoCopyToggle = document.getElementById("auto-copy-toggle") as HTMLInputElement | null;
  if (autoCopyToggle) {
    autoCopyToggle.checked = settings.autoCopySanitized;
    autoCopyToggle.setAttribute("aria-checked", settings.autoCopySanitized ? "true" : "false");
    autoCopyToggle.addEventListener("change", async () => {
      autoCopyToggle.setAttribute("aria-checked", autoCopyToggle.checked ? "true" : "false");
      const current = await loadSettings();
      await saveSettings({ ...current, autoCopySanitized: autoCopyToggle.checked });
    });
  }

  const sessionTimeoutSelect = document.getElementById("session-timeout-select") as HTMLSelectElement | null;
  if (sessionTimeoutSelect) {
    sessionTimeoutSelect.value = settings.sessionTimeout;
    sessionTimeoutSelect.addEventListener("change", async () => {
      const current = await loadSettings();
      await saveSettings({ ...current, sessionTimeout: sessionTimeoutSelect.value as SessionTimeoutOption });
    });
  }

  const rescanOnNavigationToggle = document.getElementById("rescan-on-navigation-toggle") as HTMLInputElement | null;
  if (rescanOnNavigationToggle) {
    rescanOnNavigationToggle.checked = settings.rescanOnNavigation;
    rescanOnNavigationToggle.setAttribute("aria-checked", rescanOnNavigationToggle.checked ? "true" : "false");
    rescanOnNavigationToggle.addEventListener("change", async () => {
      rescanOnNavigationToggle.setAttribute("aria-checked", rescanOnNavigationToggle.checked ? "true" : "false");
      const current = await loadSettings();
      // Mark the choice as deliberate so a later default change or the
      // one-time migration never overrides this user's opt-out/opt-in.
      await saveSettings({
        ...current,
        rescanOnNavigation: rescanOnNavigationToggle.checked,
        rescanOnNavigationExplicit: true,
      });
    });
  }

  // --- Document Studio Defaults ---
  const defaultDocStyleSelect = document.getElementById("default-doc-style-select") as HTMLSelectElement | null;
  if (defaultDocStyleSelect) {
    defaultDocStyleSelect.value = settings.defaultRedactionStyle;
    defaultDocStyleSelect.addEventListener("change", async () => {
      const current = await loadSettings();
      await saveSettings({ ...current, defaultRedactionStyle: defaultDocStyleSelect.value as RedactionStyle });
      if (docStyleSelect) docStyleSelect.value = defaultDocStyleSelect.value;
      if (docStampContainer) docStampContainer.hidden = docStyleSelect?.value !== "stamp";
      redrawAllOverlays();
    });
  }

  const defaultDocStampInput = document.getElementById("default-doc-stamp-input") as HTMLInputElement | null;
  const defaultDocStampPresets = document.getElementById("default-doc-stamp-presets") as HTMLSelectElement | null;

  const applyDefaultStampText = async (raw: string) => {
    const val = raw.trim() || "[REDACTED]";
    const current = await loadSettings();
    await saveSettings({ ...current, defaultStampText: val });
    if (docStampText) {
      docStampText.value = val;
      redrawAllOverlays();
    }
  };

  if (defaultDocStampInput) {
    defaultDocStampInput.value = settings.defaultStampText;
    defaultDocStampInput.addEventListener("change", () => void applyDefaultStampText(defaultDocStampInput.value));
  }
  if (defaultDocStampPresets && defaultDocStampInput) {
    defaultDocStampPresets.addEventListener("change", () => {
      defaultDocStampInput.value = defaultDocStampPresets.value;
      void applyDefaultStampText(defaultDocStampPresets.value);
    });
  }

  // --- Per-Category Confidence Thresholds & Scan Budget Controls ---
  const thresholdCategorySelect = document.getElementById("threshold-category-select") as HTMLSelectElement | null;
  const thresholdValueSelect = document.getElementById("threshold-value-select") as HTMLSelectElement | null;
  const thresholdApplyAllBtn = document.getElementById("threshold-apply-all-btn") as HTMLButtonElement | null;

  thresholdCategorySelect?.addEventListener("change", async () => {
    if (!thresholdValueSelect) return;
    const current = await loadSettings();
    const cat = thresholdCategorySelect.value as FindingCategory;
    // eslint-disable-next-line security/detect-object-injection
    const val = current.confidenceThresholds?.[cat] ?? 0.7;
    thresholdValueSelect.value = val.toFixed(2);
  });

  thresholdValueSelect?.addEventListener("change", async () => {
    if (!thresholdCategorySelect) return;
    const cat = thresholdCategorySelect.value as FindingCategory;
    const val = parseFloat(thresholdValueSelect.value) || 0.7;
    const current = await loadSettings();
    const updatedThresholds = { ...(current.confidenceThresholds ?? {}), [cat]: val } as Record<FindingCategory, number>;
    await saveSettings({ ...current, confidenceThresholds: updatedThresholds });
    refreshCoverageAfterSettingsChange({ ...current, confidenceThresholds: updatedThresholds });
  });

  thresholdApplyAllBtn?.addEventListener("click", async () => {
    if (!thresholdValueSelect) return;
    const val = parseFloat(thresholdValueSelect.value) || 0.7;
    const current = await loadSettings();
    const updatedThresholds = { ...(current.confidenceThresholds ?? {}) } as Record<FindingCategory, number>;
    for (const cat of ALL_CATEGORIES) {
      // eslint-disable-next-line security/detect-object-injection
      updatedThresholds[cat] = val;
    }
    await saveSettings({ ...current, confidenceThresholds: updatedThresholds });
    refreshCoverageAfterSettingsChange({ ...current, confidenceThresholds: updatedThresholds });
  });

  const maxVisibleCharsInput = document.getElementById("max-visible-chars-input") as HTMLInputElement | null;
  if (maxVisibleCharsInput) {
    maxVisibleCharsInput.value = String(settings.maxVisibleChars);
    maxVisibleCharsInput.addEventListener("change", async () => {
      const parsed = Math.max(1000, Math.min(2_000_000, parseInt(maxVisibleCharsInput.value, 10) || 250_000));
      maxVisibleCharsInput.value = String(parsed);
      const current = await loadSettings();
      await saveSettings({ ...current, maxVisibleChars: parsed });
    });
  }

  const maxNodeCharsInput = document.getElementById("max-node-chars-input") as HTMLInputElement | null;
  if (maxNodeCharsInput) {
    maxNodeCharsInput.value = String(settings.maxNodeChars);
    maxNodeCharsInput.addEventListener("change", async () => {
      const parsed = Math.max(200, Math.min(100_000, parseInt(maxNodeCharsInput.value, 10) || 4000));
      maxNodeCharsInput.value = String(parsed);
      const current = await loadSettings();
      await saveSettings({ ...current, maxNodeChars: parsed });
    });
  }

  // --- Reset Settings & Clear Audit Controls ---
  const resetConfirmDialog = document.getElementById("reset-confirm-dialog") as HTMLDialogElement | null;
  const resetConfirm = document.getElementById("reset-confirm") as HTMLButtonElement | null;

  resetConfirm?.addEventListener("click", async () => {
    resetConfirmDialog?.close();
    const defaults = await resetSettings();
    applyUiLanguage(defaults.language);
    applyAccessibilitySettings(defaults);
    await refreshProtectionStatus();

    if (langSelect) langSelect.value = defaults.language;
    if (fontSizeSelect) fontSizeSelect.value = defaults.fontSize;
    if (highContrastToggle) {
      highContrastToggle.checked = defaults.highContrast;
      highContrastToggle.setAttribute("aria-checked", "false");
    }
    if (dyslexiaToggle) {
      dyslexiaToggle.checked = defaults.dyslexiaMode;
      dyslexiaToggle.setAttribute("aria-checked", "false");
    }
    if (reducedMotionToggle) {
      reducedMotionToggle.checked = defaults.reducedMotion;
      reducedMotionToggle.setAttribute("aria-checked", "false");
    }
    if (speechToggle) {
      speechToggle.checked = defaults.speechAnnouncements;
      speechToggle.setAttribute("aria-checked", "false");
    }
    if (verboseAriaToggle) {
      verboseAriaToggle.checked = defaults.ariaVerboseMode;
      verboseAriaToggle.setAttribute("aria-checked", "false");
    }
    if (placeholderToggle) {
      placeholderToggle.checked = defaults.maskPlaceholders;
      placeholderToggle.setAttribute("aria-checked", "false");
    }
    if (autoMaskSingleNamesToggle) {
      autoMaskSingleNamesToggle.checked = defaults.autoMaskSingleNames;
      autoMaskSingleNamesToggle.setAttribute("aria-checked", "false");
    }
    if (medicalDictionaryToggle) {
      medicalDictionaryToggle.checked = defaults.medicalDictionaryEnabled;
      medicalDictionaryToggle.setAttribute("aria-checked", "false");
    }
    if (rescanOnNavigationToggle) {
      rescanOnNavigationToggle.checked = defaults.rescanOnNavigation;
      rescanOnNavigationToggle.setAttribute("aria-checked", defaults.rescanOnNavigation ? "true" : "false");
    }
    if (alwaysScanNamesToggle) {
      alwaysScanNamesToggle.checked = defaults.alwaysScanNames;
      alwaysScanNamesToggle.setAttribute("aria-checked", "false");
    }
    if (alwaysScanMedicalTermsToggle) {
      alwaysScanMedicalTermsToggle.checked = defaults.alwaysScanMedicalTerms;
      alwaysScanMedicalTermsToggle.setAttribute("aria-checked", "false");
    }
    if (documentChunkModeSelect) {
      documentChunkModeSelect.value = String(defaults.documentChunkMode);
      documentChunkModeSetting = defaults.documentChunkMode;
    }
    if (clinicModeSelect) {
      clinicModeSelect.value = defaults.clinicMode;
    }
    // Mode toggles, banner, categories, and lock notice are synced by the
    // refreshProtectionStatus() call above.
    if (contextMenusToggle) {
      contextMenusToggle.checked = defaults.contextMenusEnabled;
      contextMenusToggle.setAttribute("aria-checked", "true");
    }
    if (maskPaddingSelect) maskPaddingSelect.value = String(defaults.maskPadding);
    if (maskColorSelect) maskColorSelect.value = defaults.maskColor;
    if (autoCopyToggle) {
      autoCopyToggle.checked = defaults.autoCopySanitized;
      autoCopyToggle.setAttribute("aria-checked", "false");
    }
    if (sessionTimeoutSelect) sessionTimeoutSelect.value = defaults.sessionTimeout;
    if (defaultDocStyleSelect) defaultDocStyleSelect.value = defaults.defaultRedactionStyle;
    if (defaultDocStampInput) defaultDocStampInput.value = defaults.defaultStampText;
    if (ocrLangSelect) ocrLangSelect.value = defaults.ocrLanguage;
    if (docOcrLangSelect) docOcrLangSelect.value = defaults.ocrLanguage;
    if (maxVisibleCharsInput) maxVisibleCharsInput.value = String(defaults.maxVisibleChars);
    if (maxNodeCharsInput) maxNodeCharsInput.value = String(defaults.maxNodeChars);
    if (thresholdCategorySelect && thresholdValueSelect) {
      const selectedCat = (thresholdCategorySelect.value as FindingCategory) || "email";
      // eslint-disable-next-line security/detect-object-injection
      const val = defaults.confidenceThresholds?.[selectedCat] ?? 0.7;
      thresholdValueSelect.value = val.toFixed(2);
    }

    speakAnnouncement(t(defaults.language, "speech_settings_reset"), defaults);
  });

  const clearAuditDialog = document.getElementById("clear-audit-dialog") as HTMLDialogElement | null;
  const clearAuditConfirm = document.getElementById("clear-audit-confirm") as HTMLButtonElement | null;
  const clearAuditBtn = document.getElementById("clear-audit-btn") as HTMLButtonElement | null;
  const sendAuditAdminBtn = document.getElementById("send-audit-admin-btn") as HTMLButtonElement | null;
  const auditAdminStatus = document.getElementById("audit-admin-status") as HTMLParagraphElement | null;

  // V7: paired installs can view/send the audit log but not delete it;
  // unpaired installs can delete it and send-to-admin stays greyed out.
  // No administrator email is stored client-side (pairing state carries
  // only organisation/seat ids), so sending = signed export download plus
  // a plain instruction to attach the files to an email. Nothing is ever
  // sent automatically.
  async function currentAuditAccess(): Promise<AuditAccess> {
    const [pairing, enrollment] = await Promise.all([
      loadPairingState(),
      loadManagementEnrollment(),
    ]);
    return auditAccessForPairingStatus(
      pairing.status,
      enrollment?.management_mode === "MANAGE",
    );
  }

  async function refreshAuditAccessControls(): Promise<void> {
    try {
      const access = await currentAuditAccess();
      if (clearAuditBtn) {
        clearAuditBtn.disabled = !access.canDelete;
        clearAuditBtn.title = access.canDelete
          ? ""
          : t(currentLang, "audit_paired_delete_locked");
      }
      if (sendAuditAdminBtn) {
        sendAuditAdminBtn.disabled = !access.canSendToAdmin;
        sendAuditAdminBtn.title = access.canSendToAdmin
          ? ""
          : t(currentLang, "audit_send_admin_unpaired");
      }
      if (auditAdminStatus && !auditAdminStatus.dataset.instruction) {
        auditAdminStatus.textContent = access.paired
          ? t(currentLang, "audit_paired_delete_locked")
          : t(currentLang, "audit_send_admin_unpaired");
      }
    } catch {
      // Leave the shipped defaults (send disabled) if state cannot be read;
      // the click handlers below re-check pairing before acting.
    }
  }

  void refreshAuditAccessControls();

  clearAuditConfirm?.addEventListener("click", async () => {
    clearAuditDialog?.close();
    const current = await loadSettings();
    // Re-check at click time: a paired install must not delete the log
    // even if the button was enabled before pairing completed.
    if (!(await clearAuditLogIfAllowed(await currentAuditAccess()))) {
      speakAnnouncement(t(current.language, "audit_paired_delete_locked"), current);
      await refreshAuditAccessControls();
      return;
    }
    await refreshReviewTelemetry();
    speakAnnouncement(t(current.language, "audit_cleared"), current);
  });

  sendAuditAdminBtn?.addEventListener("click", () => {
    void (async () => {
      if (!(await currentAuditAccess()).canSendToAdmin) {
        await refreshAuditAccessControls();
        return;
      }
      if (!(await requestExportVerification("audit"))) return;
      await sendMessage({ type: "POPUP_EXPORT_AUDIT", requestId: requestId() });
      if (auditAdminStatus) {
        auditAdminStatus.dataset.instruction = "1";
        auditAdminStatus.textContent = t(currentLang, "audit_send_admin_instruction");
      }
    })();
  });

  document.getElementById("review-export-audit-btn")?.addEventListener("click", () => {
    void (async () => {
      if (!(await requestExportVerification("audit"))) return;
      await sendMessage({ type: "POPUP_EXPORT_AUDIT", requestId: requestId() });
    })();
  });

  // ---------- Notifications & Account Settings ----------
  const notificationsToggle = document.getElementById("notifications-toggle") as HTMLInputElement | null;
  const notificationsStatus = document.getElementById("notifications-status") as HTMLParagraphElement | null;
  const notifyToastToggle = document.getElementById("notify-toast-toggle") as HTMLInputElement | null;
  const notifyBadgeToggle = document.getElementById("notify-badge-toggle") as HTMLInputElement | null;
  const notifySoundToggle = document.getElementById("notify-sound-toggle") as HTMLInputElement | null;
  const notifyFindingsToggle = document.getElementById("notify-findings-toggle") as HTMLInputElement | null;
  const notifyPasteToggle = document.getElementById("notify-paste-toggle") as HTMLInputElement | null;
  const notifyPolicyToggle = document.getElementById("notify-policy-toggle") as HTMLInputElement | null;
  const notifyRedactToggle = document.getElementById("notify-redact-toggle") as HTMLInputElement | null;
  const notifyPrivacySelect = document.getElementById("notify-privacy-select") as HTMLSelectElement | null;

  const currentPrefs = settings.notificationPrefs ?? DEFAULT_NOTIFICATION_PREFS;

  if (notificationsToggle) {
    notificationsToggle.checked = settings.notificationsEnabled;
    notificationsToggle.setAttribute("aria-checked", notificationsToggle.checked ? "true" : "false");
  }
  if (notifyToastToggle) {
    notifyToastToggle.checked = currentPrefs.toastEnabled;
    notifyToastToggle.setAttribute("aria-checked", notifyToastToggle.checked ? "true" : "false");
  }
  if (notifyBadgeToggle) {
    notifyBadgeToggle.checked = currentPrefs.badgeEnabled;
    notifyBadgeToggle.setAttribute("aria-checked", notifyBadgeToggle.checked ? "true" : "false");
  }
  if (notifySoundToggle) {
    notifySoundToggle.checked = currentPrefs.soundEnabled;
    notifySoundToggle.setAttribute("aria-checked", notifySoundToggle.checked ? "true" : "false");
  }
  if (notifyFindingsToggle) {
    notifyFindingsToggle.checked = currentPrefs.notifyCriticalFindings;
    notifyFindingsToggle.setAttribute("aria-checked", notifyFindingsToggle.checked ? "true" : "false");
  }
  if (notifyPasteToggle) {
    notifyPasteToggle.checked = currentPrefs.notifyPasteInterception;
    notifyPasteToggle.setAttribute("aria-checked", notifyPasteToggle.checked ? "true" : "false");
  }
  if (notifyPolicyToggle) {
    notifyPolicyToggle.checked = currentPrefs.notifyPolicyChanges;
    notifyPolicyToggle.setAttribute("aria-checked", notifyPolicyToggle.checked ? "true" : "false");
  }
  if (notifyRedactToggle) {
    notifyRedactToggle.checked = currentPrefs.notifyRedactionComplete;
    notifyRedactToggle.setAttribute("aria-checked", notifyRedactToggle.checked ? "true" : "false");
  }
  if (notifyPrivacySelect) {
    notifyPrivacySelect.value = currentPrefs.privacyMode;
  }

  const syncNotificationPrefs = () => {
    const updatedPrefs: NotificationPreferences = {
      systemEnabled: notificationsToggle ? notificationsToggle.checked : false,
      toastEnabled: notifyToastToggle ? notifyToastToggle.checked : true,
      badgeEnabled: notifyBadgeToggle ? notifyBadgeToggle.checked : true,
      soundEnabled: notifySoundToggle ? notifySoundToggle.checked : false,
      notifyCriticalFindings: notifyFindingsToggle ? notifyFindingsToggle.checked : true,
      notifyPasteInterception: notifyPasteToggle ? notifyPasteToggle.checked : true,
      notifyPolicyChanges: notifyPolicyToggle ? notifyPolicyToggle.checked : true,
      notifyRedactionComplete: notifyRedactToggle ? notifyRedactToggle.checked : true,
      privacyMode: notifyPrivacySelect && isNotificationPrivacyMode(notifyPrivacySelect.value) ? notifyPrivacySelect.value : "detailed",
    };

    void chrome.runtime.sendMessage({
      type: "POPUP_SET_NOTIFICATION_PREFS",
      requestId: requestId(),
      prefs: updatedPrefs,
    });
  };

  if (notificationsToggle) {
    notificationsToggle.addEventListener("change", () => {
      notificationsToggle.setAttribute("aria-checked", notificationsToggle.checked ? "true" : "false");
      void chrome.runtime.sendMessage({
        type: "POPUP_SET_NOTIFICATIONS",
        requestId: requestId(),
        enabled: notificationsToggle.checked,
      });
    });
  }

  [notifyToastToggle, notifyBadgeToggle, notifySoundToggle, notifyFindingsToggle, notifyPasteToggle, notifyPolicyToggle, notifyRedactToggle].forEach((toggle) => {
    toggle?.addEventListener("change", () => {
      toggle.setAttribute("aria-checked", toggle.checked ? "true" : "false");
      syncNotificationPrefs();
    });
  });

  notifyPrivacySelect?.addEventListener("change", () => {
    syncNotificationPrefs();
  });

  const originInput = document.getElementById("gateway-origin-input") as HTMLInputElement | null;
  const keyInput = document.getElementById("gateway-key-input") as HTMLInputElement | null;
  const planSelectRow = document.getElementById("account-plan-select-row");
  const planSelect = document.getElementById("account-plan-select") as HTMLSelectElement | null;
  const saveBtn = document.getElementById("account-save-btn") as HTMLButtonElement | null;
  const purchaseBtn = document.getElementById("account-purchase-btn") as HTMLButtonElement | null;
  const portalBtn = document.getElementById("account-portal-btn") as HTMLButtonElement | null;
  const accountStatus = document.getElementById("account-status") as HTMLParagraphElement | null;
  
  const accountIdentity = document.getElementById("account-identity");
  const accountEmail = document.getElementById("account-email") as HTMLParagraphElement | null;
  const accountOrg = document.getElementById("account-org") as HTMLParagraphElement | null;
  const accountRole = document.getElementById("account-role") as HTMLParagraphElement | null;
  const accountPlan = document.getElementById("account-plan") as HTMLParagraphElement | null;
  const accountManagedNote = document.getElementById("account-managed-note");
  const orgSettings = document.getElementById("org-settings");
  const orgSettingsWall = document.getElementById("org-settings-wall");

  const ROLE_LABEL_KEYS = {
    owner: "account_role_owner",
    admin: "account_role_admin",
    member: "account_role_member",
    viewer: "account_role_viewer",
  } as const;
  const TIER_LABEL_KEYS = {
    free: "account_plan_free",
    pro: "account_plan_pro",
    enterprise: "account_plan_enterprise",
  } as const;

  /**
   * Render the account surface for the current identity.
   *
   * Three states, chosen once here so every element agrees:
   *   signed out  → nothing shown; the connect button is the only affordance
   *   admin/owner → identity, subscription, and the editable settings form
   *   member      → identity, subscription, and the wall
   *
   * `canManage` arrives already re-derived in `shared/account.ts` from the
   * server-verified role. It is deliberately not recomputed here, and the worker
   * refuses the save regardless — this only decides what is on screen.
   */
  function renderAccountView(view: AccountView | undefined | null): void {
    // Language is read from the same source every other renderer uses. The account
    // surface must not fall back to English just because it renders before
    // `initPopup` has finished loading settings.
    const language = accountLanguage();
    const connected = view?.connected === true;

    if (accountIdentity) accountIdentity.hidden = !connected;
    if (accountEmail) accountEmail.textContent = connected ? (view?.userEmail ?? "—") : "";

    if (accountOrg) {
      // tenantName is server text, so it is assigned as textContent and never
      // interpolated into markup.
      accountOrg.textContent = connected ? (view?.tenantName ?? view?.tenantId ?? "—") : "";
    }

    if (accountRole) {
      const role = view?.role ?? null;
      accountRole.textContent = connected
        // eslint-disable-next-line security/detect-object-injection
        ? t(language, role ? ROLE_LABEL_KEYS[role] : "account_role_unknown")
        : "";
    }

    if (accountPlan) {
      accountPlan.textContent = connected ? t(language, TIER_LABEL_KEYS[view?.tier ?? "free"]) : "";
    }

    const canManage = connected && view?.canManage === true;
    // Item 8: Buy/Manage billing reachable for every linked account
    // (including non-admins); console links only when linked/paired.
    const billing = billingVisibility({ connected, paired: lastPaired });
    if (purchaseBtn) purchaseBtn.hidden = !billing.purchase;
    if (portalBtn) portalBtn.hidden = !billing.portal;
    if (planSelectRow) planSelectRow.hidden = !billing.purchase;
    for (const linkId of ["office-console-link", "office-billing-link"]) {
      const link = document.getElementById(linkId) as HTMLElement | null;
      if (link) link.hidden = !billing.consoleLinks;
    }
    if (orgSettings) orgSettings.hidden = !canManage;
    if (orgSettingsWall) orgSettingsWall.hidden = !connected || canManage;
    if (accountManagedNote) accountManagedNote.hidden = !canManage;

    lastAccountView = connected && view ? view : null;
    syncProfilePopoverSummary();
  }
  renderAccountView(null);

  purchaseBtn?.addEventListener("click", () => {
    const selectedPlan = planSelect?.value?.trim() || "starter";
    if (accountStatus) {
      void (async () => {
        const current = await loadSettings();
        accountStatus.textContent = t(current.language, "opening_stripe");
      })();
    }
    void chrome.runtime.sendMessage({
      type: "POPUP_ACCOUNT_PURCHASE",
      requestId: requestId(),
      planId: selectedPlan,
    });
  });

  portalBtn?.addEventListener("click", () => {
    if (accountStatus) {
      void (async () => {
        const current = await loadSettings();
        accountStatus.textContent = t(current.language, "opening_billing_portal");
      })();
    }
    void chrome.runtime.sendMessage({
      type: "POPUP_ACCOUNT_PORTAL",
      requestId: requestId(),
    });
  });

  saveBtn?.addEventListener("click", () => {
    if (!originInput || !keyInput || !accountStatus) return;
    const gatewayOrigin = originInput.value.trim().replace(/\/+$/, "");
    const apiKey = keyInput.value.trim();
    if (!/^https:\/\/[^/]+$/.test(gatewayOrigin)) {
      accountStatus.textContent = t(currentLang, "residue_266");
      return;
    }
    if (!/^gw_(live|test)_[A-Za-z0-9]{8,}$/.test(apiKey)) {
      accountStatus.textContent = t(currentLang, "residue_247");
      return;
    }
    accountStatus.textContent = t(currentLang, "residue_281");
    void chrome.runtime.sendMessage({
      type: "POPUP_ACCOUNT_SAVE",
      requestId: requestId(),
      gatewayOrigin,
      apiKey,
    });
  });

  const accountClearBtn = document.getElementById("account-clear-btn") as HTMLButtonElement | null;
  accountClearBtn?.addEventListener("click", () => {
    if (accountStatus) accountStatus.textContent = t(currentLang, "residue_260");
    void chrome.runtime.sendMessage({
      type: "POPUP_ACCOUNT_CLEAR",
      requestId: requestId(),
    });
  });

  // ---------- Office Manager Pairing Controls (Single-Entry) ----------
  const officePairBtn = document.getElementById("office-pair-btn") as HTMLButtonElement | null;
  const officePairingEmailInput = document.getElementById("office-pairing-email-input") as HTMLInputElement | null;
  const officePairingInput = document.getElementById("office-pairing-input") as HTMLInputElement | null;
  const officeManagerStatus = document.getElementById("office-manager-status");
  const officeBrowserBinding = document.getElementById("office-browser-binding");
  const officeAdminLockNotice = document.getElementById("office-admin-lock-notice") as HTMLElement | null;
  const officeRecheckBillingBtn = document.getElementById("office-recheck-billing-btn") as HTMLButtonElement | null;
  const pairingConsentDialog = document.getElementById("pairing-consent-dialog") as HTMLDialogElement | null;
  const pairingConsentCancel = document.getElementById("pairing-consent-cancel") as HTMLButtonElement | null;
  const pairingConsentConfirm = document.getElementById("pairing-consent-confirm") as HTMLButtonElement | null;
  const pairingConflictDialog = document.getElementById("pairing-conflict-dialog") as HTMLDialogElement | null;
  const pairingConflictDesc = document.getElementById("pairing-conflict-desc");
  const pairingConflictConfirm = document.getElementById("pairing-conflict-confirm") as HTMLButtonElement | null;

  async function checkOfficeManagerPairingStatus() {
    void refreshAuditAccessControls();
    const detected = detectBrowserFamily();
    const profileSignoutBtn = document.getElementById("profile-signout-btn") as HTMLButtonElement | null;
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const [stored, pairingState] = await Promise.all([
        chrome.storage.local.get([
          "gw_applied_managed_policy",
          "gw_management_enrollment",
        ]) as Promise<{
          gw_applied_managed_policy?: { organization_name?: string; organization_id?: string; policy_version?: number };
          gw_management_enrollment?: {
            organization_name?: string;
            organization_id?: string;
            browser_family?: string;
            subscription_lapsed?: boolean;
          };
        }>,
        loadPairingState(),
      ]);
      const managedPolicy = stored.gw_applied_managed_policy;
      const enrollment = stored.gw_management_enrollment;
      const isManaged = Boolean(
        managedPolicy ||
        (enrollment && enrollment.organization_id) ||
        pairingState.status === "paired" ||
        pairingState.status === "paired_offline",
      );

      if (officeBrowserBinding) {
        if (isManaged && enrollment?.subscription_lapsed) {
          officeBrowserBinding.textContent = `Host: ${detected.displayName} · Subscription lapsed (policy locked locally)`;
        } else if (isManaged) {
          officeBrowserBinding.textContent = `Host: ${detected.displayName} · 1 active instance bound (1 user = 1 seat)`;
        } else {
          officeBrowserBinding.textContent = `Host: ${detected.displayName} · Unpaired (1 instance per browser family)`;
        }
      }

      lastPaired = isManaged;
      syncProfilePopoverSummary();

      if (isManaged) {
        const orgName =
          managedPolicy?.organization_name ||
          enrollment?.organization_name ||
          enrollment?.organization_id ||
          pairingState.organisation_name ||
          pairingState.organisation_id ||
          "Organization";
        const ver = managedPolicy?.policy_version || 1;
        if (officeManagerStatus) {
          officeManagerStatus.textContent = t(currentLang, "office_status_managed", { org: orgName, ver });
          officeManagerStatus.style.color = "var(--gw-emerald, #10b981)";
        }
        // Admin-locked post-pairing: hide pairing inputs & any user-facing unpair controls.
        if (officeManagerForm) officeManagerForm.hidden = true;
        if (officePairStartBtn) officePairStartBtn.hidden = true;
        if (officeAdminLockNotice) officeAdminLockNotice.hidden = false;
        if (officeRecheckBillingBtn) officeRecheckBillingBtn.hidden = !enrollment?.subscription_lapsed;
        return;
      }
    } else if (officeBrowserBinding) {
      officeBrowserBinding.textContent = `Host: ${detected.displayName} · Unpaired (1 instance per browser family)`;
    }
    lastPaired = false;
    syncProfilePopoverSummary();
    if (officeAdminLockNotice) officeAdminLockNotice.hidden = true;
    if (officeRecheckBillingBtn) officeRecheckBillingBtn.hidden = true;
    if (officePairStartBtn && officeManagerForm?.hidden) {
      officePairStartBtn.hidden = false;
    }
    if (officeManagerStatus) {
      officeManagerStatus.textContent = t(currentLang, "office_status_local");
      officeManagerStatus.style.color = "inherit";
    }
    if (officePairingEmailInput) {
      officePairingEmailInput.style.display = "block";
      officePairingEmailInput.disabled = false;
    }
    if (officePairingInput) {
      officePairingInput.style.display = "block";
      officePairingInput.disabled = false;
    }
    if (officePairBtn) {
      officePairBtn.style.display = "inline-block";
      officePairBtn.disabled = false;
    }
  }

  officeRecheckBillingBtn?.addEventListener("click", () => {
    if (officeManagerStatus) {
      officeManagerStatus.textContent = t(currentLang, "rechecking_subscription");
      officeManagerStatus.style.color = "inherit";
    }
    void sendMessage({
      type: "POPUP_MANAGEMENT_CHECK_RECOVERY",
      requestId: requestId(),
    }).catch(() => {});
  });

  // Pair Extension is a deliberate step inside Office Manager Coordination:
  // the form stays hidden until the user clicks Pair Extension here.
  const officePairStartBtn = document.getElementById("office-pair-start-btn") as HTMLButtonElement | null;
  const officeManagerForm = document.getElementById("office-manager-form") as HTMLDivElement | null;
  officePairStartBtn?.addEventListener("click", () => {
    if (officeManagerForm) officeManagerForm.hidden = false;
    if (officePairStartBtn) officePairStartBtn.hidden = true;
    (officePairingEmailInput ?? officePairingInput)?.focus();
  });

  void checkOfficeManagerPairingStatus();

  async function validateOfficePairingPreconditions(): Promise<{ code: string } | null> {
    if (!isTrustedPolicyPublicKeyConfigured()) {
      if (officeManagerStatus) {
        officeManagerStatus.textContent = t(currentLang, "office_err_managed_not_set_up");
        officeManagerStatus.style.color = "var(--gw-crimson, #ef4444)";
      }
      return null;
    }

    const code = officePairingInput?.value.trim() ?? "";
    if (!isValidEightDigitPairingCode(code)) {
      if (officeManagerStatus) {
        officeManagerStatus.textContent = t(currentLang, "office_err_invalid_code");
        officeManagerStatus.style.color = "var(--gw-crimson, #ef4444)";
      }
      return null;
    }

    return { code };
  }

  async function executeOfficePairing(confirmReplace: boolean): Promise<void> {
    const validated = await validateOfficePairingPreconditions();
    if (!validated) return;
    const { code } = validated;

    if (officeManagerStatus) {
      officeManagerStatus.textContent = t(currentLang, "office_connecting");
      officeManagerStatus.style.color = "var(--gw-cobalt, #2563eb)";
    }

    try {
      const detected = detectBrowserFamily();
      const emailVal = officePairingEmailInput?.value.trim().toLowerCase() ?? "";
      const result = await redeemSupabasePairingCode({
        code,
        ...(emailVal ? { email: emailVal } : {}),
        ...(confirmReplace ? { confirmReplace: true } : {}),
      });

      if (result.conflict) {
        if (pairingConflictDesc) {
          pairingConflictDesc.textContent =
            result.error || buildDuplicateBrowserConflictMessage(detected.family);
        }
        if (officeManagerStatus) {
          officeManagerStatus.textContent =
            result.error || buildDuplicateBrowserConflictMessage(detected.family);
          officeManagerStatus.style.color = "var(--gw-amber, #f59e0b)";
        }
        pairingConflictDialog?.showModal();
        return;
      }

      if (!result.ok) {
        throw new Error(result.error || "That code could not be accepted. Check the code and try again, or ask your administrator for a new one.");
      }

      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          await chrome.runtime.sendMessage({
            type: "SUPABASE_PAIR_STATUS",
            requestId: requestId(),
          });
        }
      } catch {
        // Ignore messaging error if service worker is inactive
      }
      await checkOfficeManagerPairingStatus();
      await refreshProtectionStatus();
    } catch (err: unknown) {
      if (officeManagerStatus) {
        const detail = err instanceof Error ? err.message : "the connection was refused";
        officeManagerStatus.textContent = t(currentLang, "office_err_unreachable", { detail });
        officeManagerStatus.style.color = "var(--gw-crimson, #ef4444)";
      }
    }
  }

  officePairBtn?.addEventListener("click", async () => {
    const validated = await validateOfficePairingPreconditions();
    if (!validated) return;
    if (pairingConsentDialog && typeof pairingConsentDialog.showModal === "function") {
      pairingConsentDialog.showModal();
      pairingConsentCancel?.focus();
    } else {
      void executeOfficePairing(false);
    }
  });

  pairingConsentCancel?.addEventListener("click", () => {
    pairingConsentDialog?.close();
    officePairBtn?.focus();
  });

  pairingConsentConfirm?.addEventListener("click", () => {
    pairingConsentDialog?.close();
    void executeOfficePairing(false);
  });

  pairingConflictConfirm?.addEventListener("click", () => {
    pairingConflictDialog?.close();
    void executeOfficePairing(true);
  });

  // ---------- Redaction Wizard & Custom Rules Controller ----------
  const openWizardBtn = document.getElementById("open-wizard-btn-2") as HTMLButtonElement | null;
  const openWizardExamplesBtn = document.getElementById("open-wizard-examples-btn") as HTMLButtonElement | null;
  const ruleBuilderPanel = document.getElementById("rule-builder-panel") as HTMLDivElement | null;
  const wizardStepsPanel = document.getElementById("wizard-steps-panel") as HTMLDivElement | null;
  const rbOpenWizardBtn = document.getElementById("rb-open-wizard-btn") as HTMLButtonElement | null;
  const wizardOpenRuleBuilderBtn = document.getElementById("wizard-open-rule-builder-btn") as HTMLButtonElement | null;
  const customPatternsList = document.getElementById("custom-patterns-list") as HTMLUListElement | null;
  const noCustomPatterns = document.getElementById("no-custom-patterns") as HTMLParagraphElement | null;
  const exportCustomRulesBtn = document.getElementById("export-custom-rules-btn") as HTMLButtonElement | null;
  const importCustomRulesBtn = document.getElementById("import-custom-rules-btn") as HTMLButtonElement | null;
  const importCustomRulesFile = document.getElementById("import-custom-rules-file") as HTMLInputElement | null;

  const wizardDialog = document.getElementById("wizard-dialog") as HTMLDialogElement | null;
  const wizardStep1 = document.getElementById("wizard-step-1") as HTMLDivElement | null;
  const wizardStep2 = document.getElementById("wizard-step-2") as HTMLDivElement | null;
  const wizardStep3 = document.getElementById("wizard-step-3") as HTMLDivElement | null;
  const wizardStep4 = document.getElementById("wizard-step-4") as HTMLDivElement | null;

  const wizardPosInput = document.getElementById("wizard-pos-input") as HTMLTextAreaElement | null;
  const wizardNegInput = document.getElementById("wizard-neg-input") as HTMLTextAreaElement | null;
  const wizardFileInput = document.getElementById("wizard-file-input") as HTMLInputElement | null;
  const wizardImportFileBtn = document.getElementById("wizard-import-file-btn") as HTMLButtonElement | null;
  const wizardImportStatus = document.getElementById("wizard-import-status") as HTMLSpanElement | null;
  const wizardCancel1 = document.getElementById("wizard-cancel-1") as HTMLButtonElement | null;
  const wizardAnalyzeBtn = document.getElementById("wizard-analyze-btn") as HTMLButtonElement | null;

  const wizardProposalsContainer = document.getElementById("wizard-proposals-container") as HTMLDivElement | null;
  const wizardBack2 = document.getElementById("wizard-back-2") as HTMLButtonElement | null;
  const wizardNext2 = document.getElementById("wizard-next-2") as HTMLButtonElement | null;

  const wizardRegexInput = document.getElementById("wizard-regex-input") as HTMLInputElement | null;
  const wizardTestSample = document.getElementById("wizard-test-sample") as HTMLTextAreaElement | null;
  const wizardTestResultsBox = document.getElementById("wizard-test-results-box") as HTMLDivElement | null;
  const wizardBack3 = document.getElementById("wizard-back-3") as HTMLButtonElement | null;
  const wizardNext3 = document.getElementById("wizard-next-3") as HTMLButtonElement | null;

  const wizardRuleName = document.getElementById("wizard-rule-name") as HTMLInputElement | null;
  const wizardRuleCategory = document.getElementById("wizard-rule-category") as HTMLSelectElement | null;
  const wizardRuleConfidence = document.getElementById("wizard-rule-confidence") as HTMLInputElement | null;
  const wizardRuleCues = document.getElementById("wizard-rule-cues") as HTMLInputElement | null;
  const wizardRuleGroup = document.getElementById("wizard-rule-group") as HTMLInputElement | null;
  const wizardRuleMinLen = document.getElementById("wizard-rule-min-len") as HTMLInputElement | null;
  const wizardRuleMaxLen = document.getElementById("wizard-rule-max-len") as HTMLInputElement | null;
  const wizardBack4 = document.getElementById("wizard-back-4") as HTMLButtonElement | null;
  const wizardSaveBtn = document.getElementById("wizard-save-btn") as HTMLButtonElement | null;

  const contribConsentDialog = document.getElementById("contrib-consent-dialog") as HTMLDialogElement | null;
  const contribConsentCheckbox = document.getElementById("contrib-consent-checkbox") as HTMLInputElement | null;
  const contribCancelBtn = document.getElementById("contrib-cancel-btn") as HTMLButtonElement | null;
  const contribConfirmBtn = document.getElementById("contrib-confirm-btn") as HTMLButtonElement | null;

  let currentProposals: WizardAnalysis[] = [];
  let selectedProposalIndex = 0;
  let wizardAnalyzeTimer: ReturnType<typeof setTimeout> | null = null;
  const setWizardAnalyzePending = (pending: boolean): void => {
    if (wizardAnalyzeBtn) {
      wizardAnalyzeBtn.disabled = pending;
      wizardAnalyzeBtn.textContent = pending
        ? t(currentLang, "wizard_analyzing")
        : t(currentLang, "wizard_analyze_btn");
    }
    if (!pending && wizardAnalyzeTimer) {
      clearTimeout(wizardAnalyzeTimer);
      wizardAnalyzeTimer = null;
    }
  };
  let contributeTargetPatternId: string | null = null;

  function showWizardStep(step: 1 | 2 | 3 | 4) {
    if (!wizardStep1 || !wizardStep2 || !wizardStep3 || !wizardStep4) return;
    wizardStep1.hidden = step !== 1;
    wizardStep2.hidden = step !== 2;
    wizardStep3.hidden = step !== 3;
    wizardStep4.hidden = step !== 4;
  }

  /**
   * B3: the dialog holds two tools — the plain-language rule builder and
   * the 4-step Logic Wizard. Exactly one panel is visible, chosen by the
   * button the user clicked; each panel carries a switch to the other so
   * neither tool is reachable only by knowing it exists.
   */
  function showWizardDialogMode(mode: "builder" | "wizard"): void {
    if (ruleBuilderPanel) ruleBuilderPanel.hidden = mode !== "builder";
    if (wizardStepsPanel) wizardStepsPanel.hidden = mode !== "wizard";
    if (mode === "wizard") showWizardStep(1);
  }

  const wizardStep1Error = document.getElementById("wizard-step1-error") as HTMLParagraphElement | null;
  const wizardStep4Error = document.getElementById("wizard-step4-error") as HTMLParagraphElement | null;

  // ---------- Item 4: Persisted Protection Accordions + Item 2 Dictionary Status & Scan for Names ----------
  const ACCORDION_STATE_KEY = "protectionAccordionState";
  const accordions = Array.from(document.querySelectorAll<HTMLDetailsElement>("details.protection-accordion"));
  if (accordions.length > 0) {
    void (async () => {
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          const raw = await chrome.storage.local.get(ACCORDION_STATE_KEY);
          // eslint-disable-next-line security/detect-object-injection
          const saved = raw[ACCORDION_STATE_KEY] as Record<string, boolean> | undefined;
          if (saved && typeof saved === "object") {
            for (const det of accordions) {
              const key = det.dataset.accordionKey;
              // eslint-disable-next-line security/detect-object-injection
              if (key && typeof saved[key] === "boolean") {
                // eslint-disable-next-line security/detect-object-injection
                det.open = saved[key];
                const sum = det.querySelector("summary");
                if (sum) sum.setAttribute("aria-expanded", det.open ? "true" : "false");
              }
            }
          }
        }
      } catch {
        // Default collapsed
      }
    })();

    for (const det of accordions) {
      det.addEventListener("toggle", () => {
        const sum = det.querySelector("summary");
        if (sum) sum.setAttribute("aria-expanded", det.open ? "true" : "false");
        const state: Record<string, boolean> = {};
        for (const a of accordions) {
          if (a.dataset.accordionKey) state[a.dataset.accordionKey] = a.open;
        }
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          void chrome.storage.local.set({ [ACCORDION_STATE_KEY]: state }).catch(() => undefined);
        }
      });
    }
  }

  // Loud dictionary failure indicator (Item 2): never fail silently if name dictionary failed
  const dictWarningEl = document.getElementById("dictionary-status-warning");
  const dictWarningTextEl = document.getElementById("dictionary-status-warning-text");
  if (dictWarningEl && typeof chrome !== "undefined" && chrome.storage?.local) {
    void (async () => {
      try {
        const raw = await chrome.storage.local.get(DICTIONARY_STATUS_STORAGE_KEY);
        // eslint-disable-next-line security/detect-object-injection
        const rec = raw[DICTIONARY_STATUS_STORAGE_KEY] as { status?: string; error?: string } | undefined;
        if (rec?.status === "failed") {
          dictWarningEl.hidden = false;
          if (dictWarningTextEl) {
            dictWarningTextEl.textContent = `Name dictionary unavailable — names may be missed.${rec.error ? ` (${rec.error})` : ""}`;
          }
        } else {
          dictWarningEl.hidden = true;
        }
      } catch {
        // Ignore transient storage errors
      }
    })();
  }

  // Clicking the compact coverage badge opens Stats & Coverage Details in Settings -> About & Diagnostics
  document.getElementById("protection-compact-coverage")?.addEventListener("click", () => {
    switchTab("settings");
    switchSettingsPage("about");
    document.getElementById("tab-scan-status")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  // Focused second pass: "Scan for Names" button + candidate review list with promote (Item 2)
  const scanForNamesBtn = document.getElementById("scan-for-names-btn") as HTMLButtonElement | null;
  const scanForNamesPanel = document.getElementById("scan-for-names-results");
  const scanForNamesList = document.getElementById("scan-for-names-list");
  document.getElementById("scan-for-names-dismiss-btn")?.addEventListener("click", () => {
    clearSecondPassPanel();
  });

  scanForNamesBtn?.addEventListener("click", () => {
    void (async () => {
      try {
        const pinnedId = lastState?.pinnedTarget?.pinnedTabId;
        let tabId: number | undefined = typeof pinnedId === "number" ? pinnedId : undefined;
        if (typeof tabId !== "number") {
          const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
          tabId = tabs?.[0]?.id;
        }
        if (typeof tabId !== "number") return;
        const resp = (await chrome.tabs.sendMessage(tabId, { type: "SCAN_FOR_NAMES_PASS" }, { frameId: 0 })) as
          | {
              ok?: boolean;
              sessionId?: string;
              candidates?: Array<{
                candidateId?: string;
                value: string;
                tier: number;
                confidence: number;
                source: string;
                contextSnippet?: string;
                start: number;
                end: number;
              }>;
              dictionaryReady?: boolean;
              error?: string;
            }
          | undefined;
        const statusEl = document.getElementById("status");
        const summaryEl = document.getElementById("scan-summary");
        if (summaryEl) summaryEl.hidden = false;
        if (!resp?.ok) {
          if (statusEl) statusEl.textContent = resp?.error ?? "Run a page scan first, then click Scan for Names.";
          clearSecondPassPanel();
          return;
        }
        const candidateSessionId = typeof resp.sessionId === "string" ? resp.sessionId : null;
        const candidates = resp.candidates ?? [];
        const count = candidates.length;
        if (statusEl) {
          statusEl.textContent =
            count > 0
              ? `Scan for Names found ${count} additional review candidate${count === 1 ? "" : "s"}.`
              : "Scan for Names found no additional name candidates.";
        }
        if (resp.dictionaryReady === false && dictWarningEl) {
          dictWarningEl.hidden = false;
        }
        if (scanForNamesPanel && scanForNamesList) {
          scanForNamesList.replaceChildren();
          if (count === 0) {
            clearSecondPassPanel();
          } else {
            secondPassSessionId = candidateSessionId;
            scanForNamesPanel.dataset.sessionId = candidateSessionId ?? "";
            const panelTitle = document.getElementById("scan-for-names-title");
            if (panelTitle) panelTitle.textContent = t(currentLang, "residue_251");
            scanForNamesPanel.hidden = false;
            const targetTabId = tabId;
            for (const cand of candidates.slice(0, 40)) {
              const li = document.createElement("li");
              li.className = "name-review-item";
              const meta = document.createElement("div");
              meta.className = "name-review-item__meta";
              const title = document.createElement("strong");
              title.textContent =
                cand.source === "table-cell"
                  ? `${cand.value} · Table cell`
                  : `${cand.value} · Tier ${cand.tier}`;
              meta.appendChild(title);
              if (cand.contextSnippet) {
                const ctx = document.createElement("span");
                ctx.className = "footnote";
                ctx.textContent = cand.contextSnippet;
                meta.appendChild(ctx);
              }
              const promoteBtn = document.createElement("button");
              promoteBtn.type = "button";
              promoteBtn.className = "btn btn--primary btn--sm";
              promoteBtn.textContent = t(currentLang, "residue_248");
              promoteBtn.addEventListener("click", () => {
                if (secondPassSessionId !== candidateSessionId) {
                  clearSecondPassPanel();
                  return;
                }
                promoteBtn.disabled = true;
                void (async () => {
                  try {
                    const promResp = (await chrome.tabs.sendMessage(
                      targetTabId,
                      {
                        type: "PROMOTE_NAME_CANDIDATE",
                        sessionId: candidateSessionId,
                        ...(cand.candidateId ? { candidateId: cand.candidateId } : {}),
                        start: cand.start,
                        end: cand.end,
                        confidence: cand.confidence,
                      },
                      { frameId: 0 }
                    )) as { ok?: boolean } | undefined;
                    if (promResp?.ok) {
                      promoteBtn.textContent = t(currentLang, "residue_249");
                    } else {
                      promoteBtn.disabled = false;
                    }
                  } catch {
                    promoteBtn.disabled = false;
                  }
                })();
              });
              const menu = createFindingMenu({
                lang: currentLang,
                category: "possible_name",
                preview: cand.value,
                surface: "page",
                scopeKey: pageScopeKeyForUrl(lastState?.pinnedTarget?.url ?? currentWebTabUrl),
                getValue: async () => cand.value,
                onStatus: setFindingMenuStatus,
                onCreateProfile: openProfileCreation,
                onRuleSaved: () => void renderExceptionRules(),
              });
              li.append(meta, promoteBtn, menu);
              scanForNamesList.appendChild(li);
            }
          }
        }
      } catch {
        const statusEl = document.getElementById("status");
        if (statusEl) statusEl.textContent = t(currentLang, "residue_277");
      }
    })();
  });


  // Focused second pass: page-level "Scan for Medical Terms" (V4), mirroring
  // Scan for Names above and the document-studio button. Candidates land in
  // the same review panel; Add & Mask promotes one into the session findings.
  const scanForMedicalBtn = document.getElementById("scan-for-medical-btn") as HTMLButtonElement | null;
  scanForMedicalBtn?.addEventListener("click", () => {
    void (async () => {
      try {
        const pinnedId = lastState?.pinnedTarget?.pinnedTabId;
        let tabId: number | undefined = typeof pinnedId === "number" ? pinnedId : undefined;
        if (typeof tabId !== "number") {
          const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
          tabId = tabs?.[0]?.id;
        }
        if (typeof tabId !== "number") return;
        const resp = (await chrome.tabs.sendMessage(tabId, { type: "SCAN_FOR_MEDICAL_TERMS_PASS" }, { frameId: 0 })) as
          | {
              ok?: boolean;
              sessionId?: string;
              candidates?: Array<{
                value: string;
                entityType?: string;
                confidence: number;
                contextSnippet?: string;
                start: number;
                end: number;
              }>;
              error?: string;
            }
          | undefined;
        const statusEl = document.getElementById("status");
        const summaryEl = document.getElementById("scan-summary");
        if (summaryEl) summaryEl.hidden = false;
        if (!resp?.ok) {
          if (statusEl) statusEl.textContent = resp?.error ?? "Run a page scan first, then click Scan for Medical Terms.";
          clearSecondPassPanel();
          return;
        }
        const candidateSessionId = typeof resp.sessionId === "string" ? resp.sessionId : null;
        const candidates = resp.candidates ?? [];
        const count = candidates.length;
        if (statusEl) {
          statusEl.textContent =
            count > 0
              ? `Scan for Medical Terms found ${count} additional review candidate${count === 1 ? "" : "s"}.`
              : "Scan for Medical Terms found no additional medical terms.";
        }
        if (scanForNamesPanel && scanForNamesList) {
          scanForNamesList.replaceChildren();
          if (count === 0) {
            clearSecondPassPanel();
          } else {
            secondPassSessionId = candidateSessionId;
            scanForNamesPanel.dataset.sessionId = candidateSessionId ?? "";
            const panelTitle = document.getElementById("scan-for-names-title");
            if (panelTitle) panelTitle.textContent = t(currentLang, "residue_250");
            scanForNamesPanel.hidden = false;
            const targetTabId = tabId;
            for (const cand of candidates.slice(0, 40)) {
              const li = document.createElement("li");
              li.className = "name-review-item";
              const meta = document.createElement("div");
              meta.className = "name-review-item__meta";
              const title = document.createElement("strong");
              title.textContent = `${cand.value} · Medical term`;
              meta.appendChild(title);
              if (cand.contextSnippet) {
                const ctx = document.createElement("span");
                ctx.className = "footnote";
                ctx.textContent = cand.contextSnippet;
                meta.appendChild(ctx);
              }
              const promoteBtn = document.createElement("button");
              promoteBtn.type = "button";
              promoteBtn.className = "btn btn--primary btn--sm";
              promoteBtn.textContent = t(currentLang, "residue_248");
              promoteBtn.addEventListener("click", () => {
                if (secondPassSessionId !== candidateSessionId) {
                  clearSecondPassPanel();
                  return;
                }
                promoteBtn.disabled = true;
                void (async () => {
                  try {
                    const promResp = (await chrome.tabs.sendMessage(
                      targetTabId,
                      {
                        type: "PROMOTE_MEDICAL_TERM_CANDIDATE",
                        sessionId: candidateSessionId,
                        start: cand.start,
                        end: cand.end,
                        confidence: cand.confidence,
                        entityType: cand.entityType,
                      },
                      { frameId: 0 }
                    )) as { ok?: boolean } | undefined;
                    if (promResp?.ok) {
                      promoteBtn.textContent = t(currentLang, "residue_249");
                    } else {
                      promoteBtn.disabled = false;
                    }
                  } catch {
                    promoteBtn.disabled = false;
                  }
                })();
              });
              const menu = createFindingMenu({
                lang: currentLang,
                category: "medical_record_number",
                preview: cand.value,
                surface: "page",
                scopeKey: pageScopeKeyForUrl(lastState?.pinnedTarget?.url ?? currentWebTabUrl),
                getValue: async () => {
                  try {
                    const resp = (await chrome.tabs.sendMessage(
                      targetTabId,
                      { type: "FINDING_ACTION_SPAN_VALUE", sessionId: candidateSessionId, start: cand.start, end: cand.end },
                      { frameId: 0 }
                    )) as { ok?: boolean; value?: string } | undefined;
                    return resp?.ok && typeof resp.value === "string" ? resp.value : null;
                  } catch {
                    return null;
                  }
                },
                onStatus: setFindingMenuStatus,
                onCreateProfile: openProfileCreation,
                onRuleSaved: () => void renderExceptionRules(),
              });
              li.append(meta, promoteBtn, menu);
              scanForNamesList.appendChild(li);
            }
          }
        }
      } catch {
        const statusEl = document.getElementById("status");
        if (statusEl) statusEl.textContent = t(currentLang, "residue_278");
      }
    })();
  });

  // ---------- Item 2: Local-Only Custom Name Profiles UI + schedule + toggle + default seed ----------
  const selectedProfilesBar = document.getElementById("selected-profiles-bar");
  const npNameInput = document.getElementById("np-name-input") as HTMLInputElement | null;
  const npModeSelect = document.getElementById("np-mode-select") as HTMLSelectElement | null;
  const npEntriesInput = document.getElementById("np-entries-input") as HTMLTextAreaElement | null;
  const npUrlTriggerInput = document.getElementById("np-url-trigger-input") as HTMLInputElement | null;
  const npEnabledToggle = document.getElementById("np-enabled-toggle") as HTMLInputElement | null;
  const npScheduleEnabled = document.getElementById("np-schedule-enabled") as HTMLInputElement | null;
  const npScheduleFields = document.getElementById("np-schedule-fields");
  const npStartHour = document.getElementById("np-start-hour") as HTMLInputElement | null;
  const npEndHour = document.getElementById("np-end-hour") as HTMLInputElement | null;
  const npIntervalMins = document.getElementById("np-interval-mins") as HTMLInputElement | null;
  const npSaveBtn = document.getElementById("np-save-btn") as HTMLButtonElement | null;
  const npCancelEditBtn = document.getElementById("np-cancel-edit-btn") as HTMLButtonElement | null;
  const npStatusEl = document.getElementById("np-status");
  const npListEl = document.getElementById("np-list");
  let editingProfileId: string | null = null;
  let didSeedDefaultProfile = false;

  npScheduleEnabled?.addEventListener("change", () => {
    if (npScheduleFields) npScheduleFields.hidden = !npScheduleEnabled.checked;
  });

  function resetProfileForm(): void {
    editingProfileId = null;
    if (npNameInput) npNameInput.value = "";
    if (npEntriesInput) npEntriesInput.value = "";
    if (npUrlTriggerInput) npUrlTriggerInput.value = "";
    if (npModeSelect) npModeSelect.value = "always";
    if (npEnabledToggle) npEnabledToggle.checked = true;
    if (npScheduleEnabled) npScheduleEnabled.checked = false;
    if (npScheduleFields) npScheduleFields.hidden = true;
    if (npStartHour) npStartHour.value = "9";
    if (npEndHour) npEndHour.value = "17";
    if (npIntervalMins) npIntervalMins.value = "0";
    for (const cb of Array.from(document.querySelectorAll<HTMLInputElement>(".np-day-cb"))) {
      const d = Number(cb.dataset.day);
      cb.checked = d >= 1 && d <= 5;
    }
    if (npSaveBtn) npSaveBtn.textContent = t(currentLang, "residue_280");
    if (npCancelEditBtn) npCancelEditBtn.hidden = true;
  }

  npCancelEditBtn?.addEventListener("click", () => {
    resetProfileForm();
  });

  function formatScheduleSummary(s: ProfileSchedule | null): string {
    if (!s || !s.enabled) return "";
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    // eslint-disable-next-line security/detect-object-injection
    const daysText = s.daysOfWeek && s.daysOfWeek.length > 0 ? s.daysOfWeek.map((d) => dayNames[d] ?? "").filter(Boolean).join("/") : "Daily";
    const hoursText = s.startHour !== undefined && s.endHour !== undefined ? `${s.startHour}:00–${s.endHour}:00` : "";
    const intText = s.intervalMinutes ? `every ${s.intervalMinutes}m` : "";
    const parts = [daysText, hoursText, intText].filter(Boolean);
    return parts.length > 0 ? ` · ${parts.join(" ")}` : " · Scheduled";
  }

  async function renderCustomNameProfilesUi(): Promise<void> {
    const profiles = didSeedDefaultProfile
      ? await loadCustomNameProfiles()
      : await ensureDefaultCustomNameProfile();
    didSeedDefaultProfile = true;

    if (selectedProfilesBar) {
      const selectable = profiles.filter((p) => p.enabled && p.mode === "only-if-selected");
      selectedProfilesBar.replaceChildren();
      if (selectable.length === 0) {
        selectedProfilesBar.hidden = true;
      } else {
        selectedProfilesBar.hidden = false;
        for (const p of selectable) {
          const label = document.createElement("label");
          label.className = "selected-profile-chip";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.value = p.id;
          const span = document.createElement("span");
          span.textContent = `Include profile: ${p.name}`;
          label.append(cb, span);
          selectedProfilesBar.appendChild(label);
        }
      }
    }
    if (npListEl) {
      npListEl.replaceChildren();
      for (const p of profiles) {
        const li = document.createElement("li");
        li.className = "name-review-item";
        const meta = document.createElement("div");
        meta.className = "name-review-item__meta";
        const title = document.createElement("strong");
        title.textContent = `${p.name} (${p.mode})${p.enabled ? "" : " · Paused"}`;
        const detail = document.createElement("span");
        detail.className = "footnote";
        detail.textContent = `${p.entries.length} entr${p.entries.length === 1 ? "y" : "ies"}${formatScheduleSummary(p.schedule)}`;
        meta.append(title, detail);

        const controls = document.createElement("div");
        controls.style.display = "flex";
        controls.style.alignItems = "center";
        controls.style.gap = "6px";

        const toggleLabel = document.createElement("label");
        toggleLabel.className = "np-toggle-label";
        const enableCb = document.createElement("input");
        enableCb.type = "checkbox";
        enableCb.checked = p.enabled;
        enableCb.setAttribute("aria-label", `Enable ${p.name}`);
        enableCb.addEventListener("change", () => {
          void (async () => {
            await upsertCustomNameProfile({ ...p, enabled: enableCb.checked });
            await renderCustomNameProfilesUi();
          })();
        });
        const enableSpan = document.createElement("span");
        enableSpan.textContent = p.enabled ? "On" : "Off";
        toggleLabel.append(enableCb, enableSpan);

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn btn--ghost btn--sm";
        editBtn.textContent = t(currentLang, "residue_261");
        editBtn.addEventListener("click", () => {
          editingProfileId = p.id;
          if (npNameInput) npNameInput.value = p.name;
          if (npModeSelect) npModeSelect.value = p.mode;
          if (npEntriesInput) npEntriesInput.value = p.entries.map((e) => e.value).join(", ");
          if (npUrlTriggerInput) npUrlTriggerInput.value = p.trigger?.urlPatterns?.join(", ") ?? "";
          if (npEnabledToggle) npEnabledToggle.checked = p.enabled;
          const sched = p.schedule;
          if (npScheduleEnabled) npScheduleEnabled.checked = Boolean(sched?.enabled);
          if (npScheduleFields) npScheduleFields.hidden = !Boolean(sched?.enabled);
          if (npStartHour) npStartHour.value = String(sched?.startHour ?? 9);
          if (npEndHour) npEndHour.value = String(sched?.endHour ?? 17);
          if (npIntervalMins) npIntervalMins.value = String(sched?.intervalMinutes ?? 0);
          const activeDays = new Set(sched?.daysOfWeek ?? [1, 2, 3, 4, 5]);
          for (const cb of Array.from(document.querySelectorAll<HTMLInputElement>(".np-day-cb"))) {
            const d = Number(cb.dataset.day);
            cb.checked = activeDays.has(d);
          }
          if (npSaveBtn) npSaveBtn.textContent = t(currentLang, "residue_289");
          if (npCancelEditBtn) npCancelEditBtn.hidden = false;
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn--ghost btn--sm";
        delBtn.textContent = t(currentLang, "residue_258");
        delBtn.addEventListener("click", () => {
          void (async () => {
            if (!(await requestConfirmAction(`Delete profile "${p.name}"? This cannot be undone.`))) return;
            if (editingProfileId === p.id) resetProfileForm();
            await deleteCustomNameProfile(p.id);
            await renderCustomNameProfilesUi();
          })();
        });

        controls.append(toggleLabel, editBtn, delBtn);
        li.append(meta, controls);
        npListEl.appendChild(li);
      }
    }
  }

  npSaveBtn?.addEventListener("click", () => {
    void (async () => {
      const name = (npNameInput?.value ?? "").trim();
      const mode = (npModeSelect?.value ?? "always") as ProfileRunMode;
      const rawEntries = (npEntriesInput?.value ?? "")
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      const urlPatterns = (npUrlTriggerInput?.value ?? "")
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (!name || (!editingProfileId && rawEntries.length === 0)) {
        if (npStatusEl) {
          npStatusEl.textContent = t(currentLang, "residue_262");
          npStatusEl.hidden = false;
        }
        return;
      }
      let schedule: ProfileSchedule | null = null;
      if (npScheduleEnabled?.checked) {
        const selectedDays = Array.from(document.querySelectorAll<HTMLInputElement>(".np-day-cb"))
          .filter((cb) => cb.checked)
          .map((cb) => Number(cb.dataset.day))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
        const startHourRaw = Number(npStartHour?.value ?? 9);
        const endHourRaw = Number(npEndHour?.value ?? 17);
        const intervalRaw = Number(npIntervalMins?.value ?? 0);
        schedule = {
          enabled: true,
          ...(selectedDays.length > 0 ? { daysOfWeek: selectedDays } : {}),
          ...(Number.isFinite(startHourRaw) ? { startHour: Math.min(23, Math.max(0, Math.floor(startHourRaw))) } : {}),
          ...(Number.isFinite(endHourRaw) ? { endHour: Math.min(24, Math.max(1, Math.floor(endHourRaw))) } : {}),
          ...(Number.isFinite(intervalRaw) && intervalRaw >= 1 ? { intervalMinutes: Math.floor(intervalRaw) } : {}),
        };
      }
      const profile: CustomNameProfile = {
        id: editingProfileId ?? `np_${Date.now().toString(36)}`,
        name,
        mode,
        schedule,
        ...(urlPatterns.length > 0 ? { trigger: { urlPatterns } } : {}),
        entries: rawEntries.map((value) => ({ value, type: "person", action: "mask" })),
        enabled: npEnabledToggle ? npEnabledToggle.checked : true,
      };
      await upsertCustomNameProfile(profile);
      resetProfileForm();
      if (npStatusEl) {
        npStatusEl.textContent = `Saved local profile "${profile.name}" (${profile.mode}).`;
        npStatusEl.hidden = false;
      }
      await renderCustomNameProfilesUi();
    })();
  });
  void renderCustomNameProfilesUi();
  void renderExceptionRules();

  // ---------- Encrypted local Priority Items ----------
  const priorityEnabledToggle = document.getElementById("priority-items-enabled-toggle") as HTMLInputElement | null;
  const priorityKindSelect = document.getElementById("priority-credential-kind") as HTMLSelectElement | null;
  const prioritySecretInput = document.getElementById("priority-credential-input") as HTMLInputElement | null;
  const priorityUnlockBtn = document.getElementById("priority-vault-setup-btn") as HTMLButtonElement | null;
  const priorityAddCredentialBtn = document.getElementById("priority-vault-add-credential-btn") as HTMLButtonElement | null;
  const priorityLockBtn = document.getElementById("priority-vault-lock-btn") as HTMLButtonElement | null;
  const priorityLabelInput = document.getElementById("priority-item-label") as HTMLInputElement | null;
  const priorityValueInput = document.getElementById("priority-item-value") as HTMLInputElement | null;
  const priorityMatchMode = document.getElementById("priority-item-match-mode") as HTMLSelectElement | null;
  const priorityAction = document.getElementById("priority-item-action") as HTMLSelectElement | null;
  const prioritySaveBtn = document.getElementById("priority-item-save-btn") as HTMLButtonElement | null;
  const priorityCancelBtn = document.getElementById("priority-item-cancel-btn") as HTMLButtonElement | null;
  const priorityStatus = document.getElementById("priority-vault-status");
  const priorityList = document.getElementById("priority-items-list");
  const priorityStorage: VaultStorage = {
    get: async (key) => {
      const raw = await chrome.storage.local.get(key);
      // eslint-disable-next-line security/detect-object-injection -- chrome.storage.local returns a fixed-shape record; key is our constant vault storage key.
      return raw[key];
    },
    set: async (key, value) => { await chrome.storage.local.set({ [key]: value }); },
    remove: async (key) => { await chrome.storage.local.remove(key); },
  };
  let priorityVault: PrivateVault | null = null;
  let priorityItems: PriorityItem[] = [];
  let editingPriorityId: string | null = null;

  function setPriorityStatus(message: string, error = false): void {
    if (!priorityStatus) return;
    priorityStatus.textContent = message;
    priorityStatus.hidden = message.length === 0;
    priorityStatus.classList.toggle("status--error", error);
  }

  async function getPriorityVault(): Promise<PrivateVault> {
    if (!priorityVault) priorityVault = await PrivateVault.open(priorityStorage);
    return priorityVault;
  }

  async function syncPriorityItemsSession(): Promise<void> {
    if (!priorityVault?.unlocked) {
      await sendMessage({ type: "POPUP_CLEAR_PRIORITY_ITEMS_SESSION", requestId: requestId() });
      return;
    }
    await sendMessage({ type: "POPUP_SET_PRIORITY_ITEMS_SESSION", requestId: requestId(), items: priorityItems });
  }

  function resetPriorityForm(): void {
    editingPriorityId = null;
    if (priorityLabelInput) priorityLabelInput.value = "";
    if (priorityValueInput) priorityValueInput.value = "";
    if (priorityMatchMode) priorityMatchMode.value = "exact";
    if (priorityAction) priorityAction.value = "mask";
    if (prioritySaveBtn) prioritySaveBtn.textContent = t(currentLang, "residue_279");
    if (priorityCancelBtn) priorityCancelBtn.hidden = true;
  }

  async function renderPriorityItemsUi(): Promise<void> {
    const settingsNow = await loadSettings();
    if (priorityEnabledToggle) {
      priorityEnabledToggle.checked = settingsNow.priorityItemsEnabled;
      priorityEnabledToggle.setAttribute("aria-checked", priorityEnabledToggle.checked ? "true" : "false");
    }
    if (!priorityList) return;
    priorityList.replaceChildren();
    if (!priorityVault?.unlocked) {
      const li = document.createElement("li");
      li.className = "footnote";
      li.textContent = t(currentLang, "residue_287");
      priorityList.appendChild(li);
      return;
    }
    for (const item of priorityItems) {
      const li = document.createElement("li");
      li.className = "name-review-item";
      const meta = document.createElement("div");
      meta.className = "name-review-item__meta";
      const title = document.createElement("strong");
      title.textContent = `${item.label} · ${item.matchMode} · ${item.action}`;
      const detail = document.createElement("span");
      detail.className = "footnote";
      detail.textContent = `${item.value.length} characters · ${item.enabled ? "Enabled" : "Paused"}`;
      meta.append(title, detail);
      const controls = document.createElement("div");
      controls.style.display = "flex";
      controls.style.gap = "6px";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "btn btn--ghost btn--sm";
      edit.textContent = t(currentLang, "residue_261");
      edit.addEventListener("click", () => {
        editingPriorityId = item.id;
        if (priorityLabelInput) priorityLabelInput.value = item.label;
        if (priorityValueInput) priorityValueInput.value = item.value;
        if (priorityMatchMode) priorityMatchMode.value = item.matchMode;
        if (priorityAction) priorityAction.value = item.action;
        if (prioritySaveBtn) prioritySaveBtn.textContent = t(currentLang, "residue_288");
        if (priorityCancelBtn) priorityCancelBtn.hidden = false;
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn btn--ghost btn--sm";
      remove.textContent = t(currentLang, "residue_258");
      remove.addEventListener("click", () => {
        void (async () => {
          if (!(await requestConfirmAction(`Delete Priority Item "${item.label}"? The stored value cannot be recovered.`))) return;
          if (!priorityVault?.unlocked) return;
          priorityItems = priorityItems.filter((candidate) => candidate.id !== item.id);
          await priorityVault.put("priority-items", "items", priorityItems);
          await syncPriorityItemsSession();
          await renderPriorityItemsUi();
        })();
      });
      controls.append(edit, remove);
      li.append(meta, controls);
      priorityList.appendChild(li);
    }
  }

  async function loadUnlockedPriorityItems(): Promise<void> {
    if (!priorityVault?.unlocked) return;
    priorityItems = (await priorityVault.get<PriorityItem[]>("priority-items", "items")) ?? [];
    await syncPriorityItemsSession();
    await renderPriorityItemsUi();
  }

  priorityUnlockBtn?.addEventListener("click", () => {
    void (async () => {
      try {
        const vault = await getPriorityVault();
        const secret = prioritySecretInput?.value ?? "";
        const kind = (priorityKindSelect?.value ?? "passphrase") as "password" | "passphrase" | "passcode";
        if (!vault.configured) await vault.setup(secret, kind);
        else if (!(await vault.unlock(secret))) throw new Error("Unlock failed or the vault is temporarily locked.");
        await loadUnlockedPriorityItems();
        if (prioritySecretInput) prioritySecretInput.value = "";
        setPriorityStatus("Priority Items vault unlocked locally. The paste/submit guard, page scans, and documents now check Priority Items.");
      } catch (error) {
        setPriorityStatus(error instanceof Error ? error.message : "Could not unlock the local vault.", true);
      }
    })();
  });

  priorityAddCredentialBtn?.addEventListener("click", () => {
    void (async () => {
      try {
        const vault = await getPriorityVault();
        const secret = prioritySecretInput?.value ?? "";
        const kind = (priorityKindSelect?.value ?? "passphrase") as "password" | "passphrase" | "passcode";
        await vault.addCredential(secret, kind);
        if (prioritySecretInput) prioritySecretInput.value = "";
        setPriorityStatus("Additional unlock method added.");
      } catch (error) {
        setPriorityStatus(error instanceof Error ? error.message : "Could not add unlock method.", true);
      }
    })();
  });

  priorityLockBtn?.addEventListener("click", () => {
    void (async () => {
      priorityVault?.lock();
      priorityItems = [];
      await syncPriorityItemsSession();
      resetPriorityForm();
      setPriorityStatus("Priority Items vault locked. Priority Items are not checked until you unlock again.");
      await renderPriorityItemsUi();
    })();
  });

  priorityEnabledToggle?.addEventListener("change", () => {
    void (async () => {
      const current = await loadSettings();
      await saveSettings({ ...current, priorityItemsEnabled: priorityEnabledToggle.checked });
      priorityEnabledToggle.setAttribute("aria-checked", priorityEnabledToggle.checked ? "true" : "false");
      if (priorityEnabledToggle.checked && !priorityVault?.unlocked) setPriorityStatus("Unlock the vault before Priority Items can run. While locked, Priority Items are not checked.", true);
      else if (!priorityEnabledToggle.checked) setPriorityStatus("Priority Items off. They are not checked in the paste/submit guard, page scans, or documents.");
      else setPriorityStatus("Priority Items on. The paste/submit guard, page scans, and documents check them while the vault is unlocked.");
    })();
  });

  priorityCancelBtn?.addEventListener("click", resetPriorityForm);
  prioritySaveBtn?.addEventListener("click", () => {
    void (async () => {
      if (!priorityVault?.unlocked) {
        setPriorityStatus("Unlock the vault before saving a Priority Item.", true);
        return;
      }
      const label = (priorityLabelInput?.value ?? "").trim();
      const value = (priorityValueInput?.value ?? "").trim();
      if (!label || value.length < 2) {
        setPriorityStatus("Enter a label and a protected value of at least two characters.", true);
        return;
      }
      const item: PriorityItem = {
        id: editingPriorityId ?? `priority_${Date.now().toString(36)}`,
        label,
        value,
        enabled: true,
        matchMode: (priorityMatchMode?.value ?? "exact") as PriorityMatchMode,
        action: (priorityAction?.value ?? "mask") as PriorityAction,
      };
      const existingIndex = priorityItems.findIndex((candidate) => candidate.id === item.id);
      if (existingIndex >= 0) {
        // eslint-disable-next-line security/detect-object-injection -- index comes from findIndex over the same local array.
        priorityItems[existingIndex] = item;
      }
      else priorityItems.push(item);
      await priorityVault.put("priority-items", "items", priorityItems);
      await syncPriorityItemsSession();
      resetPriorityForm();
      setPriorityStatus(`Saved local Priority Item "${label}".`);
      await renderPriorityItemsUi();
    })();
  });

  void renderPriorityItemsUi();

  // ---------- Item 8: Opt-In Signed Community Pack Sources UI (with synchronous MV3 host permission request) ----------
  const csNameInput = document.getElementById("cs-name-input") as HTMLInputElement | null;
  const csUrlInput = document.getElementById("cs-url-input") as HTMLInputElement | null;
  const csKeyIdInput = document.getElementById("cs-keyid-input") as HTMLInputElement | null;
  const csJwkInput = document.getElementById("cs-jwk-input") as HTMLTextAreaElement | null;
  const csSaveBtn = document.getElementById("cs-save-btn") as HTMLButtonElement | null;
  const csSyncBtn = document.getElementById("cs-sync-btn") as HTMLButtonElement | null;
  const csStatusEl = document.getElementById("cs-status");
  const csListEl = document.getElementById("cs-list");
  let cachedCommunitySources: CommunityPackSource[] = [];

  async function renderCommunitySourcesUi(): Promise<void> {
    const sources = await loadCommunityPackSources();
    cachedCommunitySources = sources;
    if (!csListEl) return;
    csListEl.replaceChildren();
    for (const s of sources) {
      const li = document.createElement("li");
      li.className = "name-review-item";
      const meta = document.createElement("div");
      meta.className = "name-review-item__meta";
      const title = document.createElement("strong");
      title.textContent = `${s.name} · signer ${s.rotatedKeyId ?? s.keyId}`;
      const detail = document.createElement("span");
      detail.className = "footnote";
      detail.textContent = s.lastError ? `${s.manifestUrl} — ${s.lastError}` : s.manifestUrl;
      meta.append(title, detail);

      const actions = document.createElement("div");
      actions.style.display = "flex";
      actions.style.gap = "6px";
      actions.style.alignItems = "center";

      const requiredOrigins = [
        ...new Set(
          [toHttpsOriginPattern(s.manifestUrl), s.missingOriginPermission ?? null].filter(
            (x): x is string => Boolean(x)
          )
        ),
      ];
      const grantBtn = document.createElement("button");
      grantBtn.type = "button";
      grantBtn.className = "btn btn--primary btn--sm";
      grantBtn.textContent = t(currentLang, "residue_267");
      grantBtn.hidden = !s.missingOriginPermission;
      if (
        !s.missingOriginPermission &&
        requiredOrigins.length > 0 &&
        typeof chrome !== "undefined" &&
        typeof chrome.permissions?.contains === "function"
      ) {
        void (async () => {
          const ok = await chrome.permissions.contains({ origins: requiredOrigins }).catch(() => true);
          if (!ok) grantBtn.hidden = false;
        })();
      }
      grantBtn.addEventListener("click", () => {
        // Call chrome.permissions.request SYNCHRONOUSLY before any await (MV3 user gesture invariant)
        const permPromise =
          requiredOrigins.length > 0 &&
          typeof chrome !== "undefined" &&
          typeof chrome.permissions?.request === "function"
            ? chrome.permissions.request({ origins: requiredOrigins }).catch(() => false)
            : Promise.resolve(true);
        void (async () => {
          const granted = await permPromise;
          if (!granted) {
            if (csStatusEl) {
              csStatusEl.textContent = `Host access to ${requiredOrigins.join(", ")} was not granted.`;
              csStatusEl.hidden = false;
            }
            return;
          }
          if (csStatusEl) {
            csStatusEl.textContent = `Checking feed "${s.name}"…`;
            csStatusEl.hidden = false;
          }
          await chrome.runtime?.sendMessage?.({
            type: "POPUP_COMMUNITY_FETCH_COMMUNITY_RULES",
            requestId: requestId(),
          }).catch(() => undefined);
          await renderCommunitySourcesUi();
        })();
      });

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "btn btn--ghost btn--sm";
      rmBtn.textContent = t(currentLang, "residue_276");
      rmBtn.addEventListener("click", () => {
        void (async () => {
          if (!(await requestConfirmAction(`Remove community source "${s.name}"?`))) return;
          await removeCommunityPackSource(s.id);
          await renderCommunitySourcesUi();
        })();
      });
      actions.append(grantBtn, rmBtn);
      li.append(meta, actions);
      csListEl.appendChild(li);
    }
  }

  csSaveBtn?.addEventListener("click", () => {
    const manifestUrlRaw = (csUrlInput?.value ?? "").trim();
    const originPattern = toHttpsOriginPattern(manifestUrlRaw);
    // Synchronously request optional host permission inside user gesture BEFORE any await
    const permPromise =
      originPattern && typeof chrome !== "undefined" && typeof chrome.permissions?.request === "function"
        ? chrome.permissions.request({ origins: [originPattern] }).catch(() => false)
        : Promise.resolve(true);

    void (async () => {
      const name = (csNameInput?.value ?? "").trim();
      const manifestUrl = manifestUrlRaw;
      const keyId = (csKeyIdInput?.value ?? "").trim();
      const jwkRaw = (csJwkInput?.value ?? "").trim();
      try {
        if (!name || !manifestUrl.startsWith("https://") || !originPattern || !keyId || !jwkRaw) {
          throw new Error("Provide feed name, HTTPS manifest URL, signer key ID, and pinned JWK.");
        }
        const parsedJwk = JSON.parse(jwkRaw) as JsonWebKey;
        if (!parsedJwk || typeof parsedJwk !== "object" || typeof parsedJwk.kty !== "string") {
          throw new Error("Pinned public key must be a valid JWK JSON object.");
        }
        const granted = await permPromise;
        const source: CommunityPackSource = {
          id: `cs_${Date.now().toString(36)}`,
          name,
          manifestUrl,
          pinnedPublicKeyJwk: parsedJwk,
          keyId,
          enabled: true,
          ...(!granted ? { missingOriginPermission: originPattern, lastError: `Host permission denied for ${originPattern}` } : {}),
        };
        await saveCommunityPackSource(source);
        if (csNameInput) csNameInput.value = "";
        if (csUrlInput) csUrlInput.value = "";
        if (csKeyIdInput) csKeyIdInput.value = "";
        if (csJwkInput) csJwkInput.value = "";
        if (csStatusEl) {
          csStatusEl.textContent = granted
            ? `Pinned feed "${source.name}" (signer ${source.keyId}) with site access granted.`
            : `Pinned feed "${source.name}", but site access for ${originPattern} was not granted yet. Click Grant Access & Sync when ready.`;
          csStatusEl.hidden = false;
        }
        await renderCommunitySourcesUi();
      } catch (err) {
        if (csStatusEl) {
          csStatusEl.textContent = err instanceof Error ? err.message : "Could not save feed.";
          csStatusEl.hidden = false;
        }
      }
    })();
  });

  csSyncBtn?.addEventListener("click", () => {
    // Request host permissions SYNCHRONOUSLY for all enabled feeds before awaiting
    const allOrigins = [
      ...new Set(
        cachedCommunitySources
          .filter((s) => s.enabled !== false)
          .flatMap((s) => [toHttpsOriginPattern(s.manifestUrl), s.missingOriginPermission ?? null])
          .filter((x): x is string => Boolean(x))
      ),
    ];
    const permPromise =
      allOrigins.length > 0 &&
      typeof chrome !== "undefined" &&
      typeof chrome.permissions?.request === "function"
        ? chrome.permissions.request({ origins: allOrigins }).catch(() => false)
        : Promise.resolve(true);

    if (csStatusEl) {
      csStatusEl.textContent = t(currentLang, "residue_253");
      csStatusEl.hidden = false;
    }
    void (async () => {
      const granted = await permPromise;
      if (!granted && allOrigins.length > 0 && csStatusEl) {
        csStatusEl.textContent = `Host access denied for ${allOrigins.join(", ")} — feeds without permission will be skipped.`;
      }
      await chrome.runtime?.sendMessage?.({
        type: "POPUP_COMMUNITY_FETCH_COMMUNITY_RULES",
        requestId: requestId(),
      }).catch(() => undefined);
      await renderCommunitySourcesUi();
    })();
  });
  void renderCommunitySourcesUi();

  // ---------- Item 5: Plain-Language Clause-Row Rule Builder Controller ----------
  const rbRuleName = document.getElementById("rb-rule-name") as HTMLInputElement | null;
  const rbActionSelect = document.getElementById("rb-action-select") as HTMLSelectElement | null;
  const rbJoinSelect = document.getElementById("rb-join-select") as HTMLSelectElement | null;
  const rbClausesList = document.getElementById("rb-clauses-list") as HTMLDivElement | null;
  const rbAddClauseBtn = document.getElementById("rb-add-clause-btn") as HTMLButtonElement | null;
  const rbSentencePreview = document.getElementById("rb-sentence-preview") as HTMLElement | null;
  const rbMissingMsg = document.getElementById("rb-missing-msg") as HTMLParagraphElement | null;
  const rbConflictMsg = document.getElementById("rb-conflict-msg") as HTMLParagraphElement | null;
  const rbLiveCount = document.getElementById("rb-live-count") as HTMLSpanElement | null;
  const rbWillCatchList = document.getElementById("rb-will-catch-list") as HTMLUListElement | null;
  const rbWillNotCatchList = document.getElementById("rb-will-not-catch-list") as HTMLUListElement | null;
  const rbCustomTestInput = document.getElementById("rb-custom-test-input") as HTMLInputElement | null;
  const rbCustomTestResult = document.getElementById("rb-custom-test-result") as HTMLParagraphElement | null;
  const rbAdvancedRegexOutput = document.getElementById("rb-advanced-regex-output") as HTMLElement | null;
  const rbSaveDraftBtn = document.getElementById("rb-save-draft-btn") as HTMLButtonElement | null;
  const rbSaveEnableBtn = document.getElementById("rb-save-enable-btn") as HTMLButtonElement | null;
  const rbCloseBtn = document.getElementById("rb-close-btn") as HTMLButtonElement | null;

  let rbNextClauseId = 1;
  let rbSpec: RuleBuilderSpec = {
    name: "",
    action: "redact",
    join: "OR",
    status: "draft",
    clauses: [{ id: "c1", field: "exact_text", operator: "equals_exact", value: "" }],
  };
  let rbPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  let cachedExistingCustomPatterns: CustomPattern[] = [];

  function getRuleBuilderPageSamples(): string[] {
    if (!lastState?.findings?.length) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of lastState.findings) {
      const ctx = f.contextPreview?.trim();
      if (!ctx || seen.has(ctx)) continue;
      seen.add(ctx);
      out.push(ctx);
      if (out.length >= 12) break;
    }
    return out;
  }

  function renderRuleBuilderPreviewNow(): void {
    const preview = evaluateRulePreview(rbSpec, {
      customTestText: rbCustomTestInput?.value ?? "",
      pageSamples: getRuleBuilderPageSamples(),
      existingPatterns: cachedExistingCustomPatterns,
    });

    if (rbSentencePreview) rbSentencePreview.textContent = preview.compiled.sentence;
    if (rbLiveCount) rbLiveCount.textContent = `${preview.liveMatchCount} match${preview.liveMatchCount === 1 ? "" : "es"}`;
    if (rbAddClauseBtn) rbAddClauseBtn.disabled = rbSpec.clauses.length >= MAX_RULE_CLAUSES;

    if (rbMissingMsg) {
      if (preview.compiled.missing.length > 0) {
        rbMissingMsg.textContent = preview.compiled.missing.join(" ");
        rbMissingMsg.hidden = false;
      } else if (preview.compiled.valid && !preview.canActivate) {
        rbMissingMsg.textContent =
          "No matches found in sample text yet — paste a real example in \"Test with your own text\" below to enable, or Save as Draft.";
        rbMissingMsg.hidden = false;
      } else {
        rbMissingMsg.textContent = "";
        rbMissingMsg.hidden = true;
      }
    }

    if (rbConflictMsg) {
      const notes = [...preview.conflictWarnings, ...preview.compiled.warnings];
      if (notes.length > 0) {
        rbConflictMsg.textContent = notes.join(" ");
        rbConflictMsg.hidden = false;
      } else {
        rbConflictMsg.textContent = "";
        rbConflictMsg.hidden = true;
      }
    }

    if (rbWillCatchList) {
      rbWillCatchList.replaceChildren();
      for (const ex of preview.willCatch) {
        const li = document.createElement("li");
        li.className = "rb-preview-item";
        if (typeof ex.matchStart === "number" && typeof ex.matchEnd === "number") {
          li.append(document.createTextNode(ex.text.slice(0, ex.matchStart)));
          const mark = document.createElement("mark");
          mark.className = "rb-match-hl";
          mark.textContent = ex.text.slice(ex.matchStart, ex.matchEnd);
          li.append(mark, document.createTextNode(ex.text.slice(ex.matchEnd)));
        } else {
          li.textContent = ex.text;
        }
        rbWillCatchList.appendChild(li);
      }
    }

    if (rbWillNotCatchList) {
      rbWillNotCatchList.replaceChildren();
      for (const ex of preview.willNotCatch) {
        const li = document.createElement("li");
        li.className = "rb-preview-item";
        li.textContent = ex.text;
        rbWillNotCatchList.appendChild(li);
      }
    }

    if (rbCustomTestResult) {
      if (preview.customTest) {
        rbCustomTestResult.textContent = preview.customTest.matched
          ? `Will catch (${preview.customTest.matchCount} match${preview.customTest.matchCount === 1 ? "" : "es"}): "${preview.customTest.spans[0]?.text ?? ""}"`
          : "Will NOT catch this text.";
      } else {
        rbCustomTestResult.textContent = "";
      }
    }

    if (rbAdvancedRegexOutput) {
      rbAdvancedRegexOutput.textContent = preview.compiled.pattern
        ? `/${preview.compiled.pattern}/${preview.compiled.flags}`
        : "(incomplete rule)";
    }

    if (rbSaveDraftBtn) rbSaveDraftBtn.disabled = !preview.compiled.valid;
    if (rbSaveEnableBtn) rbSaveEnableBtn.disabled = !preview.canActivate;
  }

  function scheduleRuleBuilderPreview(): void {
    if (rbPreviewTimer !== null) clearTimeout(rbPreviewTimer);
    rbPreviewTimer = setTimeout(() => {
      rbPreviewTimer = null;
      renderRuleBuilderPreviewNow();
    }, 60);
  }

  function renderRuleBuilderClauses(): void {
    if (!rbClausesList) return;
    rbClausesList.replaceChildren();
    for (const clause of rbSpec.clauses) {
      const row = document.createElement("div");
      row.className = "rb-clause-row";

      const fieldSel = document.createElement("select");
      fieldSel.className = "preset-select rb-clause-field";
      fieldSel.setAttribute("aria-label", "Field to match");
      for (const f of RULE_FIELDS) {
        const opt = document.createElement("option");
        opt.value = f.field;
        opt.textContent = f.label;
        fieldSel.appendChild(opt);
      }
      fieldSel.value = clause.field;

      const meta = getFieldMeta(clause.field);
      const opSel = document.createElement("select");
      opSel.className = "preset-select rb-clause-op";
      opSel.setAttribute("aria-label", "Condition operator");
      const allowedOps = getAllowedOperators(clause.field);
      for (const op of allowedOps) {
        const opt = document.createElement("option");
        opt.value = op;
        // eslint-disable-next-line security/detect-object-injection
        opt.textContent = OPERATOR_LABELS[op];
        opSel.appendChild(opt);
      }
      opSel.value = allowedOps.includes(clause.operator) ? clause.operator : allowedOps[0];
      // One-step path for exact values: hide operator dropdown when only exact match applies
      if (meta.oneStepExact) opSel.hidden = true;

      const valInput = document.createElement("input");
      valInput.type = "text";
      valInput.className = "rb-clause-value";
      valInput.placeholder = meta.placeholder;
      valInput.value = clause.value;
      valInput.setAttribute("aria-label", "Match value");

      fieldSel.addEventListener("change", () => {
        clause.field = fieldSel.value as RuleField;
        const ops = getAllowedOperators(clause.field);
        clause.operator = ops[0];
        renderRuleBuilderClauses();
        scheduleRuleBuilderPreview();
      });
      opSel.addEventListener("change", () => {
        clause.operator = opSel.value as RuleOperator;
        scheduleRuleBuilderPreview();
      });
      valInput.addEventListener("input", () => {
        clause.value = valInput.value;
        scheduleRuleBuilderPreview();
      });

      row.append(fieldSel, opSel, valInput);
      if (rbSpec.clauses.length > 1) {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn--ghost btn--sm rb-clause-remove";
        rmBtn.setAttribute("aria-label", "Remove condition");
        rmBtn.textContent = "×";
        rmBtn.addEventListener("click", () => {
          rbSpec.clauses = rbSpec.clauses.filter((c) => c.id !== clause.id);
          renderRuleBuilderClauses();
          renderRuleBuilderPreviewNow();
        });
        row.appendChild(rmBtn);
      }
      rbClausesList.appendChild(row);
    }
  }

  function resetRuleBuilder(templateSpec?: RuleBuilderSpec): void {
    rbNextClauseId += 1;
    rbSpec = templateSpec
      ? {
          ...templateSpec,
          clauses: templateSpec.clauses.map((c, idx) => ({ ...c, id: `c_${rbNextClauseId}_${idx}` })),
        }
      : {
          name: "",
          action: "redact",
          join: "OR",
          status: "draft",
          clauses: [{ id: `c_${rbNextClauseId}`, field: "exact_text", operator: "equals_exact", value: "" }],
        };
    if (rbRuleName) rbRuleName.value = rbSpec.name;
    if (rbActionSelect) rbActionSelect.value = rbSpec.action;
    if (rbJoinSelect) rbJoinSelect.value = rbSpec.join;
    if (rbCustomTestInput) rbCustomTestInput.value = "";
    renderRuleBuilderClauses();
    renderRuleBuilderPreviewNow();
  }

  async function saveRuleBuilderSpec(activate: boolean): Promise<void> {
    try {
      const pattern = buildCustomPatternFromRuleSpec(rbSpec, {
        activate,
        customTestText: rbCustomTestInput?.value ?? "",
        pageSamples: getRuleBuilderPageSamples(),
      });
      await saveCustomPattern(pattern);
      cachedExistingCustomPatterns = await loadCustomPatterns();
      void chrome.runtime?.sendMessage?.({
        type: "POPUP_CUSTOM_PATTERN_SAVE",
        requestId: requestId(),
        pattern,
      }).catch(() => undefined);
      wizardDialog?.close();
    } catch (err) {
      if (rbMissingMsg) {
        rbMissingMsg.textContent = err instanceof Error ? err.message : "Could not save rule.";
        rbMissingMsg.hidden = false;
      }
    }
  }

  rbRuleName?.addEventListener("input", () => {
    rbSpec.name = rbRuleName.value;
  });
  rbActionSelect?.addEventListener("change", () => {
    rbSpec.action = rbActionSelect.value as RuleAction;
    renderRuleBuilderPreviewNow();
  });
  rbJoinSelect?.addEventListener("change", () => {
    rbSpec.join = rbJoinSelect.value as RuleJoin;
    renderRuleBuilderPreviewNow();
  });
  rbAddClauseBtn?.addEventListener("click", () => {
    if (rbSpec.clauses.length >= MAX_RULE_CLAUSES) return;
    rbNextClauseId += 1;
    const nextClause: RuleClause = {
      id: `c_${rbNextClauseId}`,
      field: "custom_text",
      operator: "contains",
      value: "",
    };
    rbSpec.clauses.push(nextClause);
    renderRuleBuilderClauses();
    renderRuleBuilderPreviewNow();
  });
  rbCustomTestInput?.addEventListener("input", () => scheduleRuleBuilderPreview());
  rbCloseBtn?.addEventListener("click", () => wizardDialog?.close());
  rbSaveDraftBtn?.addEventListener("click", () => void saveRuleBuilderSpec(false));
  rbSaveEnableBtn?.addEventListener("click", () => void saveRuleBuilderSpec(true));

  for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>(".rb-template-btn"))) {
    btn.addEventListener("click", () => {
      const tpl = RULE_BUILDER_TEMPLATES.find((t) => t.id === btn.dataset.rbTemplate);
      if (tpl) resetRuleBuilder(tpl.spec);
    });
  }

  openWizardBtn?.addEventListener("click", () => {
    if (!wizardDialog) return;
    resetRuleBuilder();
    showWizardDialogMode("builder");
    wizardDialog.showModal();
    void (async () => {
      try {
        cachedExistingCustomPatterns = await loadCustomPatterns();
        renderRuleBuilderPreviewNow();
      } catch {
        // Keep empty conflict cache
      }
    })();
  });

  // Preserve legacy wizard reset helper for any programmatic callers
  void (openWizardBtn && wizardPosInput && wizardNegInput && wizardRegexInput && wizardTestSample && wizardRuleName && wizardRuleConfidence && wizardRuleCues && wizardRuleGroup && wizardRuleMinLen && wizardRuleMaxLen && wizardStep1Error && wizardStep4Error && wizardImportStatus && currentProposals && selectedProposalIndex && showWizardStep);

  openWizardExamplesBtn?.addEventListener("click", () => {
    if (!wizardDialog) return;
    showWizardDialogMode("wizard");
    wizardDialog.showModal();
  });

  rbOpenWizardBtn?.addEventListener("click", () => showWizardDialogMode("wizard"));

  wizardOpenRuleBuilderBtn?.addEventListener("click", () => {
    resetRuleBuilder();
    showWizardDialogMode("builder");
  });

  wizardCancel1?.addEventListener("click", () => wizardDialog?.close());

  function handleWizardFile(file: File) {
    if (!wizardPosInput) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = typeof reader.result === "string" ? reader.result : "";
        const parsed = parseSampleLines(text);
        if (parsed.length === 0) {
          if (wizardImportStatus) {
            wizardImportStatus.textContent = t(currentLang, "residue_270");
            wizardImportStatus.hidden = false;
          }
          return;
        }

        const existingLines = wizardPosInput.value
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        const combined = Array.from(new Set([...existingLines, ...parsed]));
        wizardPosInput.value = combined.join("\n");

        if (wizardImportStatus) {
          wizardImportStatus.textContent = `Imported ${parsed.length} example${parsed.length === 1 ? "" : "s"}.`;
          wizardImportStatus.hidden = false;
        }
      } catch {
        if (wizardImportStatus) {
          wizardImportStatus.textContent = t(currentLang, "residue_256");
          wizardImportStatus.hidden = false;
        }
      } finally {
        if (wizardFileInput) wizardFileInput.value = "";
      }
    };
    reader.onerror = () => {
      if (wizardImportStatus) {
        wizardImportStatus.textContent = t(currentLang, "residue_265");
        wizardImportStatus.hidden = false;
      }
      if (wizardFileInput) wizardFileInput.value = "";
    };
    reader.readAsText(file);
  }

  wizardImportFileBtn?.addEventListener("click", async (e) => {
    e.preventDefault();

    // If we are in the toolbar popup and Side Panel API is available, hand off immediately
    if (
      !isSidePanelContext &&
      typeof chrome !== "undefined" &&
      chrome.sidePanel?.open &&
      currentWindowId !== undefined
    ) {
      // Item 8: explain the handoff before the popup vanishes to the panel.
      if (!(await requestConfirmAction(t(currentLang, "wizard_import_handoff")))) return;
      const draftExamples = wizardPosInput?.value || "";
      const draftNegative = wizardNegInput?.value || "";
      const ruleNameInput = wizardRuleName?.value || "";

      const handoffWrite = persistHandoff({
        wizardHandoffPending: {
          step: 1,
          draftPositiveExamples: draftExamples,
          draftNegativeExamples: draftNegative,
          draftRuleName: ruleNameInput,
          timestamp: Date.now(),
        },
      });

      try {
        await chrome.sidePanel.open({ windowId: currentWindowId });
        await handoffWrite;
        window.close(); // Cleanly close ephemeral toolbar popup once Side Panel opens
      } catch (err) {
        console.warn("[GovernWorld] SidePanel open fallback to native picker:", sanitizeErrorForLog(err));
        try {
          await chrome.storage?.local?.remove("wizardHandoffPending");
        } catch {
          // Ignore cleanup error
        }
        wizardFileInput?.click();
        if (wizardImportStatus) {
          wizardImportStatus.textContent = t(currentLang, "wizard_picker_fallback_hint");
          wizardImportStatus.hidden = false;
        }
      }

      return;
    }

    // Already in Side Panel (or fallback/tab): open the OS file picker directly
    wizardFileInput?.click();
  });

  wizardFileInput?.addEventListener("change", () => {
    const file = wizardFileInput.files?.[0];
    if (file) handleWizardFile(file);
  });

  wizardPosInput?.addEventListener("dragover", (e) => {
    e.preventDefault();
  });

  wizardPosInput?.addEventListener("drop", (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) handleWizardFile(file);
  });

  wizardAnalyzeBtn?.addEventListener("click", () => {
    if (!wizardPosInput || !wizardNegInput) return;
    const pos = wizardPosInput.value.split("\n").map((s) => s.trim()).filter(Boolean);
    const neg = wizardNegInput.value.split("\n").map((s) => s.trim()).filter(Boolean);
    const hintKey = wizardExamplesHintKey(pos.length);
    if (pos.length === 0) {
      if (wizardStep1Error) {
        wizardStep1Error.textContent = t(currentLang, "wizard_need_positive");
        wizardStep1Error.hidden = false;
      }
      return;
    }
    // Honest guidance: 1 example analyzes, 2+ usually work better. The hint
    // is shown, not used as a silent block.
    if (wizardStep1Error) {
      wizardStep1Error.textContent = hintKey ? t(currentLang, hintKey) : "";
      wizardStep1Error.hidden = !hintKey;
    }
    setWizardAnalyzePending(true);
    wizardAnalyzeTimer = setTimeout(() => {
      setWizardAnalyzePending(false);
      if (wizardStep1Error) {
        wizardStep1Error.textContent = t(currentLang, "wizard_analyze_failed");
        wizardStep1Error.hidden = false;
      }
    }, 15000);
    void chrome.runtime
      .sendMessage({
        type: "POPUP_WIZARD_ANALYZE",
        requestId: requestId(),
        positiveExamples: pos,
        negativeExamples: neg,
      })
      .catch(() => {
        setWizardAnalyzePending(false);
        if (wizardStep1Error) {
          wizardStep1Error.textContent = t(currentLang, "wizard_analyze_failed");
          wizardStep1Error.hidden = false;
        }
      });
  });

  wizardBack2?.addEventListener("click", () => showWizardStep(1));
  wizardNext2?.addEventListener("click", () => {
    const step2Error = document.getElementById("wizard-step2-error");
    if (!canAdvanceFromProposals(currentProposals.length, selectedProposalIndex)) {
      if (step2Error) {
        step2Error.textContent = t(currentLang, "wizard_no_proposals");
        step2Error.hidden = false;
      }
      return;
    }
    if (step2Error) step2Error.hidden = true;
    // eslint-disable-next-line security/detect-object-injection
    const selected = currentProposals[selectedProposalIndex];
    if (selected && wizardRegexInput) {
      wizardRegexInput.value = selected.proposedPattern;
    }
    const pos = wizardPosInput ? wizardPosInput.value.split("\n").map((s) => s.trim()).filter(Boolean) : [];
    if (pos.length > 0 && wizardTestSample) {
      wizardTestSample.value = pos.join("\n");
    }
    triggerWizardTest();
    showWizardStep(3);
  });

  function triggerWizardTest() {
    if (!wizardRegexInput || !wizardTestSample) return;
    const regex = wizardRegexInput.value.trim();
    const text = wizardTestSample.value;
    const problem = wizardPatternProblem(regex, text);
    const step3Error = document.getElementById("wizard-step3-error");
    if (step3Error) {
      step3Error.textContent =
        problem === "invalid"
          ? t(currentLang, "wizard_need_valid_pattern")
          : problem === "no-match"
            ? t(currentLang, "wizard_need_match")
            : problem === "empty"
              ? t(currentLang, "wizard_need_pattern")
              : "";
      step3Error.hidden = !problem;
    }
    if (wizardNext3) wizardNext3.disabled = problem !== null;
    if (regex && problem !== "invalid") {
      void chrome.runtime.sendMessage({
        type: "POPUP_WIZARD_TEST",
        requestId: requestId(),
        regex,
        sampleText: text,
      });
    }
  }

  wizardRegexInput?.addEventListener("input", triggerWizardTest);
  wizardTestSample?.addEventListener("input", triggerWizardTest);

  wizardBack3?.addEventListener("click", () => showWizardStep(2));
  wizardNext3?.addEventListener("click", () => {
    const problem = wizardPatternProblem(
      wizardRegexInput?.value ?? "",
      wizardTestSample?.value ?? ""
    );
    if (problem) {
      triggerWizardTest();
      return;
    }
    showWizardStep(4);
  });

  wizardBack4?.addEventListener("click", () => showWizardStep(3));
  wizardSaveBtn?.addEventListener("click", async () => {
    if (!wizardRuleName || !wizardRegexInput || !wizardRuleCategory || !wizardRuleConfidence || !wizardDialog) return;
    const name = wizardRuleName.value.trim() || "Custom Pattern";
    const patternStr = wizardRegexInput.value.trim();
    if (!patternStr) {
      if (wizardStep4Error) {
        wizardStep4Error.textContent = t(currentLang, "wizard_need_pattern");
        wizardStep4Error.hidden = false;
      }
      return;
    }
    if (wizardStep4Error) {
      wizardStep4Error.textContent = "";
      wizardStep4Error.hidden = true;
    }
    const rawCues = wizardRuleCues?.value
      ? wizardRuleCues.value
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean)
      : [];
    const parsedGroup = wizardRuleGroup ? Math.max(0, Math.min(20, parseInt(wizardRuleGroup.value, 10) || 0)) : 0;
    const parsedMinLen = wizardRuleMinLen?.value ? Math.max(1, parseInt(wizardRuleMinLen.value, 10) || 0) : undefined;
    const parsedMaxLen = wizardRuleMaxLen?.value ? Math.max(1, parseInt(wizardRuleMaxLen.value, 10) || 0) : undefined;

    const pattern: CustomPattern = {
      id: crypto.randomUUID(),
      name,
      category: wizardRuleCategory.value as any,
      pattern: patternStr,
      flags: "gi",
      captureGroup: parsedGroup,
      confidence: parseFloat(wizardRuleConfidence.value) || 0.85,
      createdAt: new Date().toISOString(),
      source: "local",
      contributionStatus: "local_only",
      strategy: "text",
      ...(rawCues.length > 0 ? { contextCues: rawCues } : {}),
      ...(parsedMinLen !== undefined && parsedMinLen > 0 ? { minLength: parsedMinLen } : {}),
      ...(parsedMaxLen !== undefined && parsedMaxLen > 0 ? { maxLength: parsedMaxLen } : {}),
    };

    // Item 8: await the save; a rejection keeps the dialog open with the
    // error surfaced instead of silently losing the rule.
    if (wizardSaveBtn) {
      wizardSaveBtn.disabled = true;
      wizardSaveBtn.textContent = t(currentLang, "wizard_saving");
    }
    try {
      await chrome.runtime.sendMessage({
        type: "POPUP_CUSTOM_PATTERN_SAVE",
        requestId: requestId(),
        pattern,
      });
      wizardDialog.close();
    } catch {
      if (wizardStep4Error) {
        wizardStep4Error.textContent = t(currentLang, "wizard_save_failed");
        wizardStep4Error.hidden = false;
      }
    } finally {
      if (wizardSaveBtn) {
        wizardSaveBtn.disabled = false;
        wizardSaveBtn.textContent = t(currentLang, "wizard_save_btn");
      }
    }
  });

  contribConsentCheckbox?.addEventListener("change", () => {
    if (contribConfirmBtn) contribConfirmBtn.disabled = !contribConsentCheckbox.checked;
  });

  contribCancelBtn?.addEventListener("click", () => contribConsentDialog?.close());
  // Consent given: submit through the live gateway path (POPUP_API_SUBMIT_LOGIC
  // -> handleApiSubmitLogic: token + logic_submission capability gate, then
  // pre-send screening in submitLogic). The community message type this used
  // to send is stubbed in the worker and always errors, so the normal Share
  // Rule click could never reach the gateway through it.
  contribConfirmBtn?.addEventListener("click", () => {
    if (contributeTargetPatternId) {
      void chrome.runtime.sendMessage({
        type: "POPUP_API_SUBMIT_LOGIC",
        requestId: requestId(),
        patternId: contributeTargetPatternId,
      });
    }
    contribConsentDialog?.close();
  });

  exportCustomRulesBtn?.addEventListener("click", async () => {
    const patterns = await loadCustomPatterns();
    const current = await loadSettings();
    if (patterns.length === 0) {
      speakAnnouncement("No personal logic rules to export", current);
      return;
    }
    if (!(await requestExportVerification("rules"))) return;
    const json = JSON.stringify(patterns, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "governworld-custom-rules-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    speakAnnouncement(t(current.language, "rules_exported"), current);
  });

  importCustomRulesBtn?.addEventListener("click", () => {
    importCustomRulesFile?.click();
  });

  importCustomRulesFile?.addEventListener("change", async () => {
    const file = importCustomRulesFile.files?.[0];
    if (!file) return;
    const current = await loadSettings();
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        speakAnnouncement(t(current.language, "invalid_rules_file"), current);
        return;
      }
      const valid: CustomPattern[] = [];
      for (const item of parsed) {
        const res = parseCustomPattern(item);
        if (res.ok) valid.push(res.pattern);
      }
      if (valid.length === 0) {
        speakAnnouncement(t(current.language, "invalid_rules_file"), current);
        return;
      }
      const existing = await loadCustomPatterns();
      const map = new Map<string, CustomPattern>();
      for (const p of existing) map.set(p.id, p);
      for (const p of valid) map.set(p.id, p);
      const merged = [...map.values()];
      await saveCustomPatterns(merged);
      renderCustomPatterns(merged);

      const catSet = new Set(current.enabledCategories);
      let changed = false;
      for (const p of valid) {
        if (p.category !== "custom" && !catSet.has(p.category)) {
          catSet.add(p.category);
          changed = true;
        }
      }
      if (changed) {
        const next = ALL_CATEGORIES.filter((c) => catSet.has(c));
        await saveSettings({ ...current, enabledCategories: next });
        await renderCategories({ enabledCategories: next, language: current.language });
      }

      speakAnnouncement(t(current.language, "rules_imported"), current);
    } catch {
      speakAnnouncement(t(current.language, "invalid_rules_file"), current);
    } finally {
      importCustomRulesFile.value = "";
    }
  });

  function renderCustomPatterns(patterns: CustomPattern[]) {
    if (!customPatternsList || !noCustomPatterns) return;
    customPatternsList.replaceChildren();
    if (!patterns || patterns.length === 0) {
      noCustomPatterns.hidden = false;
      return;
    }
    noCustomPatterns.hidden = true;
    for (const pat of patterns) {
      const item = document.createElement("li");
      item.className = "finding";
      item.style.flexDirection = "column";
      item.style.alignItems = "stretch";

      const topRow = document.createElement("div");
      topRow.style.display = "flex";
      topRow.style.justifyContent = "space-between";
      topRow.style.alignItems = "center";

      const nameSpan = document.createElement("strong");
      nameSpan.textContent = pat.name;
      nameSpan.style.fontSize = "12px";

      const actionsDiv = document.createElement("div");
      actionsDiv.style.display = "flex";
      actionsDiv.style.gap = "6px";
      actionsDiv.style.alignItems = "center";

      const delBtn = document.createElement("button");
      delBtn.className = "btn btn--ghost btn--sm";
      delBtn.textContent = t(currentLang, "residue_258");
      delBtn.addEventListener("click", () => {
        void (async () => {
          if (!(await requestConfirmAction(`Delete custom rule "${pat.name}"? This cannot be undone.`))) return;
          void chrome.runtime.sendMessage({
          type: "POPUP_CUSTOM_PATTERN_DELETE",
          requestId: requestId(),
            patternId: pat.id,
          });
        })();
      });

      if (pat.contributionStatus === "submitted" || pat.contributionStatus === "accepted") {
        const badge = document.createElement("span");
        badge.className = "finding__severity";
        badge.textContent = t(currentLang, "residue_254");
        badge.dataset.level = "high";
        actionsDiv.append(badge, delBtn);
      } else {
        const submitLogicBtn = document.createElement("button");
        submitLogicBtn.className = "btn btn--ghost btn--sm";
        submitLogicBtn.textContent = t(currentLang, "residue_285");
        submitLogicBtn.title = "Share the rule pattern and cues with GovernWorld — screened locally first, then sent to the gateway (requires consent or a connected gateway).";
        submitLogicBtn.addEventListener("click", () => {
          contributeTargetPatternId = pat.id;
          if (contribConsentDialog && typeof contribConsentDialog.showModal === "function") {
            if (contribConsentCheckbox) contribConsentCheckbox.checked = false;
            if (contribConfirmBtn) contribConfirmBtn.disabled = true;
            contribConsentDialog.showModal();
          } else {
            void chrome.runtime.sendMessage({
              type: "POPUP_API_SUBMIT_LOGIC",
              requestId: requestId(),
              patternId: pat.id,
            });
          }
        });
        actionsDiv.append(submitLogicBtn, delBtn);
      }

      topRow.append(nameSpan, actionsDiv);

      const codeBox = document.createElement("code");
      if (pat.strategy === "location" && pat.location) {
        codeBox.textContent = `Location Box (${Math.round(pat.location.region.x * 100)}%, ${Math.round(pat.location.region.y * 100)}%, ${Math.round(pat.location.region.width * 100)}×${Math.round(pat.location.region.height * 100)}%) [${pat.category}]`;
      } else {
        const cuesSuffix = pat.contextCues?.length ? ` cues: ${pat.contextCues.join(", ")}` : "";
        const lenSuffix =
          pat.minLength !== undefined || pat.maxLength !== undefined
            ? ` len: ${pat.minLength ?? 1}–${pat.maxLength ?? "∞"}`
            : "";
        codeBox.textContent = `/${pat.pattern}/${pat.flags} [${pat.category}]${cuesSuffix}${lenSuffix}`;
      }
      codeBox.style.fontSize = "11px";
      codeBox.style.color = "var(--text-muted)";
      codeBox.style.marginTop = "4px";

      item.append(topRow, codeBox);
      customPatternsList.appendChild(item);
    }
  }


  // ---------- Policy Studio Controller ----------
  const openPolicyBtn = document.getElementById("open-policy-btn") as HTMLButtonElement | null;
  const exportPoliciesBtn = document.getElementById("export-policies-btn") as HTMLButtonElement | null;
  const importPoliciesBtn = document.getElementById("import-policies-btn") as HTMLButtonElement | null;
  const importPoliciesFile = document.getElementById("import-policies-file") as HTMLInputElement | null;
  const policiesList = document.getElementById("policies-list") as HTMLUListElement | null;
  const noPolicies = document.getElementById("no-policies") as HTMLParagraphElement | null;

  const policyDialog = document.getElementById("policy-dialog") as HTMLDialogElement | null;
  const policyNameInput = document.getElementById("policy-name-input") as HTMLInputElement | null;
  const policyUrlInput = document.getElementById("policy-url-input") as HTMLInputElement | null;
  const policyBlockSiteCheckbox = document.getElementById("policy-block-site-checkbox") as HTMLInputElement | null;
  const policyScopeRow = document.getElementById("policy-scope-row") as HTMLDivElement | null;
  const policyScopeSelect = document.getElementById("policy-scope-select") as HTMLSelectElement | null;
  const policyCustomCategoriesContainer = document.getElementById("policy-custom-categories-container") as HTMLDivElement | null;
  const policyActionRow = document.getElementById("policy-action-row") as HTMLDivElement | null;
  const policyActionSelect = document.getElementById("policy-action-select") as HTMLSelectElement | null;
  const policyNotesInput = document.getElementById("policy-notes-input") as HTMLInputElement | null;
  const policyDialogError = document.getElementById("policy-dialog-error") as HTMLParagraphElement | null;
  const cancelPolicyBtn = document.getElementById("cancel-policy-btn") as HTMLButtonElement | null;
  const policyDialogCloseX = document.getElementById("policy-dialog-close-x") as HTMLButtonElement | null;
  const savePolicyBtn = document.getElementById("save-policy-btn") as HTMLButtonElement | null;
  const policyTemplateBtns = document.querySelectorAll<HTMLButtonElement>(".policy-template-btn");

  function initCustomCategoriesPicker() {
    if (!policyCustomCategoriesContainer) return;
    policyCustomCategoriesContainer.replaceChildren();
    for (const [catKey, label] of Object.entries(CATEGORY_LABELS)) {
      const labelEl = document.createElement("label");
      labelEl.className = "policy-cat-checkbox-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = catKey;
      const span = document.createElement("span");
      span.textContent = label;
      labelEl.append(cb, span);
      policyCustomCategoriesContainer.appendChild(labelEl);
    }
  }

  function updatePolicyDialogVisibility() {
    const isBlockSite = policyBlockSiteCheckbox?.checked ?? false;
    if (policyScopeRow) policyScopeRow.hidden = isBlockSite;
    if (policyActionRow) policyActionRow.hidden = isBlockSite;
    if (policyCustomCategoriesContainer) {
      policyCustomCategoriesContainer.hidden = isBlockSite || policyScopeSelect?.value !== "custom";
    }
  }

  policyBlockSiteCheckbox?.addEventListener("change", updatePolicyDialogVisibility);
  policyScopeSelect?.addEventListener("change", updatePolicyDialogVisibility);

  policyTemplateBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const template = btn.dataset.template;
      if (!policyNameInput || !policyUrlInput) return;
      if (template === "ai") {
        policyNameInput.value = "AI Chatbots Guard";
        policyUrlInput.value = "chatgpt.com, claude.ai, *.openai.com";
        if (policyBlockSiteCheckbox) policyBlockSiteCheckbox.checked = false;
        if (policyScopeSelect) policyScopeSelect.value = "secrets";
        if (policyActionSelect) policyActionSelect.value = "block";
        if (policyNotesInput) policyNotesInput.value = "Strict block on credentials and API tokens on AI web tools";
      } else if (template === "health") {
        policyNameInput.value = "HIPAA Health Portals";
        policyUrlInput.value = "*.mychart.com, *.epic.com";
        if (policyBlockSiteCheckbox) policyBlockSiteCheckbox.checked = false;
        if (policyScopeSelect) policyScopeSelect.value = "phi";
        if (policyActionSelect) policyActionSelect.value = "block";
        if (policyNotesInput) policyNotesInput.value = "Strict HIPAA compliance policy";
      } else if (template === "secrets") {
        policyNameInput.value = "Dev & Secret Guard";
        policyUrlInput.value = "github.com, gitlab.com, stackoverflow.com";
        if (policyBlockSiteCheckbox) policyBlockSiteCheckbox.checked = false;
        if (policyScopeSelect) policyScopeSelect.value = "secrets";
        if (policyActionSelect) policyActionSelect.value = "block";
        if (policyNotesInput) policyNotesInput.value = "Prevent secret token leaks to public developer portals";
      } else if (template === "block-site") {
        policyNameInput.value = "Restricted Website Barrier";
        policyUrlInput.value = "untrusted-site.com";
        if (policyBlockSiteCheckbox) policyBlockSiteCheckbox.checked = true;
        if (policyActionSelect) policyActionSelect.value = "block";
        if (policyNotesInput) policyNotesInput.value = "Full site interaction block enforced";
      }
      updatePolicyDialogVisibility();
    });
  });

  function renderSitePolicies(policies: SitePolicy[]) {
    if (!policiesList || !noPolicies) return;
    policiesList.replaceChildren();
    if (!policies || policies.length === 0) {
      noPolicies.hidden = false;
      return;
    }
    noPolicies.hidden = true;
    for (const pol of policies) {
      const item = document.createElement("li");
      item.className = "finding policy-card";
      item.style.flexDirection = "column";
      item.style.alignItems = "stretch";

      const topRow = document.createElement("div");
      topRow.style.display = "flex";
      topRow.style.justifyContent = "space-between";
      topRow.style.alignItems = "center";

      const titleGroup = document.createElement("div");
      titleGroup.style.display = "flex";
      titleGroup.style.alignItems = "center";
      titleGroup.style.gap = "6px";
      titleGroup.style.flexWrap = "wrap";

      const nameSpan = document.createElement("strong");
      nameSpan.textContent = pol.name;
      nameSpan.style.fontSize = "12px";

      if (pol.blockEntireSite) {
        const blockedBadge = document.createElement("span");
        blockedBadge.className = "policy-badge--blocked";
        blockedBadge.textContent = t(currentLang, "residue_264");
        titleGroup.append(nameSpan, blockedBadge);
      } else {
        const actionBadge = document.createElement("span");
        actionBadge.className = "finding__severity";
        actionBadge.textContent = pol.action.toUpperCase();
        actionBadge.dataset.level = pol.action === "block" ? "critical" : pol.action === "redact" ? "high" : "low";
        titleGroup.append(nameSpan, actionBadge);
      }

      const actionsDiv = document.createElement("div");
      actionsDiv.style.display = "flex";
      actionsDiv.style.gap = "6px";
      actionsDiv.style.alignItems = "center";

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "btn btn--ghost btn--sm";
      toggleBtn.textContent = pol.enabled ? "Disable" : "Enable";
      toggleBtn.addEventListener("click", async () => {
        const updated = await toggleSitePolicy(pol.id);
        const current = await loadSettings();
        renderSitePolicies(updated);
        speakAnnouncement(pol.enabled ? `Policy ${pol.name} disabled` : `Policy ${pol.name} enabled`, current);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "btn btn--ghost btn--sm";
      delBtn.textContent = t(currentLang, "residue_258");
      delBtn.addEventListener("click", async () => {
        if (!(await requestConfirmAction(`Delete site policy "${pol.name}"? This cannot be undone.`))) return;
        const updated = await deleteSitePolicy(pol.id);
        await recordAudit({
          ts: new Date().toISOString(),
          action: "policy_deleted",
          policyId: pol.id,
          outcome: "ok",
        });
        const current = await loadSettings();
        renderSitePolicies(updated);
        speakAnnouncement(`Policy ${pol.name} deleted`, current);
      });

      actionsDiv.append(toggleBtn, delBtn);
      topRow.append(titleGroup, actionsDiv);

      const metaRow = document.createElement("div");
      metaRow.className = "policy-card__meta";

      const urlCode = document.createElement("code");
      urlCode.textContent = pol.urlPattern;

      const scopeSpan = document.createElement("span");
      scopeSpan.className = "policy-badge--scope";
      if (pol.blockEntireSite) {
        scopeSpan.textContent = t(currentLang, "residue_263");
      } else {
        const scopeText = Array.isArray(pol.scope)
          ? `Custom (${pol.scope.length} categories)`
          : pol.scope.toUpperCase();
        scopeSpan.textContent = `Scope: ${scopeText}`;
      }

      metaRow.append(urlCode, scopeSpan);
      item.append(topRow, metaRow);

      if (pol.notes) {
        const notesDiv = document.createElement("div");
        notesDiv.className = "policy-card__notes";
        notesDiv.textContent = pol.notes;
        item.append(notesDiv);
      }

      policiesList.appendChild(item);
    }
  }

  openPolicyBtn?.addEventListener("click", () => {
    if (!policyNameInput || !policyUrlInput || !policyDialog) return;
    policyNameInput.value = "";
    policyUrlInput.value = "";
    if (policyBlockSiteCheckbox) policyBlockSiteCheckbox.checked = false;
    if (policyScopeSelect) policyScopeSelect.value = "phi";
    if (policyActionSelect) policyActionSelect.value = "block";
    if (policyNotesInput) policyNotesInput.value = "";
    if (policyDialogError) {
      policyDialogError.hidden = true;
      policyDialogError.textContent = "";
    }
    initCustomCategoriesPicker();
    updatePolicyDialogVisibility();
    policyDialog.showModal();
    policyNameInput.focus();
  });

  cancelPolicyBtn?.addEventListener("click", () => {
    policyDialog?.close();
  });
  policyDialogCloseX?.addEventListener("click", () => {
    policyDialog?.close();
    openPolicyBtn?.focus();
  });

  savePolicyBtn?.addEventListener("click", async () => {
    if (!policyNameInput || !policyUrlInput || !policyScopeSelect || !policyActionSelect) return;
    const name = policyNameInput.value.trim();
    const urlPattern = policyUrlInput.value.trim();

    if (!name) {
      if (policyDialogError) {
        policyDialogError.textContent = t(currentLang, "residue_273");
        policyDialogError.hidden = false;
      }
      return;
    }

    if (!urlPattern) {
      if (policyDialogError) {
        policyDialogError.textContent = t(currentLang, "residue_286");
        policyDialogError.hidden = false;
      }
      return;
    }

    const isBlockSite = policyBlockSiteCheckbox?.checked ?? false;
    let scope: PolicyScope = policyScopeSelect.value as PolicyScope;
    if (isBlockSite) {
      scope = "all";
    } else if (policyScopeSelect.value === "custom") {
      const checkedBoxes = policyCustomCategoriesContainer
        ? Array.from(policyCustomCategoriesContainer.querySelectorAll<HTMLInputElement>("input[type='checkbox']:checked"))
        : [];
      if (checkedBoxes.length === 0) {
        if (policyDialogError) {
          policyDialogError.textContent = t(currentLang, "residue_284");
          policyDialogError.hidden = false;
        }
        return;
      }
      scope = checkedBoxes.map((cb) => cb.value as FindingCategory);
    }

    const action = isBlockSite ? "block" : (policyActionSelect.value as PolicyAction);
    const notes = policyNotesInput?.value.trim() || undefined;

    const newPolicy: SitePolicy = {
      id: crypto.randomUUID(),
      name,
      urlPattern,
      scope,
      action,
      enabled: true,
      createdAt: new Date().toISOString(),
      blockEntireSite: isBlockSite,
      notes,
    };

    const updated = await saveSitePolicy(newPolicy);
    await recordAudit({
      ts: new Date().toISOString(),
      action: "policy_created",
      policyId: newPolicy.id,
      policyAction: newPolicy.action,
      outcome: "ok",
    });

    renderSitePolicies(updated);
    policyDialog?.close();

    const current = await loadSettings();
    speakAnnouncement(`Site policy ${name} saved`, current);
  });

  exportPoliciesBtn?.addEventListener("click", async () => {
    const policies = await loadSitePolicies();
    const current = await loadSettings();
    if (policies.length === 0) {
      speakAnnouncement("No site policies to export", current);
      return;
    }
    if (!(await requestExportVerification("policies"))) return;
    const json = JSON.stringify(policies, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "governworld-site-policies-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    speakAnnouncement(t(current.language, "policies_exported"), current);
  });

  importPoliciesBtn?.addEventListener("click", () => {
    importPoliciesFile?.click();
  });

  importPoliciesFile?.addEventListener("change", async () => {
    const file = importPoliciesFile.files?.[0];
    if (!file) return;
    const current = await loadSettings();
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        speakAnnouncement(t(current.language, "invalid_policies_file"), current);
        return;
      }
      const valid: SitePolicy[] = [];
      for (const item of parsed) {
        const res = parseSitePolicy(item);
        if (res.ok) valid.push(res.policy);
      }
      if (valid.length === 0) {
        speakAnnouncement(t(current.language, "invalid_policies_file"), current);
        return;
      }
      const existing = await loadSitePolicies();
      const map = new Map<string, SitePolicy>();
      for (const p of existing) map.set(p.id, p);
      for (const p of valid) map.set(p.id, p);
      const merged = [...map.values()];
      await saveSitePolicies(merged);
      renderSitePolicies(merged);
      speakAnnouncement(t(current.language, "policies_imported"), current);
    } catch {
      speakAnnouncement(t(current.language, "invalid_policies_file"), current);
    } finally {
      importPoliciesFile.value = "";
    }
  });

  const initialPolicies = await loadSitePolicies();
  renderSitePolicies(initialPolicies);

  /** Show the one-time "verify your work" accuracy notice after a scan completes. */
  async function maybeShowVerifyNotice(): Promise<void> {
    const currentSettings = await loadSettings();
    if (currentSettings.verificationNoticeAcknowledged) return;
    const dialog = document.getElementById("verify-dialog") as HTMLDialogElement | null;
    if (!dialog) return;
    const dismiss = document.getElementById("verify-dismiss") as HTMLButtonElement | null;
    const understood = document.getElementById("verify-understood") as HTMLButtonElement | null;
    const acknowledge = async (): Promise<void> => {
      dialog.close();
      const current = await loadSettings();
      await saveSettings({ ...current, verificationNoticeAcknowledged: true });
    };
    dismiss?.addEventListener("click", () => void acknowledge());
    understood?.addEventListener("click", () => void acknowledge());
    dialog.showModal();
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((raw: unknown) => {
      void (async () => {
    const validation = validateMessage(raw);
    if (!validation.ok) return;
    const message = validation.message;
    if (message.type === "POPUP_SCAN_PROGRESS") {
      const summary = document.getElementById("scan-summary") as HTMLDivElement | null;
      const status = document.getElementById("status") as HTMLParagraphElement | null;
      const summaryChars = document.getElementById("summary-chars") as HTMLParagraphElement | null;
      if (!lastState || lastState.scanning || !lastState.sessionId || lastState.sessionId === message.sessionId) {
        if (summary) summary.hidden = false;
        if (status) {
          status.textContent = t(currentLang, "status_scanning_window", {
            current: String(message.windowsCompleted),
            total: String(message.windowsTotal),
          });
          status.classList.remove("status--error");
        }
        if (summaryChars) {
          summaryChars.textContent = t(currentLang, "status_scanning_chars_progress", {
            scanned: message.charsScanned.toLocaleString(),
            total: message.charsTotal.toLocaleString(),
            findings: String(message.findingsSoFar),
          });
        }
      }
      return;
    }
    if (message.type === "POPUP_STATE_CHUNK") {
      const key = `${message.requestId}:${message.sessionId}`;
      let entry = pendingStateChunks.get(key);
      if (!entry) {
        entry = { sessionId: message.sessionId, totalChunks: message.totalChunks, chunks: new Map() };
        pendingStateChunks.set(key, entry);
      }
      entry.chunks.set(message.chunkIndex, message.findings);
      return;
    }
    if (message.type === "POPUP_STATE") {
      const priorState = lastState;
      let nextState = message.state;
      if (message.totalChunks && message.totalChunks > 1) {
        const key = `${message.requestId}:${message.state.sessionId ?? "state"}`;
        const entry = pendingStateChunks.get(key);
        pendingStateChunks.delete(key);
        const combinedFindings: Finding[] = [];
        const finalIdx = message.chunkIndex ?? message.totalChunks - 1;
        let missing = false;
        for (let i = 0; i < message.totalChunks; i++) {
          if (i === finalIdx) {
            combinedFindings.push(...message.state.findings);
          } else {
            const chunk = entry?.chunks.get(i);
            if (!chunk) missing = true;
            else combinedFindings.push(...chunk);
          }
        }
        nextState = {
          ...message.state,
          findings: combinedFindings,
          findingsTruncated: missing ? true : false,
          totalFindings: missing ? message.state.totalFindings : combinedFindings.length,
          ...(missing ? { truncated: true, coverageStatus: "PARTIALLY_SCANNED" } : {}),
        };
      }
      lastState = nextState;
      renderState(lastState);
      if (priorState?.scanning && !lastState.scanning && lastState.scanned) {
        void (async () => {
          const current = await loadSettings();
          if (lastState && lastState.findings.length > 0) {
            speakAnnouncement(t(current.language, "speech_scan_complete", { count: lastState.findings.length }), current);
          } else {
            speakAnnouncement(t(current.language, "speech_scan_none"), current);
          }
        })();
      }
      if (lastState.scanned && lastState.findings.length > 0) {
        void maybeShowVerifyNotice();
      }
      return;
    }
    if (message.type === "POPUP_COPY_RESULT") {
      const text = message.text;
      void (async () => {
        await copyToClipboard(text);
        const status = document.getElementById("status") as HTMLParagraphElement | null;
        if (status) {
          status.textContent = t(currentLang, "residue_255");
          status.classList.remove("status--error");
        }
      })();
      return;
    }
    if (message.type === "POPUP_AUDIT_EXPORT") {
      const download = (content: string, filename: string, mime: string): void => {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
      };
      download(message.jsonl, `governworld-audit-${message.exportedAt.split("T")[0]}.jsonl`, "application/jsonl");
      download(
        JSON.stringify({ signature: message.signatureBase64, publicKeyJwk: message.publicKeyJwk, exportedAt: message.exportedAt }, null, 2),
        `governworld-audit-${message.exportedAt.split("T")[0]}.sig.json`,
        "application/json"
      );
      const eventCount = message.jsonl ? message.jsonl.split("\n").filter((l) => l.trim().length > 0).length : 0;
      const certHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>GovernWorld — Verifiable Compliance Certificate</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; padding: 40px; margin: 0; line-height: 1.5; }
  .cert { max-width: 760px; margin: 0 auto; background: #1e293b; border: 2px solid #38bdf8; border-radius: 12px; padding: 36px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
  h1 { margin: 0 0 8px; font-size: 24px; color: #38bdf8; letter-spacing: -0.5px; }
  .subtitle { font-size: 14px; color: #94a3b8; margin-bottom: 24px; border-bottom: 1px solid #334155; padding-bottom: 16px; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin-bottom: 24px; }
  .box { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; }
  .label { font-size: 11px; text-transform: uppercase; color: #94a3b8; font-weight: 600; margin-bottom: 4px; }
  .val { font-size: 13px; color: #f1f5f9; font-family: ui-monospace, monospace; word-break: break-all; }
  .guarantee { background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 8px; padding: 14px; margin-bottom: 24px; font-size: 13px; color: #86efac; }
  .footer { font-size: 12px; color: #64748b; text-align: center; border-top: 1px solid #334155; padding-top: 16px; }
  @media print { body { background: #fff; color: #000; padding: 0; } .cert { border: 1px solid #000; box-shadow: none; background: #fff; color: #000; } .box { border: 1px solid #ccc; background: #fafafa; } .val { color: #000; } .guarantee { background: #f0fdf4; border-color: #86efac; color: #166534; } }
</style>
</head>
<body>
<div class="cert">
  <h1>GovernWorld Compliance Certificate</h1>
  <div class="subtitle">Cryptographic Audit Trail & Client-Side Zero-Egress Attestation</div>
  <div class="guarantee">
    <strong>Verified Local Execution:</strong> All redaction, optical character recognition (OCR), pattern detection, and cryptographic signing occurred exclusively on the user device. No raw documents or unmasked sensitive data were transmitted over external network boundaries.
  </div>
  <div class="grid">
    <div class="box"><div class="label">Export Timestamp</div><div class="val">${message.exportedAt}</div></div>
    <div class="box"><div class="label">Total Audited Events</div><div class="val">${eventCount}</div></div>
    <div class="box"><div class="label">Cryptographic Algorithm</div><div class="val">ECDSA P-256 (SHA-256)</div></div>
    <div class="box"><div class="label">Public Key Curve / Type</div><div class="val">${(message.publicKeyJwk as any)?.crv ?? "P-256"} / ${(message.publicKeyJwk as any)?.kty ?? "EC"}</div></div>
  </div>
  <div class="box" style="margin-bottom: 24px;">
    <div class="label">ECDSA Digital Signature (Base64)</div>
    <div class="val">${message.signatureBase64}</div>
  </div>
  <div class="footer">
    Independent verification: execute <code>node scripts/verify-audit.mjs &lt;export.sig.json&gt;</code> using any Node.js runtime.
  </div>
</div>
</body>
</html>`;
      download(
        certHtml,
        `governworld-compliance-certificate-${message.exportedAt.split("T")[0]}.html`,
        "text/html"
      );
      return;
    }
    if (message.type === "POPUP_DOC_COUNT_RESULT") {
      if (cancelledDocTokens.has(message.requestId)) return;
      // The document's real length, known before anything slow ran. One pass
      // covers it: scan from the top. Longer: let the user choose which window,
      // rather than silently dropping everything past the cap.
      hideDocProgress();
      const total = message.totalPages;
      // V6: before the first scan of an opened document, ask which saved
      // profile applies. The answer (or a dismiss) drives the scan below;
      // with no selectable profile this continues immediately.
      void promptForDocumentProfile(() => {
        if (total <= MAX_DOC_PAGES) {
          startPreview(0, total);
        } else if (pendingCountFile) {
          windowTotalPages = total;
          openWindowDialog(total, 1);
        }
      });
      return;
    }
    if (message.type === "POPUP_DOC_CAPTURE_READY") {
      // The worker staged the image lifted off the page. Preview it through the
      // ordinary document path, so OCR, review, redaction, download and print
      // are exactly the ones an uploaded file gets - there is no second
      // redaction surface to keep in step with the first. It goes through the
      // same count pass as a picked file, so the two paths cannot diverge.
      hideDocProgress();
      startCount(message.fileKey, message.name, message.mimeType, message.kind, message.degraded);
      // State the limit of the source: a screen capture OCRs worse than the
      // original file, and the user must know which one they are looking at.
      setDocStatus(
        message.degraded ? t(currentLang, "image_capture_screen") : t(currentLang, "image_capture_full"),
        false
      );
      return;
    }
    if (message.type === "POPUP_DOC_STATE") {
      if (
        cancelledDocTokens.has(message.requestId) ||
        cancelledDocTokens.has(message.fileKey) ||
        cancelledDocTokens.has(message.docId)
      ) {
        return;
      }
      hideDocProgress();
      // F1: remember whether this state is a fresh restore (popup just
      // opened, no session adopted yet) so the branch can land the user on
      // the Document tab below. A later POPUP_DOC_STATE for an already
      // adopted session must not yank the user out of whatever tab they
      // are on (e.g. the preview path, where they are already on Document).
      const isFreshRestore = lastDoc === null;
      // Match on fileKey so the first reply can land on the placeholder session
      // created by beginDocSession(), which has no docId yet. Fall back to docId
      // for a session the worker has already identified.
      //
      // A null `lastDoc` is not a mismatch: it means the popup was just opened
      // and the worker is naming the document that is already loaded. Dropping
      // that message is what left the studio empty after a reload, so adopt it.
      if (!lastDoc) {
        lastDoc = {
          docId: message.docId,
          fileKey: message.fileKey,
          name: message.name,
          mimeType: message.mimeType,
          kind: message.kind,
          pages: [],
        };
      } else if (lastDoc.docId ? message.docId !== lastDoc.docId : message.fileKey !== lastDoc.fileKey) {
        return;
      }
      const previousChecked =
        lastDoc && typeof message.addedNameCandidates === "number"
          ? new Set(selectedDocFindingIds)
          : null;
      const previousKnownIds =
        lastDoc && typeof message.addedNameCandidates === "number"
          ? new Set(lastDoc.pages.flatMap((p) => p.findings.map((f) => f.id)))
          : null;

      const doc = lastDoc;
      doc.docId = message.docId;
      doc.name = message.name;
      doc.fileKey = message.fileKey;
      doc.mimeType = message.mimeType;
      doc.kind = message.kind;
      doc.pages = message.pages;
      // The document's real length and where this pass started. Without them
      // the studio can only say "20 pages", which is how a window of a longer
      // document used to pass for the whole thing.
      doc.totalPages = message.totalPages ?? message.pages.length;
      doc.pageOffset = message.pageOffset ?? 0;
      doc.truncated = message.truncated === true;
      doc.priorityItemsLocked = message.priorityItemsLocked === true;
      doc.exceptedCount = message.exceptedCount ?? 0;
      renderDoc(doc);
      if (previousChecked && previousKnownIds) {
        for (const page of doc.pages) {
          for (const f of page.findings) {
            if (previousKnownIds.has(f.id)) {
              const wasChecked = previousChecked.has(f.id);
              f.selected = wasChecked;
              if (wasChecked) selectedDocFindingIds.add(f.id);
              else selectedDocFindingIds.delete(f.id);
            }
          }
        }
        renderDocFindings();
        redrawAllOverlays();
      }
      // F1: a fresh restore means the popup was reloaded with an active
      // document session. The markup default is the Protection tab, which
      // would leave the restored studio hidden inside the hidden Document
      // panel; land on Document so the redaction controls are reachable.
      if (isFreshRestore) switchTab("document");
      if (isFreshRestore) {
        // Return to a staged document: resume/delete/export first, with the
        // workspace (and worker sandbox) locked until Resume (partial #8).
        void (async () => {
          await renderPendingDownloadsFromStorage();
          showDocResumeDialog({ docId: doc.docId, fileKey: doc.fileKey, name: doc.name });
        })();
      }
      void refreshStagedStorageAudit();
      void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
      const found = message.pages.reduce((n, p) => n + p.findings.length, 0);
      // The preview is finished, so the progress row must stay down.
      hideDocProgress();
      const hasLowOcrConfidence = message.pages.some((p) => p.lowOcrConfidence === true);
      if (typeof message.addedNameCandidates === "number") {
        docSecondPassStatusDocId = message.docId;
        setDocStatus(
          message.addedNameCandidates > 0
            ? `Scan for Names found ${message.addedNameCandidates} additional name candidate${message.addedNameCandidates === 1 ? "" : "s"} for review.`
            : "Scan for Names found no additional name candidates.",
          false
        );
      } else if (typeof message.addedMedicalTerms === "number") {
        docSecondPassStatusDocId = message.docId;
        setDocStatus(
          message.addedMedicalTerms > 0
            ? `Medical terms scan found ${message.addedMedicalTerms} additional term${message.addedMedicalTerms === 1 ? "" : "s"} for review.`
            : "Medical terms scan found no additional medical terms.",
          false
        );
      } else if (docSecondPassStatusDocId !== null && docSecondPassStatusDocId !== message.docId) {
        // New document, no second pass run on it: the old document's
        // medical/names status must not describe this one.
        docSecondPassStatusDocId = null;
        setDocStatus("", false);
      } else if (found === 0) {
        if (hasLowOcrConfidence) {
          setDocStatus(
            "Scan uncertain — low OCR confidence on one or more pages; review manually before sharing.",
            true
          );
        } else {
          setDocStatus("No sensitive values were found in this document.", true);
        }
      } else if (hasLowOcrConfidence) {
        setDocStatus(
          "Some pages had low OCR confidence — review manually for missed items.",
          true
        );
      } else {
        setDocStatus("", false);
      }
      return;
    }
    if (message.type === "POPUP_DOC_DONE") {
      // The redaction is finished, so the progress row must come down. The
      // worker streams POPUP_DOC_STATUS verification updates, and each one
      // re-showed that row, leaving a spinner and a Cancel button next to a
      // document that had already been written. The verification result is the
      // most trust-relevant line for a redaction tool, so it is carried into
      // the status instead of being dropped with the row.
      const verificationNote = (() => {
        const progressText = (document.getElementById("doc-progress-text")?.textContent || "").trim();
        hideDocProgress();
        return /regions?/.test(progressText) ? progressText : "";
      })();
      const finishWith = (text: string, isError: boolean): void => {
        setDocStatus(verificationNote ? `${text} ${verificationNote}.` : text, isError);
      };
      void (async () => {
        const current = await loadSettings();
        speakAnnouncement(t(current.language, "speech_doc_redacted"), current);
      })();
      const reportDelivery = (delivered: boolean) => {
        void sendMessage({
          type: "POPUP_DOC_DELIVERY_REPORT",
          requestId: message.requestId,
          delivered,
        });
      };
      if ((message as any).outputBytesBase64 && (message as any).outputMimeType) {
        try {
          const b64 = (message as any).outputBytesBase64 as string;
          const mime = (message as any).outputMimeType as string;
          const binary = atob(b64);
          const bytes = new Uint8Array(binary.length);
          // eslint-disable-next-line security/detect-object-injection
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: mime });
          const url = URL.createObjectURL(blob);

          let fallbackDownloadId: number | null = null;
          const deliverViaDownloads = async (): Promise<boolean> => {
            try {
              const id = await chrome.downloads.download({ url, filename: message.outputName, saveAs: true });
              fallbackDownloadId = typeof id === "number" ? id : null;
              return true;
            } catch {
              return false;
            }
          };
          const deliverViaAnchor = async (): Promise<boolean> => {
            try {
              const a = document.createElement("a");
              a.href = url;
              a.download = message.outputName;
              a.click();
              return true;
            } catch {
              return false;
            }
          };

          void (async () => {
            const hasDownloadsApi = typeof chrome !== "undefined" && Boolean(chrome.downloads?.download);
            const delivered = hasDownloadsApi ? await deliverViaDownloads() : false;
            const finalOutcome = delivered ? true : await deliverViaAnchor();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
            reportDelivery(finalOutcome);
            // Only a tracked downloads-API download may retire the durable
            // copy, and only after the worker verifies it complete on disk.
            // An anchor click proves nothing, so it confirms nothing (A5).
            if (finalOutcome && message.pendingCopyId && fallbackDownloadId !== null) {
              void sendMessage({
                type: "POPUP_CONFIRM_FALLBACK_DOWNLOAD",
                requestId: requestId(),
                copyId: message.pendingCopyId,
                downloadId: fallbackDownloadId,
              });
            }
            void renderPendingDownloadsFromStorage();
          })();

          finishWith(
            `Redacted copy ready: ${message.outputName}. It stays saved on this device until the download finishes.`,
            false
          );
        } catch {
          reportDelivery(false);
          const current = await loadSettings();
          finishWith(t(current.language, "doc_save_failed", { name: message.outputName }), true);
        }
      } else {
        // A verification failure is reported above as an error, but this success
        // line would immediately replace it — leaving the user believing a file
        // whose boxes were measured as uncovered was safely redacted. The failure
        // is the more important message, so it wins.
        if (!docVerificationProblem) {
          finishWith(
            `Redacted copy ready: ${message.outputName}. It stays saved on this device until the download finishes. The original file was not changed.`,
            false
          );
        }
      }

      // Item 8: the redaction now exists and is staged, not exported.
      // Verification runs here — after generation, before export. Cancel
      // leaves the staged copy in the pending-download banner; nothing is
      // downloaded until "I understand" and the pending export runs.
      if (message.downloadDeferred && message.pendingCopyId) {
        const copyId = message.pendingCopyId;
        void (async () => {
          if (await requestExportVerification("document")) {
            void chrome.runtime
              .sendMessage({ type: "POPUP_PENDING_DOWNLOAD_RETRY", requestId: requestId(), copyId })
              .catch(() => undefined);
          } else {
            setDocStatus(t(currentLang, "verify_cancel_export"), false);
            void renderPendingDownloadsFromStorage();
          }
        })();
      }

      // Offer the print view only when the worker actually staged verified
      // pages. Absent printFileKey means staging failed; the download above is
      // still correct, so the redaction is not treated as a failure.
      if (printBar) {
        if (message.printFileKey) {
          lastPrintFileKey = message.printFileKey;
          printBar.hidden = false;
        } else {
          printBar.hidden = true;
          lastPrintFileKey = null;
        }
      }
      // Keep the staged original and #doc-workspace intact after redaction so
      // users can undo, toggle boxes, or re-redact even while saveAs is open
      // (only "Start Over" / Cancel / Discard tears down the workspace).
      void refreshStagedStorageAudit();
      void renderPendingDownloadsFromStorage();
      void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
      return;
    }
    if (message.type === "POPUP_DOC_STATUS") {
      if (cancelledDocTokens.has(message.requestId)) return;
      renderDocStage(message);
      return;
    }
    if (message.type === "POPUP_DOC_ERROR") {
      if (cancelledDocTokens.has(message.requestId)) return;
      // The run is over, so the spinner has to stop; leaving it up would show
      // "Processing document..." next to an error.
      hideDocProgress();
      setDocStatus(message.userMessage, true);
      void refreshStagedStorageAudit();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
      return;
    }
    if (message.type === "POPUP_STAGED_STATS_STATE") {
      renderStagedStorageAudit(message.stats, message.purged);
      return;
    }
    if (message.type === "POPUP_PENDING_DOWNLOADS_STATE") {
      renderPendingDownloads(message.downloads);
      return;
    }
    if (message.type === "POPUP_NOTIFICATIONS_STATE") {
      if (notificationsToggle) {
        notificationsToggle.checked = message.granted;
        notificationsToggle.setAttribute("aria-checked", message.granted ? "true" : "false");
      }
      if (notificationsStatus) {
        const current = await loadSettings();
        notificationsStatus.textContent = message.granted
          ? t(current.language, "notifications_enabled")
          : t(current.language, "notifications_denied");
      }
      return;
    }
    if (message.type === "POPUP_NOTIFICATION_PREFS_STATE") {
      if (notificationsToggle) {
        notificationsToggle.checked = message.prefs.systemEnabled;
        notificationsToggle.setAttribute("aria-checked", message.prefs.systemEnabled ? "true" : "false");
      }
      if (notifyToastToggle) {
        notifyToastToggle.checked = message.prefs.toastEnabled;
        notifyToastToggle.setAttribute("aria-checked", message.prefs.toastEnabled ? "true" : "false");
      }
      if (notifyBadgeToggle) {
        notifyBadgeToggle.checked = message.prefs.badgeEnabled;
        notifyBadgeToggle.setAttribute("aria-checked", message.prefs.badgeEnabled ? "true" : "false");
      }
      if (notifySoundToggle) {
        notifySoundToggle.checked = message.prefs.soundEnabled;
        notifySoundToggle.setAttribute("aria-checked", message.prefs.soundEnabled ? "true" : "false");
      }
      if (notifyFindingsToggle) {
        notifyFindingsToggle.checked = message.prefs.notifyCriticalFindings;
        notifyFindingsToggle.setAttribute("aria-checked", message.prefs.notifyCriticalFindings ? "true" : "false");
      }
      if (notifyPasteToggle) {
        notifyPasteToggle.checked = message.prefs.notifyPasteInterception;
        notifyPasteToggle.setAttribute("aria-checked", message.prefs.notifyPasteInterception ? "true" : "false");
      }
      if (notifyPolicyToggle) {
        notifyPolicyToggle.checked = message.prefs.notifyPolicyChanges;
        notifyPolicyToggle.setAttribute("aria-checked", message.prefs.notifyPolicyChanges ? "true" : "false");
      }
      if (notifyRedactToggle) {
        notifyRedactToggle.checked = message.prefs.notifyRedactionComplete;
        notifyRedactToggle.setAttribute("aria-checked", message.prefs.notifyRedactionComplete ? "true" : "false");
      }
      if (notifyPrivacySelect) {
        notifyPrivacySelect.value = message.prefs.privacyMode;
      }
      if (notificationsStatus) {
        const current = await loadSettings();
        notificationsStatus.textContent = t(current.language, "notifications_saved");
      }
      return;
    }
    if (message.type === "POPUP_ACCOUNT_STATE") {
      if (accountStatus) {
        if (message.error) {
          accountStatus.textContent = message.error.userMessage;
          return;
        }
        renderAccountView(message.account);
        if (message.linked) {
          if (originInput) originInput.value = message.gatewayOrigin ?? "";
          if (keyInput) keyInput.value = "";
          if (message.credentialAvailable === false) {
            if (planSelectRow) planSelectRow.hidden = true;
            if (purchaseBtn) purchaseBtn.hidden = true;
            if (portalBtn) portalBtn.hidden = true;
            accountStatus.textContent =
              "Linked — re-enter your key to continue purchases in this browser session.";
            return;
          }
          if (planSelectRow) planSelectRow.hidden = false;
          if (purchaseBtn) purchaseBtn.hidden = false;
          if (portalBtn) portalBtn.hidden = false;
          accountStatus.textContent = message.accountLabel
            ? `Linked: ${message.accountLabel}`
            : "Linked to your GovernWorld workspace.";
        } else {
          if (planSelectRow) planSelectRow.hidden = true;
          if (purchaseBtn) purchaseBtn.hidden = true;
          if (portalBtn) portalBtn.hidden = true;
          accountStatus.textContent = t(currentLang, "residue_269");
        }
      }
      return;
    }
    if (message.type === "POPUP_ACCOUNT_PURCHASE_URL") {
      if (accountStatus) {
        const current = await loadSettings();
        accountStatus.textContent = t(current.language, "stripe_checkout_opened");
      }
      return;
    }
    if (message.type === "POPUP_ACCOUNT_PORTAL_URL") {
      if (accountStatus) {
        const current = await loadSettings();
        accountStatus.textContent = t(current.language, "billing_portal_opened");
      }
      return;
    }
    if (message.type === "POPUP_OAUTH_STATUS" || message.type === "POPUP_API_STATUS_STATE" || message.type === "POPUP_API_POLICY_STATE") {
      return;
    }
    if (message.type === "POPUP_API_SUBMIT_RESULT" || message.type === "POPUP_COMMUNITY_CONTRIBUTE_RESULT") {
      const submitStatus = document.getElementById("logic-submit-status") as HTMLParagraphElement | null;
      if (submitStatus) {
        submitStatus.hidden = false;
        submitStatus.textContent = message.success
          ? "Rule submitted for review."
          : message.error || "Rule submission unavailable.";
      }
      return;
    }
    if (message.type === "POPUP_MANAGEMENT_STATUS_STATE") {
      if (message.error && officeManagerStatus) {
        officeManagerStatus.textContent = message.error;
        officeManagerStatus.style.color = "var(--gw-crimson, #ef4444)";
      }
      await checkOfficeManagerPairingStatus();
      void refreshProtectionStatus();
      return;
    }
    if (message.type === "POPUP_CUSTOM_PATTERNS_STATE") {
      renderCustomPatterns(message.patterns);
      return;
    }
    if (message.type === "POPUP_WIZARD_ANALYSIS_RESULT") {
      setWizardAnalyzePending(false);
      currentProposals = message.proposals;
      selectedProposalIndex = 0;
      const proposalsHeading = document.getElementById("wizard-proposals-heading");
      if (proposalsHeading) {
        proposalsHeading.textContent = t(
          currentLang,
          wizardProposalHeadingKey(currentProposals.length)
        );
      }
      if (wizardNext2) wizardNext2.disabled = currentProposals.length === 0;
      if (wizardProposalsContainer) {
        wizardProposalsContainer.replaceChildren();
        if (currentProposals.length === 0) {
          const noProp = document.createElement("p");
          noProp.className = "footnote";
          noProp.textContent = t(currentLang, "wizard_no_proposals");
          wizardProposalsContainer.appendChild(noProp);
        } else {
          currentProposals.forEach((analysis, i) => {
            const card = document.createElement("div");
            card.style.padding = "8px";
            card.style.background = "var(--bg-inset)";
            card.style.border = "1px solid var(--border)";
            card.style.borderRadius = "var(--radius-sm)";
            card.style.cursor = "pointer";

            const title = document.createElement("strong");
            title.textContent = t(currentLang, "residue_275");
            title.style.fontSize = "12px";

            const code = document.createElement("code");
            code.textContent = `/${analysis.proposedPattern}/${analysis.proposedFlags}`;
            code.style.display = "block";
            code.style.fontSize = "11px";
            code.style.marginTop = "2px";

            const meta = document.createElement("p");
            meta.className = "footnote";
            meta.textContent = `Matches ${Math.round(analysis.qualityScore * 100)}% of positive examples`;

            card.append(title, code, meta);
            card.addEventListener("click", () => {
              selectedProposalIndex = i;
              Array.from(wizardProposalsContainer.children).forEach((c) => {
                (c as HTMLElement).style.borderColor = "var(--border)";
              });
              card.style.borderColor = "var(--accent)";
            });
            if (i === 0) card.style.borderColor = "var(--accent)";
            wizardProposalsContainer.appendChild(card);
          });
        }
      }
      showWizardStep(2);
      return;
    }
    if (message.type === "POPUP_WIZARD_TEST_RESULT") {
      if (wizardTestResultsBox) {
        const matchesCount = message.testResult.reduce(
          (sum, r) => sum + (r.matched ? r.matchCount : 0),
          0
        );
        wizardTestResultsBox.textContent = `Pattern matched ${matchesCount} instance(s) in sample text.`;
        wizardTestResultsBox.style.color = matchesCount > 0 ? "var(--ok)" : "var(--warning)";
      }
      return;
    }
      })();
    });
  }

  const initialTab = await getActiveWebTab().catch(() => undefined);
  // B2: plain sign-in banner for this tab, fed by the worker's per-tab
  // login-mode flag. Read once on open, then follow session-storage changes
  // so focusing/leaving a login form updates the banner without a reopen.
  const refreshLoginModeBanner = async (): Promise<void> => {
    const banner = document.getElementById("login-mode-banner");
    if (!banner) return;
    let active = false;
    try {
      if (initialTab?.id && typeof chrome !== "undefined" && chrome.storage?.session) {
        const key = loginModeSessionKey(initialTab.id);
        const raw = (await chrome.storage.session.get(key)) as Record<string, unknown>;
        // eslint-disable-next-line security/detect-object-injection
        active = raw?.[key] === true;
      }
    } catch {
      active = false;
    }
    banner.hidden = !active;
  };
  void refreshLoginModeBanner();
  try {
    chrome.storage?.onChanged?.addListener((_changes, area) => {
      if (area === "session") void refreshLoginModeBanner();
    });
  } catch {
    // Banner still reflects the state at open.
  }
  void sendMessage({ type: "POPUP_GET_STATE", requestId: requestId(), ...(initialTab?.id ? { tabId: initialTab.id } : {}) });
  // Sandbox passcode lock: returning to staged work while locked prompts
  // for the passcode before anything staged is shown. The worker withholds
  // the restored session until then; after unlocking, ask for state again
  // so the resume/delete/export dialog can appear.
  void (async () => {
    if (!(await isDocSandboxLockedForUi())) return;
    const [stagedKey, pending] = await Promise.all([
      getStagedFileKey().catch(() => null),
      renderPendingDownloadsFromStorage().catch(() => []),
    ]);
    let hasSession = false;
    try {
      const raw = await chrome.storage?.session?.get("lastDocSession");
      hasSession = !!raw?.lastDocSession;
    } catch {
      hasSession = false;
    }
    if (!stagedKey && pending.length === 0 && !hasSession) return;
    switchTab("document");
    if (await ensureDocSandboxReady(currentLang)) {
      void sendMessage({ type: "POPUP_GET_STATE", requestId: requestId(), ...(initialTab?.id ? { tabId: initialTab.id } : {}) });
      void renderPendingDownloadsFromStorage();
    } else {
      setDocStatus(docSandboxString(currentLang, "doc_sandbox_locked_status"), false);
    }
  })();
  // Listener is registered by now, so this request's broadcast cannot be lost;
  // the direct storage render above already showed any waiting copy.
  wirePendingDownloadsStorageListener();
  void renderPendingDownloadsFromStorage();
  void chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: requestId() }).catch(() => undefined);
  const initialPatterns = await loadCustomPatterns().catch(() => null);
  if (initialPatterns) renderCustomPatterns(initialPatterns);
  void sendMessage({ type: "POPUP_CUSTOM_PATTERNS_GET", requestId: requestId() }).catch(() => {});
  void sendMessage({ type: "POPUP_MANAGEMENT_GET_STATUS", requestId: requestId() }).catch(() => {});
  void sendMessage({ type: "POPUP_API_GET_STATUS", requestId: requestId() }).catch(() => {});

  // Check for Side Panel handoff from toolbar popup
  async function checkWizardSidePanelHandoff(): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;

    try {
      const data = await chrome.storage.local.get("wizardHandoffPending");
      const handoff = data?.wizardHandoffPending as {
        step?: number;
        draftPositiveExamples?: string;
        draftNegativeExamples?: string;
        draftRuleName?: string;
        timestamp?: number;
      } | undefined;

      if (!handoff || typeof handoff !== "object" || Date.now() - (handoff.timestamp ?? 0) > 30_000) return;

      await chrome.storage.local.remove("wizardHandoffPending");

      // 1. Switch to Logic tab
      document.querySelector<HTMLButtonElement>('.tab-btn[data-tab="logic"]')?.click();

      // 2. Open the Wizard modal to Step 1
      if (wizardDialog && !wizardDialog.open) {
        showWizardDialogMode("wizard");
        wizardDialog.showModal();
      }

      // 3. Restore any draft inputs the user typed before clicking Import File
      if (wizardPosInput && handoff.draftPositiveExamples) {
        wizardPosInput.value = handoff.draftPositiveExamples;
        wizardPosInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (wizardNegInput && handoff.draftNegativeExamples) {
        wizardNegInput.value = handoff.draftNegativeExamples;
        wizardNegInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (wizardRuleName && handoff.draftRuleName) {
        wizardRuleName.value = handoff.draftRuleName;
      }

      // 4. Guide the user immediately to the import button & dropzone in the Side Panel
      if (wizardImportStatus) {
        wizardImportStatus.textContent = 'Side Panel active — click "Import File ↗" or drag your file below.';
        wizardImportStatus.hidden = false;
      }

      if (wizardImportFileBtn) {
        wizardImportFileBtn.classList.add("wizard-handoff-highlight");
        wizardPosInput?.classList.add("wizard-dropzone-highlight");

        wizardImportFileBtn.focus({ preventScroll: true });
        wizardImportFileBtn.scrollIntoView({ behavior: "smooth", block: "center" });

        const clearHighlight = (): void => {
          wizardImportFileBtn.classList.remove("wizard-handoff-highlight");
          wizardPosInput?.classList.remove("wizard-dropzone-highlight");
        };

        wizardImportFileBtn.addEventListener("click", clearHighlight, { once: true });
        wizardPosInput?.addEventListener("drop", clearHighlight, { once: true });
        window.setTimeout(clearHighlight, 4200);
      }
    } catch {
      // Ignore
    }
  }

  async function checkDocSidePanelHandoff(): Promise<void> {
    if (!isSidePanelContext || typeof chrome === "undefined" || !chrome.storage?.local) return;
    try {
      const data = await chrome.storage.local.get("docHandoffPending");
      const handoff = data?.docHandoffPending as { timestamp?: number } | undefined;
      if (!handoff || typeof handoff !== "object" || Date.now() - (handoff.timestamp ?? 0) > 30_000) return;
      await chrome.storage.local.remove("docHandoffPending");
      switchTab("document");
      setDocStatus(t(currentLang, "doc_handoff_hint"), false);
      const dz = document.getElementById("doc-dropzone");
      if (dz) {
        dz.classList.add("wizard-dropzone-highlight");
        dz.focus({ preventScroll: true });
        dz.scrollIntoView({ behavior: "smooth", block: "center" });
        window.setTimeout(() => dz.classList.remove("wizard-dropzone-highlight"), 4200);
      }
    } catch {
      // Ignore
    }
  }

  void checkWizardSidePanelHandoff();
  void checkDocSidePanelHandoff();

  // Readiness marker for the automated harnesses, set only once every listener
  // above is bound.
  //
  // `initPopup` awaits settings and storage before it attaches anything, which
  // takes seconds on a cold profile. The harnesses used a fixed 2-2.5s sleep and
  // then drove the UI, so they dispatched events on inputs with nothing bound to
  // them and reported the resulting silence as a product failure. They now poll
  // for this instead of guessing.
  //
  // Placed at the very end deliberately: any earlier and it would claim the popup
  // is interactive while it is not.
  document.documentElement.dataset.gwReady = "1";
}
