// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isRecord } from "./types.js";

/**
 * Metadata-only, tamper-evident audit trail. Every recorded event contains
 * counts, hashes, and policy references — never raw detected values or page
 * content (zero raw-data persistence invariant).
 *
 * Centralize Audit Writing (Priority 0 — Item 3):
 *   Popup / Content Script  ──(POPUP_RECORD_AUDIT)──►  Service Worker  ──►  Audit Store
 *
 * Events live in chrome.storage.local (ring buffer). Export produces JSONL
 * plus a detached ECDSA P-256/SHA-256 signature over the exact exported bytes,
 * so a reviewer can verify nothing was altered after the fact.
 */

export const AUDIT_KEY = "auditLog";
export const AUDIT_MAX_EVENTS = 500;

export type AuditAction =
  | "page_scan_completed"
  | "masks_applied"
  | "masks_removed"
  | "selection_redacted"
  | "selection_masked"
  | "doc_previewed"
  | "doc_redacted"
  | "doc_cleared"
  | "doc_cleanup_failed"
  | "session_cleared"
  | "preset_applied"
  | "preset_overridden"
  | "account_linked"
  | "policy_created"
  | "policy_deleted"
  | "policy_enforced";

/**
 * The authoritative action list.
 *
 * It is a single source of truth on purpose: the union above and the runtime
 * guard in `isAuditEvent` used to be two hand-maintained lists of the same
 * values. Adding an action to one but not the other produced an event that
 * typechecked and was then silently dropped by the validator, so the action
 * looked audited and was not.
 */
export const AUDIT_ACTIONS: readonly AuditAction[] = [
  "page_scan_completed",
  "masks_applied",
  "masks_removed",
  "selection_redacted",
  "selection_masked",
  "doc_previewed",
  "doc_redacted",
  "doc_cleared",
  "doc_cleanup_failed",
  "session_cleared",
  "preset_applied",
  "preset_overridden",
  "account_linked",
  "policy_created",
  "policy_deleted",
  "policy_enforced",
];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && (AUDIT_ACTIONS as readonly string[]).includes(value);
}

/**
 * What initiated an audited event. Strict enum, metadata only: it lets the
 * 15-minute heartbeat counters separate a stopped paste from a stopped send
 * (and voluntary tool use from policy enforcement) without ever carrying a
 * host, URL, or content. Absent on events recorded before this field existed;
 * those still count toward blocked/masked, just not paste/send.
 */
export type AuditTrigger =
  | "page_scan"
  | "custom_redaction"
  | "document_redaction"
  | "manual_masking"
  | "paste"
  | "send"
  | "upload"
  | "site_block";

export const AUDIT_TRIGGERS: readonly AuditTrigger[] = [
  "page_scan",
  "custom_redaction",
  "document_redaction",
  "manual_masking",
  "paste",
  "send",
  "upload",
  "site_block",
];

export function isAuditTrigger(value: unknown): value is AuditTrigger {
  return typeof value === "string" && (AUDIT_TRIGGERS as readonly string[]).includes(value);
}

export interface AuditEvent {
  /** ISO-8601 timestamp. */
  ts: string;
  action: AuditAction;
  /** Initiator class (strict enum, see AuditTrigger). Never content. */
  trigger?: AuditTrigger;
  /** Host of the scanned page, when applicable (never full URL). */
  host?: string;
  /** Findings surfaced, by category. Counts only. */
  counts?: Record<string, number>;
  /** SHA-256 hex of processed document bytes, when applicable. */
  docHash?: string;
  /** Number of pages processed. */
  pages?: number;
  /** Preset selected by the user (metadata only, never content). */
  presetId?: string;
  /** Site policy ID when an action targets or enforces a policy (metadata only). */
  policyId?: string;
  /** Site policy action enforced ("block" | "redact" | "warn"). */
  policyAction?: string;
  /** Gateway origin linked at account_linked time (metadata only, never the key). */
  gatewayOrigin?: string;
  /** Category set active after the change — policy references, never content. */
  enabledCategories?: string[];
  /** Explainable Compliance Score (0-100), when evaluated. */
  complianceScore?: number;
  /** Compliance Risk Band ("INFORMATIONAL" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"). */
  complianceBand?: string;
  /** Explainable Compliance Reason (e.g. "Blocked because: Patient Name + DOB + AI Destination = 92 Risk"). */
  complianceReason?: string;
  /** Destination classification category (e.g. "EXTERNAL_AI" | "PERSONAL_STORAGE" | "TRUSTED_INTERNAL"). */
  destinationCategory?: string;
  /** Compliance decision/action enforced ("LOG" | "ALLOW" | "WARN" | "MASK" | "BLOCK"). */
  complianceAction?: string;
  prevHash?: string;
  outcome: "ok" | "denied" | "error";
}

function isCounts(value: unknown): value is Record<string, number> {
  if (!isRecord(value)) return false;
  return Object.values(value).every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
}

export function isAuditEvent(value: unknown): value is AuditEvent {
  if (!isRecord(value)) return false;
  if (typeof value.ts !== "string" || value.ts.length === 0) return false;
  if (!isAuditAction(value.action)) return false;
  if (value.trigger !== undefined && !isAuditTrigger(value.trigger)) return false;
  if (value.outcome !== "ok" && value.outcome !== "denied" && value.outcome !== "error") return false;
  if (value.host !== undefined && (typeof value.host !== "string" || value.host.length === 0 || value.host.length > 253)) return false;
  if (value.counts !== undefined && !isCounts(value.counts)) return false;
  if (value.docHash !== undefined && (typeof value.docHash !== "string" || !/^[a-f0-9]{64}$/.test(value.docHash))) return false;
  if (value.pages !== undefined && (typeof value.pages !== "number" || !Number.isInteger(value.pages) || value.pages < 0)) return false;
  if (value.presetId !== undefined && (typeof value.presetId !== "string" || value.presetId.length === 0 || value.presetId.length > 32)) return false;
  if (value.policyId !== undefined && (typeof value.policyId !== "string" || value.policyId.length === 0 || value.policyId.length > 64)) return false;
  if (value.policyAction !== undefined && (typeof value.policyAction !== "string" || value.policyAction.length === 0 || value.policyAction.length > 32)) return false;
  if (
    value.gatewayOrigin !== undefined &&
    (typeof value.gatewayOrigin !== "string" ||
      value.gatewayOrigin.length === 0 ||
      value.gatewayOrigin.length > 2048 ||
      !value.gatewayOrigin.startsWith("https://"))
  )
    return false;
  if (
    value.enabledCategories !== undefined &&
    (!Array.isArray(value.enabledCategories) ||
      value.enabledCategories.some((c) => typeof c !== "string" || c.length === 0 || c.length > 64))
  ) {
    return false;
  }
  if (value.prevHash !== undefined && (typeof value.prevHash !== "string" || !/^[a-f0-9]{64}$/.test(value.prevHash))) {
    return false;
  }
  if (value.complianceScore !== undefined && (typeof value.complianceScore !== "number" || !Number.isFinite(value.complianceScore) || value.complianceScore < 0 || value.complianceScore > 100)) {
    return false;
  }
  if (value.complianceBand !== undefined && (typeof value.complianceBand !== "string" || value.complianceBand.length === 0 || value.complianceBand.length > 32)) {
    return false;
  }
  if (value.complianceReason !== undefined && (typeof value.complianceReason !== "string" || value.complianceReason.length === 0 || value.complianceReason.length > 500)) {
    return false;
  }
  if (value.destinationCategory !== undefined && (typeof value.destinationCategory !== "string" || value.destinationCategory.length === 0 || value.destinationCategory.length > 64)) {
    return false;
  }
  if (value.complianceAction !== undefined && (typeof value.complianceAction !== "string" || value.complianceAction.length === 0 || value.complianceAction.length > 32)) {
    return false;
  }
  return true;
}

/** Canonical serialization: stable key order so signatures are reproducible. */
export function canonicalEventLine(event: AuditEvent): string {
  const ordered: Record<string, unknown> = {};
  for (const key of ["ts", "action", "trigger", "host", "counts", "docHash", "pages", "presetId", "policyId", "policyAction", "gatewayOrigin", "enabledCategories", "complianceScore", "complianceBand", "complianceReason", "destinationCategory", "complianceAction", "prevHash", "outcome"] as const) {
    // eslint-disable-next-line security/detect-object-injection
    if (event[key] !== undefined) ordered[key] = event[key];
  }
  return JSON.stringify(ordered);
}

export function toAuditJsonl(events: AuditEvent[]): string {
  return events.map(canonicalEventLine).join("\n");
}

/** Trim to the newest AUDIT_MAX_EVENTS entries. */
export function trimEvents(events: AuditEvent[]): AuditEvent[] {
  if (events.length <= AUDIT_MAX_EVENTS) return events;
  return events.slice(events.length - AUDIT_MAX_EVENTS);
}

// ---------- Storage (service worker single-writer side) ----------

export type AuditWriterRole = "auto" | "service-worker" | "client";

let currentAuditWriterRole: AuditWriterRole = "auto";

/**
 * Configures the current execution context's audit writer role:
 * - `"service-worker"`: Directly appends hash-chained events to `chrome.storage.local`.
 * - `"client"`: Forwards all audit events to the Service Worker via `POPUP_RECORD_AUDIT`
 *   and never writes directly to `chrome.storage.local`.
 * - `"auto"`: Attempts `POPUP_RECORD_AUDIT` when `chrome.runtime.sendMessage` has an
 *   active Service Worker listener, falling back to local lock-protected storage in
 *   unit-test harnesses without a Service Worker.
 */
export function setAuditWriterRole(role: AuditWriterRole): void {
  currentAuditWriterRole = role;
}

export function getAuditWriterRole(): AuditWriterRole {
  return currentAuditWriterRole;
}

export async function loadAuditLog(): Promise<AuditEvent[]> {
  const raw = await chrome.storage.local.get(AUDIT_KEY);
  // eslint-disable-next-line security/detect-object-injection
  const value = raw[AUDIT_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter(isAuditEvent);
}

export async function sha256Hex(data: string): Promise<string> {
  const bytes = new TextEncoder().encode(data);
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  const hashArray = Array.from(new Uint8Array(hashBuf));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ChainVerificationResult {
  valid: boolean;
  brokenIndex?: number;
  reason?: string;
}

export async function verifyAuditChain(events: AuditEvent[]): Promise<ChainVerificationResult> {
  if (events.length === 0) return { valid: true };

  // Detect prefix truncation: if the first event carries a prevHash, preceding history was deleted or pruned
  const isChainedLog = events.some((e) => e.prevHash !== undefined);
  if (isChainedLog && events[0].prevHash !== undefined) {
    return {
      valid: false,
      brokenIndex: 0,
      reason: "Prefix history truncated: genesis event at index 0 carries prevHash pointing to prior deleted event",
    };
  }

  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1];
    // eslint-disable-next-line security/detect-object-injection
    const current = events[i];
    if (isChainedLog) {
      if (current.prevHash === undefined) {
        return {
          valid: false,
          brokenIndex: i,
          reason: `Missing prevHash at index ${i} in a hash-chained log`,
        };
      }
      const expected = await sha256Hex(canonicalEventLine(prev));
      if (current.prevHash !== expected) {
        return {
          valid: false,
          brokenIndex: i,
          reason: `Hash chain mismatch at index ${i}: expected prevHash ${expected}, got ${current.prevHash}`,
        };
      }
    }
  }
  return { valid: true };
}

export interface RecordAuditOptions {
  /**
   * When true, persistence errors reject the returned promise.
   * Required for protected release operations (such as document redaction and clipboard copy).
   */
  failClosed?: boolean;
}

let isAuditWriting = false;
const auditWriteWaiters: Array<() => void> = [];

async function acquireAuditLock(): Promise<void> {
  if (!isAuditWriting) {
    isAuditWriting = true;
    return;
  }
  await new Promise<void>((resolve) => {
    auditWriteWaiters.push(resolve);
  });
}

function releaseAuditLock(): void {
  const next = auditWriteWaiters.shift();
  if (next) {
    next();
  } else {
    isAuditWriting = false;
  }
}

let auditReqCounter = 0;
function nextAuditRequestId(): string {
  auditReqCounter += 1;
  return `audit_${Date.now()}_${auditReqCounter}`;
}

/**
 * Authoritative single-writer persistence function executed by the Service Worker.
 * Serializes concurrent writes with an in-memory mutex and computes `prevHash`.
 */
export async function writeAuditRecordDirect(
  event: AuditEvent,
  options?: RecordAuditOptions,
): Promise<void> {
  await acquireAuditLock();
  try {
    const events = await loadAuditLog();
    if (!event.prevHash && events.length > 0) {
      const last = events[events.length - 1];
      event.prevHash = await sha256Hex(canonicalEventLine(last));
    }
    events.push(event);
    await chrome.storage.local.set({ [AUDIT_KEY]: trimEvents(events) });
  } catch (err) {
    if (options?.failClosed) {
      throw err;
    }
    // Best-effort for non-release events (scans, previews, UI mode changes)
  } finally {
    releaseAuditLock();
  }
}

export async function recordAudit(event: AuditEvent, options?: RecordAuditOptions): Promise<void> {
  if (currentAuditWriterRole === "service-worker") {
    await writeAuditRecordDirect(event, options);
    return;
  }

  const canSendMessage =
    typeof chrome !== "undefined" && typeof chrome?.runtime?.sendMessage === "function";

  if (currentAuditWriterRole === "client") {
    if (!canSendMessage) {
      if (options?.failClosed) {
        throw new Error("Audit service worker channel is unavailable");
      }
      return;
    }
    try {
      const res = (await chrome.runtime.sendMessage({
        type: "POPUP_RECORD_AUDIT",
        requestId: nextAuditRequestId(),
        event,
        failClosed: Boolean(options?.failClosed),
      })) as { ok?: boolean; error?: string } | undefined;
      if (res && res.ok === false) {
        if (options?.failClosed) {
          throw new Error(res.error ?? "Service worker rejected audit record");
        }
      }
    } catch (err) {
      if (options?.failClosed) {
        throw err;
      }
    }
    return;
  }

  // "auto" role: if sendMessage is available and a Service Worker listener
  // responds with { ok: boolean }, delegate to the Service Worker single writer.
  if (canSendMessage) {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: "POPUP_RECORD_AUDIT",
        requestId: nextAuditRequestId(),
        event,
        failClosed: Boolean(options?.failClosed),
      })) as { ok?: boolean; error?: string } | undefined;
      if (res && typeof res === "object" && typeof res.ok === "boolean") {
        if (!res.ok && options?.failClosed) {
          throw new Error(res.error ?? "Service worker rejected audit record");
        }
        return;
      }
    } catch (err) {
      // If the Service Worker explicitly rejected a failClosed audit, propagate.
      if (
        options?.failClosed &&
        err instanceof Error &&
        err.message.includes("Service worker rejected audit record")
      ) {
        throw err;
      }
      // Otherwise fall through to direct write for local/test environments.
    }
  }

  await writeAuditRecordDirect(event, options);
}


// ---------- Managed audit-delete lock ----------

/**
 * Storage keys owned by managedPolicy.ts / settings.ts. Duplicated as literals
 * here to avoid an import cycle (managedPolicy pulls in API config); keep in
 * sync with STORAGE_KEY_ENROLLMENT / STORAGE_KEY_MANAGED_POLICY there.
 */
const ENROLLMENT_STORAGE_KEY = "gw_management_enrollment";
const MANAGED_POLICY_STORAGE_KEY = "gw_applied_managed_policy";
const PAIRING_STATE_STORAGE_KEY = "gw_pairing_state";

export interface AuditClearLockState {
  enrollment?: unknown;
  appliedPolicy?: unknown;
  pairingStatus?: unknown;
}

/**
 * Pure lock decision: the audit trail is undeletable while a managed policy
 * is paired/applied. Viewing/exporting stays available; only clearing locks.
 * Free/local installs (no enrollment, no applied policy, unpaired) can clear.
 */
export function isAuditClearLocked(state: AuditClearLockState): boolean {
  if (state.appliedPolicy && typeof state.appliedPolicy === "object") return true;
  const enrollment = state.enrollment;
  if (
    enrollment &&
    typeof enrollment === "object" &&
    (enrollment as { management_mode?: unknown }).management_mode === "MANAGE"
  ) {
    return true;
  }
  return state.pairingStatus === "paired" || state.pairingStatus === "paired_offline";
}

/** Fresh storage read so a pairing that lands while the popup is open locks immediately. */
export async function loadAuditClearLocked(): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return false;
  try {
    const stored = await chrome.storage.local.get([
      ENROLLMENT_STORAGE_KEY,
      MANAGED_POLICY_STORAGE_KEY,
      PAIRING_STATE_STORAGE_KEY,
    ]);
    const pairing = stored.gw_pairing_state as { status?: unknown } | undefined;
    return isAuditClearLocked({
      enrollment: stored.gw_management_enrollment,
      appliedPolicy: stored.gw_applied_managed_policy,
      pairingStatus: pairing?.status,
    });
  } catch {
    // Fail closed: if lock state cannot be read, do not allow deletion.
    return true;
  }
}

/**
 * Clears the local audit trail. Returns false (and deletes nothing) when a
 * managed policy is paired; true after a free/local clear. Also drops the
 * checkpoint and heartbeat-counter state so a later pairing starts clean.
 */
export async function clearAuditLog(): Promise<boolean> {
  if (await loadAuditClearLocked()) return false;
  await chrome.storage.local.remove([AUDIT_KEY, AUDIT_CHECKPOINT_KEY, AUDIT_COUNTER_STATE_KEY]);
  return true;
}

// ---------- 15-minute heartbeat aggregate counters ----------

export const AUDIT_COUNTER_STATE_KEY = "gw_audit_counter_state_v1";
export const AUDIT_COUNTER_WINDOW_MS = 15 * 60 * 1000;
const MAX_COUNTER_VALUE = 10000;

export interface HeartbeatAuditCounters {
  schema_version: 1;
  /** Monotonic per-install sequence; server dedupes resends on (seat, sequence). */
  sequence: number;
  /** Exclusive lower bound / inclusive upper bound, ISO-8601 UTC. */
  window_start: string;
  window_end: string;
  voluntary: {
    page_scan: number;
    custom_redaction: number;
    document_redaction: number;
    manual_masking: number;
    total: number;
  };
  enforcement: {
    blocked: number;
    masked: number;
    /** Subsets of `blocked` (trigger-tagged); not added into `total`. */
    paste_stopped: number;
    send_stopped: number;
    /** blocked + masked. */
    total: number;
  };
}

interface AuditCounterState {
  sequence: number;
  window_start: string;
  pending?: HeartbeatAuditCounters;
}

function clampCount(n: number): number {
  return Math.min(Math.max(Math.trunc(n), 0), MAX_COUNTER_VALUE);
}

/**
 * Pure aggregation over (windowStart, windowEnd]. Counts events, never
 * findings, hosts, URLs, or values. Voluntary tool use and policy
 * enforcement are disjoint: enforcement counts only `policy_enforced`
 * events carrying a policy action (policy-sync apply/reject records have
 * none and are excluded). Errors count for neither side.
 */
export function aggregateAuditCounters(
  events: readonly AuditEvent[],
  windowStartIso: string,
  windowEndIso: string,
  sequence: number,
): HeartbeatAuditCounters {
  const startMs = Date.parse(windowStartIso);
  const endMs = Date.parse(windowEndIso);
  const voluntary = { page_scan: 0, custom_redaction: 0, document_redaction: 0, manual_masking: 0, total: 0 };
  const enforcement = { blocked: 0, masked: 0, paste_stopped: 0, send_stopped: 0, total: 0 };

  for (const ev of events) {
    const tsMs = Date.parse(ev.ts);
    if (!Number.isFinite(tsMs) || tsMs <= startMs || tsMs > endMs) continue;
    if (ev.action === "policy_enforced") {
      const action = ev.policyAction;
      const isBlock =
        ev.outcome === "denied" &&
        (action === "block" || action === "compliance_block" || action === "block_site" || ev.complianceAction === "BLOCK");
      if (isBlock) {
        enforcement.blocked += 1;
        if (ev.trigger === "paste") enforcement.paste_stopped += 1;
        if (ev.trigger === "send") enforcement.send_stopped += 1;
      } else if (ev.outcome === "ok" && action === "redact") {
        enforcement.masked += 1;
      }
      continue;
    }
    if (ev.outcome !== "ok") continue;
    switch (ev.action) {
      case "page_scan_completed":
        voluntary.page_scan += 1;
        break;
      case "selection_redacted":
        voluntary.custom_redaction += 1;
        break;
      case "doc_redacted":
        voluntary.document_redaction += 1;
        break;
      case "masks_applied":
      case "selection_masked":
        voluntary.manual_masking += 1;
        break;
      default:
        break;
    }
  }

  voluntary.page_scan = clampCount(voluntary.page_scan);
  voluntary.custom_redaction = clampCount(voluntary.custom_redaction);
  voluntary.document_redaction = clampCount(voluntary.document_redaction);
  voluntary.manual_masking = clampCount(voluntary.manual_masking);
  voluntary.total = clampCount(
    voluntary.page_scan + voluntary.custom_redaction + voluntary.document_redaction + voluntary.manual_masking,
  );
  enforcement.blocked = clampCount(enforcement.blocked);
  enforcement.masked = clampCount(enforcement.masked);
  enforcement.paste_stopped = clampCount(enforcement.paste_stopped);
  enforcement.send_stopped = clampCount(enforcement.send_stopped);
  enforcement.total = clampCount(enforcement.blocked + enforcement.masked);

  return {
    schema_version: 1,
    sequence,
    window_start: windowStartIso,
    window_end: windowEndIso,
    voluntary,
    enforcement,
  };
}

function isCounterState(value: unknown): value is AuditCounterState {
  if (!isRecord(value)) return false;
  return (
    typeof value.sequence === "number" &&
    Number.isInteger(value.sequence) &&
    value.sequence >= 0 &&
    typeof value.window_start === "string" &&
    Number.isFinite(Date.parse(value.window_start))
  );
}

/**
 * Prepares the counters for the next heartbeat and durably stores them as
 * `pending` before sending. If the heartbeat fails or the worker dies, the
 * next heartbeat resends the identical sequence/window (server dedupes on
 * sequence) instead of recounting or losing the window. Events after
 * `window_end` fall into the following window. First run covers the last
 * 15 minutes; later windows run from the last acknowledged window end, so a
 * closed browser aggregates (window bounds say so) rather than dropping.
 */
export async function prepareHeartbeatAuditCounters(
  now: Date = new Date(),
): Promise<HeartbeatAuditCounters> {
  const endIso = now.toISOString();
  let state: AuditCounterState | null = null;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get(AUDIT_COUNTER_STATE_KEY);
      const raw = stored.gw_audit_counter_state_v1;
      if (isCounterState(raw)) state = raw;
    } catch {
      state = null;
    }
  }
  if (state?.pending) return state.pending;

  const startIso =
    state?.window_start ?? new Date(now.getTime() - AUDIT_COUNTER_WINDOW_MS).toISOString();
  const sequence = (state?.sequence ?? 0) + 1;
  const events = await loadAuditLog().catch(() => [] as AuditEvent[]);
  const counters = aggregateAuditCounters(events, startIso, endIso, sequence);

  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const next: AuditCounterState = { sequence, window_start: startIso, pending: counters };
      await chrome.storage.local.set({ [AUDIT_COUNTER_STATE_KEY]: next });
    } catch {
      // Best effort: without durable pending, a failed send recounts next
      // window from the same start; sequence still advances in-memory only.
    }
  }
  return counters;
}

/**
 * Marks a prepared window delivered after a confirmed heartbeat success:
 * clears `pending` and advances the next window start to its end. A stale
 * sequence (already acked/superseded) is ignored.
 */
export async function acknowledgeHeartbeatAuditCounters(sequence: number): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    const stored = await chrome.storage.local.get(AUDIT_COUNTER_STATE_KEY);
    const raw = stored.gw_audit_counter_state_v1;
    if (!isCounterState(raw) || !raw.pending || raw.pending.sequence !== sequence) return;
    const next: AuditCounterState = {
      sequence: raw.sequence,
      window_start: raw.pending.window_end,
    };
    await chrome.storage.local.set({ [AUDIT_COUNTER_STATE_KEY]: next });
  } catch {
    // Pending stays; next heartbeat resends the same sequence for dedupe.
  }
}

// ---------- Signing keys (IndexedDB; non-extractable private key) ----------

const KEY_DB_NAME = "governworld-audit";
const KEY_STORE = "signing-keys";
const KEY_ID = "audit-signing";

let dbPromise: Promise<IDBDatabase> | null = null;

function openKeyDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(KEY_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEY_STORE)) req.result.createObjectStore(KEY_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB is unavailable"));
  });
  return dbPromise;
}

async function withKeyStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openKeyDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(KEY_STORE, mode);
    const req = fn(tx.objectStore(KEY_STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error("Key store transaction failed"));
  });
}

export interface AuditSigningKeys {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

interface StoredSigningKeys {
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
}

let keyGenPromise: Promise<AuditSigningKeys> | null = null;

async function getOrCreateSigningKeys(): Promise<AuditSigningKeys> {
  if (keyGenPromise) return keyGenPromise;
  keyGenPromise = (async () => {
    const existing = await withKeyStore<StoredSigningKeys | undefined>("readonly", (s) => s.get(KEY_ID));
    if (existing && existing.privateKey instanceof CryptoKey) {
      return { privateKey: existing.privateKey, publicKeyJwk: existing.publicKeyJwk };
    }
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const publicKeyJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const stored: StoredSigningKeys = { privateKey: pair.privateKey, publicKeyJwk };
    await withKeyStore("readwrite", (s) => s.put(stored, KEY_ID));
    return { privateKey: pair.privateKey, publicKeyJwk };
  })();
  try {
    return await keyGenPromise;
  } finally {
    keyGenPromise = null;
  }
}

export const AUDIT_CHECKPOINT_KEY = "auditCheckpointState";

export interface AuditCheckpoint {
  checkpointVersion: 1;
  sequenceNumber: number;
  timestamp: string;
  eventCount: number;
  headHash: string;
  prevCheckpointHash?: string;
}

export function canonicalCheckpointLine(cp: AuditCheckpoint): string {
  const ordered: Record<string, unknown> = {
    checkpointVersion: cp.checkpointVersion,
    eventCount: cp.eventCount,
    headHash: cp.headHash,
  };
  if (cp.prevCheckpointHash !== undefined) {
    ordered.prevCheckpointHash = cp.prevCheckpointHash;
  }
  ordered.sequenceNumber = cp.sequenceNumber;
  ordered.timestamp = cp.timestamp;
  return JSON.stringify(ordered);
}

export interface SignedAuditExport {
  jsonl: string;
  signatureBase64: string;
  publicKeyJwk: JsonWebKey;
  exportedAt: string;
  eventCount: number;
  checkpoint?: AuditCheckpoint;
  checkpointSignatureBase64?: string;
}

export interface VerifyAuditExportOptions {
  minSequenceNumber?: number;
  expectedHeadHash?: string;
}

/**
 * Export + sign in one step. The signature covers the exact JSONL bytes
 * (UTF-8), so any post-export edit breaks verification.
 * Checkpoint anchoring provides monotonic sequence numbering to resist rollback attacks.
 */
export async function exportSignedAuditLog(): Promise<SignedAuditExport> {
  await acquireAuditLock();
  try {
    const events = await loadAuditLog();
    const jsonl = toAuditJsonl(events);
    const { privateKey, publicKeyJwk } = await getOrCreateSigningKeys();
    const data = new TextEncoder().encode(jsonl);
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, data);

    const headHash =
      events.length > 0
        ? await sha256Hex(canonicalEventLine(events[events.length - 1]))
        : "0".repeat(64);

    let seq = 1;
    let prevCheckpointHash: string | undefined = undefined;
    try {
      if (typeof chrome !== "undefined" && chrome?.storage?.local) {
        const raw = await chrome.storage.local.get(AUDIT_CHECKPOINT_KEY);
        // eslint-disable-next-line security/detect-object-injection
        const state = raw[AUDIT_CHECKPOINT_KEY];
        if (isRecord(state) && typeof state.lastSequenceNumber === "number") {
          seq = state.lastSequenceNumber + 1;
          if (typeof state.lastCheckpointHash === "string") {
            prevCheckpointHash = state.lastCheckpointHash;
          }
        }
      }
    } catch {
      // storage unavailable or mocked
    }

    const exportedAt = new Date().toISOString();
    const checkpoint: AuditCheckpoint = {
      checkpointVersion: 1,
      sequenceNumber: seq,
      timestamp: exportedAt,
      eventCount: events.length,
      headHash,
      prevCheckpointHash,
    };

    const cpData = new TextEncoder().encode(canonicalCheckpointLine(checkpoint));
    const cpSig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, cpData);
    const currentCpHash = await sha256Hex(canonicalCheckpointLine(checkpoint));

    try {
      if (typeof chrome !== "undefined" && chrome?.storage?.local) {
        await chrome.storage.local.set({
          [AUDIT_CHECKPOINT_KEY]: {
            lastSequenceNumber: seq,
            lastCheckpointHash: currentCpHash,
          },
        });
      }
    } catch {
      // Best-effort state persistence
    }

    return {
      jsonl,
      signatureBase64: btoa(String.fromCharCode(...new Uint8Array(signature))),
      publicKeyJwk,
      exportedAt,
      eventCount: events.length,
      checkpoint,
      checkpointSignatureBase64: btoa(String.fromCharCode(...new Uint8Array(cpSig))),
    };
  } finally {
    releaseAuditLock();
  }
}

/** Verify an export against its public key (used by tests and reviewers). */
export async function verifySignedAuditExport(
  exported: SignedAuditExport,
  options?: VerifyAuditExportOptions
): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      exported.publicKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const data = new TextEncoder().encode(exported.jsonl);
    const sigBytes = Uint8Array.from(atob(exported.signatureBase64), (c) => c.charCodeAt(0));
    const sigValid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, sigBytes, data);
    if (!sigValid) return false;

    if (exported.checkpoint) {
      if (exported.checkpoint.checkpointVersion !== 1) return false;
      if (options?.minSequenceNumber !== undefined && exported.checkpoint.sequenceNumber < options.minSequenceNumber) {
        return false;
      }
      if (options?.expectedHeadHash !== undefined && exported.checkpoint.headHash !== options.expectedHeadHash) {
        return false;
      }
      if (exported.checkpointSignatureBase64) {
        const cpData = new TextEncoder().encode(canonicalCheckpointLine(exported.checkpoint));
        const cpSigBytes = Uint8Array.from(atob(exported.checkpointSignatureBase64), (c) => c.charCodeAt(0));
        const cpValid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, cpSigBytes, cpData);
        if (!cpValid) return false;
      }
    }

    // Verify hash chain of events in jsonl
    const lines = exported.jsonl.split("\n").filter((l) => l.trim().length > 0);
    const events: AuditEvent[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (!isAuditEvent(parsed)) return false;
        events.push(parsed);
      } catch {
        return false;
      }
    }

    if (exported.checkpoint) {
      if (events.length !== exported.checkpoint.eventCount) return false;
      const expectedHead =
        events.length > 0
          ? await sha256Hex(canonicalEventLine(events[events.length - 1]))
          : "0".repeat(64);
      if (exported.checkpoint.headHash !== expectedHead) return false;
    }

    const chainCheck = await verifyAuditChain(events);
    return chainCheck.valid;
  } catch {
    return false;
  }
}
