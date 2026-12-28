// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { loadSettings } from "../shared/settings.js";
import { loadEnterprisePolicy, resolveEffectiveProtection } from "../shared/enterprisePolicy.js";
import {
  ALWAYS_ON_ORIGINS,
  ALWAYS_ON_MAIN_SCRIPT_ID,
  ALWAYS_ON_SCRIPT_ID,
  queryAlwaysOnCapability,
  shouldRegisterAlwaysOn,
} from "../shared/siteAccess.js";
import {
  clearGuardArmed,
  decideGuardRearm,
  markGuardArmed,
  readGuardArmed,
} from "../shared/guardArmedTabs.js";
import { injectContentScriptAllFrames } from "./frameScanner.js";
import {
  CHECKOUT_GUARD_ENFORCEMENT_KEY,
  PARENTAL_CONTROL_ENFORCEMENT_KEY,
} from "../shared/familyGuardCore.js";

/**
 * Always-on distribution, owned by the service worker.
 *
 * THIS TAB needs no distribution work: the content script (with its paste
 * guard) is injected per user action via activeTab. ALWAYS ON means the
 * script must already be present on every visited page, across new tabs,
 * restarts, and navigations — which is what a persisted content-script
 * registration does.
 *
 * Registration is best-effort and capability-gated, never assumed:
 * - No `chrome.scripting.registerContentScripts` (older Chromium, Firefox,
 *   Safari) → nothing to persist with; always-on stays a request.
 * - No optional site access (never granted, denied, or revoked) → the
 *   registration would match nothing; it is removed rather than left to
 *   imply coverage.
 * - Managed-policy or settings change → re-evaluated, so disabling always-on
 *   actually unregisters (protection stops) instead of lingering.
 */

interface ScriptingWithRegistration {
  registerContentScripts?: (scripts: Array<Record<string, unknown>>) => Promise<void>;
  unregisterContentScripts?: (filter?: Record<string, unknown>) => Promise<void>;
}

function scripting(): ScriptingWithRegistration | null {
  try {
    const s = chrome.scripting as unknown as ScriptingWithRegistration | undefined;
    if (
      s &&
      typeof s.registerContentScripts === "function" &&
      typeof s.unregisterContentScripts === "function"
    ) {
      return s;
    }
  } catch {
    // ignore
  }
  return null;
}

async function registeredIds(): Promise<Set<string>> {
  const s = scripting();
  if (!s || typeof (s as { getRegisteredContentScripts?: unknown }).getRegisteredContentScripts !== "function") {
    return new Set();
  }
  try {
    const scripts = await (s as unknown as {
      getRegisteredContentScripts: (f: Record<string, unknown>) => Promise<Array<{ id: string }>>;
    }).getRegisteredContentScripts({ ids: [ALWAYS_ON_SCRIPT_ID, ALWAYS_ON_MAIN_SCRIPT_ID] });
    return new Set(scripts.map((entry) => entry.id));
  } catch {
    return new Set();
  }
}

async function isRegistered(): Promise<boolean> {
  return (await registeredIds()).has(ALWAYS_ON_SCRIPT_ID);
}

/** True when Checkout Guard or Parental Control enforcement is enabled. */
export async function familyGuardEnforcementEnabled(): Promise<boolean> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return false;
    const raw = await chrome.storage.local.get([
      CHECKOUT_GUARD_ENFORCEMENT_KEY,
      PARENTAL_CONTROL_ENFORCEMENT_KEY,
    ]);
    // eslint-disable-next-line security/detect-object-injection -- constant storage keys
    const checkout = raw[CHECKOUT_GUARD_ENFORCEMENT_KEY] as { enabled?: unknown } | undefined;
    // eslint-disable-next-line security/detect-object-injection -- constant storage keys
    const parental = raw[PARENTAL_CONTROL_ENFORCEMENT_KEY] as { enabled?: unknown } | undefined;
    return checkout?.enabled === true || parental?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * Reconcile the persisted registration with the resolved protection mode.
 * Safe to call on startup, settings change, managed-policy change, and
 * permission grant/revoke. Never throws.
 */
export async function syncSiteProtection(): Promise<void> {
  try {
    const [settings, policy, capability] = await Promise.all([
      loadSettings(),
      loadEnterprisePolicy(),
      queryAlwaysOnCapability(),
    ]);
    const effective = resolveEffectiveProtection(settings, policy);
    const s = scripting();
    if (!s) return;
    // Checkout Guard / Parental Control need the content script present on
    // pages nobody invoked GovernWorld on, so an enabled guard is a second,
    // independent reason to keep the same registration — still only with
    // granted site access, never assumed.
    const familyGuardEnabled = await familyGuardEnforcementEnabled();
    const wantRegistration =
      shouldRegisterAlwaysOn(effective.mode, capability) ||
      (familyGuardEnabled && capability.canRegisterContentScripts && capability.siteAccessGranted);
    const mainScript = {
      id: ALWAYS_ON_MAIN_SCRIPT_ID,
      matches: [...ALWAYS_ON_ORIGINS],
      js: ["main-world-shadow-recorder.js"],
      runAt: "document_start",
      allFrames: true,
      matchOriginAsFallback: true,
      persistAcrossSessions: true,
      // Page world, so the recorder sees page attachShadow({mode:"closed"})
      // calls the isolated content script cannot. Best-effort: browsers
      // without MAIN-world registration reject it and the content script
      // registration below must still succeed on its own.
      world: "MAIN",
    };
    if (wantRegistration) {
      // Already registered (the common case on every worker wake): registering
      // the same id again throws a duplicate-id error. The persisted
      // registration is what re-arms the guard on reload in always-on mode,
      // so leave a healthy one untouched instead of churning it.
      const registered = await registeredIds();
      if (registered.has(ALWAYS_ON_SCRIPT_ID)) {
        if (!registered.has(ALWAYS_ON_MAIN_SCRIPT_ID)) {
          try { await s.registerContentScripts?.([mainScript]); } catch { /* unsupported MAIN world */ }
        }
        return;
      }
      const contentScript = {
        id: ALWAYS_ON_SCRIPT_ID,
        matches: [...ALWAYS_ON_ORIGINS],
        js: ["content.js"],
        runAt: "document_start",
        allFrames: true,
        matchOriginAsFallback: true,
        persistAcrossSessions: true,
      };
      try {
        await s.registerContentScripts?.([contentScript, mainScript]);
      } catch {
        try {
          await s.registerContentScripts?.([contentScript]);
        } catch {
          // Registration rejected (e.g. permission revoked mid-call): the UI
          // re-derives state from capability, so a failed register reads as
          // "waiting for access", never "active".
        }
      }
      return;
    }
    // Not wanted or not viable: remove any stale registration so protection
    // genuinely stops instead of lingering after the user opted out.
    try {
      if (await isRegistered()) {
        await s.unregisterContentScripts?.({ ids: [ALWAYS_ON_SCRIPT_ID, ALWAYS_ON_MAIN_SCRIPT_ID] });
      }
    } catch {
      // ignore
    }
  } catch {
    // Housekeeping must never break the worker.
  }
}

export type GuardRearmOutcome =
  | "rearmed"
  | "retry-pending"
  | "failed"
  | "not-armed"
  | "mode-off"
  | "not-guardable"
  | "not-a-navigation";

export interface GuardRearmDeps {
  inject?: (tabId: number) => Promise<unknown>;
  warnUnprotected?: (tabId: number) => void;
}

/**
 * Fail-visible, never fail-silent: if an armed tab navigates somewhere the
 * guard cannot follow (activeTab grant revoked by a cross-origin navigation,
 * no host permission held), the badge says so persistently instead of the
 * page quietly becoming unprotected. Cleared by the next navigation/scan
 * badge update.
 */
function warnGuardUnprotected(tabId: number): void {
  try {
    if (chrome.action?.setBadgeText) {
      void chrome.action.setBadgeText({ tabId, text: "!" }).catch(() => undefined);
      void chrome.action
        .setBadgeBackgroundColor?.({ tabId, color: "#E53E3E" })
        .catch(() => undefined);
    }
  } catch {
    // Best-effort badge update
  }
}

// Serialize re-arm attempts per tab: "loading" and "complete" both fire for
// one navigation, and the complete attempt must run after (not instead of)
// the loading attempt, because they may target different documents.
const rearmChains = new Map<number, Promise<GuardRearmOutcome>>();

/**
 * Re-arm the input guard in a tab the user explicitly armed, after a reload
 * or navigation destroyed the injected content script (fix A1).
 *
 * Attempted at "loading" (earliest chance to cover the new document, before
 * the user can paste) and again at "complete" (the loading attempt may have
 * landed in the outgoing document or failed while the new one was not ready;
 * re-injection into the same document is a no-op via the content script's
 * loaded flag). A failure at "loading" keeps the armed record for the
 * "complete" retry; a failure at "complete" disarms and warns on the badge —
 * protection that cannot be restored must not keep claiming to exist.
 * Never throws.
 */
export async function rearmGuardOnNavigation(
  tabId: number,
  changeInfo: { status?: string; url?: string },
  tabUrl: string | undefined,
  deps: GuardRearmDeps = {}
): Promise<GuardRearmOutcome> {
  const prior = rearmChains.get(tabId);
  const run = (async (): Promise<GuardRearmOutcome> => {
    if (prior) {
      try {
        await prior;
      } catch {
        // A prior attempt's fault must not block this navigation's re-arm.
      }
    }
    return rearmOnce(tabId, changeInfo, tabUrl, deps);
  })();
  rearmChains.set(tabId, run);
  try {
    return await run;
  } finally {
    if (rearmChains.get(tabId) === run) rearmChains.delete(tabId);
  }
}

async function rearmOnce(
  tabId: number,
  changeInfo: { status?: string; url?: string },
  tabUrl: string | undefined,
  deps: GuardRearmDeps
): Promise<GuardRearmOutcome> {
  try {
    const url = changeInfo.url ?? tabUrl;
    const armed = await readGuardArmed(tabId);
    if (!armed) return "not-armed";
    const [settings, policy] = await Promise.all([loadSettings(), loadEnterprisePolicy()]);
    const effective = resolveEffectiveProtection(settings, policy);
    const decision = decideGuardRearm({
      armed,
      mode: effective.mode,
      status: changeInfo.status,
      url,
    });
    if (decision === "mode-off") {
      await clearGuardArmed(tabId);
      return "mode-off";
    }
    if (decision !== "rearm") return decision;
    const inject = deps.inject ?? injectContentScriptAllFrames;
    try {
      await inject(tabId);
    } catch {
      if (changeInfo.status === "complete") {
        await clearGuardArmed(tabId);
        (deps.warnUnprotected ?? warnGuardUnprotected)(tabId);
        return "failed";
      }
      return "retry-pending";
    }
    await markGuardArmed(tabId, url);
    return "rearmed";
  } catch {
    // Housekeeping must never break the worker; the armed record survives a
    // transient fault so the next navigation retries.
    return "retry-pending";
  }
}
