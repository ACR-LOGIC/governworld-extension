// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Item 8 UX-blocker helpers: pure, testable decisions behind the popup fixes.
 * The popup controller owns DOM wiring; every "should this control exist /
 * may the user advance / what copy applies" decision lives here so it can be
 * verified without a browser.
 */

/** What is about to leave the extension, for context-appropriate verify copy. */
export type ExportKind =
  | "document"
  | "findings"
  | "copy"
  | "rules"
  | "policies"
  | "audit";

/** i18n key for the verify-dialog body that matches the actual export. */
export function verifyDescKey(kind: ExportKind): string {
  switch (kind) {
    case "document":
      return "verify_desc_document";
    case "findings":
      return "verify_desc_findings";
    case "copy":
      return "verify_desc_copy";
    case "rules":
      return "verify_desc_rules";
    case "policies":
      return "verify_desc_policies";
    case "audit":
      return "verify_desc_audit";
  }
}

/**
 * Open a <dialog> as a modal without ever throwing InvalidStateError into a
 * caller that would silently abandon an export. Returns false when the
 * dialog is missing, already open, or the platform refuses — callers must
 * surface that instead of proceeding or dying silently.
 */
export function openDialogSafely(
  dialog: { open?: boolean; showModal?: () => void } | null | undefined
): boolean {
  if (!dialog || typeof dialog.showModal !== "function") return false;
  if (dialog.open) return false;
  try {
    dialog.showModal();
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the current tab is invisible to the extension: nothing is
 * pinned and no scannable tab can be listed. In the side panel this is the
 * normal state until the user clicks the toolbar icon on that tab (which
 * grants activeTab) or grants site access — it does NOT mean the page is
 * not a standard web page.
 */
export function isCurrentTabInvisible(
  pinnedTabId: number | null | undefined,
  availableTabCount: number
): boolean {
  return (pinnedTabId === null || pinnedTabId === undefined) && availableTabCount === 0;
}

/** Sign Out exists only for a signed-in/linked account — never for local-only. */
export function signOutVisible(connected: boolean): boolean {
  return connected === true;
}

export interface BillingVisibility {
  /** Buy / Manage billing buttons (reachable, not buried in hidden org settings). */
  purchase: boolean;
  portal: boolean;
  /** Extension Manager console + billing links. */
  consoleLinks: boolean;
}

/**
 * Billing affordances exist exactly when applicable: a linked account can
 * always reach Buy/Manage (including a linked non-admin, who previously
 * could not because the buttons sat inside hidden org settings), and the
 * console links appear only once paired/linked — never for unpaired local
 * users who have no console account.
 */
export function billingVisibility(input: {
  connected: boolean;
  paired: boolean;
}): BillingVisibility {
  const linked = input.connected === true || input.paired === true;
  return { purchase: linked, portal: linked, consoleLinks: linked };
}

export type WizardPatternProblem = "empty" | "invalid" | "no-match" | null;

/**
 * Gate for wizard Step 3 → 4: the pattern must be non-empty, compile, and
 * match at least once in the test sample (when a sample is present).
 * An empty/stale/invalid/zero-match pattern must not advance.
 */
export function wizardPatternProblem(
  pattern: string,
  sampleText: string
): WizardPatternProblem {
  const trimmed = pattern.trim();
  if (!trimmed) return "empty";
  let regex: RegExp;
  try {
    // User-authored wizard pattern, validated locally; never executed on page data here.
    // eslint-disable-next-line security/detect-non-literal-regexp
    regex = new RegExp(trimmed, "gi");
  } catch {
    return "invalid";
  }
  if (sampleText.trim().length > 0 && !regex.test(sampleText)) return "no-match";
  return null;
}

/** Gate for wizard Step 2 → 3: a real, selected proposal must exist. */
export function canAdvanceFromProposals(
  proposalCount: number,
  selectedIndex: number
): boolean {
  return (
    proposalCount > 0 &&
    Number.isInteger(selectedIndex) &&
    selectedIndex >= 0 &&
    selectedIndex < proposalCount
  );
}

/**
 * Honest example-count guidance: one example can analyze, two or more make
 * a better pattern. Returns the i18n key to show, or null when satisfied.
 */
export function wizardExamplesHintKey(positiveCount: number): string | null {
  if (positiveCount <= 0) return "wizard_need_positive";
  if (positiveCount === 1) return "wizard_one_example_hint";
  return null;
}

/** Honest proposal heading: singular when there is exactly one proposal. */
export function wizardProposalHeadingKey(proposalCount: number): string {
  if (proposalCount <= 0) return "wizard_no_proposals";
  if (proposalCount === 1) return "wizard_single_proposal";
  return "wizard_pick_proposal";
}

export interface SettingsControlRef {
  pageId: string;
  controlId: string;
  label: string;
}

/**
 * Settings search that locates controls, not just sections: returns every
 * control whose label contains the query (case-insensitive), so the UI can
 * open the owning page and highlight the control itself.
 */
export function findSettingsControlMatches(
  controls: readonly SettingsControlRef[],
  query: string
): SettingsControlRef[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return controls.filter((c) => c.label.toLowerCase().includes(q));
}
