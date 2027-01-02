// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Lightweight Heartbeat, Clean-Shutdown Lifecycle, and Uninstall Signal Service for MANAGE mode.
 *
 * Requirements:
 * - Standalone LOCAL Mode: STRICTLY INACTIVE. Zero network requests, zero timers, zero uninstall hook.
 * - Managed Mode (Post-Pairing ONLY): Sends schema-validated status checks to the pinned Supabase
 *   `heartbeat-ingest` Edge Function via `telemetrySandbox.ts`, records clean-shutdown flags on
 *   browser exit/suspend, and registers a zero-PII `uninstall-signal` hook.
 * - Lapsed Subscription Continuity: Ceases cloud heartbeats/sync while keeping managed policies
 *   locked locally (never unlinks or resets on non-payment).
 * - Zero Employee Surveillance: Absolutely NO browsing history, visited URLs, search queries,
 *   page text, DOM elements, credentials, emails, or personal files.
 */

import {
  loadManagementEnrollment,
  loadLastAppliedManagedPolicy,
} from "../shared/managedPolicy.js";
import { loadEnterprisePolicy } from "../shared/enterprisePolicy.js";
import {
  acknowledgeHeartbeatAuditCounters,
  prepareHeartbeatAuditCounters,
  type HeartbeatAuditCounters,
} from "../shared/audit.js";
import {
  CURRENT_EXTENSION_VERSION,
  getInstallationId,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
  validateSupabaseUrl,
} from "../api/config.js";
import { loadSupabaseSeatSession } from "../api/supabasePairing.js";
import { detectBrowserFamily, type BrowserFamily } from "../shared/browserFamily.js";
import {
  buildStrictTelemetryPayload,
  buildUninstallSignalUrl,
  type ExtensionLifecycleState,
  type StrictTelemetryPayload,
  type TelemetryEventKind,
} from "../shared/telemetrySandbox.js";
import {
  enterLapsedSubscriptionContinuity,
  STORAGE_KEY_LIFECYCLE_STATE,
  unlinkAndResetToDefaults,
} from "../shared/multiBrowserLicensing.js";

export const ALARM_NAME_HEARTBEAT = "gw_management_heartbeat";
export const HEARTBEAT_INTERVAL_MINUTES = 15;

export interface HeartbeatBrowserInfo {
  name: string;
  version: string;
  platform: string;
  family?: BrowserFamily;
}

export interface HeartbeatPayload {
  schema_version?: "2.0";
  event_kind?: TelemetryEventKind;
  lifecycle_state?: ExtensionLifecycleState;
  device_id: string;
  organization_id: string;
  employee_id?: string;
  seat_id?: string;
  user_email_hash?: string;
  device_activation_hash?: string;
  browser_family?: BrowserFamily;
  browser_info: HeartbeatBrowserInfo;
  extension_version: string;
  policy_version: number;
  policy_hash?: string;
  policy_status: "compliant" | "out-of-date" | "healthy" | "locked_lapsed";
  health_status?: "healthy" | "active" | "degraded" | "offline_clean";
  clean_shutdown_flag?: boolean;
  last_clean_shutdown_at?: string;
  timestamp: string;
  status: "active" | "healthy";
}

export interface HeartbeatResult {
  mode: "LOCAL" | "MANAGE";
  sent: boolean;
  status: "idle" | "sent" | "offline" | "lapsed_continuity" | "unpaired_reset" | "error";
  error?: string;
  payload?: HeartbeatPayload;
  strictPayload?: Readonly<StrictTelemetryPayload>;
}

export interface LocalLifecycleRecord {
  state: ExtensionLifecycleState | "local_idle";
  clean_shutdown: boolean;
  last_active_at: string | null;
  clean_shutdown_at: string | null;
  last_heartbeat_at: string | null;
  last_heartbeat_status: string;
  browser_family: BrowserFamily;
}

const VALID_BROWSER_NAMES = new Set([
  "Chrome",
  "Firefox",
  "Edge",
  "Chromium",
  "Brave",
  "Safari",
  "Opera",
  "Vivaldi",
  "unknown",
]);
const PLATFORM_REGEX = /^[A-Za-z0-9._-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

function isValidBrowserVersion(v: string): boolean {
  if (v === "unknown") return true;
  const parts = v.split(".");
  return parts.length >= 1 && parts.length <= 4 && parts.every((p) => /^[0-9]{1,5}$/.test(p));
}

function isNonZeroUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v) && v.toLowerCase() !== NIL_UUID;
}

/**
 * Extracts sanitized browser metadata without capturing any sensitive or user-specific data.
 */
export function getBrowserInfo(): HeartbeatBrowserInfo {
  const detected = detectBrowserFamily();
  const rawPlatform = typeof navigator !== "undefined" ? navigator.platform || "unknown" : "unknown";
  const sanitizedPlatform = rawPlatform.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "unknown";
  const name = detected.displayName === "Browser" ? "Chromium" : detected.displayName;
  return {
    name: VALID_BROWSER_NAMES.has(name) ? name : "unknown",
    version: isValidBrowserVersion(detected.version) ? detected.version : "unknown",
    platform: PLATFORM_REGEX.test(sanitizedPlatform) ? sanitizedPlatform : "unknown",
    family: detected.family,
  };
}

function buildSupabaseHeartbeatBody(params: {
  strictPayload: Readonly<StrictTelemetryPayload>;
  seatId: string;
  organisationId: string;
  browserInfo: HeartbeatBrowserInfo;
  policyStatus: "compliant" | "out-of-date" | "locked_lapsed";
  reportedPolicy?: Record<string, unknown>;
  reportedPolicies?: Array<{policy_id:string;policy_version:number;policy_hash:string;scope:string}>;
  auditCounters?: HeartbeatAuditCounters;
}): Record<string, unknown> {
  const { strictPayload } = params;
  return {
    schema_version: strictPayload.schema_version,
    event_kind: strictPayload.event_kind,
    lifecycle_state: strictPayload.lifecycle_state,
    seat_id: params.seatId,
    installation_id: strictPayload.device_id,
    organisation_id: params.organisationId,
    extension_version: strictPayload.extension_version,
    browser_name: params.browserInfo.name,
    browser_version: params.browserInfo.version,
    browser_family: strictPayload.browser_family,
    platform: params.browserInfo.platform,
    policy_version: strictPayload.policy_version,
    ...(strictPayload.policy_hash ? { policy_hash: strictPayload.policy_hash } : {}),
    policy_status: params.policyStatus,
    health_status: strictPayload.health_status,
    clean_shutdown_flag: strictPayload.clean_shutdown_flag,
    ...(strictPayload.last_clean_shutdown_at
      ? { last_clean_shutdown_at: strictPayload.last_clean_shutdown_at }
      : {}),
    timestamp: strictPayload.timestamp,
    ...(params.reportedPolicy ? { reported_policy: params.reportedPolicy } : {}),
    ...(params.reportedPolicies?.length ? { reported_policies: params.reportedPolicies.slice(0,50) } : {}),
    // Strict aggregate counters only: counts + window + sequence. No host,
    // URL, content, category, or value fields (see audit.ts).
    ...(params.auditCounters ? { audit_counters: params.auditCounters } : {}),
  };
}

export async function loadLocalLifecycleState(): Promise<LocalLifecycleRecord> {
  const detected = detectBrowserFamily();
  const fallback: LocalLifecycleRecord = {
    state: "local_idle",
    clean_shutdown: false,
    last_active_at: null,
    clean_shutdown_at: null,
    last_heartbeat_at: null,
    last_heartbeat_status: "idle",
    browser_family: detected.family,
  };

  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return fallback;
  }

  try {
    const res = await chrome.storage.local.get(STORAGE_KEY_LIFECYCLE_STATE);
    // eslint-disable-next-line security/detect-object-injection
    const raw = res[STORAGE_KEY_LIFECYCLE_STATE] as Partial<LocalLifecycleRecord> | undefined;
    if (!raw || typeof raw !== "object") return fallback;
    return {
      state: raw.state ?? fallback.state,
      clean_shutdown: raw.clean_shutdown === true,
      last_active_at: typeof raw.last_active_at === "string" ? raw.last_active_at : null,
      clean_shutdown_at: typeof raw.clean_shutdown_at === "string" ? raw.clean_shutdown_at : null,
      last_heartbeat_at: typeof raw.last_heartbeat_at === "string" ? raw.last_heartbeat_at : null,
      last_heartbeat_status:
        typeof raw.last_heartbeat_status === "string" ? raw.last_heartbeat_status : fallback.last_heartbeat_status,
      browser_family: raw.browser_family ?? detected.family,
    };
  } catch {
    return fallback;
  }
}

async function saveLocalLifecycleState(record: LocalLifecycleRecord): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set({ [STORAGE_KEY_LIFECYCLE_STATE]: record });
  } catch {
    // Ignore storage write error
  }
}

/**
 * Registers or clears the browser uninstall hook (`chrome.runtime.setUninstallURL`).
 * Active ONLY in MANAGE mode with an active (non-lapsed) subscription and pinned Supabase origin.
 */
export async function syncUninstallHook(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.runtime?.setUninstallURL) {
    return;
  }

  try {
    const enrollment = await loadManagementEnrollment();
    if (
      !enrollment ||
      enrollment.management_mode !== "MANAGE" ||
      enrollment.subscription_lapsed === true
    ) {
      await chrome.runtime.setUninstallURL("");
      return;
    }

    const urlCheck = validateSupabaseUrl(SUPABASE_URL);
    if (!urlCheck.valid || !urlCheck.normalizedUrl) {
      await chrome.runtime.setUninstallURL("");
      return;
    }

    const deviceId = enrollment.device_id || (await getInstallationId());
    const browserFamily = enrollment.browser_family ?? detectBrowserFamily().family;
    const uninstallUrl = buildUninstallSignalUrl(urlCheck.normalizedUrl, {
      organizationId: enrollment.organization_id,
      deviceId,
      browserFamily,
      ...(enrollment.device_activation_hash ? { activationHash: enrollment.device_activation_hash } : {}),
    });

    await chrome.runtime.setUninstallURL(uninstallUrl ?? "");
  } catch {
    // Never fail worker lifecycle if setUninstallURL is rejected in a test harness
  }
}

/**
 * Marks a clean browser/worker shutdown locally and emits a best-effort
 * schema-validated `clean_shutdown` telemetry signal in active MANAGE mode.
 */
export async function recordCleanShutdown(): Promise<void> {
  const nowIso = new Date().toISOString();
  const prev = await loadLocalLifecycleState();
  const enrollment = await loadManagementEnrollment();
  const browserFamily = enrollment?.browser_family ?? detectBrowserFamily().family;

  await saveLocalLifecycleState({
    ...prev,
    state: enrollment?.management_mode === "MANAGE" ? "offline_clean_shutdown" : "local_idle",
    clean_shutdown: true,
    clean_shutdown_at: nowIso,
    last_active_at: nowIso,
    last_heartbeat_status: "clean_shutdown",
    browser_family: browserFamily,
  });

  if (
    !enrollment ||
    enrollment.management_mode !== "MANAGE" ||
    enrollment.subscription_lapsed === true
  ) {
    return;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return;
  }

  const urlCheck = validateSupabaseUrl(SUPABASE_URL);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    return;
  }
  const session = await loadSupabaseSeatSession();
  if (!session?.token) {
    return;
  }

  const lastApplied = await loadLastAppliedManagedPolicy();
  const enterprisePolicy = await loadEnterprisePolicy();
  const deviceId = enrollment.device_id || (await getInstallationId());
  const seatId = enrollment.seat_id || enrollment.employee_id;
  if (!isNonZeroUuid(deviceId) || !isNonZeroUuid(seatId) || !isNonZeroUuid(enrollment.organization_id)) {
    return;
  }

  const policyVersion = lastApplied?.policy_version || enterprisePolicy.policyVersion || 1;
  const browserInfo = getBrowserInfo();

  try {
    const strictPayload = buildStrictTelemetryPayload({
      schema_version: "2.0",
      event_kind: "clean_shutdown",
      lifecycle_state: "offline_clean_shutdown",
      device_id: deviceId,
      organization_id: enrollment.organization_id,
      seat_id: seatId,
      ...(enrollment.user_email_hash ? { user_email_hash: enrollment.user_email_hash } : {}),
      ...(enrollment.device_activation_hash ? { device_activation_hash: enrollment.device_activation_hash } : {}),
      browser_family: browserFamily,
      extension_version: CURRENT_EXTENSION_VERSION,
      policy_version: policyVersion,
      ...(lastApplied?.policy_hash && /^[0-9a-f]{64}$/.test(lastApplied.policy_hash)
        ? { policy_hash: lastApplied.policy_hash }
        : {}),
      policy_status: enterprisePolicy.valid ? "compliant" : "out-of-date",
      health_status: "offline_clean",
      clean_shutdown_flag: true,
      last_clean_shutdown_at: nowIso,
      timestamp: nowIso,
    });

    const auditCounters = await prepareHeartbeatAuditCounters(new Date(nowIso));
    const body = buildSupabaseHeartbeatBody({
      strictPayload,
      seatId,
      organisationId: enrollment.organization_id,
      browserInfo,
      policyStatus: enterprisePolicy.valid ? "compliant" : "out-of-date",
      auditCounters,
      reportedPolicies: lastApplied?.component_policies?.length ? lastApplied.component_policies : (lastApplied ? [{policy_id:lastApplied.policy_id,policy_version:lastApplied.policy_version,policy_hash:lastApplied.policy_hash,scope:"base"}] : []),
    });

    const endpoint = `${urlCheck.normalizedUrl}/functions/v1/heartbeat-ingest`;
    await fetch(endpoint, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
        "x-seat-session": session.token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Best-effort keepalive notification; local clean_shutdown flag already persisted
  }
}

/**
 * Sends a lightweight heartbeat status check to Supabase `heartbeat-ingest`.
 * Strictly checks enrollment: if not in MANAGE mode, returns immediately with ZERO network egress.
 * If subscription has lapsed, stops network egress while keeping managed policy locked locally.
 */
export async function sendHeartbeatStatusCheck(): Promise<HeartbeatResult> {
  const enrollment = await loadManagementEnrollment();

  // INVARIANT: In standalone LOCAL mode, NO heartbeat may ever be sent.
  if (!enrollment || enrollment.management_mode !== "MANAGE") {
    return { mode: "LOCAL", sent: false, status: "idle" };
  }

  // Lapsed subscription: fail-closed continuity without cloud heartbeats or resets.
  if (enrollment.subscription_lapsed === true) {
    await clearHeartbeatAlarm();
    return { mode: "MANAGE", sent: false, status: "lapsed_continuity" };
  }

  // If offline, do not attempt network fetch.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { mode: "MANAGE", sent: false, status: "offline" };
  }

  const lastApplied = await loadLastAppliedManagedPolicy();
  const enterprisePolicy = await loadEnterprisePolicy();
  const deviceId = enrollment.device_id || (await getInstallationId());
  const policyVersion = lastApplied?.policy_version || enterprisePolicy.policyVersion || 1;
  const browserInfo = getBrowserInfo();
  const browserFamily = enrollment.browser_family ?? browserInfo.family ?? "unknown";
  const nowIso = new Date().toISOString();
  const priorLifecycle = await loadLocalLifecycleState();
  const seatId = enrollment.seat_id || enrollment.employee_id;

  const strictPayload = buildStrictTelemetryPayload({
    schema_version: "2.0",
    event_kind: "heartbeat",
    lifecycle_state: "online",
    device_id: deviceId,
    organization_id: enrollment.organization_id,
    ...(seatId ? { seat_id: seatId } : {}),
    ...(enrollment.user_email_hash ? { user_email_hash: enrollment.user_email_hash } : {}),
    ...(enrollment.device_activation_hash ? { device_activation_hash: enrollment.device_activation_hash } : {}),
    browser_family: browserFamily,
    extension_version: CURRENT_EXTENSION_VERSION,
    policy_version: policyVersion,
    ...(lastApplied?.policy_hash && /^[0-9a-f]{64}$/.test(lastApplied.policy_hash)
      ? { policy_hash: lastApplied.policy_hash }
      : {}),
    policy_status: enterprisePolicy.valid ? "compliant" : "out-of-date",
    health_status: enterprisePolicy.valid ? "healthy" : "degraded",
    clean_shutdown_flag: priorLifecycle.clean_shutdown,
    ...(priorLifecycle.clean_shutdown_at ? { last_clean_shutdown_at: priorLifecycle.clean_shutdown_at } : {}),
    timestamp: nowIso,
  });

  const payload: HeartbeatPayload = {
    ...strictPayload,
    ...(enrollment.employee_id ? { employee_id: enrollment.employee_id } : {}),
    browser_info: browserInfo,
    policy_status: enterprisePolicy.valid ? "compliant" : "out-of-date",
    status: "healthy",
  };

  const session = await loadSupabaseSeatSession();
  if (!session?.token) {
    return {
      mode: "MANAGE",
      sent: false,
      status: "idle",
      error: "Heartbeat disabled — Supabase seat session not configured.",
      payload,
      strictPayload,
    };
  }

  const urlCheck = validateSupabaseUrl(SUPABASE_URL);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    return {
      mode: "MANAGE",
      sent: false,
      status: "error",
      error: urlCheck.error ?? "Invalid Supabase URL",
      payload,
      strictPayload,
    };
  }

  if (!isNonZeroUuid(seatId) || !isNonZeroUuid(deviceId) || !isNonZeroUuid(enrollment.organization_id)) {
    return {
      mode: "MANAGE",
      sent: false,
      status: "error",
      error: "Invalid Supabase seat or installation identifier.",
      payload,
      strictPayload,
    };
  }

  const endpoint = `${urlCheck.normalizedUrl}/functions/v1/heartbeat-ingest`;
  const auditCounters = await prepareHeartbeatAuditCounters(new Date(nowIso));
  const supabaseBody = buildSupabaseHeartbeatBody({
    strictPayload,
    seatId,
    organisationId: enrollment.organization_id,
    browserInfo,
    policyStatus: enterprisePolicy.valid ? "compliant" : "out-of-date",
    auditCounters,
    reportedPolicies: lastApplied?.component_policies?.length ? lastApplied.component_policies : (lastApplied ? [{policy_id:lastApplied.policy_id,policy_version:lastApplied.policy_version,policy_hash:lastApplied.policy_hash,scope:"base"}] : []),
  });

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
        "x-seat-session": session.token,
      },
      body: JSON.stringify(supabaseBody),
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 402) {
      await enterLapsedSubscriptionContinuity();
      return {
        mode: "MANAGE",
        sent: false,
        status: "lapsed_continuity",
        payload,
        strictPayload,
      };
    }

    if (res.status === 410) {
      await unlinkAndResetToDefaults();
      return {
        mode: "LOCAL",
        sent: false,
        status: "unpaired_reset",
      };
    }

    const bodyJson = (await res.json().catch(() => null)) as { status?: string; audit_counters_ack?: { sequence?: unknown; stored?: unknown } } | null;
    if (bodyJson?.status === "subscription_lapsed") {
      await enterLapsedSubscriptionContinuity();
      return {
        mode: "MANAGE",
        sent: false,
        status: "lapsed_continuity",
        payload,
        strictPayload,
      };
    }
    if (bodyJson?.status === "replaced_by_repairing" || bodyJson?.status === "admin_unpaired") {
      await unlinkAndResetToDefaults();
      return {
        mode: "LOCAL",
        sent: false,
        status: "unpaired_reset",
      };
    }

    if (!res.ok) {
      return {
        mode: "MANAGE",
        sent: false,
        status: "error",
        error: `HTTP ${res.status}`,
        payload,
        strictPayload,
      };
    }

    // Clear pending counters only on server ack for this exact sequence
    // (dedupe insert confirmed). No ack = resend same sequence next time.
    if (bodyJson?.audit_counters_ack?.stored === true &&
        bodyJson.audit_counters_ack.sequence === auditCounters.sequence) {
      await acknowledgeHeartbeatAuditCounters(auditCounters.sequence);
    }
    await saveLocalLifecycleState({
      state: "online",
      clean_shutdown: false,
      last_active_at: nowIso,
      clean_shutdown_at: priorLifecycle.clean_shutdown_at,
      last_heartbeat_at: nowIso,
      last_heartbeat_status: "sent",
      browser_family: browserFamily,
    });

    return {
      mode: "MANAGE",
      sent: true,
      status: "sent",
      payload,
      strictPayload,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Heartbeat connection failed";
    return {
      mode: "MANAGE",
      sent: false,
      status: "error",
      error: message,
      payload,
      strictPayload,
    };
  }
}

/**
 * Configures or cancels the periodic heartbeat alarm depending on active management enrollment.
 */
export async function scheduleHeartbeatAlarm(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.alarms) {
    return;
  }

  const enrollment = await loadManagementEnrollment();

  if (!enrollment || enrollment.management_mode !== "MANAGE" || enrollment.subscription_lapsed === true) {
    // Un-enrolled or lapsed continuity: ensure any existing heartbeat alarm is cleared.
    await clearHeartbeatAlarm();
    return;
  }

  // In MANAGE mode: ensure recurring alarm is active
  try {
    const existing = await chrome.alarms.get(ALARM_NAME_HEARTBEAT);
    if (!existing) {
      chrome.alarms.create(ALARM_NAME_HEARTBEAT, {
        periodInMinutes: HEARTBEAT_INTERVAL_MINUTES,
        delayInMinutes: HEARTBEAT_INTERVAL_MINUTES,
      });
    }
  } catch {
    // Alarms API failure safe fallback
  }
}

/**
 * Clears the heartbeat alarm.
 */
export async function clearHeartbeatAlarm(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.alarms) {
    return;
  }
  try {
    await chrome.alarms.clear(ALARM_NAME_HEARTBEAT);
  } catch {
    // Ignore clear error
  }
}
