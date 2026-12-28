// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Policy Synchronization Service for Background Service Worker.
 *
 * Implements:
 * - Extension-initiated durable, idempotent policy retrieval via Supabase `/functions/v1/policy-deliver`.
 * - Cryptographic verification (Ed25519) and anti-rollback validation.
 * - Safe-state offline continuity enforcing last known valid policy.
 */

import {
  loadManagementEnrollment,
  loadLastAppliedManagedPolicy,
  saveAppliedManagedPolicy,
  verifyAndValidateManagedPolicy,
} from "../shared/managedPolicy.js";
import { syncSiteProtection } from "./siteProtection.js";
import { recordAudit } from "./auditService.js";
import { dispatchExtensionNotification } from "./index.js";
import { fetchSupabaseManagedPolicy } from "../api/supabasePairing.js";
import { exitLapsedSubscriptionContinuity } from "../shared/multiBrowserLicensing.js";
import { scheduleHeartbeatAlarm, syncUninstallHook } from "./heartbeatService.js";

const STORAGE_KEY_LAST_SYNC_TS = "gw_policy_last_sync_ts";
/** Minimum interval between background sync check-ins (15 minutes). */
export const MIN_SYNC_INTERVAL_MS = 15 * 60 * 1000;

export interface PolicySyncResult {
  mode: "LOCAL" | "MANAGE";
  status: "idle" | "cached" | "applied" | "up-to-date" | "rejected" | "offline" | "offline_continuity" | "error";
  policyId?: string;
  policyVersion?: number;
  error?: string;
}

async function getLastSyncTimestamp(): Promise<number> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return 0;
  try {
    const res = await chrome.storage.local.get(STORAGE_KEY_LAST_SYNC_TS);
    // eslint-disable-next-line security/detect-object-injection
    return typeof res[STORAGE_KEY_LAST_SYNC_TS] === "number" ? res[STORAGE_KEY_LAST_SYNC_TS] : 0;
  } catch {
    return 0;
  }
}

async function setLastSyncTimestamp(ts: number): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set({ [STORAGE_KEY_LAST_SYNC_TS]: ts });
  } catch {
    // Ignore storage write error
  }
}

/**
 * Checks for assigned policy updates from Supabase `policy-deliver`
 * and applies valid administrator-approved policies automatically.
 */
export async function syncManagedPolicy(force = false): Promise<PolicySyncResult> {
  const enrollment = await loadManagementEnrollment();

  // If not enrolled or in standalone LOCAL mode:
  if (!enrollment || enrollment.management_mode !== "MANAGE") {
    return { mode: "LOCAL", status: "idle" };
  }

  // Lapsed subscription: cease cloud sync while keeping previously applied policy locked locally.
  if (enrollment.subscription_lapsed === true) {
    const lastApplied = await loadLastAppliedManagedPolicy();
    return {
      mode: "MANAGE",
      status: "offline_continuity",
      policyId: lastApplied?.policy_id,
      policyVersion: lastApplied?.policy_version,
    };
  }

  // Throttle check-ins unless force is requested
  const now = Date.now();
  if (!force) {
    const lastSync = await getLastSyncTimestamp();
    if (now - lastSync < MIN_SYNC_INTERVAL_MS) {
      const lastApplied = await loadLastAppliedManagedPolicy();
      return {
        mode: "MANAGE",
        status: "cached",
        policyId: lastApplied?.policy_id,
        policyVersion: lastApplied?.policy_version,
      };
    }
  }

  // Check if offline
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const lastApplied = await loadLastAppliedManagedPolicy();
    return {
      mode: "MANAGE",
      status: "offline",
      policyId: lastApplied?.policy_id,
      policyVersion: lastApplied?.policy_version,
    };
  }

  const lastApplied = await loadLastAppliedManagedPolicy();

  try {
    const response = await fetchSupabaseManagedPolicy();
    await setLastSyncTimestamp(now);

    if (!response.ok) {
      if (response.lapsed) {
        return {
          mode: "MANAGE",
          status: "offline_continuity",
          policyId: lastApplied?.policy_id,
          policyVersion: lastApplied?.policy_version,
        };
      }
      // H5: unsigned 401/410 (response.unsignedSignal) and expired seat
      // sessions fall through to offline continuity: last signed policy
      // stays enforced, seat is never unlinked by an unsigned signal.
      return {
        mode: "MANAGE",
        status: "offline_continuity",
        policyId: lastApplied?.policy_id,
        policyVersion: lastApplied?.policy_version,
        error: response.error,
      };
    }

    const payload = response.envelope;
    const verification = await verifyAndValidateManagedPolicy(
      payload,
      enrollment,
      lastApplied,
      now,
    );

    if (!verification.valid || !verification.policy) {
      void recordAudit({
        ts: new Date().toISOString(),
        action: "policy_enforced",
        outcome: "error",
      });

      return {
        mode: "MANAGE",
        status: "rejected",
        error: verification.reason,
        policyId: lastApplied?.policy_id,
        policyVersion: lastApplied?.policy_version,
      };
    }

    if (
      lastApplied &&
      verification.policy.policy_id === lastApplied.policy_id &&
      verification.policy.policy_version === lastApplied.policy_version &&
      verification.policy.nonce === lastApplied.nonce
    ) {
      return {
        mode: "MANAGE",
        status: "up-to-date",
        policyId: lastApplied.policy_id,
        policyVersion: lastApplied.policy_version,
      };
    }

    await saveAppliedManagedPolicy(verification.policy);
    void syncSiteProtection();

    void recordAudit({
      ts: new Date().toISOString(),
      action: "policy_enforced",
      outcome: "ok",
    });

    void dispatchExtensionNotification({
      event: "policy_change",
      title: "GovernWorld Policy Updated",
      message: `Administrator policy v${verification.policy.policy_version} applied.`,
      level: "info",
    });

    return {
      mode: "MANAGE",
      status: "applied",
      policyId: verification.policy.policy_id,
      policyVersion: verification.policy.policy_version,
    };
  } catch (error) {
    return {
      mode: "MANAGE",
      status: "offline_continuity",
      policyId: lastApplied?.policy_id,
      policyVersion: lastApplied?.policy_version,
      error: error instanceof Error ? error.message : "Network error during policy sync",
    };
  }
}

/**
 * Explicit user/admin-triggered subscription recovery check.
 *
 * Unlike automatic background `syncManagedPolicy()` (which remains strictly zero-egress
 * while `subscription_lapsed === true`), calling this handler performs a one-shot
 * authenticated `policy-deliver` request to verify whether the organization's Stripe
 * subscription has been restored. Only on HTTP 200 with a valid Ed25519-signed policy
 * envelope does it clear `subscription_lapsed`, apply the verified policy, and re-arm
 * lifecycle alarms/uninstall hooks. Fail-closed on 402/error/invalid signature.
 */
export async function checkSubscriptionRecovery(): Promise<PolicySyncResult> {
  const enrollment = await loadManagementEnrollment();
  if (!enrollment || enrollment.management_mode !== "MANAGE") {
    return { mode: "LOCAL", status: "idle" };
  }

  if (enrollment.subscription_lapsed !== true) {
    return syncManagedPolicy(true);
  }

  const lastApplied = await loadLastAppliedManagedPolicy();
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return {
      mode: "MANAGE",
      status: "offline",
      policyId: lastApplied?.policy_id,
      policyVersion: lastApplied?.policy_version,
    };
  }

  const now = Date.now();
  try {
    const response = await fetchSupabaseManagedPolicy();
    if (!response.ok) {
      // H5: unsigned 401/410 (response.unsignedSignal) and expired seat
      // sessions fall through to offline continuity: last signed policy
      // stays enforced, seat is never unlinked by an unsigned signal.
      return {
        mode: "MANAGE",
        status: "offline_continuity",
        policyId: lastApplied?.policy_id,
        policyVersion: lastApplied?.policy_version,
        error: response.error,
      };
    }

    const verification = await verifyAndValidateManagedPolicy(
      response.envelope,
      enrollment,
      lastApplied,
      now,
    );

    if (!verification.valid || !verification.policy) {
      void recordAudit({
        ts: new Date().toISOString(),
        action: "policy_enforced",
        outcome: "error",
      });
      return {
        mode: "MANAGE",
        status: "rejected",
        error: verification.reason,
        policyId: lastApplied?.policy_id,
        policyVersion: lastApplied?.policy_version,
      };
    }

    await exitLapsedSubscriptionContinuity();
    await setLastSyncTimestamp(now);

    const isSamePolicy = Boolean(
      lastApplied &&
        verification.policy.policy_id === lastApplied.policy_id &&
        verification.policy.policy_version === lastApplied.policy_version &&
        verification.policy.nonce === lastApplied.nonce,
    );

    if (!isSamePolicy) {
      await saveAppliedManagedPolicy(verification.policy);
      void syncSiteProtection();
      void recordAudit({
        ts: new Date().toISOString(),
        action: "policy_enforced",
        outcome: "ok",
      });
      void dispatchExtensionNotification({
        event: "policy_change",
        title: "GovernWorld Policy Updated",
        message: `Administrator policy v${verification.policy.policy_version} applied.`,
        level: "info",
      });
    }

    await scheduleHeartbeatAlarm();
    await syncUninstallHook();

    return {
      mode: "MANAGE",
      status: isSamePolicy ? "up-to-date" : "applied",
      policyId: verification.policy.policy_id,
      policyVersion: verification.policy.policy_version,
    };
  } catch (error) {
    return {
      mode: "MANAGE",
      status: "offline_continuity",
      policyId: lastApplied?.policy_id,
      policyVersion: lastApplied?.policy_version,
      error: error instanceof Error ? error.message : "Network error during subscription recovery",
    };
  }
}
