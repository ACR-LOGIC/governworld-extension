// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Item 8 UX blockers: pinning/Always-On contradiction, verify-modal defects,
 * dead controls, wizard dead ends, Spanish residue + settings search.
 * Community residue is FLAG ONLY (see last test) — no product decision here.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
} from "../src/popup/uxBlockers.js";
import { UI_TRANSLATIONS, t } from "../src/shared/i18n.js";
import { normalizeRedactionOptions } from "../src/shared/messages.js";
import { renderPopupHtml } from "./helpers/shell-html.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const norm = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const popupTs = norm("src/popup/popup.ts") + "\n" + norm("src/popup/settingsPage.ts");
const popupHtml = renderPopupHtml().replace(/\r\n/g, "\n");
const workerTs = norm("src/service-worker/index.ts");
const LOCALES = ["en", "es", "fr", "de", "ja", "pt", "zh"] as const;

describe("Item 8.1 pinning / Always-On", () => {
  it("invisible tab is diagnosed as invisibility, with grant path in both modes", () => {
    expect(isCurrentTabInvisible(null, 0)).toBe(true);
    expect(isCurrentTabInvisible(null, 2)).toBe(false);
    expect(isCurrentTabInvisible(7, 0)).toBe(false);
    expect(popupHtml).toContain('id="pin-grant-access-btn"');
    expect(popupTs).toContain('t(currentLang, "pin_invisible_explain")');
    // Settings grant button: hidden only when off or already granted.
    expect(popupTs).toContain('grantBtn.hidden = effective.mode === "off" || capability.siteAccessGranted');
    // Banner/tile honesty: waiting state never claims always-on.
    expect(popupTs).toContain('state === "always-on-waiting-access"');
    expect(t("en", "protection_state_waiting")).not.toContain("always on, all sites");
  });

  it("failed pin keeps the existing pin and gives the correct diagnosis", () => {
    expect(workerTs).toContain('code: "TAB_NOT_VISIBLE"');
    expect(workerTs).toContain("Your previous pinned tab was kept");
    expect(workerTs).toContain("Click the GovernWorld toolbar icon");
    expect(workerTs).not.toContain("No scannable tab is active");
    // Neither failure branch overwrites the pin with unpinned anymore.
    const pinHandler = workerTs.slice(
      workerTs.indexOf("async function handlePopupPinTab"),
      workerTs.indexOf("export async function handlePopupScan")
    );
    expect(pinHandler.match(/status: "unpinned"/g)).toHaveLength(1); // explicit unpin only
  });
});

describe("Item 8.2 verify modal", () => {
  it("copy is context-appropriate per export kind, in all 7 locales", () => {
    const kinds = ["document", "findings", "copy", "rules", "policies", "audit"] as const;
    const descs = kinds.map((k) => t("en", verifyDescKey(k)));
    expect(new Set(descs).size).toBe(kinds.length);
    expect(t("en", verifyDescKey("findings"))).toContain("findings list");
    expect(t("en", verifyDescKey("audit"))).toContain("audit log");
    expect(t("en", verifyDescKey("document"))).toContain("manual black box");
    expect(t("en", "verify_cancel_export")).toBe("Cancel export");
    for (const loc of LOCALES) {
      for (const k of kinds) expect(UI_TRANSLATIONS[loc][verifyDescKey(k)]).toBeTruthy();
    }
  });

  it("open-guard never throws and reports refusal", () => {
    expect(openDialogSafely(null)).toBe(false);
    expect(openDialogSafely({ open: true, showModal: () => undefined })).toBe(false);
    expect(
      openDialogSafely({
        open: false,
        showModal: () => {
          throw new Error("InvalidStateError");
        },
      })
    ).toBe(false);
    let opened = false;
    expect(openDialogSafely({ open: false, showModal: () => (opened = true) })).toBe(true);
    expect(opened).toBe(true);
    // Listener cleanup + surfaced failure, no silent export death.
    expect(popupTs).toContain("removeEventListener");
    expect(popupTs).toContain('t(currentLang, "verify_failed")');
  });

  it("document verify is after generation, before export; single modal per decision", () => {
    expect(normalizeRedactionOptions({ deferDownload: true })?.deferDownload).toBe(true);
    expect(popupTs).toContain("deferDownload: true");
    expect(popupTs).toContain("message.downloadDeferred && message.pendingCopyId");
    // Copy no longer stacks copy-dialog under verify.
    expect(popupTs).not.toContain("copyDialog?.showModal()");
    // Auto-copy (standing opt-in) no longer modals every Apply.
    const applyBlock = popupTs.slice(popupTs.indexOf("current.autoCopySanitized"));
    expect(applyBlock.slice(0, 600)).not.toContain("requestExportVerification");
  });
});

describe("Item 8.3 dead controls", () => {
  it("Sign Out only when signed in/linked, with confirmation + feedback", () => {
    expect(signOutVisible(false)).toBe(false);
    expect(signOutVisible(true)).toBe(true);
    expect(popupTs).toContain("profileSignoutBtn.hidden = !signOutVisible(connected)");
    expect(popupTs).toContain('requestConfirmAction(t(currentLang, "signout_confirm"))');
    expect(popupTs).toContain('t(currentLang, "signout_done")');
    expect(popupTs).toContain('t(currentLang, "signout_failed")');
  });

  it("popover destinations are distinct; billing reachable exactly when applicable", () => {
    expect(popupTs).toContain('switchSettingsPage("protection")');
    expect(billingVisibility({ connected: false, paired: false })).toEqual({
      purchase: false,
      portal: false,
      consoleLinks: false,
    });
    // Linked non-admin: billing reachable (buttons live outside org settings).
    expect(billingVisibility({ connected: true, paired: false }).purchase).toBe(true);
    expect(billingVisibility({ connected: false, paired: true }).consoleLinks).toBe(true);
    const orgSettings = popupHtml.slice(popupHtml.indexOf('id="org-settings"'));
    expect(orgSettings.slice(0, orgSettings.indexOf('id="org-settings-wall"'))).not.toContain(
      "account-purchase-btn"
    );
    expect(popupHtml).toContain('<a id="office-console-link" hidden');
  });
});

describe("Item 8.4 wizard dead ends", () => {
  it("Next is gated on valid state", () => {
    expect(canAdvanceFromProposals(0, 0)).toBe(false);
    expect(canAdvanceFromProposals(1, 0)).toBe(true);
    expect(canAdvanceFromProposals(2, 5)).toBe(false);
    expect(wizardPatternProblem("", "x")).toBe("empty");
    expect(wizardPatternProblem("[", "x")).toBe("invalid");
    expect(wizardPatternProblem("CUST-\\d+", "nothing here")).toBe("no-match");
    expect(wizardPatternProblem("CUST-\\d+", "CUST-123")).toBeNull();
  });

  it("honest guidance, pending/error states, awaited save, explained handoff", () => {
    expect(wizardExamplesHintKey(0)).toBe("wizard_need_positive");
    expect(wizardExamplesHintKey(1)).toBe("wizard_one_example_hint");
    expect(wizardExamplesHintKey(2)).toBeNull();
    expect(wizardProposalHeadingKey(1)).toBe("wizard_single_proposal");
    expect(wizardProposalHeadingKey(3)).toBe("wizard_pick_proposal");
    expect(popupTs).toContain("setWizardAnalyzePending(true)");
    expect(popupTs).toContain('t(currentLang, "wizard_analyze_failed")');
    expect(popupTs).toContain("await chrome.runtime.sendMessage({\n        type: \"POPUP_CUSTOM_PATTERN_SAVE\"");
    expect(popupTs).toContain('t(currentLang, "wizard_save_failed")');
    expect(popupTs).toContain('requestConfirmAction(t(currentLang, "wizard_import_handoff"))');
  });
});

describe("Item 8.5 Spanish residue + settings search", () => {
  it("residue keys: Spanish complete, other locales counted English fallback", () => {
    const residueKeys = Object.keys(UI_TRANSLATIONS.en).filter((k) => k.startsWith("residue_"));
    // 290 after removing residue_253 ("Checking signed community feeds…"), unreferenced since community packs were removed.
    expect(residueKeys.length).toBe(290);
    for (const k of residueKeys) {
      expect(UI_TRANSLATIONS.es[k], `es missing ${k}`).toBeTruthy();
      for (const loc of ["fr", "de", "ja", "pt", "zh"] as const) {
        // Explicit fallback: identical to English until translated.
        expect(UI_TRANSLATIONS[loc][k]).toBe(UI_TRANSLATIONS.en[k]);
      }
    }
    const esDifferent = residueKeys.filter((k) => UI_TRANSLATIONS.es[k] !== UI_TRANSLATIONS.en[k]);
    // All but brand/language-name keys actually translate.
    expect(esDifferent.length).toBeGreaterThanOrEqual(280); // was >280 of 291 before residue_253 removal
    // No unkeyed visible leaf text remains beyond brands/dynamic counters.
    expect(popupHtml).toContain('data-i18n="residue_000"');
    expect(t("es", "residue_003")).toBe("Buscar nombres");
  });

  it("settings search locates and highlights controls, with no 335 claim", () => {
    const matches = findSettingsControlMatches(
      [
        { pageId: "protection", controlId: "paste-guard-toggle", label: "Paste Shield" },
        { pageId: "profile", controlId: "account-email", label: "Account" },
      ],
      "paste"
    );
    expect(matches).toEqual([
      { pageId: "protection", controlId: "paste-guard-toggle", label: "Paste Shield" },
    ]);
    expect(findSettingsControlMatches([], "x")).toEqual([]);
    expect(popupTs).toContain("settings-search-highlight");
    expect(popupTs).not.toContain("335");
    expect(popupHtml).not.toContain("335");
  });
});

describe("Item 8.6 community residue — REMOVED", () => {
  it("community rule pack UI entirely removed from popup HTML", () => {
    expect(popupHtml).not.toContain("not active in this release");
    expect(popupHtml).not.toContain("Signed Community Rule Pack Feeds");
    expect(popupHtml).not.toContain("community-sources-accordion");
    expect(popupHtml).not.toContain("Check for Updates");
    expect(popupHtml).not.toContain('id="guide-contributions"');
  });
});
