// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  evaluateProfilesForScan,
  resolveDocumentProfilePromptChoice,
  selectableProfilesForDocumentPrompt,
  type CustomNameProfile,
} from "../src/shared/nameProfiles.js";
import { UI_TRANSLATIONS, SUPPORTED_LANGUAGES } from "../src/shared/i18n.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(extRoot, p), "utf8");

function profile(over: Partial<CustomNameProfile>): CustomNameProfile {
  return {
    id: "p1",
    name: "Client A",
    mode: "only-if-selected",
    schedule: null,
    entries: [{ value: "Jane Doe", type: "name", action: "redact" }],
    enabled: true,
    ...over,
  };
}

describe("V6: explicit redaction-profile prompt on document open", () => {
  it("offers only enabled, non-empty, only-if-selected profiles", () => {
    const offered = selectableProfilesForDocumentPrompt([
      profile({ id: "offered" }),
      profile({ id: "always", mode: "always" }),
      profile({ id: "disabled", enabled: false }),
      profile({ id: "empty", entries: [] }),
      profile({ id: "first", mode: "first" }),
    ]);
    expect(offered.map((p) => p.id)).toEqual(["offered"]);
  });

  it("the prompt choice drives which profile the document scan runs", () => {
    const profiles = [profile({ id: "client-a" }), profile({ id: "client-b", name: "Client B" })];
    const selectableIds = selectableProfilesForDocumentPrompt(profiles).map((p) => p.id);
    const ctx = { scanNumber: 1, documentKind: "pdf" as const };

    const chosen = resolveDocumentProfilePromptChoice(["client-b"], selectableIds);
    expect(
      evaluateProfilesForScan(profiles, { ...ctx, selectedProfileIds: chosen }).activeProfiles.map(
        (p) => p.id
      )
    ).toEqual(["client-b"]);

    // Explicit "no profile — default scan" runs neither selectable profile.
    const none = resolveDocumentProfilePromptChoice([], selectableIds, ["client-a"]);
    expect(none).toEqual([]);
    expect(
      evaluateProfilesForScan(profiles, { ...ctx, selectedProfileIds: none }).activeProfiles
    ).toEqual([]);
  });

  it("dismissing never blocks and keeps the current selection; stale ids are dropped", () => {
    expect(resolveDocumentProfilePromptChoice(null, ["a", "b"], ["b", "gone"])).toEqual(["b"]);
    expect(resolveDocumentProfilePromptChoice(["gone", "a", "a"], ["a"])).toEqual(["a"]);
    expect(resolveDocumentProfilePromptChoice(null, ["a"])).toEqual([]);
  });

  it("both surfaces carry the prompt dialog with use / none / dismiss actions", () => {
    for (const page of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = read(page);
      expect(html, page).toContain('id="doc-profile-prompt-dialog"');
      expect(html, page).toContain('id="doc-profile-prompt-options"');
      expect(html, page).toContain('id="doc-profile-prompt-use-btn"');
      expect(html, page).toContain('id="doc-profile-prompt-none-btn"');
      expect(html, page).toContain('id="doc-profile-prompt-dismiss-btn"');
      expect(html, page).toContain("No profile — default scan");
    }
  });

  it("popup asks on document open (count result) and passes the answer to the preview scan", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain("promptForDocumentProfile");
    // Asked between the page count and the first preview scan.
    const countIdx = popup.indexOf('message.type === "POPUP_DOC_COUNT_RESULT"');
    const promptIdx = popup.indexOf("promptForDocumentProfile(() =>", countIdx);
    const previewIdx = popup.indexOf("startPreview(0, total)", countIdx);
    expect(countIdx).toBeGreaterThan(-1);
    expect(promptIdx).toBeGreaterThan(countIdx);
    expect(previewIdx).toBeGreaterThan(promptIdx);
    // The answer, not just the Protection-tab bar, feeds POPUP_DOC_PREVIEW.
    expect(popup).toContain("docProfilePromptChoice ?? getSelectedProfileIdsFromBar()");
    // Dismiss and Escape both resolve instead of blocking.
    expect(popup).toContain("dismissBtn.onclick = () => answer(null)");
    expect(popup).toContain("dialog.oncancel = () => answer(null)");
    expect(popup).toContain("noneBtn.onclick = () => answer([])");
  });

  it("prompt strings exist in every locale", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const key of [
        "doc_profile_prompt_title",
        "doc_profile_prompt_desc",
        "doc_profile_prompt_include",
        "doc_profile_prompt_use_btn",
        "doc_profile_prompt_none_btn",
        "doc_profile_prompt_dismiss_btn",
      ]) {
        expect(UI_TRANSLATIONS[code][key], `${code}:${key}`).toBeTruthy();
      }
    }
  });
});
