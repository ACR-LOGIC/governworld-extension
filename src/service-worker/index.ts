// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { validateMessage, chunkFindingsByByteBudget, DEFAULT_FINDINGS_CHUNK_BYTES, type ImageCandidate } from "../shared/messages.js";
import { loadSettings, saveSettings, isCloudAllowed, isAllowedGatewayOrigin, meetsThreshold, downgradeCoverageForReducedChecking } from "../shared/settings.js";
import { recordAudit, exportSignedAuditLog, handlePopupRecordAudit } from "./auditService.js";
import type { Settings } from "../shared/settings.js";
import { MAX_MESSAGE_BYTES, type DocKind, type PopupState, type ScanMode, type WorkerMessage, type ExtensionMessage, type Finding, type FindingCategory, type PopupFromWorker, type Rect, type RedactionOptions, type ScanSettingsMessage, type ScanCoverageStatus, type IncompleteWindowInfo } from "../shared/types.js";
import type { PriorityItem } from "../shared/priorityItems.js";
import {
  previewDocument,
  scanDocumentForNames,
  scanDocumentForMedicalTerms,
  redactDocument,
  countDocument,
  restoreLastSession,
  clearSession as clearDocSession,
  cancelDocument as cancelDocSession,
  purgeOrphanedStagedKeys,
  purgeExpiredDocuments,
  getStagedStorageAudit,
  purgeStagedData,
  clearAllFiles,
  storeFile,
  deleteFile,
  hasStagedDocument,
  sha256Hex,
  unlockSession as unlockDocSession,
  lockAllSessions as lockAllDocSessions,
  isDocSandboxLocked,
} from "./documents.js";
import { DocumentCancelledError } from "../document-pipeline/contract.js";
import { analyzeExamples, testPattern } from "../shared/wizardAnalyzer.js";
import { captureImage, stageCapturedImage, ImageCaptureError } from "./captureImage.js";
import {
  GovernWorldApiClient,
  getApiUrl,
  setApiUrl,
  getStoredTokens,
  saveAuthSession,
  clearAuthSession,
  getAuthMetadata,
  checkHealth,
  performBootstrap,
  syncPolicy,
  submitLogic,
  getCachedCapabilities,
  hasCapability,
  isTrustedPolicyPublicKeyConfigured,
  validateApiUrl,
} from "../api/index.js";
import {
  getSupabasePairingStatus,
  redeemSupabasePairingCode,
  unpairSupabaseSeat,
} from "../api/supabasePairing.js";
import { parseAccountView, NO_ACCOUNT } from "../shared/account.js";
import type { AccountView } from "../shared/account.js";
import {
  loadCustomPatterns,
  saveCustomPattern,
  deleteCustomPattern,
} from "../shared/customPatterns.js";
import { rearmGuardOnNavigation, syncSiteProtection } from "./siteProtection.js";
import { clearGuardArmed, markGuardArmed } from "../shared/guardArmedTabs.js";
import { loadEnterprisePolicy, resolveEffectiveProtection } from "../shared/enterprisePolicy.js";
import { MAX_DOC_BYTES } from "../shared/docLimits.js";
import { evaluateDestinationPolicy, fetchWithPolicy, readBoundedArrayBuffer } from "../shared/networkGuard.js";
import { sanitizeErrorForLog } from "../shared/errorSanitizer.js";
import { runOAuthConnectFlow, runOAuthCallbackFlow } from "./oauthService.js";
import {
  loadManagementEnrollment,
  saveManagementEnrollment,
  clearManagementEnrollment,
  loadLastAppliedManagedPolicy,
  ManagementEnrollment,
} from "../shared/managedPolicy.js";
import { syncManagedPolicy, checkSubscriptionRecovery } from "./policySyncService.js";
import {
  buildBillingReturnUrls,
  isAllowedBillingPortalUrl,
  isAllowedCheckoutUrl,
} from "../shared/billing.js";
import {
  scheduleHeartbeatAlarm,
  clearHeartbeatAlarm,
  sendHeartbeatStatusCheck,
  recordCleanShutdown,
  syncUninstallHook,
  ALARM_NAME_HEARTBEAT,
} from "./heartbeatService.js";
import { detectBrowserFamily } from "../shared/browserFamily.js";
import {
  computeDeviceActivationHash,
  computeUserEmailHash,
  unlinkAndResetToDefaults,
} from "../shared/multiBrowserLicensing.js";
import {
  ALARM_NAME_PENDING_DOWNLOADS_SWEEP,
  cancelPendingRedactedDownload,
  confirmFallbackRedactedDownload,
  discardPendingRedactedDownload,
  handleRedactedDownloadChanged,
  loadPendingRedactedDownloads,
  reconcilePendingRedactedDownloads,
  retryPendingRedactedDownload,
  schedulePendingDownloadsRetentionAlarm,
  stageRedactedCopyForDownload,
  sanitizeRedactedFilename,
  suggestedFilenameForDownload,
  updatePendingRedactedDownload,
  type DownloadUrlProvider,
} from "./redactedDownloads.js";
import { docDeleteFile, docGetStagedStats, docStoreFile } from "../shared/docDb.js";
import { ensureOffscreenDocument } from "../document-pipeline/browser.js";
import { delegatedStagedCryptoForOffscreen } from "../shared/docSandbox.js";
import {
  FRAME_INJECT_TIMEOUT_MS,
  FRAME_PROBE_TIMEOUT_MS,
  FRAME_SCAN_BARRIER_TIMEOUT_MS,
  clearTabFrameMap,
  computeFrameCoverageReport,
  injectContentScriptAllFrames,
  loadTabFrameMap,
  probeInjectedFrames,
  runFrameScanBarrier,
  saveTabFrameMap,
  sendToFrame,
  type TrackedFrame,
} from "./frameScanner.js";
import { getInstallationId } from "../api/config.js";
import {
  commitProxyScanDecision,
  ensureProxyAutoPairStarted,
  handleProxyMessage,
} from "../proxy/index.js";
import {
  DEFAULT_ACTION_TITLE,
  LOGIN_MODE_BADGE_TEXT,
  loginModeSessionKey,
} from "../shared/loginMode.js";
import { t } from "../shared/i18n.js";
import { countSummary } from "../shared/scanTruth.js";

/**
 * Scan settings with admin-mandated categories merged in. Page scans must not
 * narrow below the enterprise floor: without this, a locked policy would hold
 * for pastes but silently miss mandated categories on scans.
 */
async function buildEffectiveScanSettingsMessage(settings: Settings): Promise<ScanSettingsMessage> {
  try {
    const policy = await loadEnterprisePolicy();
    return buildScanSettingsMessage(
      settings,
      resolveEffectiveProtection(settings, policy).enabledCategories,
      policy.managed ? policy.enforcedCategories : []
    );
  } catch {
    return buildScanSettingsMessage(settings);
  }
}

/**
 * Extension service worker (MV3). Permission-aware orchestration: owns all
 * network requests (none in local mode), enforces consent gating, injects the
 * content script only after a deliberate user action, and validates every
 * message from popup/content scripts before acting on it.
 */

const SESSION_KEY_PREFIX = "scan:";
const SCAN_TIMEOUT_MS = 60_000;
/** How long a transient outcome marker stays on the badge. */
const TAB_STATUS_MS = 4_000;
const FETCH_TIMEOUT_MS = 10_000;
/** Decrypted Priority Items are session-only and disappear with worker restart. */
let activePriorityItemsSession: PriorityItem[] = [];
/**
 * Whether the popup has unlocked the vault in this worker lifetime. Distinct
 * from an empty item list: unlocked-with-zero-items and locked must read
 * differently to the paste/submit guard, or a locked vault looks identical
 * to "nothing to protect" and the guard silently stops checking.
 */
let priorityItemsSessionUnlocked = false;

/**
 * Tell every tab's paste/submit guard the Priority Items session changed.
 * The ping carries no values; each guard re-fetches through the authorized
 * content-message channel, and a lock therefore clears guard caches.
 */
async function notifyPriorityItemsSessionChanged(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs
        .filter((tab) => typeof tab.id === "number")
        .map((tab) =>
          chrome.tabs
            .sendMessage(tab.id as number, {
              type: "PRIORITY_ITEMS_SESSION_CHANGED",
              requestId: `pg_${Date.now().toString(36)}`,
            })
            .catch(() => undefined)
        )
    );
  } catch {
    // Guards also refresh on focus/settings change; a missed ping is not fatal.
  }
}

function buildScanSettingsMessage(
  settings: Settings,
  enabledCategories: ScanSettingsMessage["enabledCategories"] = settings.enabledCategories,
  protectedCategories: ScanSettingsMessage["enabledCategories"] = []
): ScanSettingsMessage {
  return {
    enabledCategories,
    ...(protectedCategories.length > 0 ? { protectedCategories } : {}),
    maxVisibleChars: settings.maxVisibleChars,
    maxNodeChars: settings.maxNodeChars,
    maskPlaceholders: settings.maskPlaceholders,
    sessionTimeoutMs:
      settings.sessionTimeout === "never"
        ? 0
        : settings.sessionTimeout === "5m"
          ? 5 * 60 * 1000
          : settings.sessionTimeout === "15m"
            ? 15 * 60 * 1000
            : 30 * 60 * 1000,
    confidenceThresholds: settings.confidenceThresholds,
    autoMaskSingleNames: settings.autoMaskSingleNames,
    medicalDictionaryEnabled: settings.medicalDictionaryEnabled,
    clinicMode: settings.clinicMode,
    priorityItemsEnabled: settings.priorityItemsEnabled,
    ...(settings.priorityItemsEnabled && activePriorityItemsSession.length > 0 ? { priorityItems: activePriorityItemsSession.map((item) => ({ ...item })) } : {}),
    // Locked vault must be distinguishable from "no items": a scan that
    // could not check Priority Items must never report full coverage.
    ...(settings.priorityItemsEnabled && !priorityItemsSessionUnlocked ? { priorityItemsLocked: true } : {}),
    alwaysScanNames: settings.alwaysScanNames,
    alwaysScanMedicalTerms: settings.alwaysScanMedicalTerms,
    rescanOnNavigation: settings.rescanOnNavigation,
  };
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

interface SessionState {
  sessionId: string;
  mode: ScanMode;
  findings: Finding[];
  /**
   * Carries the honest scan verdict across the worker lifetime. It is stored
   * rather than recomputed because the worker is terminated between the scan
   * and the popup opening, and a coverage panel that fell back to "unknown" on
   * every reopen would be worse than useless.
   */
  stats: {
    visibleChars: number;
    attrChars?: number;
    truncated: boolean;
    windowsScanned?: number;
    windowsTotal?: number;
    incompleteWindows?: IncompleteWindowInfo[];
    findingsTruncated?: boolean;
    totalFindings?: number;
    imageCandidates?: ImageCandidate[];
    coverageStatus?: ScanCoverageStatus;
    deferredMediaCount?: number;
    coverageWarnings?: import("../shared/types.js").CoverageWarning[];
    domFramesSeen?: number;
    sameOriginFramesRead?: number;
    frameBoundaries?: import("../shared/types.js").ScanStats["frameBoundaries"];
    frameCoverage?: import("../shared/types.js").ScanStats["frameCoverage"];
    /**
     * Inaccessible boundaries reported by scanned child frames (frames
     * nested inside a cross-origin frame), keyed by reporting frameId so
     * a repeat result from the same frame replaces rather than duplicates.
     * Without this, a hanging nested frame was invisible and coverage
     * claimed "All frames scanned".
     */
    childFrameBoundaries?: Record<
      string,
      {
        domFramesSeen: number;
        sameOriginFramesRead: number;
        boundaries: NonNullable<import("../shared/types.js").ScanStats["frameBoundaries"]>;
      }
    >;
    skippedProfiles?: string[];
    exceptedCount?: number;
  };
  scannedAt: number;
  scanning: boolean;
  /**
   * True for the placeholder written while a same-document navigation
   * rescan is in flight: findings/counts are empty (stale results hidden)
   * and scanning is true (loading shown) until the fresh result lands.
   */
  navigationRescan?: boolean;
  /** Custom profile selection the scan ran with, carried across navigation rescans. */
  selectedProfileIds?: string[];
  /** Stack of previously-applied finding-id sets for undo. Newest last. */
  maskHistory?: string[][];
  /** Finding IDs currently painted on the page overlay (used to snapshot prior state for undo). */
  activeMaskIds?: string[];
}

const MAX_MASK_HISTORY = 10;

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

function pushMaskHistory(state: SessionState, previousIds: string[]): SessionState {
  const history = [...(state.maskHistory ?? []), previousIds];
  return { ...state, maskHistory: history.slice(-MAX_MASK_HISTORY) };
}

function isSubsetIds(a: readonly string[], b: readonly string[]): boolean {
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

/**
 * History snapshot for one apply (Run14 undo-all): each checkbox toggle
 * auto-applies, so unchecking 8 masks one by one used to push 8,7,6,... and
 * Undo restored 1, then 2, instead of all 8 in one press. A run of
 * same-direction applies (only removing, or only adding) is ONE user
 * gesture: keep the earliest snapshot, push nothing for the steps inside
 * the run. Changing direction starts a new undo step.
 */
function snapshotMaskHistory(
  state: SessionState,
  previousIds: string[],
  nextIds: string[]
): SessionState {
  if (sameIdSet(previousIds, nextIds)) return state;
  const top = state.maskHistory?.[state.maskHistory.length - 1];
  if (top) {
    const removalRun = isSubsetIds(nextIds, previousIds) && isSubsetIds(previousIds, top);
    const additionRun = isSubsetIds(previousIds, nextIds) && isSubsetIds(top, previousIds);
    if (removalRun || additionRun) return state;
  }
  return pushMaskHistory(state, previousIds);
}

/** Finding IDs a scan result says are painted (selected) right now. */
function selectedFindingIds(findings: readonly Finding[]): string[] {
  return findings.filter((f) => f.selected).map((f) => f.id);
}

/**
 * Mask state to stamp on a scan-result session write (Item 3 undo):
 * activeMaskIds is seeded from the result's selected findings — masks
 * paint on scan, so that IS the painted set — and maskHistory carries
 * over from the same session. Scan-result writes used to set neither,
 * so the first uncheck-all / single uncheck / Remove All pushed an
 * empty previous set and Undo restored nothing, and a mutation-rescan
 * emit wiped the history the user had built. A genuinely new session
 * (fresh scan, navigation) passes no prior and starts with no history.
 */
function seededMaskState(
  findings: readonly Finding[],
  prior?: SessionState | null
): { activeMaskIds: string[]; maskHistory: string[][] } {
  return {
    activeMaskIds: selectedFindingIds(findings),
    maskHistory: prior ? [...(prior.maskHistory ?? [])] : [],
  };
}

interface PendingScanEntry {
  requestId: string;
  sessionId: string;
  timer: ReturnType<typeof setTimeout>;
  subframeTimer?: ReturnType<typeof setTimeout>;
  expectedFrameIds: Set<number>;
  receivedFrameIds: Set<number>;
  subframesDispatched: boolean;
  /**
   * Child-frame results the A7 completion barrier requires before this scan
   * may finalize as complete. Set when the top frame reports inaccessible
   * iframes; until it is met the session stays scanning (never a premature
   * "complete" that drops a slow frame's finding).
   */
  neededChildResults?: number;
}

/**
 * Barrier satisfaction: every expected frame answered AND at least the
 * needed number of child results arrived. The count matters because a slow
 * frame may not be discovered (hence not yet expected) when faster frames
 * answer — expected-set alone finalized without it.
 */
function frameBarrierSatisfied(entry: PendingScanEntry): boolean {
  const receivedChildren = [...entry.receivedFrameIds].filter((fid) => fid > 0).length;
  return (
    receivedChildren >= (entry.neededChildResults ?? 0) &&
    [...entry.expectedFrameIds].every((fid) => entry.receivedFrameIds.has(fid))
  );
}

const pendingScans = new Map<number, PendingScanEntry>();

function clearPendingScan(tabId: number): PendingScanEntry | undefined {
  const entry = pendingScans.get(tabId);
  if (entry) {
    clearTimeout(entry.timer);
    if (entry.subframeTimer) clearTimeout(entry.subframeTimer);
    pendingScans.delete(tabId);
  }
  return entry;
}
const pendingResultChunks = new Map<
  string,
  { tabId: number; sessionId: string; totalChunks: number; chunks: Map<number, Finding[]> }
>();

function clearPendingChunksForTab(tabId: number): void {
  for (const [key, entry] of pendingResultChunks) {
    if (entry.tabId === tabId) pendingResultChunks.delete(key);
  }
}

function sessionKey(tabId: number): string {
  return `${SESSION_KEY_PREFIX}${tabId}`;
}

/**
 * Runtime guard for a value read back out of chrome.storage.session.
 *
 * Storage is a trust boundary: any extension page can write to it, and the
 * value may be absent, truncated, or written by an older version of the
 * extension. Returning it unvalidated would let a malformed session drive the
 * scan flow, so an unrecognisable value is treated as "no session" and the
 * caller starts fresh.
 */
function isSessionState(value: unknown): value is SessionState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<SessionState>;
  return (
    typeof v.sessionId === "string" &&
    (v.mode === "local" || v.mode === "cloud") &&
    Array.isArray(v.findings) &&
    typeof v.stats === "object" &&
    v.stats !== null &&
    typeof v.stats.visibleChars === "number" &&
    typeof v.stats.truncated === "boolean" &&
    (v.stats.windowsScanned === undefined || (typeof v.stats.windowsScanned === "number" && Number.isSafeInteger(v.stats.windowsScanned) && v.stats.windowsScanned >= 0)) &&
    (v.stats.windowsTotal === undefined || (typeof v.stats.windowsTotal === "number" && Number.isSafeInteger(v.stats.windowsTotal) && v.stats.windowsTotal >= 0)) &&
    (v.stats.incompleteWindows === undefined || Array.isArray(v.stats.incompleteWindows)) &&
    (v.stats.coverageWarnings === undefined || Array.isArray(v.stats.coverageWarnings)) &&
    (v.stats.findingsTruncated === undefined || typeof v.stats.findingsTruncated === "boolean") &&
    (v.stats.totalFindings === undefined ||
      (typeof v.stats.totalFindings === "number" &&
        Number.isSafeInteger(v.stats.totalFindings) &&
        v.stats.totalFindings >= 0)) &&
    // A stored verdict from an older build, or one written by a future build
    // with a different enum, must not be surfaced as-is. Dropping it makes the
    // panel show "not completed", which is the safe direction.
    (v.stats.coverageStatus === undefined || SCAN_COVERAGE_STATUS_VALUES.has(v.stats.coverageStatus)) &&
    (v.stats.deferredMediaCount === undefined ||
      (typeof v.stats.deferredMediaCount === "number" &&
        Number.isSafeInteger(v.stats.deferredMediaCount) &&
        v.stats.deferredMediaCount >= 0)) &&
    typeof v.scannedAt === "number" &&
    typeof v.scanning === "boolean"
  );
}

const SCAN_COVERAGE_STATUS_VALUES: ReadonlySet<string> = new Set<ScanCoverageStatus>([
  "FULLY_SCANNED",
  "PARTIALLY_SCANNED",
  "UNSUPPORTED_CONTENT_PRESENT",
  "BLOCKED_BY_BROWSER_SECURITY",
  "NO_SENSITIVE_DATA_DETECTED",
  "SCAN_FAILED",
]);

async function readSession(tabId: number): Promise<SessionState | null> {
  const key = sessionKey(tabId);
  const raw: unknown = await chrome.storage.session.get(key);
  if (typeof raw !== "object" || raw === null) return null;
  // eslint-disable-next-line security/detect-object-injection
  const value = (raw as Record<string, unknown>)[key];
  return isSessionState(value) ? value : null;
}

async function writeSession(tabId: number, state: SessionState): Promise<void> {
  await chrome.storage.session.set({ [sessionKey(tabId)]: state });
}

async function clearSession(tabId: number): Promise<void> {
  await chrome.storage.session.remove(sessionKey(tabId));
  clearBadgeForTab(tabId);
}

export function updateBadgeForTab(tabId: number, count: number, forceColor?: string): void {
  try {
    void (async () => {
      const settings = await loadSettings().catch(() => null);
      const badgeEnabled = settings ? settings.notificationPrefs?.badgeEnabled ?? true : true;
      if (!badgeEnabled) {
        if (chrome.action?.setBadgeText) {
          void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
        }
        return;
      }
      const clinicBadgeMap: Record<string, string> = {
        pediatrics: "PEDI",
        obgyn: "OBGY",
        geriatrics: "GERI",
        urology: "UROL",
      };
      const clinicTag =
        settings?.medicalDictionaryEnabled && settings?.clinicMode && settings.clinicMode !== "general"
          ? clinicBadgeMap[settings.clinicMode] ?? ""
          : "";
      if (chrome.action?.setBadgeText) {
        void chrome.action.setBadgeText({
          tabId,
          text: count > 0 ? (count > 99 ? "99+" : String(count)) : clinicTag,
        }).catch(() => undefined);
      }
      if (chrome.action?.setBadgeBackgroundColor) {
        void chrome.action.setBadgeBackgroundColor({
          tabId,
          color: forceColor ?? (count > 0 ? "#E53E3E" : "#2563EB"),
        }).catch(() => undefined);
      }
    })();
  } catch {
    // Best-effort badge update
  }
}

export function clearBadgeForTab(tabId: number): void {
  try {
    if (chrome.action?.setBadgeText) {
      void chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
    }
  } catch {
    // Best-effort badge clear
  }
}

/** Transient per-tab badge markers for actions that have no open UI. */
type TabStatus = "ok" | "failed";

const TAB_STATUS_PREFIX = "action-status:";
const tabStatusTimers = new Map<number, ReturnType<typeof setTimeout>>();

function tabStatusKey(tabId: number): string {
  return `${TAB_STATUS_PREFIX}${tabId}`;
}

/**
 * The marker deadline lives in storage.session, not just in a timer, because
 * MV3 terminates an idle worker at will. A timer alone would leave a `!` stuck
 * on the toolbar for the rest of the browser session if the worker happened to
 * be reclaimed in the four seconds the marker was meant to last — replacing one
 * kind of dishonesty with another. The deadline is read back at worker start so
 * an abandoned marker is put right even then.
 */
async function persistTabStatus(tabId: number, expiresAt: number): Promise<void> {
  try {
    await chrome.storage.session.set({ [tabStatusKey(tabId)]: expiresAt });
  } catch {
    // The in-memory timer still restores the badge; storage is the belt.
  }
}

/**
 * Report the outcome of an action the user started from somewhere with no
 * surface to show it on — a right-click menu item, a keyboard shortcut.
 *
 * A context-menu click never has the popup open, and a successful action is
 * self-evident: masks appear on the page, the redacted text lands on the
 * clipboard. A FAILURE is not self-evident at all. The worker used to discard
 * the content script's reply entirely, so "no text selected" and the genuine
 * work of redacting a selection were indistinguishable — the menu item that
 * cannot possibly succeed (it is registered for the `page` context) sat there
 * doing nothing, silently, forever.
 *
 * The badge is the only always-available per-tab surface: it needs no
 * permission, is not gated on a setting, and clears itself on navigation. The
 * finding count it normally shows is restored when the marker expires, so the
 * two never disagree for longer than the marker is meant to be read.
 */
function flashTabStatus(tabId: number, status: TabStatus): void {
  const text = status === "ok" ? "\u2713" : "!";
  const color = status === "ok" ? "#2563EB" : "#E53E3E";
  try {
    void chrome.action?.setBadgeText?.({ tabId, text }).catch(() => undefined);
    void chrome.action?.setBadgeBackgroundColor?.({ tabId, color }).catch(() => undefined);
  } catch {
    // Best-effort
  }
  const existing = tabStatusTimers.get(tabId);
  if (existing) clearTimeout(existing);
  const expiresAt = Date.now() + TAB_STATUS_MS;
  void persistTabStatus(tabId, expiresAt);
  tabStatusTimers.set(
    tabId,
    setTimeout(() => {
      tabStatusTimers.delete(tabId);
      void restoreFindingBadge(tabId);
    }, TAB_STATUS_MS)
  );
}

/**
 * Put right any status marker whose worker was reclaimed before its timer
 * fired. Runs at worker start, next to the site-protection reconciliation.
 */
export async function reconcileTabStatuses(): Promise<void> {
  try {
    const stored = await chrome.storage.session.get(null);
    const now = Date.now();
    const expired: number[] = [];
    const expiredKeys: string[] = [];
    const garbageKeys: string[] = [];
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(TAB_STATUS_PREFIX)) continue;
      const tabId = Number(key.slice(TAB_STATUS_PREFIX.length));
      if (!Number.isSafeInteger(tabId) || tabId < 0) {
        // Not something we wrote. Left alone rather than deleted: this worker
        // is not the only writer of chrome.storage.session.
        garbageKeys.push(key);
        continue;
      }
      // A marker whose deadline has passed needs its badge put right. A marker
      // whose deadline has NOT passed is still legitimately on screen — the
      // failure it reports has not been read yet — so it is kept and its timer
      // rescheduled. Clearing it here would drop the only record that the badge
      // is showing a failure, leaving a "!" nothing can ever clear.
      if (typeof value !== "number" || !Number.isFinite(value) || value <= now) {
        expired.push(tabId);
        expiredKeys.push(key);
      }
    }
    void garbageKeys;
    if (expiredKeys.length === 0) return;
    await chrome.storage.session.remove(expiredKeys);
    for (const tabId of expired) await restoreFindingBadge(tabId);
  } catch {
    // Housekeeping is best-effort: a failure must never block the worker.
  }
}

/** Put the finding count back after a transient status marker expires. */
async function restoreFindingBadge(tabId: number): Promise<void> {
  const session = await readSession(tabId);
  if (session) updateBadgeForTab(tabId, session.findings.length);
  else clearBadgeForTab(tabId);
}

/**
 * Tell the user an action failed, out loud when they have asked to be told.
 *
 * The badge marker is the floor: it always happens. A notification is additive
 * and stays behind the same gates as every other notification this extension
 * sends (the setting AND the optional permission), because a failure notice is
 * not worth overriding a user's stated preference for.
 */
/** True when the user has granted the optional notifications permission. */
async function notificationsGranted(): Promise<boolean> {
  try {
    return (await chrome.permissions.contains({ permissions: ["notifications"] })) as boolean;
  } catch {
    return false;
  }
}

export interface ExtensionNotificationPayload {
  tabId?: number;
  event: "scan_findings" | "paste_intercept" | "policy_change" | "redaction_complete" | "action_failure";
  level?: "info" | "success" | "warning" | "danger";
  title: string;
  message: string;
  count?: number;
  categories?: Record<string, number>;
}

export async function dispatchExtensionNotification(payload: ExtensionNotificationPayload): Promise<void> {
  try {
    const settings = await loadSettings();
    const prefs = settings.notificationPrefs;

    if (payload.event === "scan_findings" && !prefs.notifyCriticalFindings) return;
    if (payload.event === "paste_intercept" && !prefs.notifyPasteInterception) return;
    if (payload.event === "policy_change" && !prefs.notifyPolicyChanges) return;
    if (payload.event === "redaction_complete" && !prefs.notifyRedactionComplete) return;

    let displayTitle = payload.title;
    let displayMessage = payload.message;

    if (prefs.privacyMode === "minimal" && payload.event === "scan_findings") {
      const c = payload.count ?? 1;
      displayTitle = "GovernWorld \u2014 Sensitive Data Detected";
      displayMessage = `${c} sensitive item${c === 1 ? "" : "s"} detected on this page.`;
    }

    // 1. In-page Toast HUD (closed shadow DOM in active tab)
    if (prefs.toastEnabled && payload.tabId !== undefined && payload.tabId > 0) {
      void chrome.tabs.sendMessage(payload.tabId, {
        type: "CONTENT_SHOW_TOAST",
        requestId: `toast-${Date.now()}`,
        level: payload.level ?? "info",
        title: displayTitle,
        message: displayMessage,
      }).catch(() => undefined);
    }

    // 2. Desktop OS notification (gated by optional permission)
    if (prefs.systemEnabled && (await notificationsGranted())) {
      await chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
        title: displayTitle,
        message: displayMessage,
        priority: payload.level === "danger" ? 1 : 0,
      });
    }

    // 3. Action badge counter/status
    if (prefs.badgeEnabled && payload.tabId !== undefined && payload.tabId > 0) {
      if (payload.event === "scan_findings" && payload.count !== undefined) {
        updateBadgeForTab(payload.tabId, payload.count);
      } else if (payload.event === "action_failure") {
        flashTabStatus(payload.tabId, "failed");
      } else if (payload.event === "redaction_complete") {
        flashTabStatus(payload.tabId, "ok");
      }
    }
  } catch {
    // Fail closed
  }
}

async function maybeNotifyFindings(findings: Finding[], tabId?: number): Promise<void> {
  if (findings.length === 0) return;
  const counts = countByCategory(findings);
  const top = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([category, n]) => `${n} ${category.replace(/_/g, " ")}`)
    .join(", ");
  await dispatchExtensionNotification({
    tabId,
    event: "scan_findings",
    level: "warning",
    title: "GovernWorld \u2014 sensitive data found",
    message: `${findings.length} value${findings.length === 1 ? "" : "s"} detected on this page: ${top}.`,
    count: findings.length,
    categories: counts,
  });
}

async function reportActionFailure(tabId: number, userMessage: string): Promise<void> {
  flashTabStatus(tabId, "failed");
  console.warn(`[governworld] ${userMessage}`);
  await dispatchExtensionNotification({
    tabId,
    event: "action_failure",
    level: "danger",
    title: "GovernWorld \u2014 action not completed",
    message: userMessage,
  });
}

/** True when the content script confirmed the action rather than refusing it. */
function actionOk(response: unknown): boolean {
  return typeof response === "object" && response !== null && (response as { ok?: unknown }).ok === true;
}

/** The content script's error string, when it refused. Never page content. */
function actionError(response: unknown): string | undefined {
  if (actionOk(response)) return undefined;
  const error = (response as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.length > 0 && error.length <= 200 ? error : undefined;
}

/**
 * Category counts from a content-script reply, for a metadata-only audit
 * record. Storage is a trust boundary, so the shape is re-validated rather than
 * trusted: a malformed counts object is dropped, never coerced.
 */
function actionCounts(response: unknown): Record<string, number> | undefined {
  const counts = (response as { counts?: unknown } | null)?.counts;
  if (typeof counts !== "object" || counts === null) return undefined;
  const clean: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length === 0 || key.length > 64) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    // eslint-disable-next-line security/detect-object-injection
    clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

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
 * A tab GovernWorld can actually scan: an identified web page or optional local file:// tab
 * (when Chrome's "Allow access to file URLs" toggle is enabled by the user).
 * Internal extension pages and the extension's own URLs are never scannable.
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

export const FILE_URL_ACCESS_ERROR_MESSAGE =
  'Local file scanning requires Chrome\'s "Allow access to file URLs" toggle. Open chrome://extensions, select GovernWorld Data Authority -> Details, enable "Allow access to file URLs", and try again (or upload the file in Document Studio).';

/**
 * Checks whether Chrome's per-extension "Allow access to file URLs" toggle is enabled.
 * Handles both Promise-based and callback-based Chrome APIs; returns true if unavailable.
 */
export async function isFileSchemeAccessAllowed(): Promise<boolean> {
  const fn = (
    chrome.extension as
      | {
          isAllowedFileSchemeAccess?: (
            cb?: (isAllowedAccess: boolean) => void
          ) => boolean | Promise<boolean> | void;
        }
      | undefined
  )?.isAllowedFileSchemeAccess;
  if (typeof fn !== "function") return true;
  let settleCallback: ((allowed: boolean) => void) | undefined;
  const callbackPromise = new Promise<boolean>((resolve) => {
    settleCallback = (allowed: boolean) => resolve(Boolean(allowed));
  });
  try {
    const maybeResult = fn((allowed: boolean) => {
      settleCallback?.(allowed);
    });
    if (maybeResult !== undefined) {
      return Boolean(await maybeResult);
    }
    return await callbackPromise;
  } catch {
    return false;
  }
}

/**
 * Resolve the web page a scan should target.
 *
 * Only a real web page is ever returned. Earlier this fell back to the focused
 * tab after filtering extension URLs out, which meant an extension page (the
 * popup, or landing/privacy opened as a tab) could be handed back as a scan
 * target. Scan sessions are keyed by tab id, so the worker then looked for a
 * session belonging to the extension and reported "Run a scan first" for a scan
 * that had in fact succeeded. Returning nothing is the honest answer: there is
 * no page to scan. Callers already treat undefined as "no session".
 */
export async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  // Strategy 1: Active tab in last focused window
  const [focusedTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (isScannableTab(focusedTab)) {
    return focusedTab;
  }

  // Strategy 2: Active tab in current window
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (isScannableTab(currentTab)) {
    return currentTab;
  }

  // Strategy 3: Any active HTTP/HTTPS tab in any window
  const allTabs = await chrome.tabs.query({});
  return allTabs.find((t) => t.active && isScannableTab(t));
}

const PINNED_TARGET_KEY = "pinnedScanTarget";

interface StoredPinnedTarget {
  status: import("../shared/types.js").PinnedTargetStatus;
  pinnedTabId: number | null;
  title?: string;
  url?: string;
  domain?: string;
  scannedUrl?: string;
  closedTitle?: string;
  closedDomain?: string;
}

let lastPinnedTargetInfo: import("../shared/types.js").PinnedTargetInfo | undefined;

function tabDomain(url?: string): string {
  if (!url) return "";
  if (url.startsWith("file://")) return "local file";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function tabDisplayTitle(tab: chrome.tabs.Tab | undefined, fallback?: string): string {
  const rawTitle = typeof tab?.title === "string" ? tab.title.trim() : "";
  if (rawTitle.length > 0) return rawTitle.slice(0, 140);
  const host = tabDomain(tab?.url);
  if (host.length > 0) return host;
  if (fallback && fallback.trim().length > 0) return fallback.trim().slice(0, 140);
  return tab?.id ? `Tab #${tab.id}` : "Untitled tab";
}

function isStoredPinnedTarget(value: unknown): value is StoredPinnedTarget {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<StoredPinnedTarget>;
  if (v.status !== "unpinned" && v.status !== "pinned" && v.status !== "navigated" && v.status !== "closed") {
    return false;
  }
  if (v.pinnedTabId !== null && (typeof v.pinnedTabId !== "number" || !Number.isSafeInteger(v.pinnedTabId) || v.pinnedTabId <= 0)) {
    return false;
  }
  return true;
}

async function readPinnedTarget(): Promise<StoredPinnedTarget | null> {
  try {
    const raw: unknown = await chrome.storage.session.get(PINNED_TARGET_KEY);
    if (typeof raw !== "object" || raw === null) return null;
    // eslint-disable-next-line security/detect-object-injection
    const value = (raw as Record<string, unknown>)[PINNED_TARGET_KEY];
    return isStoredPinnedTarget(value) ? value : null;
  } catch {
    return null;
  }
}

async function writePinnedTarget(target: StoredPinnedTarget): Promise<void> {
  try {
    await chrome.storage.session.set({ [PINNED_TARGET_KEY]: target });
  } catch {
    // Best-effort session storage persistence
  }
}

async function listScannableTabs(): Promise<import("../shared/types.js").ScannableTabSummary[]> {
  try {
    const allTabs = await chrome.tabs.query({});
    const out: import("../shared/types.js").ScannableTabSummary[] = [];
    for (const t of allTabs) {
      if (!isScannableTab(t) || !t.id || !t.url) continue;
      out.push({
        tabId: t.id,
        title: tabDisplayTitle(t),
        url: t.url,
        domain: tabDomain(t.url),
        active: Boolean(t.active),
        ...(t.favIconUrl ? { favIconUrl: t.favIconUrl } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function refreshPinnedTargetInfo(options?: { autoPinInitialIfUnset?: boolean }): Promise<import("../shared/types.js").PinnedTargetInfo> {
  const [availableTabs, initialStored] = await Promise.all([listScannableTabs(), readPinnedTarget()]);
  let stored = initialStored;

  if (!stored && options?.autoPinInitialIfUnset) {
    const initialTab = await getActiveTab();
    if (initialTab?.id && initialTab.url) {
      stored = {
        status: "pinned",
        pinnedTabId: initialTab.id,
        title: tabDisplayTitle(initialTab),
        url: initialTab.url,
        domain: tabDomain(initialTab.url),
      };
      await writePinnedTarget(stored);
    }
  }

  if (stored && stored.pinnedTabId !== null) {
    let liveTab: chrome.tabs.Tab | undefined;
    try {
      liveTab = await chrome.tabs.get(stored.pinnedTabId);
    } catch {
      liveTab = undefined;
    }
    if (!liveTab || !isScannableTab(liveTab)) {
      stored = {
        status: "closed",
        pinnedTabId: null,
        closedTitle: stored.title,
        closedDomain: stored.domain,
      };
      await writePinnedTarget(stored);
    } else {
      const nextUrl = liveTab.url ?? stored.url;
      const nextTitle = tabDisplayTitle(liveTab, stored.title);
      const nextDomain = tabDomain(nextUrl) || stored.domain;
      const navigated =
        stored.status === "navigated" ||
        Boolean(stored.scannedUrl && nextUrl && nextUrl !== stored.scannedUrl);
      const nextStatus: import("../shared/types.js").PinnedTargetStatus = navigated ? "navigated" : "pinned";
      if (
        nextStatus !== stored.status ||
        nextUrl !== stored.url ||
        nextTitle !== stored.title ||
        nextDomain !== stored.domain
      ) {
        stored = {
          ...stored,
          status: nextStatus,
          url: nextUrl,
          title: nextTitle,
          domain: nextDomain,
        };
        await writePinnedTarget(stored);
      }
    }
  }

  const info: import("../shared/types.js").PinnedTargetInfo = {
    status: stored?.status ?? "unpinned",
    pinnedTabId: stored?.pinnedTabId ?? null,
    ...(stored?.title ? { title: stored.title } : {}),
    ...(stored?.url ? { url: stored.url } : {}),
    ...(stored?.domain ? { domain: stored.domain } : {}),
    ...(stored?.scannedUrl ? { scannedUrl: stored.scannedUrl } : {}),
    ...(stored?.closedTitle ? { closedTitle: stored.closedTitle } : {}),
    ...(stored?.closedDomain ? { closedDomain: stored.closedDomain } : {}),
    availableTabs,
  };
  lastPinnedTargetInfo = info;
  return info;
}

export async function resolveTargetTab(explicitTabId?: number): Promise<chrome.tabs.Tab | undefined> {
  const stored = await readPinnedTarget();
  if (stored) {
    if (stored.status === "closed" || stored.status === "unpinned" || stored.pinnedTabId === null) {
      return undefined;
    }
    try {
      const pinnedCandidate = await chrome.tabs.get(stored.pinnedTabId);
      if (pinnedCandidate && isScannableTab(pinnedCandidate)) {
        return pinnedCandidate;
      }
    } catch {
      // Tab no longer exists
    }
    await writePinnedTarget({
      status: "closed",
      pinnedTabId: null,
      closedTitle: stored.title,
      closedDomain: stored.domain,
    });
    return undefined;
  }

  if (typeof explicitTabId === "number" && explicitTabId > 0) {
    try {
      const candidate = await chrome.tabs.get(explicitTabId);
      if (candidate && isScannableTab(candidate)) {
        return candidate;
      }
    } catch {
      // Fall through to active tab resolution
    }
  }
  return await getActiveTab();
}

function notifyPopup(message: PopupFromWorker): void {
  if (message.type === "POPUP_STATE" && message.state.findings.length > 1) {
    const serialized = JSON.stringify(message);
    if (serialized.length > MAX_MESSAGE_BYTES - 1024) {
      const chunks = chunkFindingsByByteBudget(message.state.findings, DEFAULT_FINDINGS_CHUNK_BYTES);
      if (chunks.length > 1) {
        const sessionId = message.state.sessionId ?? "state";
        void (async () => {
          for (let i = 0; i < chunks.length - 1; i++) {
            await chrome.runtime.sendMessage({
              type: "POPUP_STATE_CHUNK",
              requestId: message.requestId,
              sessionId,
              chunkIndex: i,
              totalChunks: chunks.length,
              // eslint-disable-next-line security/detect-object-injection
              findings: chunks[i],
            }).catch(() => undefined);
          }
          await chrome.runtime.sendMessage({
            ...message,
            chunkIndex: chunks.length - 1,
            totalChunks: chunks.length,
            state: {
              ...message.state,
              findings: chunks[chunks.length - 1],
              findingsTruncated: false,
              totalFindings: message.state.findings.length,
            },
          }).catch(() => undefined);
        })();
        return;
      }
    }
  }
  void chrome.runtime.sendMessage(message).catch(() => {
    // Popup may be closed; state lives in storage.session for the next open.
  });
}

/**
 * Base64-encode bytes without blowing the argument limit.
 *
 * `String.fromCharCode(...bytes)` throws "Maximum call stack size exceeded" on
 * anything but small inputs, and a 24-megapixel image is far past that. The
 * buffer is walked in chunks instead.
 */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Best-effort tab URL for the armed-guard registry (origin only is stored). */
async function tabUrlForArming(tabId: number): Promise<string | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab?.url;
  } catch {
    return undefined;
  }
}

export async function ensureContentScriptReady(tabId: number): Promise<boolean> {
  // Step 1: PING top frame first — the content script may already be loaded.
  try {
    const response = (await sendToFrame<{ ok?: boolean }>(tabId, 0, { type: "PING" })) as { ok?: boolean } | undefined;
    if (response?.ok) {
      // Guard is live in this tab: remember it so a reload/navigation
      // re-arms instead of silently dropping protection (fix A1).
      void markGuardArmed(tabId, await tabUrlForArming(tabId));
      return true;
    }
  } catch {
    // No content script responding — fall through to multi-frame injection.
  }
  // Step 2: Inject content.js across all permitted frames (allFrames: true),
  // persisting the frameId/documentId map in chrome.storage.session.
  let injectedFrames: Awaited<ReturnType<typeof injectContentScriptAllFrames>> = [];
  try {
    injectedFrames = await injectContentScriptAllFrames(tabId);
  } catch (error) {
    console.warn(`[governworld] Unable to dynamically inject content script on tab ${tabId}:`, sanitizeErrorForLog(error));
    return false;
  }
  // Step 3: PING top frame with retry — injection completion does not guarantee
  // the content script has finished loading and registered its listener.
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    try {
      const response = (await sendToFrame<{ ok?: boolean }>(tabId, 0, { type: "PING" })) as { ok?: boolean } | undefined;
      if (response?.ok) {
        if (injectedFrames.length > 1) {
          void probeInjectedFrames(tabId, injectedFrames);
        }
        void markGuardArmed(tabId, await tabUrlForArming(tabId));
        return true;
      }
    } catch {
      // Not ready yet — retry.
    }
  }
  console.warn(`[governworld] Content script on tab ${tabId} did not become ready after injection`);
  return false;
}

async function sendToTab(tabId: number, message: unknown): Promise<unknown> {
  // Always target frameId 0 (top frame) for single-frame commands so multi-frame
  // injections never cause broadcast races where a child frame replies first.
  try {
    return await sendToFrame(tabId, 0, message);
  } catch {
    // Content script may have been uninitialized or destroyed by navigation; inject dynamically and retry.
    await ensureContentScriptReady(tabId);
    return await sendToFrame(tabId, 0, message);
  }
}

function parseFrameFindingId(id: string): { frameId: number; localId: string } {
  const m = /^f(\d+)_(.+)$/.exec(id);
  if (!m) return { frameId: 0, localId: id };
  const fid = Number.parseInt(m[1], 10);
  if (!Number.isSafeInteger(fid) || fid <= 0) return { frameId: 0, localId: id };
  return { frameId: fid, localId: m[2] };
}

function partitionFindingIdsByFrame(
  findingIds: string[],
  sessionFindings: Finding[]
): Map<number, string[]> {
  const byFrame = new Map<number, string[]>();
  const frameById = new Map<string, number>();
  for (const f of sessionFindings) {
    if (typeof f.frameId === "number" && f.frameId > 0) {
      frameById.set(f.id, f.frameId);
      if (!byFrame.has(f.frameId)) byFrame.set(f.frameId, []);
    }
  }
  byFrame.set(0, []);
  for (const id of findingIds) {
    const parsed = parseFrameFindingId(id);
    const fid = frameById.get(id) ?? parsed.frameId;
    const localId = fid > 0 && parsed.frameId === fid ? parsed.localId : id;
    const arr = byFrame.get(fid) ?? [];
    arr.push(localId);
    byFrame.set(fid, arr);
  }
  return byFrame;
}

/** A mask command succeeded only when the content script explicitly said so. */
function maskCommandOk(response: unknown): boolean {
  return typeof response === "object" && response !== null && (response as { ok?: boolean }).ok === true;
}

let currentOperatingMode: "LOCAL" | "MANAGE" = "LOCAL";

export async function refreshOperatingMode(): Promise<"LOCAL" | "MANAGE"> {
  try {
    const policy = await loadEnterprisePolicy();
    const enrollment = await loadManagementEnrollment();
    if (policy.managed || (enrollment && enrollment.management_mode === "MANAGE")) {
      currentOperatingMode = "MANAGE";
    } else {
      currentOperatingMode = "LOCAL";
    }
  } catch {
    currentOperatingMode = "LOCAL";
  }
  return currentOperatingMode;
}

function buildPopupState(
  settings: Settings,
  session: SessionState | null,
  error?: { code: string; userMessage: string }
): PopupState {
  const incompleteWindows = session?.stats.incompleteWindows;
  const hasIncompleteWindows = Boolean(incompleteWindows && incompleteWindows.length > 0);
  // Never replay a stored Full/Clean verdict after the user disables a
  // category or raises a threshold: re-judge it against current settings so
  // the popup shows Partial with the unchecked categories named, no rescan
  // required.
  const coverage = downgradeCoverageForReducedChecking(
    hasIncompleteWindows ? "PARTIALLY_SCANNED" : session?.stats.coverageStatus,
    session?.stats.coverageWarnings,
    settings
  );
  return {
    mode: settings.mode,
    operatingMode: currentOperatingMode,
    scanning: session?.scanning ?? false,
    findings: session?.findings ?? [],
    scanned: session !== null,
    truncated: (session?.stats.truncated ?? false) || (session?.stats.findingsTruncated ?? false) || hasIncompleteWindows,
    findingsTruncated: session?.stats.findingsTruncated,
    totalFindings: session ? Math.max(session.findings.length, session.stats.totalFindings ?? 0) : undefined,
    visibleChars: session?.stats.visibleChars ?? 0,
    // Only meaningful when the scan read nothing: the page's document-sized
    // images, which the popup offers to send through the Document Studio.
    imageCandidates: session?.stats.imageCandidates,
    error,
    consentRequired: settings.mode === "cloud" && !isCloudAllowed(settings),
    sessionId: session?.sessionId,
    // Carried so the coverage panel reports the real outcome. Without these the
    // panel's five tick marks are static markup asserting a clean bill of
    // health the scan never gave.
    coverageStatus: coverage.coverageStatus,
    deferredMediaCount: session?.stats.deferredMediaCount,
    ...(session?.stats.windowsScanned !== undefined ? { windowsScanned: session.stats.windowsScanned } : {}),
    ...(session?.stats.windowsTotal !== undefined ? { windowsTotal: session.stats.windowsTotal } : {}),
    ...(hasIncompleteWindows ? { incompleteWindows } : {}),
    ...(coverage.coverageWarnings && coverage.coverageWarnings.length > 0
      ? { coverageWarnings: coverage.coverageWarnings }
      : {}),
    ...(session?.stats.frameCoverage ? { frameCoverage: session.stats.frameCoverage } : {}),
    ...(session?.stats.skippedProfiles && session.stats.skippedProfiles.length > 0
      ? { skippedProfiles: session.stats.skippedProfiles }
      : {}),
    ...(session?.stats.exceptedCount && session.stats.exceptedCount > 0
      ? { exceptedCount: session.stats.exceptedCount }
      : {}),
    ...(lastPinnedTargetInfo ? { pinnedTarget: lastPinnedTargetInfo } : {}),
  };
}

async function stateForActiveTab(explicitTabId?: number, autoPinInitial = false): Promise<PopupState> {
  await refreshOperatingMode();
  await refreshPinnedTargetInfo({ autoPinInitialIfUnset: autoPinInitial });
  const settings = await loadSettings();
  const tab = await resolveTargetTab(explicitTabId);
  const session = tab ? await readSession(tab.id ?? -1) : null;
  return buildPopupState(settings, session);
}

async function handlePopupPinTab(tabId: number | null, pinCurrent: boolean | undefined, requestId: string): Promise<void> {
  let pinError: { code: string; userMessage: string } | undefined;
  if (pinCurrent === true) {
    const active = await getActiveTab();
    if (active?.id && active.url) {
      const existingSession = await readSession(active.id);
      await writePinnedTarget({
        status: "pinned",
        pinnedTabId: active.id,
        title: tabDisplayTitle(active),
        url: active.url,
        domain: tabDomain(active.url),
        ...(existingSession ? { scannedUrl: active.url } : {}),
      });
    } else {
      // Item 8: a failed pin must not destroy an existing pin, and the
      // diagnosis is invisibility (no activeTab/site access yet), not
      // "this is not a standard web page".
      pinError = {
        code: "TAB_NOT_VISIBLE",
        userMessage:
          "GovernWorld cannot see the current tab yet, so it cannot pin it. Your previous pinned tab was kept. Click the GovernWorld toolbar icon while that tab is active, or grant site access in the popup, then pin again.",
      };
    }
  } else if (tabId === null) {
    await writePinnedTarget({ status: "unpinned", pinnedTabId: null });
  } else {
    let target: chrome.tabs.Tab | undefined;
    try {
      target = await chrome.tabs.get(tabId);
    } catch {
      target = undefined;
    }
    if (target && isScannableTab(target) && target.id && target.url) {
      const existingSession = await readSession(target.id);
      await writePinnedTarget({
        status: "pinned",
        pinnedTabId: target.id,
        title: tabDisplayTitle(target),
        url: target.url,
        domain: tabDomain(target.url),
        ...(existingSession ? { scannedUrl: target.url } : {}),
      });
    } else {
      // Item 8: keep any existing pin when the selected tab cannot be pinned.
      pinError = {
        code: "UNSUPPORTED_TAB",
        userMessage:
          "That tab cannot be scanned or pinned, so your previous pinned tab was kept. Choose a standard web page (http/https/file), or click the GovernWorld toolbar icon on the tab you want first.",
      };
    }
  }
  const state = await stateForActiveTab();
  if (pinError) {
    state.error = pinError;
  }
  notifyPopup({ type: "POPUP_STATE", requestId, state });
}

export async function handlePopupScan(
  mode: ScanMode,
  requestId: string,
  explicitTabId?: number,
  selectedProfileIds?: string[]
): Promise<void> {
  const settings = await loadSettings();
  await refreshPinnedTargetInfo();

  if (mode === "cloud" && !isCloudAllowed(settings)) {
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "CLOUD_NOT_ALLOWED",
        userMessage: "Cloud analysis is disabled. Scans run locally on this device.",
      }),
    });
    return;
  }

  const storedPin = await readPinnedTarget();
  if (storedPin?.status === "closed") {
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "TARGET_TAB_CLOSED",
        userMessage: "Pinned target tab closed. Choose a new target tab to scan.",
      }),
    });
    return;
  }
  if (storedPin?.status === "unpinned") {
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "NO_PINNED_TAB",
        userMessage: "No target tab is pinned. Select or pin a tab to scan.",
      }),
    });
    return;
  }

  const tab = await resolveTargetTab(explicitTabId);
  if (!tab?.id) {
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "NO_ACTIVE_TAB",
        userMessage: "No active tab to scan.",
      }),
    });
    return;
  }

  if (tab.url?.startsWith("file://") && !(await isFileSchemeAccessAllowed())) {
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "FILE_URL_ACCESS_REQUIRED",
        userMessage: FILE_URL_ACCESS_ERROR_MESSAGE,
      }),
    });
    return;
  }

  if (storedPin && storedPin.pinnedTabId === tab.id && tab.url) {
    await writePinnedTarget({
      ...storedPin,
      status: "pinned",
      url: tab.url,
      title: tabDisplayTitle(tab, storedPin.title),
      domain: tabDomain(tab.url) || storedPin.domain,
      scannedUrl: tab.url,
    });
    await refreshPinnedTargetInfo();
  }

  const sessionId = crypto.randomUUID();
  const tabId = tab.id;
  clearPendingScan(tabId);
  clearPendingChunksForTab(tabId);
  const timer = setTimeout(() => {
    clearPendingScan(tabId);
    void (async () => {
      await clearSession(tabId);
      notifyPopup({
        type: "POPUP_STATE",
        requestId,
        state: buildPopupState(settings, null, {
          code: "SCAN_TIMEOUT",
          userMessage: "Scan timed out. Try again.",
        }),
      });
    })().catch(() => undefined);
  }, SCAN_TIMEOUT_MS);

  const pendingEntry: PendingScanEntry = {
    requestId,
    sessionId,
    timer,
    expectedFrameIds: new Set<number>([0]),
    receivedFrameIds: new Set<number>(),
    subframesDispatched: false,
  };
  pendingScans.set(tabId, pendingEntry);
  // New scan session: forget tracked frames from any previous scan/page
  // so a stale scanned frame cannot cover this scan's hanging frame.
  await clearTabFrameMap(tabId);

  await writeSession(tabId, {
    sessionId,
    mode,
    findings: [],
    stats: {
      visibleChars: 0,
      truncated: false,
      findingsTruncated: false,
      totalFindings: 0,
      imageCandidates: undefined,
      coverageStatus: undefined,
      deferredMediaCount: 0,
    },
    scannedAt: Date.now(),
    scanning: true,
    activeMaskIds: [],
    maskHistory: [],
    ...(selectedProfileIds && selectedProfileIds.length > 0
      ? { selectedProfileIds: [...selectedProfileIds] }
      : {}),
  });

  const message: WorkerMessage = {
    type: "SCAN_PAGE",
    requestId,
    mode,
    sessionId,
    settings: await buildEffectiveScanSettingsMessage(settings),
    ...(selectedProfileIds && selectedProfileIds.length > 0 ? { selectedProfileIds } : {}),
  };

  try {
    await sendToTab(tabId, message);
  } catch {
    clearPendingScan(tabId);
    await clearSession(tabId);
    const isFileTab = Boolean(tab.url?.startsWith("file://"));
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: isFileTab ? "FILE_URL_ACCESS_REQUIRED" : "SCAN_FAILED",
        userMessage: isFileTab
          ? FILE_URL_ACCESS_ERROR_MESSAGE
          : "Unable to scan this page. Reload the tab and try again.",
      }),
    });
  }
}

async function finalizeSubframeTimeout(tabId: number, sessionId: string, requestId: string): Promise<void> {
  const active = pendingScans.get(tabId);
  if (!active || active.sessionId !== sessionId) return;
  const frameMap = await loadTabFrameMap(tabId);
  const updatedMap = frameMap.map((f) =>
    f.frameId > 0 && active.expectedFrameIds.has(f.frameId) && !active.receivedFrameIds.has(f.frameId)
      ? { ...f, scanned: false, timedOut: true }
      : f
  );
  await saveTabFrameMap(tabId, updatedMap);
  clearPendingScan(tabId);

  const existing = await readSession(tabId);
  const curSettings = await loadSettings();
  if (!existing || existing.sessionId !== sessionId) return;

  const nextStats = await applyFrameCoverageToStats(tabId, existing.stats);
  await writeSession(tabId, {
    ...existing,
    stats: nextStats,
    scannedAt: Date.now(),
    scanning: false,
  });
  const finalized = await readSession(tabId);
  await refreshPinnedTargetInfo();
  const pin = await readPinnedTarget();
  if (!pin?.pinnedTabId || pin.pinnedTabId === tabId) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(curSettings, finalized) });
  }
  updateBadgeForTab(tabId, existing.findings.length);
  void maybeNotifyFindings(existing.findings, tabId);
}

/** True when the action ran; false when the popup was told it could not. */
async function handlePopupApplyMasks(findingIds: string[], requestId: string, explicitTabId?: number): Promise<boolean> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const settings = await loadSettings();
  const session = tab?.id ? await readSession(tab.id) : null;
  if (!tab?.id || !session) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "NO_SESSION", userMessage: "Run a scan first." }) });
    return false;
  }
  const partitioned = partitionFindingIdsByFrame(findingIds, session.findings);
  const topIds = partitioned.get(0) ?? [];
  const response = await sendToTab(tab.id, { type: "APPLY_MASKS", requestId, sessionId: session.sessionId, findingIds: topIds });
  if (!maskCommandOk(response)) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "STALE_SESSION", userMessage: "This scan session is no longer active. Run a scan again." }) });
    return false;
  }
  for (const [fid, childIds] of partitioned.entries()) {
    if (fid <= 0) continue;
    try {
      await sendToFrame(tab.id, fid, { type: "APPLY_MASKS", requestId, sessionId: session.sessionId, findingIds: childIds });
    } catch {
      // Child frame navigated away
    }
  }
  const idSet = new Set(findingIds);
  // Legacy sessions written before scan-result seeding have no
  // activeMaskIds; the selected findings are the painted set.
  const previousIds = session.activeMaskIds ?? selectedFindingIds(session.findings);
  const withHistory = snapshotMaskHistory(session, previousIds, findingIds);
  const updated: SessionState = {
    ...withHistory,
    activeMaskIds: [...findingIds],
    findings: withHistory.findings.map((f) => ({ ...f, selected: idSet.has(f.id) })),
  };
  await writeSession(tab.id, updated);
  const appliedCategories = Object.keys(countByCategory(updated.findings.filter((f) => idSet.has(f.id))));
  void recordAudit({
    ts: new Date().toISOString(),
    action: "masks_applied",
    counts: countByCategory(updated.findings.filter((f) => idSet.has(f.id))),
    outcome: "ok",
  });
  void commitProxyScanDecision({
    pageUrl: tab.url,
    outcome: appliedCategories.length > 0 ? "redacted" : "allow",
    categories: appliedCategories,
  });
  notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, updated) });
  return true;
}

async function handlePopupUndoMasks(requestId: string, explicitTabId?: number): Promise<void> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const settings = await loadSettings();
  const session = tab?.id ? await readSession(tab.id) : null;
  if (!tab?.id || !session || !session.maskHistory || session.maskHistory.length === 0) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "NO_HISTORY", userMessage: "Nothing to undo." }) });
    return;
  }
  const history = [...session.maskHistory];
  // Drop ids a mutation rescan has since removed: undo restores the
  // surviving findings, never a phantom active set.
  const knownIds = new Set(session.findings.map((f) => f.id));
  const previousIds = (history.pop() as string[]).filter((id) => knownIds.has(id));
  const partitioned = partitionFindingIdsByFrame(previousIds, session.findings);
  const undoResponse = await sendToTab(tab.id, { type: "APPLY_MASKS", requestId, sessionId: session.sessionId, findingIds: partitioned.get(0) ?? [] });
  if (!maskCommandOk(undoResponse)) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "STALE_SESSION", userMessage: "This scan session is no longer active. Run a scan again." }) });
    return;
  }
  for (const [fid, childIds] of partitioned.entries()) {
    if (fid <= 0) continue;
    try {
      await sendToFrame(tab.id, fid, { type: "APPLY_MASKS", requestId, sessionId: session.sessionId, findingIds: childIds });
    } catch {
      // Child frame navigated away
    }
  }
  const idSet = new Set(previousIds);
  const updated: SessionState = {
    ...session,
    maskHistory: history,
    activeMaskIds: [...previousIds],
    findings: session.findings.map((f) => ({ ...f, selected: idSet.has(f.id) })),
  };
  await writeSession(tab.id, updated);
  notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, updated) });
}

/** True when the action ran; false when the popup was told it could not. */
async function handlePopupRemoveMasks(requestId: string, explicitTabId?: number): Promise<boolean> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const settings = await loadSettings();
  const session = tab?.id ? await readSession(tab.id) : null;
  if (!tab?.id || !session) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "NO_SESSION", userMessage: "Run a scan first." }) });
    return false;
  }
  const removeResponse = await sendToTab(tab.id, { type: "REMOVE_MASKS", requestId, sessionId: session.sessionId });
  if (!maskCommandOk(removeResponse)) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "STALE_SESSION", userMessage: "This scan session is no longer active. Run a scan again." }) });
    return false;
  }
  const childFrameIds = new Set(
    session.findings.map((f) => f.frameId).filter((fid): fid is number => typeof fid === "number" && fid > 0)
  );
  for (const fid of childFrameIds) {
    try {
      await sendToFrame(tab.id, fid, { type: "REMOVE_MASKS", requestId, sessionId: session.sessionId });
    } catch {
      // Child frame navigated away
    }
  }
  const previousIds = session.activeMaskIds ?? selectedFindingIds(session.findings);
  const withHistory =
    previousIds.length > 0 ? snapshotMaskHistory(session, previousIds, []) : session;
  const updated: SessionState = {
    ...withHistory,
    activeMaskIds: [],
    findings: withHistory.findings.map((f) => ({ ...f, selected: false })),
  };
  await writeSession(tab.id, updated);
  void recordAudit({ ts: new Date().toISOString(), action: "masks_removed", outcome: "ok" });
  notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, updated) });
  return true;
}

/**
 * Start manual live redaction (custom editing) on the target tab.
 * Deliberately no scan session, no session write, and no audit record:
 * manual covers are page-lifetime, in-memory only in the content script,
 * and nothing about them is stored or reported anywhere.
 */
async function handlePopupManualRedactStart(
  requestId: string,
  labels: import("../shared/types.js").ManualRedactLabels,
  explicitTabId?: number
): Promise<boolean> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const settings = await loadSettings();
  if (!tab?.id) {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, null, { code: "NO_TAB", userMessage: "Open a web page first, then start custom editing." }) });
    return false;
  }
  try {
    const response = await sendToTab(tab.id, { type: "MANUAL_REDACT_START", requestId, labels });
    if (!maskCommandOk(response)) throw new Error("Manual redaction did not start");
  } catch {
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, null, { code: "MANUAL_REDACT_UNAVAILABLE", userMessage: "Custom editing could not start on this page. Browser pages and the web store do not allow it." }) });
    return false;
  }
  return true;
}

async function handlePopupCopyRedacted(findingIds: string[], requestId: string, explicitTabId?: number): Promise<void> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const session = tab?.id ? await readSession(tab.id) : null;
  if (!tab?.id || !session) {
    const settings = await loadSettings();
    notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session, { code: "NO_SESSION", userMessage: "Run a scan first." }) });
    return;
  }
  await sendToTab(tab.id, { type: "COPY_REDACTED_TEXT", requestId, sessionId: session.sessionId, findingIds });
}

async function handlePopupClearData(requestId: string, explicitTabId?: number): Promise<void> {
  await refreshPinnedTargetInfo();
  const tab = await resolveTargetTab(explicitTabId);
  const settings = await loadSettings();
  if (tab?.id) {
    const session = await readSession(tab.id);
    if (session) {
      await sendToTab(tab.id, { type: "REMOVE_MASKS", requestId, sessionId: session.sessionId });
      await clearSession(tab.id);
    }
  }
  await clearAllFiles();
  const cleared: Settings = { ...settings, disclosureAcknowledged: false };
  await saveSettings(cleared);
  void recordAudit({ ts: new Date().toISOString(), action: "session_cleared", outcome: "ok" });
  notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(cleared, null) });
}

async function handlePopupSetMode(mode: ScanMode, requestId: string): Promise<void> {
  const settings = await loadSettings();
  if (mode === "cloud" && !isCloudAllowed(settings)) {
    // No gateway deployment exists. Fail closed: never allow a cloud mode that
    // could imply network transmission. The seam stays deny-by-default.
    notifyPopup({
      type: "POPUP_STATE",
      requestId,
      state: buildPopupState(settings, null, {
        code: "CLOUD_NOT_ALLOWED",
        userMessage: "Cloud analysis is unavailable until a gateway is deployed and enabled.",
      }),
    });
    return;
  }
  settings.mode = mode;
  await saveSettings(settings);
  const tab = await getActiveTab();
  const session = tab?.id ? await readSession(tab.id) : null;
  notifyPopup({ type: "POPUP_STATE", requestId, state: buildPopupState(settings, session) });
}

async function handlePopupDocPreview(
  fileKey: string,
  name: string,
  mimeType: string,
  kind: DocKind,
  requestId: string,
  /** 0-based index of the first page to scan; the user's chosen window. */
  pageOffset = 0,
  /** The document's page count from the count pass, when one ran. */
  totalPages?: number,
  selectedProfileIds?: string[],
  pageChunkSize?: "full" | 20 | 40 | 60 | 80
): Promise<void> {
  // Do not race the lifecycle purge: it clears the very store this file lives
  // in, which is how a just-picked file turned into "The selected file is no
  // longer available." The wait is bounded, because housekeeping must never be
  // able to block the feature indefinitely.
  await Promise.race([startupPurge, new Promise((r) => setTimeout(r, PURGE_WAIT_MS))]);
  try {
    const { docId, pages, pageOffset: offset, totalPages: total, truncated, exceptedCount } = await previewDocument(
      fileKey,
      name,
      mimeType,
      kind,
      pageOffset,
      totalPages,
      selectedProfileIds,
      pageChunkSize === "full" ? totalPages : pageChunkSize,
      activePriorityItemsSession
    );
    const docSettings = await loadSettings().catch(() => null);
    const priorityItemsLocked = docSettings?.priorityItemsEnabled === true && !priorityItemsSessionUnlocked;
    notifyPopup({ type: "POPUP_DOC_STATE", requestId, docId, name, fileKey, mimeType, kind, pages, pageOffset: offset, totalPages: total, ...(truncated ? { truncated: true } : {}), ...(exceptedCount > 0 ? { exceptedCount } : {}), ...(priorityItemsLocked ? { priorityItemsLocked: true } : {}) });
    void recordAudit({
      ts: new Date().toISOString(),
      action: "doc_previewed",
      counts: countByCategory(pages.flatMap((p) => p.findings)),
      pages: pages.length,
      outcome: "ok",
    });
  } catch (error) {
    if (error instanceof DocumentCancelledError || (error instanceof Error && error.name === "DocumentCancelledError")) {
      void recordAudit({ ts: new Date().toISOString(), action: "doc_cleared", outcome: "ok" });
      return;
    }
    console.warn("[governworld] doc preview failed:", sanitizeErrorForLog(error));
    const userMessage = error instanceof Error ? error.message : "The document could not be processed.";
    notifyPopup({ type: "POPUP_DOC_ERROR", requestId, code: "DOC_ERROR", userMessage });
    void recordAudit({ ts: new Date().toISOString(), action: "doc_previewed", outcome: "error" });
  }
}

/**
 * Count a document's pages, cheaply, so the popup can ask the user which
 * window to scan before doing the slow pass.
 *
 * This is the difference between a long document being silently reduced to its
 * first 20 pages and the user choosing the range. It also fails fast: a
 * corrupt or encrypted document is rejected here in about a second rather than
 * after a minute of rendering.
 */
async function handlePopupDocCount(
  fileKey: string,
  name: string,
  mimeType: string,
  kind: DocKind,
  requestId: string
): Promise<void> {
  await Promise.race([startupPurge, new Promise((r) => setTimeout(r, PURGE_WAIT_MS))]);
  try {
    const totalPages = await countDocument({ fileKey, name, mimeType, kind });
    notifyPopup({ type: "POPUP_DOC_COUNT_RESULT", requestId, totalPages });
  } catch (error) {
    console.warn("[governworld] doc count failed:", sanitizeErrorForLog(error));
    const userMessage = error instanceof Error ? error.message : "The document could not be read.";
    notifyPopup({ type: "POPUP_DOC_ERROR", requestId, code: "DOC_ERROR", userMessage });
    void recordAudit({ ts: new Date().toISOString(), action: "doc_previewed", outcome: "error" });
  }
}

/**
 * Lift an image off the active page and hand it to the Document Studio.
 *
 * A page scan reads text, so an image-only page scans to nothing. Rather than
 * leaving the user with a false all-clear, the popup offers the page's images
 * and this stages the chosen one, then previews it through the ordinary
 * document path - so OCR, review, redaction, download and print all work
 * exactly as they do for an uploaded file, and there is no second redaction
 * surface to keep in step with the first.
 */
async function handlePopupDocCaptureImage(src: string, name: string, requestId: string): Promise<void> {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || activeTab.id == null || !isScannableTab(activeTab)) {
    notifyPopup({
      type: "POPUP_DOC_ERROR",
      requestId,
      code: "DOC_ERROR",
      userMessage: "No active page to capture. Open the image, then try again.",
    });
    return;
  }

  // The same bounded wait the ordinary document path uses, so a capture can
  // never be deleted by the lifecycle purge that is still settling.
  await Promise.race([startupPurge, new Promise((r) => setTimeout(r, PURGE_WAIT_MS))]);

  let captured: Awaited<ReturnType<typeof captureImage>>;
  try {
    captured = await captureImage(src, activeTab.windowId);
  } catch (error) {
    const userMessage = error instanceof ImageCaptureError ? error.userMessage : "This image could not be read from the page.";
    notifyPopup({ type: "POPUP_DOC_ERROR", requestId, code: "DOC_ERROR", userMessage });
    void recordAudit({ ts: new Date().toISOString(), action: "doc_previewed", outcome: "error" });
    return;
  }

  const fileKey = crypto.randomUUID().replace(/-/g, "");
  const fileName = name && name !== "page-image.png" ? name : captured.name;
  try {
    await stageCapturedImage(captured, fileKey);
  } catch {
    notifyPopup({
      type: "POPUP_DOC_ERROR",
      requestId,
      code: "DOC_ERROR",
      userMessage: "That image could not be prepared on this device.",
    });
    return;
  }

  notifyPopup({
    type: "POPUP_DOC_CAPTURE_READY",
    requestId,
    fileKey,
    name: fileName,
    mimeType: captured.mimeType,
    kind: "image",
    source: captured.source,
    degraded: captured.degraded,
  });
  void recordAudit({
    ts: new Date().toISOString(),
    action: "doc_previewed",
    counts: {},
    pages: 0,
    outcome: "ok",
  });
}

/**
 * Redaction audit records whose delivery outcome the popup still owes us.
 *
 * The audit chain has to describe what happened to the USER'S FILE, not what
 * happened inside the worker. When the worker's own `chrome.downloads` call
 * fails and the popup takes over the download, only the popup knows whether the
 * file arrived - so the record is deferred until the popup reports back, and a
 * missing report is recorded as a failure rather than assumed successful.
 */
interface PendingDeliveryAudit {
  requestId: string;
  docHash: string;
  timer: ReturnType<typeof setTimeout>;
}

const pendingDeliveryAudits = new Map<string, PendingDeliveryAudit>();

/** How long to wait for the popup's delivery report before failing closed. */
const DELIVERY_REPORT_TIMEOUT_MS = 60_000;

async function settleDeliveryAudit(requestId: string, delivered: boolean): Promise<void> {
  const pending = pendingDeliveryAudits.get(requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingDeliveryAudits.delete(requestId);
  await recordAudit({
    ts: new Date().toISOString(),
    action: "doc_redacted",
    docHash: pending.docHash,
    outcome: delivered ? "ok" : "error",
  }, { failClosed: true });
}

function deferDeliveryAudit(requestId: string, docHash: string): void {
  const timer = setTimeout(() => {
    // No report arrived, so delivery is unconfirmed. Fail closed: an unverified
    // delivery must never be written into the chain as a success.
    void settleDeliveryAudit(requestId, false);
  }, DELIVERY_REPORT_TIMEOUT_MS);
  pendingDeliveryAudits.set(requestId, { requestId, docHash, timer });
}

async function revokeOffscreenBlobUrl(blobUrl: string): Promise<void> {
  try {
    await chrome.runtime?.sendMessage?.({ type: "OFFSCREEN_REVOKE_BLOB_URL", blobUrl });
  } catch {
    // Best-effort cleanup; offscreen document may already have closed.
  }
}

async function createRedactedDownloadUrl(
  redactedKey: string,
  bytes: Uint8Array,
  mimeType: string
): Promise<{ url: string; blobUrl?: string }> {
  // Always mint a Blob URL in the offscreen document, at any size (A5):
  // Chrome does not reliably honour the suggested filename for data: URL
  // downloads, which is how the file landed as a bare UUID with no ".pdf".
  // The data: URL below is only a last resort when offscreen is unavailable,
  // and onDeterminingFilename still suggests the real name for it.
  if (typeof chrome.offscreen?.createDocument === "function") {
    try {
      await ensureOffscreenDocument();
      const resp = (await chrome.runtime.sendMessage({
        type: "OFFSCREEN_CREATE_BLOB_URL",
        redactedKey,
        mimeType,
        stagedCrypto: await delegatedStagedCryptoForOffscreen(),
      })) as { ok?: boolean; blobUrl?: string } | undefined;
      if (resp?.ok && typeof resp.blobUrl === "string" && resp.blobUrl.startsWith("blob:")) {
        return { url: resp.blobUrl, blobUrl: resp.blobUrl };
      }
    } catch {
      // Fall back to chunked data: URL if offscreen is unavailable.
    }
  }
  return { url: `data:${mimeType};base64,${bytesToBase64(bytes)}` };
}

const redactedDownloadUrlProvider: DownloadUrlProvider = {
  createUrl: createRedactedDownloadUrl,
  revokeUrl: revokeOffscreenBlobUrl,
};

async function broadcastPendingDownloads(requestId = "pending-downloads-sync"): Promise<void> {
  const downloads = await loadPendingRedactedDownloads();
  notifyPopup({
    type: "POPUP_PENDING_DOWNLOADS_STATE",
    requestId,
    downloads: downloads.map((d) => ({
      copyId: d.copyId,
      fileKey: d.fileKey,
      downloadId: d.downloadId,
      filename: d.filename,
      mimeType: d.mimeType,
      bytes: d.bytes,
      createdAt: d.createdAt,
      state: d.state,
      ...(d.error ? { error: d.error } : {}),
      ...(d.canResume !== undefined ? { canResume: d.canResume } : {}),
      ...(d.needsRetentionConfirm ? { needsRetentionConfirm: true } : {}),
    })),
  });
}

// Top-level synchronous registration (MV3 lifecycle requirement):
// A dormant SW revived by a download completion event will only receive it if
// chrome.downloads.onChanged is registered synchronously at top level.
if (typeof chrome !== "undefined" && chrome.downloads?.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || typeof delta.id !== "number") return;
    if (!delta.state?.current || (delta.state.current !== "complete" && delta.state.current !== "interrupted")) {
      return;
    }
    void (async () => {
      const result = await handleRedactedDownloadChanged(delta, {
        deleteBytes: docDeleteFile,
        revokeUrl: revokeOffscreenBlobUrl,
      });
      if (result.matched) {
        await broadcastPendingDownloads();
      }
    })();
  });
}

// Top-level synchronous registration: force the real "…-redacted.pdf" name
// even when Chrome would otherwise derive one from the blob:/data: URL (A5).
if (typeof chrome !== "undefined" && chrome.downloads?.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    void (async () => {
      try {
        const records = await loadPendingRedactedDownloads();
        const filename = suggestedFilenameForDownload(item, records);
        if (filename) {
          suggest({ filename, conflictAction: "uniquify" });
          return;
        }
      } catch {
        // Fall through to Chrome's own naming for non-redacted downloads.
      }
      suggest();
    })();
    return true;
  });
}

async function handlePopupDocRedact(
  docId: string,
  fileKey: string,
  name: string,
  mimeType: string,
  kind: DocKind,
  boxes: { pageIndex: number; rects: Rect[] }[],
  findingIds: string[],
  requestId: string,
  options?: RedactionOptions
): Promise<void> {
  try {
    const { outputName, outputBytes, outputMimeType, verification, redactedRegions, printRef } = await redactDocument(
      docId,
      fileKey,
      name,
      mimeType,
      kind,
      boxes,
      findingIds,
      options
    );
    const docHash = await sha256Hex(outputBytes);

    // REDACTED: an artifact exists with boxes painted. This is a claim about
    // work performed, and it is reported as its own stage precisely because it
    // is weaker than what follows.
    notifyPopup({ type: "POPUP_DOC_STATUS", requestId, stage: "redacted", paintedRegions: redactedRegions });

    // VERIFIED: the output was re-read and the boxes confirmed covered. If the
    // check failed the user is told so here rather than being handed a file that
    // still shows the value, because a failed verification is the only signal
    // they would otherwise never see.
    notifyPopup({
      type: "POPUP_DOC_STATUS",
      requestId,
      stage: "verified",
      verifiedRegions: verification.darkRegions,
      checkedRegions: verification.checkedRegions,
      method: verification.method,
      ...(verification.verified ? {} : { problem: verification.failures[0] ?? "Output could not be verified." })
    });

    // FAIL CLOSED (Fix 1): when verification fails the document is never
    // delivered — no download is started, the user is told the failure plainly,
    // the audit chain records an error outcome, and the staged output pages
    // are cleaned up. The popup path that would hand the bytes to the user is
    // skipped too.
    if (!verification.verified) {
      const problem = verification.failures[0] ?? "The redacted document could not be verified.";
      await clearDocSession(docId);
      await recordAudit({
        ts: new Date().toISOString(),
        action: "doc_redacted",
        docHash,
        outcome: "error",
        counts: { unverified: verification.checkedRegions - verification.darkRegions },
      }, { failClosed: true });
      notifyPopup({ type: "POPUP_DOC_STATUS", requestId, stage: "verified", problem });
      notifyPopup({ type: "POPUP_DOC_ERROR", requestId, code: "DOC_ERROR", userMessage: problem });
      return;
    }

    // WRITE-THEN-DOWNLOAD (Item 1): commit a separate durable redacted copy to
    // IndexedDB and record it as pending in chrome.storage.local BEFORE starting
    // chrome.downloads.download(). The original remains intact for undo, and the
    // redacted copy is deleted ONLY after confirmed download completion (via
    // top-level chrome.downloads.onChanged or startup reconciliation).
    let pendingCopyId: string | null = null;
    let pendingRedactedKey = `${fileKey}::redacted-copy::inline`;
    try {
      const staged = await stageRedactedCopyForDownload(
        {
          fileKey,
          filename: outputName,
          mimeType: outputMimeType,
          bytes: outputBytes,
          docHash,
        },
        docStoreFile
      );
      pendingCopyId = staged.copyId;
      pendingRedactedKey = staged.redactedKey;
    } catch (stageErr) {
      console.warn("[governworld] could not stage durable redacted copy:", sanitizeErrorForLog(stageErr));
    }

    let downloadOk = false;
    let startedDownloadId: number | null = null;
    let activeBlobUrl: string | undefined;
    // Item 8: when the popup defers the download, generation finishes and the
    // copy stays staged; export happens only after the user verifies the
    // redacted result, through the pending-download path.
    const deferDownload = options?.deferDownload === true && pendingCopyId !== null;
    try {
      if (deferDownload) {
        // Staged only; no download starts until verification passes.
      } else {
      const { url, blobUrl } = await createRedactedDownloadUrl(pendingRedactedKey, outputBytes, outputMimeType);
      activeBlobUrl = blobUrl;
      const dlId = await chrome.downloads.download({ url, filename: sanitizeRedactedFilename(outputName, outputMimeType), saveAs: true });
      startedDownloadId = typeof dlId === "number" ? dlId : null;
      downloadOk = true;
      if (pendingCopyId) {
        await updatePendingRedactedDownload(pendingCopyId, {
          downloadId: startedDownloadId,
          state: "pending",
          ...(activeBlobUrl ? { blobUrl: activeBlobUrl } : {}),
        });
      }
      }
    } catch (error) {
      if (activeBlobUrl) {
        await revokeOffscreenBlobUrl(activeBlobUrl);
      }
      if (pendingCopyId && !deferDownload) {
        await updatePendingRedactedDownload(pendingCopyId, {
          state: "interrupted",
          error: error instanceof Error ? error.message : "Download failed to start",
        });
      }
      // Falling back to the popup is correct, but swallowing the reason makes a
      // delivery failure undiagnosable in the field: every incident looks
      // identical to a successful redaction. Record it, minus any payload bytes.
      console.warn("[governworld] service-worker download failed, using popup fallback:", sanitizeErrorForLog(error));
      downloadOk = false;
    }

    const verified = verification.verified;

    // Do NOT delete the original document or redacted copy here:
    // the original stays available for undo until explicitly discarded, and the
    // durable redacted copy is deleted ONLY when chrome.downloads.onChanged
    // confirms state === "complete" (or explicit user Discard).
    if (deferDownload) {
      await recordAudit({
        ts: new Date().toISOString(),
        action: "doc_redacted",
        docHash,
        outcome: verified ? "ok" : "error",
        ...(verified ? {} : { counts: { unverified: verification.checkedRegions - verification.darkRegions } }),
      }, { failClosed: true });
      notifyPopup({
        type: "POPUP_DOC_DONE",
        requestId,
        outputName,
        outputMimeType,
        printFileKey: printRef?.fileKey,
        ...(pendingCopyId ? { pendingCopyId } : {}),
        downloadDeferred: true,
      });
      void broadcastPendingDownloads(requestId);
    } else if (downloadOk) {
      await recordAudit({
        ts: new Date().toISOString(),
        action: "doc_redacted",
        docHash,
        outcome: verified ? "ok" : "error",
        ...(verified ? {} : { counts: { unverified: verification.checkedRegions - verification.darkRegions } }),
      }, { failClosed: true });
      notifyPopup({
        type: "POPUP_DOC_DONE",
        requestId,
        outputName,
        outputMimeType,
        printFileKey: printRef?.fileKey,
        ...(pendingCopyId ? { pendingCopyId } : {}),
      });
      void broadcastPendingDownloads(requestId);
      void dispatchExtensionNotification({
        event: "redaction_complete",
        level: "success",
        title: "GovernWorld \u2014 Document Redacted",
        message: `Successfully redacted and verified ${outputName}.`,
      });
    } else {
      deferDeliveryAudit(requestId, docHash);
      notifyPopup({
        type: "POPUP_DOC_DONE",
        requestId,
        outputName,
        outputBytesBase64: bytesToBase64(outputBytes),
        outputMimeType,
        printFileKey: printRef?.fileKey,
        ...(pendingCopyId ? { pendingCopyId } : {}),
      });
      void broadcastPendingDownloads(requestId);
    }
  } catch (error) {
    console.warn("[governworld] doc redact failed:", sanitizeErrorForLog(error));
    const userMessage = error instanceof Error ? error.message : "The document could not be redacted.";
    notifyPopup({ type: "POPUP_DOC_STATUS", requestId, stage: "verified", problem: userMessage });
    notifyPopup({ type: "POPUP_DOC_ERROR", requestId, code: "DOC_ERROR", userMessage });
    void recordAudit({ ts: new Date().toISOString(), action: "doc_redacted", outcome: "error" });
  }
}

function countByCategory(findings: { category: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.category] = (counts[f.category] ?? 0) + 1;
  return counts;
}

/**
 * Audit a finalized page scan from the one count summary: detected counts
 * every finding, and masks painted automatically on scan (selected
 * findings) are recorded as masks_applied. Without the companion event,
 * cumulative surfaces derived from the audit log said "0 protected" beside
 * findings that were in fact hidden on the page (Dec 11 blocker).
 */
function recordScanAudit(findings: Finding[], host: string | undefined): void {
  const summary = countSummary(findings);
  void recordAudit({
    ts: new Date().toISOString(),
    action: "page_scan_completed",
    host,
    counts: countByCategory(findings),
    outcome: "ok",
  });
  if (summary.protectedCount > 0) {
    void recordAudit({
      ts: new Date().toISOString(),
      action: "masks_applied",
      host,
      counts: countByCategory(findings.filter((f) => f.selected && f.source !== "attr")),
      outcome: "ok",
    });
  }
}

function selectorToken(selector: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < selector.length; i += 1) {
    h ^= selector.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `e${h.toString(36)}`;
}

function tabHost(tab: chrome.tabs.Tab | undefined): string | undefined {
  if (!tab?.url) return undefined;
  try {
    return new URL(tab.url).host || undefined;
  } catch {
    return undefined;
  }
}

async function handleContentScanProgress(
  message: Extract<WorkerMessage, { type: "SCAN_PROGRESS" }>,
  tabId: number
): Promise<void> {
  const pending = pendingScans.get(tabId);
  if (!pending || pending.sessionId !== message.sessionId) return;
  notifyPopup({
    type: "POPUP_SCAN_PROGRESS",
    requestId: pending.requestId,
    sessionId: message.sessionId,
    windowsCompleted: message.windowsCompleted,
    windowsTotal: message.windowsTotal,
    charsScanned: message.charsScanned,
    charsTotal: message.charsTotal,
    findingsSoFar: message.findingsSoFar,
  });
}

async function handleContentScanResultChunk(
  message: Extract<WorkerMessage, { type: "SCAN_RESULT_CHUNK" }>,
  tabId: number
): Promise<void> {
  const pending = pendingScans.get(tabId);
  const existing = pending ? null : await readSession(tabId);
  const expectedSessionId = pending?.sessionId ?? existing?.sessionId;
  if (!expectedSessionId || expectedSessionId !== message.sessionId) {
    return;
  }
  const chunkKey = `${tabId}:${message.sessionId}:${message.requestId}`;
  let buffer = pendingResultChunks.get(chunkKey);
  if (!buffer) {
    buffer = {
      tabId,
      sessionId: message.sessionId,
      totalChunks: message.totalChunks,
      chunks: new Map(),
    };
    pendingResultChunks.set(chunkKey, buffer);
  }
  buffer.chunks.set(message.chunkIndex, message.findings);
}

function reassembleScanResult(
  message: Extract<WorkerMessage, { type: "SCAN_RESULT" }>,
  tabId: number
): { findings: Finding[]; stats: Extract<WorkerMessage, { type: "SCAN_RESULT" }>["stats"] } {
  const chunkKey = `${tabId}:${message.sessionId}:${message.requestId}`;
  const buffer = pendingResultChunks.get(chunkKey);
  pendingResultChunks.delete(chunkKey);

  if (!message.totalChunks || message.totalChunks <= 1) {
    return { findings: message.findings, stats: message.stats };
  }

  const combined: Finding[] = [];
  const missingChunkIndices: number[] = [];
  const finalIdx = message.chunkIndex ?? message.totalChunks - 1;
  for (let i = 0; i < message.totalChunks; i++) {
    if (i === finalIdx) {
      combined.push(...message.findings);
      continue;
    }
    const part = buffer?.chunks.get(i);
    if (!part) {
      missingChunkIndices.push(i);
      continue;
    }
    combined.push(...part);
  }

  if (missingChunkIndices.length === 0) {
    return {
      findings: combined,
      stats: {
        ...message.stats,
        findingsTruncated: false,
        totalFindings: combined.length,
      },
    };
  }

  const extraIncomplete: IncompleteWindowInfo[] = missingChunkIndices.map((idx) => ({
    windowIndex: idx + 1,
    reason: `IPC findings chunk ${idx + 1} of ${message.totalChunks} missing`,
  }));
  return {
    findings: combined,
    stats: {
      ...message.stats,
      truncated: true,
      findingsTruncated: true,
      coverageStatus: "PARTIALLY_SCANNED",
      incompleteWindows: [...(message.stats.incompleteWindows ?? []), ...extraIncomplete],
    },
  };
}

async function applyFrameCoverageToStats(
  tabId: number,
  stats: SessionState["stats"]
): Promise<SessionState["stats"]> {
  // Aggregate top-frame frame accounting with every scanned child frame's
  // own nested-frame accounting, so a hanging frame nested inside a
  // cross-origin frame still forces partial coverage.
  // Session storage is a trust boundary: drop malformed child reports
  // rather than letting them crash or inflate coverage accounting.
  const childReports = Object.values(stats.childFrameBoundaries ?? {}).filter(
    (r) =>
      r !== null &&
      typeof r === "object" &&
      Number.isSafeInteger(r.domFramesSeen) &&
      r.domFramesSeen >= 0 &&
      Number.isSafeInteger(r.sameOriginFramesRead) &&
      r.sameOriginFramesRead >= 0 &&
      Array.isArray(r.boundaries)
  );
  const domFramesSeen =
    (stats.domFramesSeen ?? 0) + childReports.reduce((acc, r) => acc + r.domFramesSeen, 0);
  const sameOriginFramesRead =
    (stats.sameOriginFramesRead ?? 0) +
    childReports.reduce((acc, r) => acc + r.sameOriginFramesRead, 0);
  const inaccessibleBoundaries = [
    ...(stats.frameBoundaries ?? []),
    ...childReports.flatMap((r) => r.boundaries),
  ];
  if (domFramesSeen === 0 && inaccessibleBoundaries.length === 0) {
    return stats;
  }
  const frameMap = await loadTabFrameMap(tabId);
  const report = computeFrameCoverageReport({
    domFramesSeen,
    sameOriginFramesRead,
    inaccessibleBoundaries,
    injectedSubframesScanned: frameMap,
  });

  const existingWarnings = (stats.coverageWarnings ?? []).filter((w) => w.cause !== "cross_origin_iframe");
  if (report.framesSkipped.length > 0) {
    existingWarnings.push({
      cause: "cross_origin_iframe",
      count: report.framesSkipped.length,
      detail: report.framesSkipped.map((s) => s.label).join("; ").slice(0, 500),
    });
  }
  const hasHardBlockWarning = existingWarnings.some((w) => w.cause === "closed_shadow_root");
  const hasNonFrameIncompleteness =
    existingWarnings.length > 0 ||
    Boolean(stats.truncated) ||
    Boolean(stats.incompleteWindows && stats.incompleteWindows.length > 0) ||
    (stats.deferredMediaCount ?? 0) > 0;

  let nextCoverageStatus: ScanCoverageStatus | undefined = stats.coverageStatus;
  if (report.framesSkipped.length > 0) {
    const allSkippedUnfixable = report.framesSkipped.every((s) => !s.fixable);
    nextCoverageStatus =
      stats.coverageStatus === "BLOCKED_BY_BROWSER_SECURITY" && allSkippedUnfixable && report.framesScanned === 0
        ? "BLOCKED_BY_BROWSER_SECURITY"
        : "PARTIALLY_SCANNED";
  } else if (
    report.complete &&
    !hasNonFrameIncompleteness &&
    (stats.coverageStatus === "PARTIALLY_SCANNED" || stats.coverageStatus === "BLOCKED_BY_BROWSER_SECURITY")
  ) {
    nextCoverageStatus = "FULLY_SCANNED";
  } else if (
    report.framesScanned > 0 &&
    stats.coverageStatus === "BLOCKED_BY_BROWSER_SECURITY" &&
    !hasHardBlockWarning
  ) {
    nextCoverageStatus = hasNonFrameIncompleteness ? "PARTIALLY_SCANNED" : "FULLY_SCANNED";
  }

  return {
    ...stats,
    coverageStatus: nextCoverageStatus,
    ...(existingWarnings.length > 0 ? { coverageWarnings: existingWarnings } : { coverageWarnings: undefined }),
    frameCoverage: {
      framesFound: report.framesFound,
      framesScanned: report.framesScanned,
      framesSkippedCount: report.framesSkipped.length,
      complete: report.complete,
      summaryLine: report.summaryLine,
    },
  };
}

const tabResultQueues = new Map<number, { token: symbol; promise: Promise<void> }>();

function enqueueTabScanResult(tabId: number, work: () => Promise<void>): Promise<void> {
  const prev = tabResultQueues.get(tabId)?.promise ?? Promise.resolve();
  const token = Symbol("scan-result-turn");
  const next = (async () => {
    await prev.catch(() => undefined);
    try {
      await work();
    } finally {
      if (tabResultQueues.get(tabId)?.token === token) {
        tabResultQueues.delete(tabId);
      }
    }
  })();
  tabResultQueues.set(tabId, { token, promise: next });
  return next;
}

async function handleContentScanResult(
  message: Extract<WorkerMessage, { type: "SCAN_RESULT" }>,
  tabId: number,
  senderFrameId = 0
): Promise<void> {
  return enqueueTabScanResult(tabId, async () => {
    await handleContentScanResultSerialized(message, tabId, senderFrameId);
  });
}

async function handleContentScanResultSerialized(
  message: Extract<WorkerMessage, { type: "SCAN_RESULT" }>,
  tabId: number,
  senderFrameId = 0
): Promise<void> {
  const activePending = pendingScans.get(tabId);
  const samePendingSession = activePending && activePending.sessionId === message.sessionId;
  if (samePendingSession) {
    activePending.receivedFrameIds.add(senderFrameId);
  }
  const allExpectedArrived = !samePendingSession || frameBarrierSatisfied(activePending);

  // Mark reporting frame as scanned in session-persisted frame map
  {
    const frameMap = await loadTabFrameMap(tabId);
    const updatedMap = frameMap.some((f) => f.frameId === senderFrameId)
      ? frameMap.map((f) => (f.frameId === senderFrameId ? { ...f, scanned: true } : f))
      : [...frameMap, { frameId: senderFrameId, isTopFrame: senderFrameId === 0, scanned: true }];
    await saveTabFrameMap(tabId, updatedMap);
  }

  // Item 6: Subframe scan results (senderFrameId > 0) merge into SessionState
  // instead of overwriting top-frame findings, and update honest frame coverage.
  if (senderFrameId > 0) {
    const existing = await readSession(tabId);
    if (!existing || existing.sessionId !== message.sessionId) {
      pendingResultChunks.delete(`${tabId}:${message.sessionId}:${message.requestId}`);
      return;
    }
    const reassembled = reassembleScanResult(message, tabId);
    const settings = await loadSettings();
    const childFindings: Finding[] = reassembled.findings
      .filter((f) => meetsThreshold(settings, f.category, f.confidence))
      .map((f) => ({
        ...f,
        id: f.id.startsWith(`f${senderFrameId}_`) ? f.id : `f${senderFrameId}_${f.id}`,
        frameId: senderFrameId,
      }));

    const preserved = existing.findings.filter((f) => f.frameId !== senderFrameId);
    const mergedFindings = [...preserved, ...childFindings];
    const nextStats = await applyFrameCoverageToStats(tabId, {
      ...existing.stats,
      visibleChars: existing.stats.visibleChars + reassembled.stats.visibleChars,
      totalFindings: mergedFindings.length,
      // This frame's nested-frame accounting replaces its previous report.
      childFrameBoundaries: {
        ...(existing.stats.childFrameBoundaries ?? {}),
        [String(senderFrameId)]: {
          domFramesSeen: reassembled.stats.domFramesSeen ?? 0,
          sameOriginFramesRead: reassembled.stats.sameOriginFramesRead ?? 0,
          boundaries: reassembled.stats.frameBoundaries ?? [],
        },
      },
    });
    if (allExpectedArrived && samePendingSession) {
      clearPendingScan(tabId);
    }
    await writeSession(tabId, {
      ...existing,
      findings: mergedFindings,
      stats: nextStats,
      scannedAt: Date.now(),
      scanning: !allExpectedArrived,
      ...seededMaskState(mergedFindings, existing),
    });
    const session = await readSession(tabId);
    if (allExpectedArrived) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      recordScanAudit(mergedFindings, tabHost(tab));
      void maybeNotifyFindings(mergedFindings, tabId);
    }
    await refreshPinnedTargetInfo();
    const storedPin = await readPinnedTarget();
    if (!storedPin?.pinnedTabId || storedPin.pinnedTabId === tabId) {
      notifyPopup({
        type: "POPUP_STATE",
        requestId: samePendingSession ? activePending.requestId : message.requestId,
        state: buildPopupState(settings, session),
      });
    }
    updateBadgeForTab(tabId, mergedFindings.length);
    return;
  }

  const pending = pendingScans.get(tabId);
  if (!pending) {
    const existing = await readSession(tabId);
    // B7: a navigation rescan (hash/back/pushState, rescanOnNavigation on)
    // runs in the content script under a NEW sessionId the worker never
    // issued. Dropping it left the previous page's findings/counts standing
    // as if they described the new page, with 0 masks until a manual rescan.
    // Accept it as the tab's fresh session (sender.tab already verified by
    // the router); child-frame findings from the old page are NOT merged.
    const isNavigationRescan = message.requestId.startsWith("navigation_");
    if (!isNavigationRescan && (!existing || existing.sessionId !== message.sessionId)) {
      pendingResultChunks.delete(`${tabId}:${message.sessionId}:${message.requestId}`);
      return;
    }
    if (isNavigationRescan && (!existing || existing.sessionId !== message.sessionId)) {
      const reassembledNav = reassembleScanResult(message, tabId);
      const settingsNav = await loadSettings();
      const navFindings = reassembledNav.findings.filter((f) =>
        meetsThreshold(settingsNav, f.category, f.confidence)
      );
      // New page, new session: tracked frames from the previous page must
      // not cover this page's hanging frames in coverage reconciliation.
      await clearTabFrameMap(tabId);
      const navStats = await applyFrameCoverageToStats(tabId, {
        ...reassembledNav.stats,
        totalFindings: navFindings.length,
      });
      await writeSession(tabId, {
        sessionId: message.sessionId,
        mode: existing?.mode ?? settingsNav.mode,
        ...(existing?.selectedProfileIds && existing.selectedProfileIds.length > 0
          ? { selectedProfileIds: [...existing.selectedProfileIds] }
          : {}),
        findings: navFindings,
        stats: navStats,
        scannedAt: Date.now(),
        scanning: false,
        ...seededMaskState(navFindings),
      });
      await refreshPinnedTargetInfo();
      const pinNav = await readPinnedTarget();
      if (!pinNav?.pinnedTabId || pinNav.pinnedTabId === tabId) {
        notifyPopup({
          type: "POPUP_STATE",
          requestId: message.requestId,
          state: buildPopupState(settingsNav, await readSession(tabId)),
        });
      }
      updateBadgeForTab(tabId, navFindings.length);
      return;
    }
    if (!existing) return; // navigation-with-no-session handled above
    const reassembled = reassembleScanResult(message, tabId);
    const settings = await loadSettings();
    const topFindings = reassembled.findings.filter((f) => meetsThreshold(settings, f.category, f.confidence));
    const childFindings = existing.findings.filter((f) => typeof f.frameId === "number" && f.frameId > 0);
    const mergedFindings = [...topFindings, ...childFindings];
    const nextStats = await applyFrameCoverageToStats(tabId, {
      ...reassembled.stats,
      ...(existing.stats.imageCandidates ? { imageCandidates: existing.stats.imageCandidates } : {}),
      ...(existing.stats.frameBoundaries && !reassembled.stats.frameBoundaries
        ? {
            frameBoundaries: existing.stats.frameBoundaries,
            domFramesSeen: existing.stats.domFramesSeen,
            sameOriginFramesRead: existing.stats.sameOriginFramesRead,
          }
        : {}),
      ...(existing.stats.childFrameBoundaries
        ? { childFrameBoundaries: existing.stats.childFrameBoundaries }
        : {}),
      totalFindings: mergedFindings.length,
    });
    await writeSession(tabId, {
      sessionId: message.sessionId,
      mode: settings.mode,
      findings: mergedFindings,
      stats: nextStats,
      scannedAt: Date.now(),
      scanning: false,
      ...seededMaskState(mergedFindings, existing),
    });
    const session = await readSession(tabId);
    await refreshPinnedTargetInfo();
    const storedPin = await readPinnedTarget();
    if (!storedPin?.pinnedTabId || storedPin.pinnedTabId === tabId) {
      notifyPopup({ type: "POPUP_STATE", requestId: message.requestId, state: buildPopupState(settings, session) });
    }
    updateBadgeForTab(tabId, mergedFindings.length);
    return;
  }
  if (message.sessionId !== pending.sessionId) {
    clearPendingScan(tabId);
    clearPendingChunksForTab(tabId);
    return;
  }
  const reassembled = reassembleScanResult(message, tabId);
  const settings = await loadSettings();
  const topFindings = reassembled.findings.filter((f) => meetsThreshold(settings, f.category, f.confidence));
  const priorSession = await readSession(tabId);
  const childFindings =
    priorSession && priorSession.sessionId === message.sessionId
      ? priorSession.findings.filter((f) => typeof f.frameId === "number" && f.frameId > 0)
      : [];
  const findings = [...topFindings, ...childFindings];

  // If the top frame discovered cross-origin / inaccessible iframes that have not yet been
  // injected & scanned for this session, probe and fan out to permitted non-tiny child frames
  // BEFORE marking scanning: false so the popup never flashes a premature "complete (0 findings)".
  const sawUnopenedIframes =
    (reassembled.stats.domFramesSeen ?? 0) > (reassembled.stats.sameOriginFramesRead ?? 0) ||
    Boolean(reassembled.stats.frameBoundaries && reassembled.stats.frameBoundaries.length > 0);
  if (samePendingSession && sawUnopenedIframes && !pending.subframesDispatched) {
    pending.subframesDispatched = true;
    // A7 completion barrier. Needed child results = fixable inaccessible
    // boundaries (sandboxed frames can never be injected, so waiting for
    // them would only delay an honestly-partial result), or the raw
    // unread-frame count when no boundary detail was reported.
    // frame-scan-timeout boundaries are excluded too: the top frame already
    // judged that same-origin frame not finished loading, and a child scan
    // of the same unfinished document cannot cover it — waiting would only
    // stall the honest Partial verdict (and rescan text the top frame
    // already extracted). Cross-origin hangs still wait out the barrier.
    const boundaries = reassembled.stats.frameBoundaries ?? [];
    const barrierBoundaries = boundaries.filter(
      (b) =>
        b.skipReason !== "sandboxed-no-same-origin" &&
        b.skipReason !== "frame-scan-timeout"
    );
    const neededChildResults =
      boundaries.length > 0
        ? barrierBoundaries.length
        : Math.max(
            0,
            (reassembled.stats.domFramesSeen ?? 0) -
              (reassembled.stats.sameOriginFramesRead ?? 0)
          );
    if (neededChildResults > 0) {
      pending.neededChildResults = neededChildResults;
      const boundaryOrigins = new Set(
        barrierBoundaries.map((b) => b.origin).filter((o): o is string => typeof o === "string")
      );

      // Persist the top frame's findings and show scanning BEFORE any frame
      // work: a hanging subframe must never hold them hostage until the 60s
      // whole-scan timeout discards the session (zero findings).
      const preliminaryStats = await applyFrameCoverageToStats(tabId, {
        ...reassembled.stats,
        visibleChars: reassembled.stats.visibleChars + (priorSession && priorSession.sessionId === message.sessionId ? priorSession.stats.visibleChars : 0),
        totalFindings: findings.length,
        ...(priorSession && priorSession.sessionId === message.sessionId && priorSession.stats.childFrameBoundaries
          ? { childFrameBoundaries: priorSession.stats.childFrameBoundaries }
          : {}),
      });
      await writeSession(tabId, {
        sessionId: message.sessionId,
        mode: settings.mode,
        findings,
        stats: preliminaryStats,
        scannedAt: Date.now(),
        scanning: true,
        ...seededMaskState(
          findings,
          priorSession && priorSession.sessionId === message.sessionId ? priorSession : null
        ),
      });
      const storedPin = await readPinnedTarget();
      if (!storedPin?.pinnedTabId || storedPin.pinnedTabId === tabId) {
        notifyPopup({ type: "POPUP_STATE", requestId: pending.requestId, state: buildPopupState(settings, await readSession(tabId)) });
      }

      // Backstop deadline armed before discovery starts, so even a wedged
      // discovery attempt finalizes partial inside the barrier window.
      pending.subframeTimer = setTimeout(() => {
        void enqueueTabScanResult(tabId, () =>
          finalizeSubframeTimeout(tabId, message.sessionId, pending.requestId)
        ).catch(() => undefined);
      }, FRAME_SCAN_BARRIER_TIMEOUT_MS);

      const childScanMsg: WorkerMessage = {
        type: "SCAN_PAGE",
        requestId: pending.requestId,
        mode: settings.mode,
        sessionId: message.sessionId,
        settings: await buildEffectiveScanSettingsMessage(settings),
      };

      // Run the barrier outside the serialized SCAN_RESULT queue turn so
      // child frames' incoming SCAN_RESULT messages can acquire
      // enqueueTabScanResult(tabId) without circular deadlock. Discovery
      // retries inside the window: a slow frame absent/unreachable on the
      // first inject+probe is retried, not dropped.
      void (async () => {
        try {
          await runFrameScanBarrier({
            neededChildResults,
            timeoutMs: FRAME_SCAN_BARRIER_TIMEOUT_MS,
            receivedFrameIds: () => pending.receivedFrameIds,
            shouldStop: () => pendingScans.get(tabId)?.sessionId !== message.sessionId,
            onDiscovered: (frames) => {
              for (const cf of frames) {
                if (!pending.receivedFrameIds.has(cf.frameId)) {
                  pending.expectedFrameIds.add(cf.frameId);
                }
              }
            },
            discover: async (remainingMs): Promise<TrackedFrame[]> => {
              const priorMap = await loadTabFrameMap(tabId);
              const injected = await injectContentScriptAllFrames(
                tabId,
                Math.min(FRAME_INJECT_TIMEOUT_MS, remainingMs)
              ).catch(() => [] as TrackedFrame[]);
              if (injected.length === 0) return [];
              const probed = await probeInjectedFrames(
                tabId,
                injected,
                Math.min(FRAME_PROBE_TIMEOUT_MS, remainingMs)
              ).catch(() => [] as TrackedFrame[]);
              // Preserve scanned state for frames that already answered; probe
              // resets it, which would flip honest coverage back to partial.
              // Keep map entries this attempt did not rediscover (e.g. a
              // top-frame-only injection fallback) for the same reason.
              const probedIds = new Set(probed.map((f) => f.frameId));
              await saveTabFrameMap(tabId, [
                ...probed.map((f) => {
                  const prior = priorMap.find((entry) => entry.frameId === f.frameId);
                  const merged = {
                    ...(prior?.origin && !f.origin ? { origin: prior.origin } : {}),
                    ...f,
                  };
                  return pending.receivedFrameIds.has(f.frameId)
                    ? { ...merged, scanned: true, timedOut: false }
                    : merged;
                }),
                ...priorMap.filter((f) => !probedIds.has(f.frameId)),
              ]);
              const topOrigin = probed.find((f) => f.isTopFrame)?.origin;
              return probed.filter(
                (f) =>
                  !f.isTopFrame &&
                  f.frameId > 0 &&
                  !f.tiny &&
                  // Same-origin children were already read by the top frame;
                  // rescanning them would duplicate findings and could satisfy
                  // the barrier count for a different, still-unread frame.
                  // Unreachable frames (origin unknown) stay candidates.
                  (f.origin === undefined ||
                boundaryOrigins.size === 0 ||
                boundaryOrigins.has(f.origin)) &&
                  !(topOrigin !== undefined && f.origin === topOrigin && !boundaryOrigins.has(f.origin))
              );
            },
            dispatch: async (cf, remainingMs) => {
              pending.expectedFrameIds.add(cf.frameId);
              await sendToFrame(tabId, cf.frameId, childScanMsg, remainingMs);
            },
          });
          // Barrier complete or window expired: finalize with whatever
          // answered. finalizeSubframeTimeout preserves existing findings
          // and recomputes coverage, so a timed-out frame yields partial —
          // never zero, never a false all-clear. No-op if a child result
          // already finalized and cleared the pending entry.
          if (pendingScans.get(tabId)?.sessionId === message.sessionId) {
            await enqueueTabScanResult(tabId, () =>
              finalizeSubframeTimeout(tabId, message.sessionId, pending.requestId)
            );
          }
        } catch {
          // Backstop subframeTimer still finalizes partial at the deadline.
        }
      })();
      return;
    }
  }

  const finalizedExpected = !samePendingSession || frameBarrierSatisfied(pending);

  const nextStats = await applyFrameCoverageToStats(tabId, {
    ...reassembled.stats,
    visibleChars: reassembled.stats.visibleChars + (priorSession && priorSession.sessionId === message.sessionId ? priorSession.stats.visibleChars : 0),
    totalFindings: findings.length,
    ...(priorSession && priorSession.sessionId === message.sessionId && priorSession.stats.childFrameBoundaries
      ? { childFrameBoundaries: priorSession.stats.childFrameBoundaries }
      : {}),
  });
  if (finalizedExpected) {
    clearPendingScan(tabId);
  }
  await writeSession(tabId, {
    sessionId: message.sessionId,
    mode: settings.mode,
    findings,
    stats: nextStats,
    scannedAt: Date.now(),
    scanning: !finalizedExpected,
    ...seededMaskState(
      findings,
      priorSession && priorSession.sessionId === message.sessionId ? priorSession : null
    ),
  });
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (finalizedExpected) {
    recordScanAudit(findings, tabHost(tab));
    void maybeNotifyFindings(findings, tabId);
  }
  const session = await readSession(tabId);
  await refreshPinnedTargetInfo();
  const storedPin = await readPinnedTarget();
  if (!storedPin?.pinnedTabId || storedPin.pinnedTabId === tabId) {
    notifyPopup({ type: "POPUP_STATE", requestId: pending.requestId, state: buildPopupState(settings, session) });
  }
  updateBadgeForTab(tabId, findings.length);

  // ── Async media dispatch (Layers 2–5) ─────────────────────────────────
  const visualQueue = message.stats.visualQueue ?? [];
  const pdfQueue = message.stats.pdfQueue ?? [];

  if (visualQueue.length === 0 && pdfQueue.length === 0) return;

  void (async () => {
    try {
      const newFindings: Finding[] = [];

      // ── Image / canvas / video-frame OCR ────────────────────────────
      for (const item of visualQueue) {
        try {
          let bytes: ArrayBuffer | null = null;
          let mimeType = "image/png";

          if (item.dataUrl) {
            const comma = item.dataUrl.indexOf(",");
            if (comma > 0) {
              const header = item.dataUrl.slice(0, comma);
              const m = /data:(image\/[a-z+]+);base64/i.exec(header);
              if (m) mimeType = m[1].toLowerCase();
              const binary = atob(item.dataUrl.slice(comma + 1));
              const buf = new Uint8Array(binary.length);
              // eslint-disable-next-line security/detect-object-injection
              for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
              bytes = buf.buffer;
            }
          } else if (item.resourceUrl) {
            const { tryFetchOriginal } = await import("./captureImage.js");
            const original = await tryFetchOriginal(item.resourceUrl).catch(() => null);
            if (original) {
              bytes = original.bytes;
              mimeType = original.mimeType;
            } else if (tab?.windowId) {
              const { captureActiveTab, cropCapturedImage } = await import("./captureImage.js");
              const capture = await captureActiveTab(tab.windowId).catch(() => null);
              if (capture) {
                bytes = item.cropRect ? await cropCapturedImage(capture.bytes, item.cropRect) : capture.bytes;
                mimeType = capture.mimeType;
              }
            }
          }

          if (!bytes) continue;

          const tmpKey = `vis_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
          await docStoreFile(tmpKey, bytes);
          try {
            const { previewDocument } = await import("./documents.js");
            const { pages } = await previewDocument(
              tmpKey,
              item.cssSelector || "page-image.png",
              mimeType,
              "image",
              0,
              undefined,
              undefined,
              undefined,
              activePriorityItemsSession,
              { ephemeral: true }
            );
            for (const page of pages) {
              for (const f of page.findings) {
                if (meetsThreshold(settings, f.category, f.confidence)) {
                  const pageRects = (f.rects ?? []).map((r) => ({
                    ...r,
                    x: r.x + (item.cropRect?.x ?? 0),
                    y: r.y + (item.cropRect?.y ?? 0),
                  }));
                  newFindings.push({
                    ...f,
                    id: `media_${item.sourceId}_${f.id}`,
                    source: "local-rules",
                    nodeId: `media_${item.sourceId}`,
                    rects: pageRects.length > 0 ? pageRects : f.rects,
                    selected: false,
                  });
                }
              }
            }
            await deleteFile(tmpKey).catch(() => undefined);
          } catch {
            await deleteFile(tmpKey).catch(() => undefined);
          }
        } catch {
          // Individual item failure is not fatal to the queue.
        }
      }

      // ── PDF extraction ────────────────────────────────────────────────
      let skippedNetworkCount = 0;
      for (const item of pdfQueue) {
        try {
          const enterprisePolicy = await loadEnterprisePolicy();
          const destCheck = evaluateDestinationPolicy(item.url, enterprisePolicy.networkDestinationPolicy, enterprisePolicy.networkAllowlist);
          if (!destCheck.allowed) {
            skippedNetworkCount++;
            continue;
          }

          let response: Response | null = null;
          try {
            response = await fetchWithPolicy(item.url, {
              credentials: "omit",
              policy: enterprisePolicy.networkDestinationPolicy,
              allowlist: enterprisePolicy.networkAllowlist,
              timeoutMs: FETCH_TIMEOUT_MS,
            });
          } catch {
            skippedNetworkCount++;
            continue;
          }
          if (!response?.ok) {
            skippedNetworkCount++;
            continue;
          }

          const declaredType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
          if (declaredType && !declaredType.includes("pdf") && declaredType !== "application/octet-stream" && declaredType !== "binary/octet-stream") {
            continue;
          }

          const clHeader = response.headers.get("content-length");
          if (clHeader) {
            const cl = parseInt(clHeader, 10);
            if (Number.isFinite(cl) && cl > MAX_DOC_BYTES) continue;
          }

          const { buffer, exceeded, aborted } = await readBoundedArrayBuffer(response, MAX_DOC_BYTES);
          if (exceeded || aborted || buffer.byteLength === 0 || buffer.byteLength > MAX_DOC_BYTES) continue;

          const tmpKey = `pdf_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
          await docStoreFile(tmpKey, buffer);
          try {
            const { previewDocument } = await import("./documents.js");
            const name = item.url.split("/").pop()?.slice(0, 80) || "document.pdf";
            const { pages } = await previewDocument(
              tmpKey,
              name,
              "application/pdf",
              "pdf",
              0,
              undefined,
              undefined,
              undefined,
              activePriorityItemsSession,
              { ephemeral: true }
            );
            for (const page of pages) {
              for (const f of page.findings) {
                if (meetsThreshold(settings, f.category, f.confidence)) {
                  newFindings.push({
                    ...f,
                    id: `pdf_${selectorToken(item.cssSelector)}_${f.id}`,
                    source: "local-rules",
                    selected: false,
                  });
                }
              }
            }
            await deleteFile(tmpKey).catch(() => undefined);
          } catch {
            await deleteFile(tmpKey).catch(() => undefined);
          }
        } catch { /* PDF item failure is not fatal */ }
      }

      if (newFindings.length === 0 && skippedNetworkCount === 0) return;

      const currentSession = await readSession(tabId);
      if (!currentSession || currentSession.sessionId !== message.sessionId) return;
      const updatedStats = { ...currentSession.stats };
      if (skippedNetworkCount > 0) {
        updatedStats.deferredMediaCount = (updatedStats.deferredMediaCount ?? 0) + skippedNetworkCount;
        updatedStats.coverageStatus = "PARTIALLY_SCANNED";
      }
      const merged = [...currentSession.findings, ...newFindings];
      await writeSession(tabId, { ...currentSession, findings: merged, stats: updatedStats });
      const updatedSession = await readSession(tabId);
      notifyPopup({
        type: "POPUP_STATE",
        requestId: pending.requestId,
        state: buildPopupState(settings, updatedSession),
      });
      if (newFindings.length > 0) {
        void sendToTab(tabId, {
          type: "SCAN_PAGE_VISUAL_RESULT",
          requestId: pending.requestId,
          sessionId: message.sessionId,
          sourceId: "all_media",
          findings: newFindings,
        }).catch(() => undefined);
      }
    } catch {
      // Async media dispatch failure never affects the already-delivered scan result.
    }
  })();
}


async function handleContentCopyResult(message: Extract<WorkerMessage, { type: "COPY_REDACTED_TEXT_RESULT" }>, _tabId: number): Promise<void> {
  notifyPopup({ type: "POPUP_COPY_RESULT", requestId: message.requestId, text: message.text });
}

async function handleContentError(message: Extract<WorkerMessage, { type: "CONTENT_ERROR" }>, tabId: number): Promise<void> {
  const pending = clearPendingScan(tabId);
  const settings = await loadSettings();
  const session = await readSession(tabId);
  notifyPopup({
    type: "POPUP_STATE",
    requestId: pending?.requestId ?? "state",
    state: buildPopupState(settings, session, { code: message.code, userMessage: message.userMessage }),
  });
}

// ---------- Account (gateway identity binding) ----------

const ACCOUNT_KEY = "account";
const ACCOUNT_KEY_CREDENTIAL = "accountApiKey";

/** Non-secret account metadata persisted in chrome.storage.local. */
interface StoredAccount {
  gatewayOrigin: string;
  linked: boolean;
  accountLabel?: string;
  account?: AccountView;
}

/** Account link status (metadata) + live-credential availability (session). */
interface AccountState {
  linked: boolean;
  gatewayOrigin: string | null;
  accountLabel?: string;
  credentialAvailable: boolean;
  account: AccountView;
}

async function readAccountMetadata(): Promise<StoredAccount | null> {
  const raw = await chrome.storage.local.get(ACCOUNT_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const account = raw[ACCOUNT_KEY] as StoredAccount | undefined;
  return account?.linked ? account : null;
}

/** The live API key, read lazily from chrome.storage.session on every use. */
async function readAccountCredential(): Promise<string | null> {
  const raw = await chrome.storage.session.get(ACCOUNT_KEY_CREDENTIAL);
  // eslint-disable-next-line security/detect-object-injection
  const key = raw[ACCOUNT_KEY_CREDENTIAL];
  return typeof key === "string" && key.length > 0 ? key : null;
}

async function readAccount(): Promise<AccountState> {
  const [metadata, credential] = await Promise.all([readAccountMetadata(), readAccountCredential()]);
  return {
    linked: metadata !== null,
    gatewayOrigin: metadata?.gatewayOrigin ?? null,
    accountLabel: metadata?.accountLabel,
    credentialAvailable: credential !== null,
    account: parseAccountView(metadata?.account) ?? NO_ACCOUNT,
  };
}

async function notifyAccountState(requestId: string, error?: { code: string; userMessage: string }): Promise<void> {
  const settings = await loadSettings();
  const account = await readAccount();
  notifyPopup({
    type: "POPUP_ACCOUNT_STATE",
    requestId,
    gatewayOrigin: settings.gatewayOrigin,
    linked: account.linked,
    credentialAvailable: account.credentialAvailable,
    ...(account.accountLabel !== undefined ? { accountLabel: account.accountLabel } : {}),
    account: account.account,
    ...(error ? { error } : {}),
  });
}

async function clearAccount(requestId: string): Promise<void> {
  await Promise.all([
    chrome.storage.local.remove([ACCOUNT_KEY, ACCOUNT_KEY_CREDENTIAL]),
    chrome.storage.session.remove(ACCOUNT_KEY_CREDENTIAL),
  ]);
  const settings = await loadSettings();
  await saveSettings({ ...settings, gatewayOrigin: null, accountLabel: undefined });
  await notifyAccountState(requestId);
}

function canonicalGatewayOrigin(value: string): string {
  return new URL(value).origin;
}

async function saveAccount(gatewayOrigin: string, apiKey: string, requestId: string): Promise<void> {
  if (!isAllowedGatewayOrigin(gatewayOrigin)) {
    await notifyAccountState(requestId, {
      code: "GATEWAY_ORIGIN_NOT_ALLOWED",
      userMessage: "Use an approved GovernWorld gateway origin.",
    });
    return;
  }
  const current = await readAccount();
  if (current.account.connected && !current.account.canManage) {
    await notifyAccountState(requestId, {
      code: "ORG_SETTINGS_FORBIDDEN",
      userMessage:
        "You don't have access to this page, please reach out to your organization admins for more information. This is managed by your organization.",
    });
    return;
  }
  const origin = canonicalGatewayOrigin(gatewayOrigin);
  try {
    const probe = await fetchWithTimeout(`${origin}/health`, { method: "GET", headers: { Accept: "application/json" } });
    if (!probe.ok) throw new Error(`Gateway health check failed (${probe.status})`);
  } catch (e) {
    await notifyAccountState(requestId, { code: "GATEWAY_UNREACHABLE", userMessage: e instanceof Error ? e.message : "Gateway is not reachable at that origin." });
    return;
  }
  try {
    await fetchPlans(origin, apiKey);
  } catch (e) {
    await notifyAccountState(requestId, {
      code: "API_KEY_REJECTED",
      userMessage: e instanceof Error ? e.message : "The gateway did not accept this API key.",
    });
    return;
  }
  const settings = await loadSettings();
  await saveSettings({ ...settings, gatewayOrigin: origin, accountLabel: undefined });
  await chrome.storage.session.set({ [ACCOUNT_KEY_CREDENTIAL]: apiKey });
  await chrome.storage.local.set({ [ACCOUNT_KEY]: { gatewayOrigin: origin, linked: true } });
  await notifyAccountState(requestId);
  void recordAudit({ ts: new Date().toISOString(), action: "account_linked", gatewayOrigin: origin, outcome: "ok" });
}

/** Fetch the authenticated billing catalog from the linked gateway (metadata only). */
async function fetchPlans(gatewayOrigin: string, apiKey: string): Promise<{ id: string; name: string; priceId: string }[]> {
  const response = await fetchWithTimeout(`${gatewayOrigin}/v1/billing/plans`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Plans request failed (${response.status})`);
  }
  const body = (await response.json()) as { plans?: unknown };
  if (!body || !Array.isArray(body.plans) || !body.plans.every(
    (plan) =>
      typeof plan === "object" &&
      plan !== null &&
      typeof (plan as { id?: unknown }).id === "string" &&
      typeof (plan as { name?: unknown }).name === "string" &&
      typeof (plan as { priceId?: unknown }).priceId === "string"
  )) {
    throw new Error("Gateway returned an invalid billing catalog.");
  }
  return body.plans as { id: string; name: string; priceId: string }[];
}

async function purchasePlan(planId: string, requestId: string): Promise<void> {
  const [settings, account] = await Promise.all([loadSettings(), readAccount()]);
  const origin = settings.gatewayOrigin;
  if (!account.linked || !origin) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin ?? null,
      linked: account.linked,
      credentialAvailable: account.credentialAvailable,
      error: { code: "ACCOUNT_NOT_LINKED", userMessage: "Link your GovernWorld account before purchasing." },
    });
    return;
  }
  const apiKey = await readAccountCredential();
  if (!apiKey) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin,
      linked: true,
      credentialAvailable: false,
      error: {
        code: "ACCOUNT_CREDENTIAL_REQUIRED",
        userMessage: "Re-enter your key to continue purchases in this browser session.",
      },
    });
    return;
  }

  try {
    const plans = await fetchPlans(origin, apiKey);
    const plan = plans.find((p) => p.id === planId);
    if (!plan) {
      throw new Error(`Plan '${planId}' is not available on this gateway.`);
    }
    const { successUrl, cancelUrl } = buildBillingReturnUrls();
    const response = await fetchWithTimeout(`${origin}/v1/billing/checkout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ priceId: plan.priceId, successUrl, cancelUrl }),
    });
    if (!response.ok) {
      throw new Error(`Checkout failed (${response.status})`);
    }
    const body = (await response.json()) as { url?: string };
    if (!body.url || !isAllowedCheckoutUrl(body.url)) {
      throw new Error("Gateway returned an invalid checkout URL.");
    }
    await chrome.tabs.create({ url: body.url });
    notifyPopup({ type: "POPUP_ACCOUNT_PURCHASE_URL", requestId, url: body.url });
  } catch (error) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin,
      linked: account.linked,
      credentialAvailable: true,
      error: { code: "PURCHASE_FAILED", userMessage: error instanceof Error ? error.message : "Could not start checkout." },
    });
  }
}

async function openBillingPortal(requestId: string): Promise<void> {
  const [settings, account] = await Promise.all([loadSettings(), readAccount()]);
  const origin = settings.gatewayOrigin;
  if (!account.linked || !origin) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin ?? null,
      linked: account.linked,
      credentialAvailable: account.credentialAvailable,
      error: { code: "ACCOUNT_NOT_LINKED", userMessage: "Link your GovernWorld account before managing billing." },
    });
    return;
  }
  const apiKey = await readAccountCredential();
  if (!apiKey) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin,
      linked: true,
      credentialAvailable: false,
      error: {
        code: "ACCOUNT_CREDENTIAL_REQUIRED",
        userMessage: "Re-enter your key to continue billing actions in this browser session.",
      },
    });
    return;
  }

  try {
    const { portalReturnUrl } = buildBillingReturnUrls();
    const response = await fetchWithTimeout(`${origin}/v1/billing/portal`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ returnUrl: portalReturnUrl }),
    });
    if (!response.ok) {
      throw new Error(`Billing portal failed (${response.status})`);
    }
    const body = (await response.json()) as { url?: string };
    if (!body.url || !isAllowedBillingPortalUrl(body.url)) {
      throw new Error("Gateway returned an invalid billing portal URL.");
    }
    await chrome.tabs.create({ url: body.url });
    notifyPopup({ type: "POPUP_ACCOUNT_PORTAL_URL", requestId, url: body.url });
  } catch (error) {
    notifyPopup({
      type: "POPUP_ACCOUNT_STATE",
      requestId,
      gatewayOrigin: origin,
      linked: account.linked,
      credentialAvailable: true,
      error: { code: "PORTAL_FAILED", userMessage: error instanceof Error ? error.message : "Could not open billing portal." },
    });
  }
}

void chrome.storage.local.remove([ACCOUNT_KEY_CREDENTIAL]);

// NOTE (Run14 P0): chrome.storage.session.setAccessLevel cannot grant
// chrome.storage to the offscreen document — offscreen documents get
// chrome.runtime only. The sandbox mode is therefore resolved here and
// delegated per document job (see DelegatedStagedCrypto in
// shared/docSandbox.ts); do not re-add a setAccessLevel "fix" for this.

let startupCleanupError: unknown;
let startupPurge: Promise<void> = Promise.resolve();
const PURGE_WAIT_MS = 5_000;

async function enableCategoryForPattern(category: FindingCategory): Promise<void> {
  const settings = await loadSettings();
  if (settings.enabledCategories.includes(category)) return;
  await saveSettings({
    ...settings,
    enabledCategories: [...settings.enabledCategories, category],
  });
}

function purgeStagedFilesOnLifecycle(reason: string): void {
  startupPurge = (async () => {
    try {
      const pendingCopies = await loadPendingRedactedDownloads().catch(() => []);
      // Check IndexedDB directly (session-scoped marker expires on restart)
      // plus the fast-path marker, so a document staged before a restart is not
      // destroyed by the full-store purge.
      const stagedStats = await docGetStagedStats().catch(() => ({ keyCount: 0 }));
      const hasStaged =
        (await hasStagedDocument()) ||
        pendingCopies.length > 0 ||
        stagedStats.keyCount > 0;
      if (!hasStaged) {
        await clearAllFiles();
        startupCleanupError = undefined;
        return;
      }
      await purgeOrphanedStagedKeys();
      console.warn(`[governworld] active staged document preserved on ${reason}; orphaned keys purged.`);
      startupCleanupError = undefined;
    } catch (error) {
      startupCleanupError = error;
      console.warn(`[governworld] staged-file purge failed on ${reason}:`, sanitizeErrorForLog(error));
    }
  })();
  // TTL sweep: expires staged documents past their retention age. Runs on
  // every startup path and reports failures visibly instead of swallowing them.
  void runStartupTtlPurge();
}

async function runStartupTtlPurge(): Promise<void> {
  const result = await purgeExpiredDocuments().catch((error) => ({
    roots: [] as string[],
    deletedKeys: 0,
    failures: [sanitizeErrorForLog(error)],
  }));
  const failures = result.failures.slice(0, 10);
  if (failures.length > 0) {
    console.warn("[governworld] expired document cleanup reported failures:");
    for (const failure of failures) {
      console.warn("[governworld]  -", failure);
      void recordAudit({
        ts: new Date().toISOString(),
        action: "doc_cleanup_failed",
        outcome: "error",
      });
    }
  }
}

chrome.runtime.onStartup?.addListener(() => {
  purgeStagedFilesOnLifecycle("browser startup");
  void reconcilePendingRedactedDownloads({ deleteBytes: docDeleteFile, revokeUrl: revokeOffscreenBlobUrl });
  schedulePendingDownloadsRetentionAlarm();
  void syncManagedPolicy(false);
  void refreshOperatingMode();
  void scheduleHeartbeatAlarm();
  void syncUninstallHook();
  ensureProxyAutoPairStarted();
});

chrome.runtime.onInstalled?.addListener(() => {
  purgeStagedFilesOnLifecycle("extension install/update");
  void reconcilePendingRedactedDownloads({ deleteBytes: docDeleteFile, revokeUrl: revokeOffscreenBlobUrl });
  schedulePendingDownloadsRetentionAlarm();
  void syncManagedPolicy(false);
  void refreshOperatingMode();
  void scheduleHeartbeatAlarm();
  void syncUninstallHook();
  ensureProxyAutoPairStarted();
});

// Idempotent MV3 wake-time startup + permission grant listener for nativeMessaging.
ensureProxyAutoPairStarted();
if (typeof chrome !== "undefined" && typeof chrome.permissions?.onAdded?.addListener === "function") {
  chrome.permissions.onAdded.addListener((added) => {
    if (added?.permissions?.includes("nativeMessaging")) {
      ensureProxyAutoPairStarted();
    }
  });
}

chrome.runtime.onSuspend?.addListener(() => {
  // Worker timeout/suspend locks the staged sandbox (partial #8); the next
  // restore stays locked until the user resumes it explicitly.
  lockAllDocSessions();
  void recordCleanShutdown();
});

chrome.windows?.onRemoved?.addListener(() => {
  void (async () => {
    try {
      const wins = await chrome.windows.getAll();
      if (wins.length === 0) {
        await recordCleanShutdown();
      }
    } catch {
      // Ignore windows query error during browser shutdown
    }
  })();
});

// OAuth callback capture: when the provider redirects to chromiumapp.org,
// extract the authorization code and state, then close the tab.
const navigationRescanTimers = new Map<number, ReturnType<typeof setTimeout>>();
const tabUpdateLocks = new Set<number>();

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading") {
    // Rate limit: skip if a session clear is already in flight for this tab.
    // Prevents storage.write contention when a user rapidly navigates tabs.
    if (tabUpdateLocks.has(tabId)) return;
    tabUpdateLocks.add(tabId);
    // A full navigation supersedes any pending same-document rescan nudge.
    const pendingNudge = navigationRescanTimers.get(tabId);
    if (pendingNudge) {
      clearTimeout(pendingNudge);
      navigationRescanTimers.delete(tabId);
    }
    clearBadgeForTab(tabId);
    // A same-URL reload fires status:"loading" with no URL change, so the
    // URL-change branch below never runs and pre-reload counts/coverage
    // would stand stale beside possibly-changed content. Clear the stored
    // session on every full load; the URL branch re-clears harmlessly.
    void (async () => {
      try {
        const stale = await readSession(tabId);
        if (!stale) return;
        await clearSession(tabId);
        const settings = await loadSettings().catch(() => null);
        if (!settings) return;
        const storedPin = await readPinnedTarget().catch(() => null);
        if (storedPin?.pinnedTabId === tabId || (!storedPin?.pinnedTabId && tab.active === true)) {
          notifyPopup({
            type: "POPUP_STATE",
            requestId: "navigation-session-cleared",
            state: buildPopupState(settings, null),
          });
        }
      } finally {
        tabUpdateLocks.delete(tabId);
      }
    })();
    // A new page is not the sign-in page the flag described; the content
    // script re-reports login mode if the new page is one.
    void chrome.storage.session.remove(loginModeSessionKey(tabId)).catch(() => undefined);
    void chrome.action?.setTitle?.({ tabId, title: DEFAULT_ACTION_TITLE }).catch(() => undefined);
  }
  // A4/B7 UX-truth: a URL change (full navigation, hash, back/forward,
  // pushState) means the stored session describes a page that is no longer
  // shown. Its counts/coverage/"protected" claims must never stand stale
  // beside the new page.
  //
  // Same-document change (no loading status) on a tab that had an active
  // scan, with rescan-on-navigation on (the default): write an empty
  // scanning placeholder so stale numbers are hidden and loading shows,
  // then nudge the content script to re-detect and re-mask. The nudge is
  // what covers page-world pushState/replaceState, which the content
  // script's isolated-world history patch cannot see; hash/popstate
  // rescans the content script already scheduled are deduped there by URL.
  //
  // Deliberate opt-out, or a full navigation: clear the session and the
  // popup honestly returns to unscanned. A tab that was never scanned is
  // left alone — navigation alone never starts a scan.
  if (changeInfo.url) {
    const nextUrl = changeInfo.url;
    const sameDocument = changeInfo.status !== "loading";
    void (async () => {
      const stale = await readSession(tabId);
      if (!stale) return;
      if (stale.scanning && !stale.navigationRescan) return;
      const settings = await loadSettings();
      const storedPin = await readPinnedTarget();
      const popupShowsThisTab =
        storedPin?.pinnedTabId === tabId || (!storedPin?.pinnedTabId && tab.active === true);
      if (!sameDocument || !settings.rescanOnNavigation) {
        const pendingNudge = navigationRescanTimers.get(tabId);
        if (pendingNudge) {
          clearTimeout(pendingNudge);
          navigationRescanTimers.delete(tabId);
        }
        await clearSession(tabId);
        if (sameDocument) {
          // Opt-out same-document navigation: the content script cannot
          // see page-world pushState, so tell it to clear its session and
          // painted masks. Without this the popup honestly showed 0/0
          // unscanned while masks stayed painted and the mutation layer
          // kept re-masking (and emitting results the worker dropped).
          try {
            await sendToFrame(tabId, 0, {
              type: "NAVIGATION_CLEAR",
              requestId: `navigation_clear_${Date.now()}`,
              url: nextUrl,
            } satisfies WorkerMessage);
          } catch {
            // Content script gone: nothing painted to clear.
          }
        }
        if (popupShowsThisTab) {
          notifyPopup({
            type: "POPUP_STATE",
            requestId: "navigation-session-cleared",
            state: buildPopupState(settings, null),
          });
        }
        return;
      }
      const placeholder: SessionState = {
        sessionId: crypto.randomUUID(),
        mode: stale.mode,
        findings: [],
        stats: {
          visibleChars: 0,
          truncated: false,
          findingsTruncated: false,
          totalFindings: 0,
          imageCandidates: undefined,
          coverageStatus: undefined,
          deferredMediaCount: 0,
        },
        scannedAt: Date.now(),
        scanning: true,
        navigationRescan: true,
        activeMaskIds: [],
        maskHistory: [],
        ...(stale.selectedProfileIds && stale.selectedProfileIds.length > 0
          ? { selectedProfileIds: [...stale.selectedProfileIds] }
          : {}),
      };
      // A hash/popstate rescan may have already landed while we read
      // settings; never overwrite a fresh result with the placeholder.
      const recheck = await readSession(tabId);
      if (
        recheck &&
        recheck.sessionId !== stale.sessionId &&
        !recheck.navigationRescan &&
        recheck.scannedAt >= stale.scannedAt
      ) {
        return;
      }
      await writeSession(tabId, placeholder);
      clearBadgeForTab(tabId);
      if (popupShowsThisTab) {
        notifyPopup({
          type: "POPUP_STATE",
          requestId: "navigation-rescan-started",
          state: buildPopupState(settings, placeholder),
        });
      }
      const priorTimer = navigationRescanTimers.get(tabId);
      if (priorTimer) clearTimeout(priorTimer);
      // Debounce: let the SPA render the new content, and coalesce rapid
      // back/forward/hash hops into one rescan of the final page.
      const timer = setTimeout(() => {
        navigationRescanTimers.delete(tabId);
        void (async () => {
          const current = await readSession(tabId);
          if (!current || current.sessionId !== placeholder.sessionId) return;
          const liveTab = await chrome.tabs.get(tabId).catch(() => undefined);
          if (!liveTab || liveTab.url !== nextUrl) return;
          try {
            await sendToFrame(tabId, 0, {
              type: "NAVIGATION_RESCAN",
              requestId: `navigation_${Date.now()}`,
              mode: placeholder.mode,
              url: nextUrl,
              settings: await buildEffectiveScanSettingsMessage(settings),
              ...(placeholder.selectedProfileIds
                ? { selectedProfileIds: placeholder.selectedProfileIds }
                : {}),
            } satisfies WorkerMessage);
          } catch {
            // Content script gone (page replaced under us): fall back to
            // honest unscanned instead of a scanning placeholder forever.
            const after = await readSession(tabId);
            if (after && after.sessionId === placeholder.sessionId) {
              await clearSession(tabId);
              if (popupShowsThisTab) {
                notifyPopup({
                  type: "POPUP_STATE",
                  requestId: "navigation-session-cleared",
                  state: buildPopupState(settings, null),
                });
              }
            }
            return;
          }
          // If no fresh result ever lands, do not leave "scanning" up
          // forever: clear the placeholder after the normal scan timeout.
          setTimeout(() => {
            void (async () => {
              const after = await readSession(tabId);
              if (after && after.sessionId === placeholder.sessionId) {
                await clearSession(tabId);
                if (popupShowsThisTab) {
                  notifyPopup({
                    type: "POPUP_STATE",
                    requestId: "navigation-session-cleared",
                    state: buildPopupState(settings, null),
                  });
                }
              }
            })().catch(() => undefined);
          }, SCAN_TIMEOUT_MS);
        })().catch(() => undefined);
      }, 300);
      navigationRescanTimers.set(tabId, timer);
    })().catch(() => undefined);
  }
  // Fix A1: a reload/navigation destroys the injected input guard. If the
  // user armed this tab, re-inject at loading and again at complete so
  // paste/submit protection re-arms instead of dropping silently.
  if (changeInfo.status === "loading" || changeInfo.status === "complete") {
    void rearmGuardOnNavigation(tabId, changeInfo, tab.url);
  }
  if (changeInfo.url || changeInfo.title || changeInfo.status === "complete") {
    void (async () => {
      const stored = await readPinnedTarget();
      if (stored && stored.pinnedTabId === tabId) {
        const nextUrl = changeInfo.url ?? tab.url ?? stored.url;
        const urlChanged = Boolean(changeInfo.url && stored.url && changeInfo.url !== stored.url);
        const nextTitle = tabDisplayTitle(tab, stored.title);
        const nextDomain = tabDomain(nextUrl) || stored.domain;
        const nextStatus: import("../shared/types.js").PinnedTargetStatus =
          urlChanged || stored.status === "navigated" || Boolean(stored.scannedUrl && nextUrl && nextUrl !== stored.scannedUrl)
            ? "navigated"
            : "pinned";
        await writePinnedTarget({
          ...stored,
          status: nextStatus,
          url: nextUrl,
          title: nextTitle,
          domain: nextDomain,
        });
        const state = await stateForActiveTab();
        notifyPopup({ type: "POPUP_STATE", requestId: "pinned-tab-updated", state });
      }
    })().catch(() => undefined);
  }
  if (!tab.url) return;
  let url: URL;
  try {
    url = new URL(tab.url);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".chromiumapp.org")) return;
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code && state) {
    void chrome.tabs.remove(tabId).catch(() => undefined);
    void handleOAuthCallback(code, state, crypto.randomUUID());
  }
});

// Keyboard shortcuts (manifest "commands").
chrome.commands.onCommand.addListener((command) => {
  void (async () => {
    const requestId = crypto.randomUUID();
    if (command === "scan-page") {
      await handlePopupScan("local", requestId);
      return;
    }
    if (command === "toggle-masks") {
      const tab = await getActiveTab();
      const session = tab?.id ? await readSession(tab.id) : null;
      if (!tab?.id || !session) {
        if (tab?.id) {
          await reportActionFailure(tab.id, "No scan on this tab yet. Run a scan first.");
        } else {
          console.warn("[governworld] toggle-masks: no scannable tab to act on");
        }
        return;
      }
      const anySelected = session.findings.some((f) => f.selected);
      const ran = anySelected
        ? await handlePopupRemoveMasks(requestId)
        : await handlePopupApplyMasks(session.findings.map((f) => f.id), requestId);
      if (ran && tab.id) flashTabStatus(tab.id, "ok");
      else if (tab.id) await reportActionFailure(tab.id, "This scan session is no longer active. Run a scan again.");
      return;
    }
    if (command === "open-side-panel") {
      const tab = await getActiveTab();
      const window = tab?.windowId != null ? tab.windowId : (await chrome.windows.getLastFocused()).id;
      if (window != null) {
        if (chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
          await chrome.sidePanel.open({ windowId: window });
        } else if (chrome.windows && typeof chrome.windows.create === "function") {
          await chrome.windows.create({
            url: chrome.runtime.getURL("sidepanel.html"),
            type: "popup",
            width: 440,
            height: 680,
          });
        }
      }
    }
  })().catch(() => undefined);
});

async function syncContextMenus(): Promise<void> {
  if (!chrome.contextMenus) return;
  const settings = await loadSettings();
  await new Promise<void>((resolve) => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: "open_side_panel",
        title: "Open GovernWorld Side Panel",
        contexts: settings.contextMenusEnabled ? ["action", "page"] : ["action"],
      });
      if (settings.contextMenusEnabled) {
        chrome.contextMenus.create({ id: "scan_page", title: "Scan page for sensitive data", contexts: ["page", "selection"] });
        chrome.contextMenus.create({ id: "redact_selection", title: "Redact selection to clipboard", contexts: ["selection"] });
        chrome.contextMenus.create({ id: "mask_selection", title: "Mask selected text", contexts: ["selection"] });
      }
      resolve();
    });
  });
}

if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    void syncContextMenus();
  });
}

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) {
      void syncContextMenus();
      void syncSiteProtection();
      // A category/threshold change re-judges the stored coverage verdict
      // (buildPopupState downgrades Full/Clean to Partial + category_off).
      // Push the fresh state so an open popup/sidepanel stops claiming Full
      // immediately, without waiting for a rescan or reopen.
      const before = changes.settings.oldValue as Partial<Settings> | undefined;
      const after = changes.settings.newValue as Partial<Settings> | undefined;
      if (
        JSON.stringify(before?.enabledCategories) !== JSON.stringify(after?.enabledCategories) ||
        JSON.stringify(before?.confidenceThresholds) !== JSON.stringify(after?.confidenceThresholds)
      ) {
        void (async () => {
          notifyPopup({
            type: "POPUP_STATE",
            requestId: "settings-coverage-updated",
            state: await stateForActiveTab(),
          });
        })().catch(() => undefined);
      }
    } else if (area === "managed") {
      void syncSiteProtection();
    } else if (
      area === "local" &&
      (changes.checkoutGuardEnforcement || changes.parentalControlEnforcement)
    ) {
      // Enabling/disabling Checkout Guard or Parental Control changes
      // whether the always-on registration is wanted.
      void syncSiteProtection();
    }
  });
}

if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(() => {
    void syncSiteProtection();
  });
}
if (chrome.permissions?.onRemoved) {
  chrome.permissions.onRemoved.addListener(() => {
    void syncSiteProtection();
  });
}

void syncSiteProtection();
void reconcileTabStatuses();
const sidePanelEvents = chrome.sidePanel as
  | (typeof chrome.sidePanel & { onOpened?: { addListener: (cb: () => void) => void } })
  | undefined;
if (sidePanelEvents?.onOpened && typeof sidePanelEvents.onOpened.addListener === "function") {
  sidePanelEvents.onOpened.addListener(() => {
    void reconcileTabStatuses();
  });
}
void syncManagedPolicy(false);
void refreshOperatingMode();
void scheduleHeartbeatAlarm();
void syncUninstallHook();
void purgeOrphanedStagedKeys();

if (typeof chrome !== "undefined" && chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_NAME_HEARTBEAT) {
      void sendHeartbeatStatusCheck();
      void syncManagedPolicy(false);
    } else if (alarm.name === ALARM_NAME_PENDING_DOWNLOADS_SWEEP) {
      void (async () => {
        await reconcilePendingRedactedDownloads({ deleteBytes: docDeleteFile, revokeUrl: revokeOffscreenBlobUrl });
        await broadcastPendingDownloads();
      })();
    }
  });
}

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "open_side_panel") {
      if (tab?.windowId !== undefined && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
        void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
        return;
      }
      void (async () => {
        const winId = tab?.windowId ?? (await chrome.windows?.getCurrent?.())?.id;
        if (winId !== undefined && chrome.sidePanel && typeof chrome.sidePanel.open === "function") {
          await chrome.sidePanel.open({ windowId: winId }).catch(() => undefined);
          return;
        }
        if (chrome.windows && typeof chrome.windows.create === "function") {
          await chrome.windows.create({
            url: chrome.runtime.getURL("sidepanel.html"),
            type: "popup",
            width: 440,
            height: 680,
          });
        }
      })().catch(() => undefined);
      return;
    }

    void (async () => {
      const tabId = tab?.id ?? (await getActiveTab())?.id;
      if (!tabId) return;

      if (info.menuItemId === "scan_page") {
        await handlePopupScan("local", crypto.randomUUID());
        return;
      }

      const settings = await loadSettings();
      const effectiveScanSettings = await buildEffectiveScanSettingsMessage(settings);
      const host = tabHost(await chrome.tabs.get(tabId).catch(() => undefined));

      if (info.menuItemId === "redact_selection") {
        const msg: WorkerMessage = {
          type: "CONTEXT_REDACT_SELECTION",
          requestId: crypto.randomUUID(),
          selectionText: info.selectionText,
          settings: effectiveScanSettings,
        };
        const response = await sendToTab(tabId, msg);
        const error = actionError(response);
        const counts = actionCounts(response);
        let auditError: string | null = null;
        try {
          await recordAudit({
            ts: new Date().toISOString(),
            action: "selection_redacted",
            ...(host ? { host } : {}),
            ...(counts ? { counts } : {}),
            outcome: error ? "error" : "ok",
          }, { failClosed: true });
        } catch (err) {
          auditError = err instanceof Error ? err.message : String(err);
        }
        if (error || auditError) {
          await reportActionFailure(tabId, `Redact selection: ${error || `Audit persistence failed (${auditError})`}`);
        } else {
          flashTabStatus(tabId, "ok");
          const totalMasked = Object.values(counts ?? {}).reduce((a, b) => a + b, 0);
          await dispatchExtensionNotification({
            tabId,
            event: "redaction_complete",
            level: "success",
            title: "GovernWorld \u2014 Selection Redacted",
            message:
              totalMasked > 0
                ? `Copied redacted selection to clipboard (${totalMasked} item${totalMasked === 1 ? "" : "s"} masked).`
                : "Selection copied to clipboard (no sensitive items detected).",
          });
          console.info(`[governworld] Redacted selection copied to the clipboard (${totalMasked} values masked)`);
        }
      } else if (info.menuItemId === "mask_selection") {
        const msg: WorkerMessage = {
          type: "CONTEXT_MASK_SELECTION",
          requestId: crypto.randomUUID(),
          selectionText: info.selectionText,
          settings: effectiveScanSettings,
        };
        const response = await sendToTab(tabId, msg);
        const error = actionError(response);
        void recordAudit({
          ts: new Date().toISOString(),
          action: "selection_masked",
          ...(host ? { host } : {}),
          outcome: error ? "error" : "ok",
        });
        if (error) {
          await reportActionFailure(tabId, `Mask selection: ${error}`);
        } else {
          flashTabStatus(tabId, "ok");
          await dispatchExtensionNotification({
            tabId,
            event: "redaction_complete",
            level: "success",
            title: "GovernWorld \u2014 Selection Masked",
            message: "Selected text masked on this page.",
          });
        }
      }
    })().catch((error) => {
      console.warn("[governworld] Context menu action failed:", sanitizeErrorForLog(error));
    });
  });
}

async function handleApiGetStatus(requestId: string): Promise<void> {
  const meta = await getAuthMetadata();
  const apiUrl = await getApiUrl();
  if (!meta || !meta.connected) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "LOCAL_ONLY",
      apiUrl,
      capabilities: [],
    });
    return;
  }

  const client = new GovernWorldApiClient(apiUrl);
  const health = await checkHealth(client);
  if (!health.reachable) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "OFFLINE",
      tenantId: meta.tenant_id,
      tenantName: meta.tenant_name,
      apiUrl,
      capabilities: await getCachedCapabilities(),
      error: "GovernWorld API unreachable. Local protection continues active.",
    });
    return;
  }

  if (!health.compatible) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "INCOMPATIBLE_VERSION",
      tenantId: meta.tenant_id,
      tenantName: meta.tenant_name,
      apiUrl,
      capabilities: [],
      error: "Extension update required for cloud connectivity. Local protection remains active.",
    });
    return;
  }

  if (health.killSwitch === "DISABLED") {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "DISABLED",
      apiUrl,
      capabilities: [],
      error: "Cloud connectivity is disabled by server policy. Local protection remains active.",
    });
    return;
  }

  const tokens = await getStoredTokens();
  if (!tokens?.access_token) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "AUTHENTICATION_REQUIRED",
      tenantId: meta.tenant_id,
      tenantName: meta.tenant_name,
      apiUrl,
      capabilities: await getCachedCapabilities(),
    });
    return;
  }

  notifyPopup({
    type: "POPUP_API_STATUS_STATE",
    requestId,
    connectionState: "CONNECTED",
    tenantId: meta.tenant_id,
    tenantName: meta.tenant_name,
    apiUrl,
    capabilities: await getCachedCapabilities(),
  });
}

async function handleApiConnect(apiUrl: string | undefined, token: string | undefined, requestId: string): Promise<void> {
  if (apiUrl) {
    const check = await setApiUrl(apiUrl);
    if (!check.success) {
      notifyPopup({
        type: "POPUP_API_STATUS_STATE",
        requestId,
        connectionState: "LOCAL_ONLY",
        apiUrl: await getApiUrl(),
        capabilities: [],
        error: check.error,
      });
      return;
    }
  }

  const currentApiUrl = await getApiUrl();
  const client = new GovernWorldApiClient(currentApiUrl);

  const health = await checkHealth(client);
  if (!health.reachable) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "OFFLINE",
      apiUrl: currentApiUrl,
      capabilities: [],
      error: "Cannot reach GovernWorld API. Local protection continues active.",
    });
    return;
  }

  if (!health.compatible) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "INCOMPATIBLE_VERSION",
      apiUrl: currentApiUrl,
      capabilities: [],
      error: "Extension version incompatible with API. Local protection continues active.",
    });
    return;
  }

  if (health.killSwitch === "DISABLED") {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "DISABLED",
      apiUrl: currentApiUrl,
      capabilities: [],
      error: "Cloud connectivity disabled by server policy.",
    });
    return;
  }

  if (!token) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: "AUTHENTICATION_REQUIRED",
      apiUrl: currentApiUrl,
      capabilities: [],
    });
    return;
  }

  const bootstrap = await performBootstrap(client, token);
  if (!bootstrap.success || !bootstrap.tenant) {
    notifyPopup({
      type: "POPUP_API_STATUS_STATE",
      requestId,
      connectionState: bootstrap.connectionState,
      apiUrl: currentApiUrl,
      capabilities: [],
      error: bootstrap.error,
    });
    return;
  }

  const tokens = {
    access_token: token,
    token_type: "Bearer",
    expires_in: 3600,
    expires_at: Date.now() + 3600 * 1000,
  };

  await saveAuthSession(tokens, {
    connected: true,
    tenant_id: bootstrap.tenant.tenant_id,
    tenant_name: bootstrap.tenant.tenant_name,
    connected_at: new Date().toISOString(),
  });

  notifyPopup({
    type: "POPUP_API_STATUS_STATE",
    requestId,
    connectionState: "CONNECTED",
    tenantId: bootstrap.tenant.tenant_id,
    tenantName: bootstrap.tenant.tenant_name,
    apiUrl: currentApiUrl,
    capabilities: bootstrap.capabilities ?? [],
  });
}

async function handleApiDisconnect(requestId: string): Promise<void> {
  await clearAuthSession();
  const apiUrl = await getApiUrl();
  notifyPopup({
    type: "POPUP_API_STATUS_STATE",
    requestId,
    connectionState: "LOCAL_ONLY",
    apiUrl,
    capabilities: [],
  });
}

const oauthCallbacks = {
  notifyPopup,
  updateAccountMetadataView: async (view: AccountView) => {
    const metadata = await readAccountMetadata();
    if (metadata) {
      await chrome.storage.local.set({ [ACCOUNT_KEY]: { ...metadata, account: view } });
    }
  },
  notifyAccountState: (requestId: string) => notifyAccountState(requestId),
};

async function handleOAuthConnect(requestId: string): Promise<void> {
  await runOAuthConnectFlow(requestId, oauthCallbacks);
}

async function handleOAuthCallback(code: string, state: string, requestId: string): Promise<void> {
  await runOAuthCallbackFlow(code, state, requestId, oauthCallbacks);
}

async function handleManagementGetStatus(requestId: string): Promise<void> {
  await refreshOperatingMode();
  const enrollment = await loadManagementEnrollment();
  const lastApplied = await loadLastAppliedManagedPolicy();
  const deviceId = await getInstallationId();
  notifyPopup({
    type: "POPUP_MANAGEMENT_STATUS_STATE",
    requestId,
    mode: currentOperatingMode,
    enrolled: Boolean(enrollment && enrollment.management_mode === "MANAGE"),
    ...(enrollment?.organization_id ? { organizationId: enrollment.organization_id } : {}),
    ...(enrollment?.organization_name ? { organizationName: enrollment.organization_name } : {}),
    ...(enrollment?.employee_id ? { employeeId: enrollment.employee_id } : {}),
    ...(enrollment?.employee_email ? { employeeEmail: enrollment.employee_email } : {}),
    deviceId,
    ...(lastApplied?.policy_id ? { appliedPolicyId: lastApplied.policy_id } : {}),
    ...(lastApplied?.policy_version ? { appliedPolicyVersion: lastApplied.policy_version } : {}),
  });
}

async function handleManagementEnroll(
  msg: {
    organizationId: string;
    organizationName?: string;
    employeeId: string;
    employeeEmail?: string;
  },
  requestId: string,
): Promise<void> {
  if (!isTrustedPolicyPublicKeyConfigured()) {
    await handleManagementGetStatus(requestId);
    return;
  }
  const deviceId = await getInstallationId();
  const browserFamily = detectBrowserFamily().family;
  const userEmailHash = msg.employeeEmail?.trim()
    ? await computeUserEmailHash(msg.organizationId, msg.employeeEmail)
    : undefined;
  const deviceActivationHash = userEmailHash
    ? await computeDeviceActivationHash(userEmailHash, browserFamily, deviceId)
    : undefined;
  const enrollment: ManagementEnrollment = {
    organization_id: msg.organizationId,
    organization_name: msg.organizationName,
    employee_id: msg.employeeId,
    employee_email: msg.employeeEmail,
    ...(userEmailHash ? { user_email_hash: userEmailHash } : {}),
    browser_family: browserFamily,
    ...(deviceActivationHash ? { device_activation_hash: deviceActivationHash } : {}),
    device_id: deviceId,
    enrolled_at: new Date().toISOString(),
    management_mode: "MANAGE",
  };
  await saveManagementEnrollment(enrollment);
  await syncManagedPolicy(true);
  await scheduleHeartbeatAlarm();
  await syncUninstallHook();
  void sendHeartbeatStatusCheck();
  await handleManagementGetStatus(requestId);
}

async function handleManagementUnenroll(requestId: string): Promise<void> {
  const enrollment = await loadManagementEnrollment();
  const enterprisePolicy = await loadEnterprisePolicy();
  if (
    enrollment?.management_mode === "MANAGE" ||
    Boolean(enrollment?.organization_id) ||
    enterprisePolicy.managed
  ) {
    console.warn("[governworld] Refused local unenroll attempt while managed by organization administrator.");
    await refreshOperatingMode();
    const lastApplied = await loadLastAppliedManagedPolicy();
    const deviceId = await getInstallationId();
    notifyPopup({
      type: "POPUP_MANAGEMENT_STATUS_STATE",
      requestId,
      mode: currentOperatingMode,
      enrolled: Boolean(enrollment && enrollment.management_mode === "MANAGE"),
      ...(enrollment?.organization_id ? { organizationId: enrollment.organization_id } : {}),
      ...(enrollment?.organization_name ? { organizationName: enrollment.organization_name } : {}),
      ...(enrollment?.employee_id ? { employeeId: enrollment.employee_id } : {}),
      ...(enrollment?.employee_email ? { employeeEmail: enrollment.employee_email } : {}),
      deviceId,
      ...(lastApplied?.policy_id ? { appliedPolicyId: lastApplied.policy_id } : {}),
      ...(lastApplied?.policy_version ? { appliedPolicyVersion: lastApplied.policy_version } : {}),
      error: "Unpairing is locked by your organization administrator and requires admin-side revocation.",
    });
    return;
  }
  await unlinkAndResetToDefaults();
  await clearHeartbeatAlarm();
  await syncUninstallHook();
  void syncSiteProtection();
  await handleManagementGetStatus(requestId);
}

async function handleSyncManagedPolicy(force: boolean, requestId: string): Promise<void> {
  await syncManagedPolicy(force);
  await handleManagementGetStatus(requestId);
}

async function handleManagementCheckRecovery(requestId: string): Promise<void> {
  const result = await checkSubscriptionRecovery();
  await refreshOperatingMode();
  const enrollment = await loadManagementEnrollment();
  const lastApplied = await loadLastAppliedManagedPolicy();
  const deviceId = await getInstallationId();
  notifyPopup({
    type: "POPUP_MANAGEMENT_STATUS_STATE",
    requestId,
    mode: currentOperatingMode,
    enrolled: Boolean(enrollment && enrollment.management_mode === "MANAGE"),
    ...(enrollment?.organization_id ? { organizationId: enrollment.organization_id } : {}),
    ...(enrollment?.organization_name ? { organizationName: enrollment.organization_name } : {}),
    ...(enrollment?.employee_id ? { employeeId: enrollment.employee_id } : {}),
    ...(enrollment?.employee_email ? { employeeEmail: enrollment.employee_email } : {}),
    deviceId,
    ...(lastApplied?.policy_id ? { appliedPolicyId: lastApplied.policy_id } : {}),
    ...(lastApplied?.policy_version ? { appliedPolicyVersion: lastApplied.policy_version } : {}),
    ...(result.error ? { error: result.error } : {}),
  });
}

async function handleSupabasePairStatus(requestId: string): Promise<void> {
  await refreshOperatingMode();
  const status = await getSupabasePairingStatus();
  notifyPopup({
    type: "SUPABASE_PAIR_STATUS_STATE",
    requestId,
    ...status,
  });
}

async function handleSupabasePairRedeem(
  msg: { code: string; email?: string; confirmReplace?: boolean },
  requestId: string,
): Promise<void> {
  const result = await redeemSupabasePairingCode({
    code: msg.code,
    email: msg.email,
    confirmReplace: msg.confirmReplace,
  });
  await refreshOperatingMode();
  if (result.ok) {
    await syncSiteProtection();
    await scheduleHeartbeatAlarm();
    await syncUninstallHook();
    void sendHeartbeatStatusCheck();
  }
  notifyPopup({
    type: "SUPABASE_PAIR_REDEEM_RESULT",
    requestId,
    ok: result.ok,
    pairingState: result.pairingState,
    ...(result.organisationId ? { organisationId: result.organisationId } : {}),
    ...(result.organisationName ? { organisationName: result.organisationName } : {}),
    ...(result.seatId ? { seatId: result.seatId } : {}),
    ...(result.unlocked !== undefined ? { unlocked: result.unlocked } : {}),
    ...(result.policyVersion !== undefined ? { policyVersion: result.policyVersion } : {}),
    ...(result.conflict !== undefined ? { conflict: result.conflict } : {}),
    ...(result.browserFamily ? { browserFamily: result.browserFamily } : {}),
    ...(result.error ? { error: result.error } : {}),
  });
  await handleSupabasePairStatus(requestId);
}

async function handleSupabasePairUnpair(requestId: string): Promise<void> {
  const status = await unpairSupabaseSeat();
  await refreshOperatingMode();
  notifyPopup({
    type: "SUPABASE_PAIR_STATUS_STATE",
    requestId,
    ...status,
  });
}

async function handleSupabasePolicySync(force: boolean, requestId: string): Promise<void> {
  await syncManagedPolicy(force);
  await handleSupabasePairStatus(requestId);
}

async function handleApiSyncPolicy(requestId: string): Promise<void> {
  const tokens = await getStoredTokens();
  const client = new GovernWorldApiClient(await getApiUrl());
  const syncResult = await syncPolicy(client, tokens?.access_token);
  if (!syncResult.ok) {
    notifyPopup({
      type: "POPUP_API_POLICY_STATE",
      requestId,
      success: false,
      error: syncResult.error,
    });
    return;
  }

  notifyPopup({
    type: "POPUP_API_POLICY_STATE",
    requestId,
    success: true,
    policyId: syncResult.policy.policy_id,
    policyVersion: syncResult.policy.policy_version,
    rulesCount: syncResult.policy.rules.length,
  });
}

async function handleApiSubmitLogic(patternId: string, requestId: string): Promise<void> {
  const patterns = await loadCustomPatterns();
  const target = patterns.find((p) => p.id === patternId);
  if (!target) {
    notifyPopup({
      type: "POPUP_API_SUBMIT_RESULT",
      requestId,
      success: false,
      error: "Pattern not found.",
    });
    return;
  }

  if (target.strategy === "location" || !target.pattern || !target.flags) {
    notifyPopup({
      type: "POPUP_API_SUBMIT_RESULT",
      requestId,
      success: false,
      error: "This rule type cannot be contributed as a text pattern.",
    });
    return;
  }

  const tokens = await getStoredTokens();
  const capabilities = await getCachedCapabilities();
  if (!tokens?.access_token || !hasCapability(capabilities, "logic_submission")) {
    notifyPopup({
      type: "POPUP_API_SUBMIT_RESULT",
      requestId,
      success: false,
      error: "Gateway authorization required: connect your workspace with logic_submission capability to share rules.",
    });
    return;
  }

  const client = new GovernWorldApiClient(await getApiUrl());
  const res = await submitLogic(
    client,
    {
      rule_name: target.name,
      category: target.category,
      pattern: target.pattern,
      cues: target.contextCues ?? [],
      description: target.name,
    },
    tokens.access_token,
    { capabilities, requireCapability: true }
  );

  if (!res.ok) {
    notifyPopup({
      type: "POPUP_API_SUBMIT_RESULT",
      requestId,
      success: false,
      error: res.error,
    });
    return;
  }

  notifyPopup({
    type: "POPUP_API_SUBMIT_RESULT",
    requestId,
    success: true,
    submissionId: res.response.submission_id,
  });
}

const CONTENT_MESSAGE_TYPES = new Set<ExtensionMessage["type"]>([
  "SCAN_PROGRESS",
  "SCAN_RESULT_CHUNK",
  "SCAN_RESULT",
  "COPY_REDACTED_TEXT_RESULT",
  "CONTENT_ERROR",
  "CONTENT_GET_NAME_DICTIONARIES",
  "CONTENT_LOGIN_MODE_STATE",
  "CONTENT_GET_PRIORITY_ITEMS_SESSION",
  "CONTENT_GET_MEDICAL_DICTIONARY",
  "CONTENT_GET_MEDICAL_PACKS",
]);

/** Message types that require local document storage and must be blocked when
 * the startup purge has failed. Non-document operations (settings, audit,
 * pairing, login mode) proceed even if document storage is unhealthy. */
const DOCUMENT_DEPENDENT_MESSAGE_TYPES = new Set<ExtensionMessage["type"]>([
  "POPUP_SCAN",
  "POPUP_DOC_PREVIEW",
  "POPUP_DOC_SCAN_NAMES",
  "POPUP_DOC_SCAN_MEDICAL",
  "POPUP_DOC_COUNT",
  "POPUP_DOC_REDACT",
  "POPUP_DOC_CLEAR",
  "POPUP_DOC_STATE",
  "POPUP_APPLY_MASKS",
  "POPUP_REMOVE_MASKS",
  "POPUP_MANUAL_REDACT_START",
  "POPUP_COPY_REDACTED",
  "POPUP_CLEAR_DATA",
  "SCAN_PROGRESS",
  "SCAN_RESULT_CHUNK",
  "SCAN_RESULT",
  "COPY_REDACTED_TEXT_RESULT",
  "CONTENT_ERROR",
]);

let cachedMedicalDictionary: { terms: string[] } | null = null;
async function getMedicalDictionaryPayload(): Promise<{ terms: string[] }> {
  if (cachedMedicalDictionary) return cachedMedicalDictionary;
  const resp = await fetch(chrome.runtime.getURL("assets/medical-dictionary.json"));
  if (!resp.ok) throw new Error(`Failed to load medical-dictionary.json (${resp.status})`);
  const parsed = (await resp.json()) as { terms?: unknown };
  cachedMedicalDictionary = {
    terms: Array.isArray(parsed.terms) ? parsed.terms.filter((t): t is string => typeof t === "string") : [],
  };
  return cachedMedicalDictionary;
}

const cachedMedicalPacks = new Map<string, unknown>();
async function fetchAssetBase64(relPath: string): Promise<string> {
  const resp = await fetch(chrome.runtime.getURL(relPath));
  if (!resp.ok) throw new Error(`Failed to load ${relPath} (${resp.status})`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  let bin = "";
  // eslint-disable-next-line security/detect-object-injection
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
async function fetchAssetGzipJson(relPath: string): Promise<unknown> {
  const resp = await fetch(chrome.runtime.getURL(relPath));
  if (!resp.ok) throw new Error(`Failed to load ${relPath} (${resp.status})`);
  const ds = new DecompressionStream("gzip");
  const decompressed = await new Response(resp.body!.pipeThrough(ds)).text();
  return JSON.parse(decompressed);
}
async function getMedicalPacksPayload(clinicMode: string): Promise<unknown> {
  const key = clinicMode === "pediatrics" || clinicMode === "obgyn" ? clinicMode : "general";
  if (cachedMedicalPacks.has(key)) return cachedMedicalPacks.get(key);
  const meta = await (await fetch(chrome.runtime.getURL("assets/medical/bloom-meta.json"))).json();
  const catalog = await (await fetch(chrome.runtime.getURL("assets/medical/conditions-catalog.json"))).json();
  const [drugsB64, conditionsB64, termsB64, fuzzyIndex] = await Promise.all([
    fetchAssetBase64("assets/medical/bloom-drugs.bin"),
    fetchAssetBase64("assets/medical/bloom-conditions.bin"),
    fetchAssetBase64("assets/medical/bloom-terms.bin"),
    fetchAssetGzipJson("assets/medical/fuzzy-index.json.gz"),
  ]);
  let specialty: unknown = null;
  if (key === "pediatrics" || key === "obgyn") {
    const prefix = key === "pediatrics" ? "pediatric" : "obgyn";
    const sMeta = await (await fetch(chrome.runtime.getURL(`assets/medical/bloom-${prefix}-meta.json`))).json();
    const [sDrugs, sConds, sTerms, sFuzzy] = await Promise.all([
      fetchAssetBase64(`assets/medical/bloom-drugs-${prefix}.bin`),
      fetchAssetBase64(`assets/medical/bloom-conditions-${prefix}.bin`),
      fetchAssetBase64(`assets/medical/bloom-terms-${prefix}.bin`),
      fetchAssetGzipJson(`assets/medical/fuzzy-index-${prefix}.json.gz`),
    ]);
    specialty = { meta: sMeta, drugsB64: sDrugs, conditionsB64: sConds, termsB64: sTerms, fuzzyIndex: sFuzzy };
  }
  const payload = { meta, catalog, drugsB64, conditionsB64, termsB64, fuzzyIndex, specialty };
  cachedMedicalPacks.set(key, payload);
  return payload;
}

let cachedNameDictionaries: { first: string; last: string } | null = null;
async function getNameDictionariesPayload(): Promise<{ first: string; last: string }> {
  if (cachedNameDictionaries) return cachedNameDictionaries;
  const resp = await fetch(chrome.runtime.getURL("assets/name-dictionaries.json"));
  if (!resp.ok) throw new Error(`Failed to load name-dictionaries.json (${resp.status})`);
  const parsed = (await resp.json()) as { first?: string; last?: string };
  cachedNameDictionaries = {
    first: typeof parsed.first === "string" ? parsed.first : "",
    last: typeof parsed.last === "string" ? parsed.last : "",
  };
  return cachedNameDictionaries;
}

function isTrustedExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && Boolean(sender.url?.startsWith(chrome.runtime.getURL("")));
}

function isTrustedContentScriptSender(sender: chrome.runtime.MessageSender): sender is chrome.runtime.MessageSender & { tab: chrome.tabs.Tab } {
  return (
    sender.id === chrome.runtime.id &&
    sender.tab?.id !== undefined &&
    typeof sender.url === "string" &&
    /^https?:\/\//.test(sender.url)
  );
}

/**
 * Read-only packaged-dictionary payloads. Content scripts fetch them for page
 * scans, and the offscreen document fetches them for document scans — the
 * offscreen page is a trusted extension page with no sender.tab, so
 * requiring a content-script sender rejected its dictionary load and bare
 * document names (which need the dictionary) were silently missed while
 * labelled names still worked. The payloads are data already shipped in the
 * extension package; no other sender class gains access.
 */
const DICTIONARY_PAYLOAD_MESSAGE_TYPES = new Set<ExtensionMessage["type"]>([
  "CONTENT_GET_NAME_DICTIONARIES",
  "CONTENT_GET_MEDICAL_DICTIONARY",
  "CONTENT_GET_MEDICAL_PACKS",
]);

function isAuthorizedMessageSender(type: ExtensionMessage["type"], sender: chrome.runtime.MessageSender): boolean {
  if (type === "POPUP_RECORD_AUDIT" || DICTIONARY_PAYLOAD_MESSAGE_TYPES.has(type)) {
    return isTrustedContentScriptSender(sender) || isTrustedExtensionPageSender(sender);
  }
  return CONTENT_MESSAGE_TYPES.has(type)
    ? isTrustedContentScriptSender(sender)
    : isTrustedExtensionPageSender(sender);
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (
    typeof raw === "object" &&
    raw !== null &&
    typeof (raw as { type?: unknown }).type === "string" &&
    ((raw as { type: string }).type.startsWith("OFFSCREEN_"))
  ) {
    return;
  }
  if (
    typeof raw === "object" &&
    raw !== null &&
    typeof (raw as { type?: unknown }).type === "string" &&
    ((raw as { type: string }).type.startsWith("GW_PROXY_"))
  ) {
    if (!isTrustedExtensionPageSender(sender)) {
      sendResponse({ ok: false, error: "Unauthorized sender" });
      return;
    }
    const proxyType = (raw as { type: string; kid?: string }).type;
    const proxyKid = (raw as { kid?: string }).kid;
    const proxyConfirmThumb = (raw as { jwk_thumbprint?: unknown }).jwk_thumbprint;
    void (async () => {
      try {
        sendResponse(
          await handleProxyMessage(
            proxyType,
            proxyKid,
            typeof proxyConfirmThumb === "string" ? proxyConfirmThumb : undefined
          )
        );
      } catch (err) {
        sendResponse({ ok: false, error: sanitizeErrorForLog(err) });
      }
    })();
    return true;
  }
  const validation = validateMessage(raw);
  if (!validation.ok) {
    sendResponse({ ok: false, error: validation.error });
    return;
  }
  const msg = validation.message;
  if (!isAuthorizedMessageSender(msg.type, sender)) {
    sendResponse({ ok: false, error: "Unauthorized sender" });
    return;
  }

  // Must run synchronously before the first await to preserve the UI user gesture.
  let earlyNotificationsPermissionRequest: Promise<boolean> | null = null;
  if (
    !startupCleanupError &&
    typeof chrome !== "undefined" &&
    typeof chrome.permissions?.request === "function" &&
    ((msg.type === "POPUP_SET_NOTIFICATIONS" && msg.enabled) ||
      (msg.type === "POPUP_SET_NOTIFICATION_PREFS" && msg.prefs.systemEnabled === true))
  ) {
    try {
      earlyNotificationsPermissionRequest = Promise.resolve(
        chrome.permissions.request({ permissions: ["notifications"] }) as Promise<boolean>
      );
    } catch {
      earlyNotificationsPermissionRequest = Promise.resolve(false);
    }
  }

  const run = async () => {
    // A failed startup purge blocks only document-storage-dependent operations.
    // Settings, audit, pairing, login-mode, and other non-document operations
    // proceed so a single cleanup failure does not disable the whole extension.
    if (
      startupCleanupError &&
      DOCUMENT_DEPENDENT_MESSAGE_TYPES.has(msg.type)
    ) {
      sendResponse({ ok: false, error: "Local document storage cleanup failed." });
      return;
    }
    switch (msg.type) {
      case "CONTENT_LOGIN_MODE_STATE": {
        const tabId = sender.tab?.id;
        if (typeof tabId === "number") {
          try {
            if (msg.active) {
              // B2: badge space cannot hold the sentence, so the badge is a
              // check mark and the plain statement is the toolbar title
              // (hover) plus the popup banner fed by this session flag.
              const settings = await loadSettings().catch(() => null);
              const title = t(settings?.language ?? "en", "login_mode_indicator");
              void chrome.action?.setBadgeText?.({ tabId, text: LOGIN_MODE_BADGE_TEXT }).catch(() => undefined);
              void chrome.action?.setBadgeBackgroundColor?.({ tabId, color: "#0284C7" }).catch(() => undefined);
              void chrome.action?.setTitle?.({ tabId, title }).catch(() => undefined);
              await chrome.storage.session.set({ [loginModeSessionKey(tabId)]: true }).catch(() => undefined);
            } else {
              void chrome.action?.setTitle?.({ tabId, title: DEFAULT_ACTION_TITLE }).catch(() => undefined);
              await chrome.storage.session.remove(loginModeSessionKey(tabId)).catch(() => undefined);
              void restoreFindingBadge(tabId);
            }
          } catch {
            // Best-effort badge update
          }
        }
        sendResponse({ ok: true });
        return;
      }
      case "CONTENT_GET_PRIORITY_ITEMS_SESSION": {
        // Only a trusted content-script sender reaches here (see
        // isAuthorizedMessageSender): decrypted values go to the guard's
        // in-memory cache, never to storage, audit, or an administrator.
        const settings = await loadSettings().catch(() => null);
        if (!settings?.priorityItemsEnabled) {
          sendResponse({ ok: true, state: "disabled", items: [] });
        } else if (!priorityItemsSessionUnlocked) {
          sendResponse({ ok: true, state: "locked", items: [] });
        } else {
          sendResponse({
            ok: true,
            state: "unlocked",
            items: activePriorityItemsSession.map((item) => ({ ...item })),
          });
        }
        return;
      }
      case "CONTENT_GET_NAME_DICTIONARIES": {
        const payload = await getNameDictionariesPayload();
        sendResponse({ ok: true, ...payload });
        return;
      }
      case "CONTENT_GET_MEDICAL_DICTIONARY": {
        const payload = await getMedicalDictionaryPayload();
        sendResponse({ ok: true, ...payload });
        return;
      }
      case "CONTENT_GET_MEDICAL_PACKS": {
        const payload = await getMedicalPacksPayload(msg.clinicMode ?? "general");
        sendResponse({ ok: true, payload });
        return;
      }
      case "SCAN_PROGRESS":
      case "SCAN_RESULT_CHUNK":
      case "SCAN_RESULT":
      case "COPY_REDACTED_TEXT_RESULT":
      case "CONTENT_ERROR":
        if (!sender.tab?.id) return;
        if (msg.type === "SCAN_PROGRESS") await handleContentScanProgress(msg, sender.tab.id);
        else if (msg.type === "SCAN_RESULT_CHUNK") await handleContentScanResultChunk(msg, sender.tab.id);
        else if (msg.type === "SCAN_RESULT") await handleContentScanResult(msg, sender.tab.id, sender.frameId ?? 0);
        else if (msg.type === "COPY_REDACTED_TEXT_RESULT") await handleContentCopyResult(msg, sender.tab.id);
        else await handleContentError(msg, sender.tab.id);
        return;
      default:
        break;
    }
    switch (msg.type) {
      case "POPUP_SCAN":
        await handlePopupScan(msg.mode, msg.requestId, msg.tabId, msg.selectedProfileIds);
        break;
      case "POPUP_SET_PRIORITY_ITEMS_SESSION":
        activePriorityItemsSession = msg.items.map((item) => ({ ...item }));
        priorityItemsSessionUnlocked = true;
        sendResponse({ ok: true });
        void notifyPriorityItemsSessionChanged();
        break;
      case "POPUP_CLEAR_PRIORITY_ITEMS_SESSION":
        activePriorityItemsSession = [];
        priorityItemsSessionUnlocked = false;
        sendResponse({ ok: true });
        void notifyPriorityItemsSessionChanged();
        break;
      case "POPUP_PIN_TAB":
        await handlePopupPinTab(msg.tabId, msg.pinCurrent, msg.requestId);
        break;
      case "POPUP_APPLY_MASKS":
        await handlePopupApplyMasks(msg.findingIds, msg.requestId, msg.tabId);
        break;
      case "POPUP_REMOVE_MASKS":
        await handlePopupRemoveMasks(msg.requestId, msg.tabId);
        break;
      case "POPUP_MANUAL_REDACT_START":
        await handlePopupManualRedactStart(msg.requestId, msg.labels, msg.tabId);
        break;
      case "POPUP_COPY_REDACTED":
        await handlePopupCopyRedacted(msg.findingIds, msg.requestId, msg.tabId);
        break;
      case "POPUP_CLEAR_DATA":
        await handlePopupClearData(msg.requestId, msg.tabId);
        break;
      case "POPUP_GET_STATE": {
        notifyPopup({ type: "POPUP_STATE", requestId: msg.requestId, state: await stateForActiveTab(msg.tabId, true) });
        const docSession = await restoreLastSession();
        if (docSession) {
          const restoreSettings = await loadSettings().catch(() => null);
          const restoreLocked = restoreSettings?.priorityItemsEnabled === true && !priorityItemsSessionUnlocked;
          notifyPopup({ type: "POPUP_DOC_STATE", requestId: msg.requestId, docId: docSession.docId, name: docSession.name, fileKey: docSession.fileKey, mimeType: docSession.mimeType, kind: docSession.kind, pages: docSession.pages, pageOffset: docSession.pageOffset, totalPages: docSession.totalPages, ...(docSession.truncated ? { truncated: true } : {}), ...(docSession.exceptedCount && docSession.exceptedCount > 0 ? { exceptedCount: docSession.exceptedCount } : {}), ...(restoreLocked ? { priorityItemsLocked: true } : {}) });
        }
        void notifyAccountState(msg.requestId);
        void handleApiGetStatus(msg.requestId);
        notifyPopup({ type: "POPUP_NOTIFICATIONS_STATE", requestId: msg.requestId, granted: await notificationsGranted() });
        notifyPopup({ type: "POPUP_CUSTOM_PATTERNS_STATE", requestId: msg.requestId, patterns: await loadCustomPatterns() });
        break;
      }
      case "POPUP_SET_MODE":
        await handlePopupSetMode(msg.mode, msg.requestId);
        break;
      case "POPUP_DOC_PREVIEW":
        await handlePopupDocPreview(msg.fileKey, msg.name, msg.mimeType, msg.kind, msg.requestId, msg.pageOffset ?? 0, msg.totalPages, msg.selectedProfileIds, msg.pageChunkSize);
        break;
      case "POPUP_DOC_SCAN_NAMES": {
        try {
          const res = await scanDocumentForNames(msg.docId, msg.selectedProfileIds);
          notifyPopup({
            type: "POPUP_DOC_STATE",
            requestId: msg.requestId,
            docId: res.docId,
            name: res.name,
            fileKey: res.fileKey,
            mimeType: res.mimeType,
            kind: res.kind,
            pages: res.pages,
            pageOffset: res.pageOffset,
            totalPages: res.totalPages,
            ...(res.truncated ? { truncated: true } : {}),
            ...(((await loadSettings().catch(() => null))?.priorityItemsEnabled === true && !priorityItemsSessionUnlocked) ? { priorityItemsLocked: true } : {}),
            addedNameCandidates: res.addedCount,
          });
        } catch (error) {
          notifyPopup({
            type: "POPUP_DOC_ERROR",
            requestId: msg.requestId,
            code: "DOC_ERROR",
            userMessage: error instanceof Error ? error.message : "Could not scan document for names.",
          });
        }
        break;
      }
      case "POPUP_DOC_SCAN_MEDICAL": {
        try {
          const res = await scanDocumentForMedicalTerms(msg.docId);
          notifyPopup({
            type: "POPUP_DOC_STATE",
            requestId: msg.requestId,
            docId: res.docId,
            name: res.name,
            fileKey: res.fileKey,
            mimeType: res.mimeType,
            kind: res.kind,
            pages: res.pages,
            pageOffset: res.pageOffset,
            totalPages: res.totalPages,
            ...(res.truncated ? { truncated: true } : {}),
            ...(((await loadSettings().catch(() => null))?.priorityItemsEnabled === true && !priorityItemsSessionUnlocked) ? { priorityItemsLocked: true } : {}),
            addedMedicalTerms: res.addedCount,
          });
        } catch (error) {
          notifyPopup({
            type: "POPUP_DOC_ERROR",
            requestId: msg.requestId,
            code: "DOC_ERROR",
            userMessage: error instanceof Error ? error.message : "Could not scan document for medical terms.",
          });
        }
        break;
      }
      case "POPUP_DOC_COUNT":
        await handlePopupDocCount(msg.fileKey, msg.name, msg.mimeType, msg.kind, msg.requestId);
        break;
      case "POPUP_DOC_REDACT":
        await handlePopupDocRedact(msg.docId, msg.fileKey, msg.name, msg.mimeType, msg.kind, msg.boxes, msg.findingIds, msg.requestId, msg.options);
        break;
      case "POPUP_DOC_CLEAR":
        await clearDocSession(msg.docId, msg.fileKey);
        void recordAudit({ ts: new Date().toISOString(), action: "doc_cleared", outcome: "ok" });
        break;
      case "POPUP_DOC_CAPTURE_IMAGE":
        await handlePopupDocCaptureImage(msg.src, msg.name, msg.requestId);
        break;
      case "POPUP_DOC_DELIVERY_REPORT":
        await settleDeliveryAudit(msg.requestId, msg.delivered);
        break;
      case "POPUP_DOC_PRINT": {
        try {
          await chrome.tabs.create({
            url: chrome.runtime.getURL(`redact.html?key=${encodeURIComponent(msg.fileKey)}`),
          });
        } catch (error) {
          notifyPopup({
            type: "POPUP_DOC_ERROR",
            requestId: msg.requestId,
            code: "DOC_ERROR",
            userMessage: error instanceof Error ? error.message : "The print view could not be opened.",
          });
        }
        break;
      }
      case "POPUP_EXPORT_AUDIT": {
        try {
          const exported = await exportSignedAuditLog();
          notifyPopup({ type: "POPUP_AUDIT_EXPORT", requestId: msg.requestId, ...exported });
        } catch {
          notifyPopup({
            type: "POPUP_STATE",
            requestId: msg.requestId,
            state: buildPopupState(await loadSettings(), null, {
              code: "AUDIT_EXPORT_FAILED",
              userMessage: "Could not export the audit log.",
            }),
          });
        }
        break;
      }
      case "POPUP_RECORD_AUDIT":
        await handlePopupRecordAudit(msg);
        break;
      case "POPUP_UNDO_MASKS":
        await handlePopupUndoMasks(msg.requestId, msg.tabId);
        break;
      case "POPUP_SET_NOTIFICATIONS": {
        if (msg.enabled) {
          let granted = false;
          try {
            granted = earlyNotificationsPermissionRequest
              ? Boolean(await earlyNotificationsPermissionRequest)
              : Boolean(await chrome.permissions.request({ permissions: ["notifications"] }));
          } catch {
            granted = false;
          }
          const settings = await loadSettings();
          const prefs = { ...settings.notificationPrefs, systemEnabled: granted };
          await saveSettings({ ...settings, notificationsEnabled: granted, notificationPrefs: prefs });
          notifyPopup({ type: "POPUP_NOTIFICATIONS_STATE", requestId: msg.requestId, granted });
        } else {
          await chrome.permissions.remove({ permissions: ["notifications"] });
          const settings = await loadSettings();
          const prefs = { ...settings.notificationPrefs, systemEnabled: false };
          await saveSettings({ ...settings, notificationsEnabled: false, notificationPrefs: prefs });
          notifyPopup({ type: "POPUP_NOTIFICATIONS_STATE", requestId: msg.requestId, granted: false });
        }
        break;
      }
      case "POPUP_SET_NOTIFICATION_PREFS": {
        let preRequestedGrant: boolean | null = null;
        if (earlyNotificationsPermissionRequest) {
          try {
            preRequestedGrant = Boolean(await earlyNotificationsPermissionRequest);
          } catch {
            preRequestedGrant = false;
          }
        }
        const current = await loadSettings();
        const mergedPrefs = {
          ...current.notificationPrefs,
          ...msg.prefs,
        };
        let granted = preRequestedGrant ?? (await notificationsGranted());
        if (msg.prefs.systemEnabled === true) {
          if (preRequestedGrant === null && !granted) {
            try {
              granted = Boolean(await chrome.permissions.request({ permissions: ["notifications"] }));
            } catch {
              granted = false;
            }
          }
          mergedPrefs.systemEnabled = granted;
        } else if (msg.prefs.systemEnabled === false && granted) {
          try {
            await chrome.permissions.remove({ permissions: ["notifications"] });
            granted = false;
          } catch {
            // ignore
          }
        }
        const updatedSettings: Settings = {
          ...current,
          notificationsEnabled: mergedPrefs.systemEnabled,
          notificationPrefs: mergedPrefs,
        };
        await saveSettings(updatedSettings);
        notifyPopup({
          type: "POPUP_NOTIFICATION_PREFS_STATE",
          requestId: msg.requestId,
          prefs: updatedSettings.notificationPrefs,
          granted,
        });
        break;
      }
      case "POPUP_ACCOUNT_SAVE":
        await saveAccount(msg.gatewayOrigin, msg.apiKey, msg.requestId);
        break;
      case "POPUP_ACCOUNT_CLEAR":
        await clearAccount(msg.requestId);
        break;
      case "POPUP_ACCOUNT_PURCHASE":
        await purchasePlan(msg.planId, msg.requestId);
        break;
      case "POPUP_ACCOUNT_PORTAL":
        await openBillingPortal(msg.requestId);
        break;
      case "POPUP_WIZARD_ANALYZE": {
        const analysis = analyzeExamples(msg.positiveExamples, "custom", msg.negativeExamples);
        notifyPopup({ type: "POPUP_WIZARD_ANALYSIS_RESULT", requestId: msg.requestId, proposals: [analysis] });
        break;
      }
      case "POPUP_WIZARD_TEST": {
        const testResult = testPattern(msg.regex, "g", [msg.sampleText]);
        notifyPopup({ type: "POPUP_WIZARD_TEST_RESULT", requestId: msg.requestId, testResult });
        break;
      }
      case "POPUP_CUSTOM_PATTERNS_GET": {
        const patterns = await loadCustomPatterns();
        notifyPopup({ type: "POPUP_CUSTOM_PATTERNS_STATE", requestId: msg.requestId, patterns });
        break;
      }
      case "POPUP_CUSTOM_PATTERN_SAVE": {
        const patterns = await saveCustomPattern(msg.pattern);
        await enableCategoryForPattern(msg.pattern.category);
        notifyPopup({ type: "POPUP_CUSTOM_PATTERNS_STATE", requestId: msg.requestId, patterns });
        break;
      }
      case "POPUP_CUSTOM_PATTERN_DELETE": {
        const patterns = await deleteCustomPattern(msg.patternId);
        notifyPopup({ type: "POPUP_CUSTOM_PATTERNS_STATE", requestId: msg.requestId, patterns });
        break;
      }
      case "POPUP_API_CONNECT":
        await handleApiConnect(msg.apiUrl, msg.token, msg.requestId);
        break;
      case "POPUP_API_DISCONNECT":
        await handleApiDisconnect(msg.requestId);
        break;
      case "POPUP_DOC_CANCEL":
        await cancelDocSession(msg.docId, msg.fileKey);
        void recordAudit({ ts: new Date().toISOString(), action: "doc_cleared", outcome: "ok" });
        break;
      case "POPUP_GET_STAGED_STATS": {
        const stats = await getStagedStorageAudit();
        notifyPopup({
          type: "POPUP_STAGED_STATS_STATE",
          requestId: msg.requestId,
          stats,
        });
        break;
      }
      case "POPUP_PENDING_DOWNLOADS_GET": {
        await reconcilePendingRedactedDownloads({ deleteBytes: docDeleteFile, revokeUrl: revokeOffscreenBlobUrl });
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_PENDING_DOWNLOAD_RETRY": {
        await retryPendingRedactedDownload(msg.copyId, redactedDownloadUrlProvider);
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_PENDING_DOWNLOAD_CANCEL": {
        await cancelPendingRedactedDownload(msg.copyId);
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_PENDING_DOWNLOAD_DISCARD": {
        await discardPendingRedactedDownload(msg.copyId, {
          deleteBytes: docDeleteFile,
          revokeUrl: revokeOffscreenBlobUrl,
        });
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_CONFIRM_FALLBACK_DOWNLOAD": {
        await confirmFallbackRedactedDownload(msg.copyId, {
          deleteBytes: docDeleteFile,
          revokeUrl: revokeOffscreenBlobUrl,
          ...(typeof msg.downloadId === "number" ? { downloadId: msg.downloadId } : {}),
        });
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_DOC_RESUME": {
        // Resume is not an unlock: with a sandbox passcode set, the session
        // only unlocks after the passcode (or a security answer) has opened
        // the sandbox. While locked, Resume does nothing.
        if (!(await isDocSandboxLocked())) unlockDocSession(msg.docId);
        await broadcastPendingDownloads(msg.requestId);
        break;
      }
      case "POPUP_PURGE_STAGED_DATA": {
        const purged = await purgeStagedData({
          includeIdleSession: msg.includeIdleSession !== false,
        });
        void recordAudit({ ts: new Date().toISOString(), action: "doc_cleared", outcome: "ok" });
        notifyPopup({
          type: "POPUP_STAGED_STATS_STATE",
          requestId: msg.requestId,
          stats: purged.remaining,
          purged,
        });
        break;
      }
      case "POPUP_API_GET_STATUS":
        await handleApiGetStatus(msg.requestId);
        break;
      case "POPUP_API_SYNC_POLICY":
        await handleApiSyncPolicy(msg.requestId);
        break;
      case "POPUP_API_SUBMIT_LOGIC":
        await handleApiSubmitLogic(msg.patternId, msg.requestId);
        break;
      case "POPUP_OAUTH_CONNECT":
        await handleOAuthConnect(msg.requestId);
        break;
      case "POPUP_OAUTH_CALLBACK":
        await handleOAuthCallback(msg.code, msg.state, msg.requestId);
        break;
      case "POPUP_MANAGEMENT_GET_STATUS":
        await handleManagementGetStatus(msg.requestId);
        break;
      case "POPUP_MANAGEMENT_CHECK_RECOVERY":
        await handleManagementCheckRecovery(msg.requestId);
        break;
      case "POPUP_MANAGEMENT_ENROLL":
        await handleManagementEnroll(msg, msg.requestId);
        break;
      case "POPUP_MANAGEMENT_UNENROLL":
        await handleManagementUnenroll(msg.requestId);
        break;
      case "POPUP_SYNC_MANAGED_POLICY":
        await handleSyncManagedPolicy(Boolean(msg.force), msg.requestId);
        break;
      case "SUPABASE_PAIR_REDEEM":
        await handleSupabasePairRedeem(msg, msg.requestId);
        break;
      case "SUPABASE_PAIR_STATUS":
        await handleSupabasePairStatus(msg.requestId);
        break;
      case "SUPABASE_PAIR_UNPAIR":
        await handleSupabasePairUnpair(msg.requestId);
        break;
      case "SUPABASE_POLICY_SYNC":
        await handleSupabasePolicySync(Boolean(msg.force), msg.requestId);
        break;
      default:
        break;
    }
  };

  void (async () => {
    try {
      await run();
      sendResponse({ ok: true });
    } catch (error) {
      sendResponse({ ok: false, error: sanitizeErrorForLog(error) });
    }
  })();
  return true; // async response
});

// Clean up stale sessions for closed tabs and update pinned target state (Task A2 / Decision D2).
chrome.tabs.onRemoved.addListener((tabId) => {
  void clearGuardArmed(tabId);
  clearPendingScan(tabId);
  clearPendingChunksForTab(tabId);
  void chrome.storage.session.remove(sessionKey(tabId));
  void chrome.storage.session.remove(loginModeSessionKey(tabId));
  void (async () => {
    const stored = await readPinnedTarget();
    if (stored && stored.pinnedTabId === tabId) {
      await writePinnedTarget({
        status: "closed",
        pinnedTabId: null,
        closedTitle: stored.title,
        closedDomain: stored.domain,
      });
      const state = await stateForActiveTab();
      notifyPopup({ type: "POPUP_STATE", requestId: "pinned-tab-closed", state });
    } else if (stored) {
      await refreshPinnedTargetInfo();
      const state = await stateForActiveTab();
      notifyPopup({ type: "POPUP_STATE", requestId: "tabs-list-updated", state });
    }
  })().catch(() => undefined);
});
