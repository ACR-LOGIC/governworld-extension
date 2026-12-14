// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

/**
 * The single implementation of shadow-root access.
 *
 * Chromium extensions can read *closed* shadow roots through
 * `chrome.dom.openOrClosedShadowRoot`, which is the only way to see inside a
 * web component that called `attachShadow({ mode: "closed" })`. Everywhere
 * else `element.shadowRoot` returns null for those, so the closed content is
 * invisible rather than merely absent.
 *
 * This was duplicated inline in extract.ts, canonical.ts (twice) and
 * pageInventory.ts. Each copy was a chance to drift — a copy that dropped the
 * try/catch throws on an element that cannot host a shadow root, and a copy
 * that forgot the Chromium branch silently scans half the page. This module
 * imports nothing so it stays usable from any context, including the unit
 * tests, where `chrome.dom` does not exist.
 */

/**
 * Same-realm closed-shadow tracker for unit tests and extension-page fixtures.
 *
 * IMPORTANT: Content scripts execute in an isolated JS world with their own
 * `Element.prototype`, separate from the host web page's main world. This hook
 * therefore CANNOT observe `element.attachShadow({ mode: "closed" })` calls
 * executed by live web-page scripts — on live pages, closed shadow roots are
 * accessed exclusively via `chrome.dom.openOrClosedShadowRoot` in Chromium
 * (and remain undetectable/unreadable on Firefox and Safari). Do not treat
 * `isRecordedClosedShadowHost()` as a live-page closed-shadow detector.
 */
const closedShadowHosts = new WeakSet<Element>();
let attachShadowHooked = false;

export function hasClosedShadowCapability(): boolean {
  try {
    const chromeApi = (globalThis as unknown as {
      chrome?: { dom?: { openOrClosedShadowRoot?: (el: HTMLElement) => ShadowRoot | null } };
    }).chrome;
    return typeof chromeApi?.dom?.openOrClosedShadowRoot === "function";
  } catch {
    return false;
  }
}

function ensureAttachShadowHook(): void {
  if (attachShadowHooked || hasClosedShadowCapability()) return;
  attachShadowHooked = true;
  if (typeof Element !== "undefined" && typeof Element.prototype?.attachShadow === "function") {
    const orig = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
      if (init && init.mode === "closed") {
        closedShadowHosts.add(this);
      }
      return orig.call(this, init);
    };
  }
}

ensureAttachShadowHook();

/**
 * Test / same-realm helper only: returns true only for closed shadow hosts
 * created within the current JS realm (e.g. unit tests where `chrome.dom` is
 * absent). Always returns false for host-page scripts running in the main world.
 */
export function isRecordedClosedShadowHost(element: Element): boolean {
  return closedShadowHosts.has(element);
}

/**
 * Returns the shadow root hosted by `element`, preferring the Chromium
 * extension API so closed roots are included. Returns null when the element
 * hosts no root, or when the API is unavailable (Firefox, unit tests).
 */
export function getAccessibleShadowRoot(element: Element): ShadowRoot | null {
  ensureAttachShadowHook();
  try {
    // chrome.dom is Chromium-only and absent from unit-test environments.
    const chromeApi = (globalThis as unknown as {
      chrome?: { dom?: { openOrClosedShadowRoot?: (el: HTMLElement) => ShadowRoot | null } };
    }).chrome;
    const root = chromeApi?.dom?.openOrClosedShadowRoot?.(element as HTMLElement);
    if (root) return root;
  } catch {
    // Not an extension context, or the element cannot host a root.
  }
  return element.shadowRoot ?? null;
}