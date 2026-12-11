// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { ProtectionMode } from "./settings.js";

/**
 * Armed-tab registry for the input (paste/submit) guard — fix A1.
 *
 * Root cause of the reload escape: there is no declarative content script.
 * In the default "this-tab" mode the guard exists only because the content
 * script was injected into that tab after a deliberate user action
 * (activeTab). A page reload or navigation destroys that document — and the
 * guard with it — and nothing re-injected it, so the next paste landed raw
 * and a submit carried the value out in the URL.
 *
 * The fix is a registry of tabs the user explicitly armed, kept in
 * chrome.storage.session (survives service-worker termination, dies with the
 * browser session — the same lifetime as an activeTab grant). The service
 * worker consults it on every tab navigation and re-injects the content
 * script, so the guard re-arms on reload/navigation instead of silently
 * dropping. Only the origin is stored, never a full URL or page content.
 */

export const GUARD_ARMED_PREFIX = "guard-armed:";

export interface GuardArmedRecord {
  /** Origin the guard was armed on ("" when the tab URL was not readable). */
  origin: string;
  armedAt: number;
}

export function guardArmedKey(tabId: number): string {
  return `${GUARD_ARMED_PREFIX}${tabId}`;
}

/** Origin of an http(s) URL, or null for anything the guard cannot cover. */
export function guardableOrigin(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function sessionStorage(): chrome.storage.StorageArea | null {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      return chrome.storage.session;
    }
  } catch {
    // ignore
  }
  return null;
}

/** Record that the user armed the guard in this tab. Best-effort, never throws. */
export async function markGuardArmed(tabId: number, url?: string | null): Promise<void> {
  const store = sessionStorage();
  if (!store) return;
  const record: GuardArmedRecord = {
    origin: guardableOrigin(url) ?? "",
    armedAt: Date.now(),
  };
  try {
    await store.set({ [guardArmedKey(tabId)]: record });
  } catch {
    // Session storage unavailable: re-arm after reload degrades to the old
    // behavior for this tab; arming itself must not fail because of it.
  }
}

export async function readGuardArmed(tabId: number): Promise<GuardArmedRecord | null> {
  const store = sessionStorage();
  if (!store) return null;
  try {
    const key = guardArmedKey(tabId);
    const raw = await store.get(key);
    // eslint-disable-next-line security/detect-object-injection
    const value = raw[key] as Partial<GuardArmedRecord> | undefined;
    if (!value || typeof value !== "object") return null;
    return {
      origin: typeof value.origin === "string" ? value.origin : "",
      armedAt: typeof value.armedAt === "number" ? value.armedAt : 0,
    };
  } catch {
    return null;
  }
}

export async function clearGuardArmed(tabId: number): Promise<void> {
  const store = sessionStorage();
  if (!store) return;
  try {
    await store.remove(guardArmedKey(tabId));
  } catch {
    // ignore
  }
}

export type GuardRearmDecision =
  | "rearm"
  | "not-armed"
  | "mode-off"
  | "not-guardable"
  | "not-a-navigation";

/**
 * Pure re-arm decision for one tabs.onUpdated event.
 *
 * Only a real document navigation (status loading/complete) destroys the
 * injected guard; SPA/hash changes keep the same document and the same
 * listeners, so they need no re-injection. "off" means off: never re-arm,
 * and the caller clears the registry entry so a later mode change cannot
 * resurrect protection the user turned off. Non-http(s) pages (chrome://,
 * about:, extension pages) cannot host the guard; the armed record is kept
 * so navigating back to a web page re-arms.
 */
export function decideGuardRearm(input: {
  armed: GuardArmedRecord | null;
  mode: ProtectionMode;
  status: string | undefined;
  url: string | undefined | null;
}): GuardRearmDecision {
  if (input.status !== "loading" && input.status !== "complete") return "not-a-navigation";
  if (!input.armed) return "not-armed";
  if (input.mode === "off") return "mode-off";
  if (guardableOrigin(input.url) === null) return "not-guardable";
  return "rearm";
}
