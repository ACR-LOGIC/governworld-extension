// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Login-mode indicator contract shared by the content script, the service
 * worker, and the popup (B2). One definition so the in-page pill, the
 * toolbar badge/title, and the popup banner cannot drift into different
 * claims about what is allowed on a sign-in page.
 */

/** Plain-language statement shown wherever login mode is indicated. */
export const LOGIN_MODE_INDICATOR_TEXT =
  "Sign-in page — your email is allowed here. Other sensitive data is still blocked.";

/**
 * Toolbar badge text for login mode. Badge space holds only a few
 * characters, so it carries a check mark and the plain sentence lives in
 * the badge title (hover) and the popup banner — never an unexplained
 * abbreviation like the old "LOG".
 */
export const LOGIN_MODE_BADGE_TEXT = "✓";

/** Default toolbar title from the manifest, restored when login mode ends. */
export const DEFAULT_ACTION_TITLE = "Scan page for sensitive data";

/** chrome.storage.session key prefix: per-tab login-mode flag for the popup. */
export const LOGIN_MODE_SESSION_PREFIX = "loginMode:";

export function loginModeSessionKey(tabId: number): string {
  return `${LOGIN_MODE_SESSION_PREFIX}${tabId}`;
}
