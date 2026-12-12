// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Three-dot (⋯) menu on a finding, shared by every findings list in the
 * popup/sidepanel and the full-screen document review: page scan findings,
 * document findings, and the Scan-for-Names / Scan-for-Medical candidate
 * lists. The paste-shield dialog carries its own lean copy of this menu
 * (content-bundle size gate); both write through the same shared modules.
 *
 * Two actions:
 *  - "Add to profile": pick one of the user's custom profiles; the finding's
 *    value is added to it so future runs that include the profile catch it.
 *    With no profiles, the menu says so plainly and offers the create path.
 *  - "Never block": a deterministic exception rule — scope (this page /
 *    document only, or in general), match (just this value, or any future
 *    value of this category), and a justification. Page-tied justifications
 *    (email login page, safe page) force the page scope so the place is
 *    always saved; nothing is guessed and nothing saves silently.
 *
 * The raw value is fetched lazily through `getValue` only when the user
 * picks an action that needs it, from wherever the value still lives
 * (content script session, offscreen document session, or the candidate
 * itself). Findings themselves only ever carry masked previews.
 */

import {
  addFindingException,
  buildFindingExceptionRule,
  justificationRequiresPage,
  EXCEPTION_JUSTIFICATIONS,
  type ExceptionJustification,
  type ExceptionMatch,
  type ExceptionScope,
} from "../shared/findingExceptions.js";
import {
  addValueToProfile,
  loadCustomNameProfiles,
  saveCustomNameProfiles,
} from "../shared/nameProfiles.js";
import { getCategoryLabel, t, type LanguageCode } from "../shared/i18n.js";
import type { FindingCategory } from "../shared/types.js";

export interface FindingMenuOptions {
  lang: LanguageCode;
  category: FindingCategory;
  /** Masked preview, shown in the exact-value choice and stored on the rule. */
  preview: string;
  surface: "page" | "document";
  /** Page key (origin+pathname) or document key; null when unidentifiable. */
  scopeKey: string | null;
  getValue: () => Promise<string | null>;
  onStatus: (message: string, isError?: boolean) => void;
  onCreateProfile: () => void;
  /** Called after a Never block rule saves, so the surface can unselect/disclose. */
  onRuleSaved?: () => void;
}

let menuSeq = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createFindingMenu(opts: FindingMenuOptions): HTMLElement {
  const lang = opts.lang;
  const wrap = el("span", "finding-menu");
  const button = el("button", "finding-menu__btn", "⋯");
  button.type = "button";
  button.setAttribute("aria-label", t(lang, "finding_menu_label"));
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  const panelId = `finding-menu-panel-${++menuSeq}`;
  button.setAttribute("aria-controls", panelId);

  const panel = el("div", "finding-menu__panel");
  panel.id = panelId;
  panel.hidden = true;

  const status = el("p", "finding-menu__status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const showStatus = (message: string, isError = false): void => {
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle("finding-menu__status--error", isError);
    opts.onStatus(message, isError);
  };

  const close = (refocus = false): void => {
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  };

  // ---- Add to profile section ----
  const profileSection = el("div", "finding-menu__section");
  profileSection.hidden = true;
  const renderProfiles = async (): Promise<void> => {
    profileSection.replaceChildren();
    const profiles = await loadCustomNameProfiles();
    if (profiles.length === 0) {
      profileSection.append(el("p", "finding-menu__note", t(lang, "finding_menu_no_profiles")));
      const createBtn = el("button", "finding-menu__item", t(lang, "finding_menu_create_profile"));
      createBtn.type = "button";
      createBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        close();
        opts.onCreateProfile();
      });
      profileSection.append(createBtn);
      return;
    }
    for (const profile of profiles) {
      const item = el(
        "button",
        "finding-menu__item",
        `${profile.name} (${profile.mode})${profile.enabled ? "" : " · off"}`
      );
      item.type = "button";
      item.addEventListener("click", (e) => {
        e.stopPropagation();
        void (async () => {
          try {
            const value = await opts.getValue();
            if (!value) {
              showStatus(t(lang, "finding_value_unavailable"), true);
              return;
            }
            const result = addValueToProfile(profiles, profile.id, value, opts.category);
            if (result.added) await saveCustomNameProfiles(result.profiles);
            showStatus(
              t(lang, result.added ? "finding_added_profile" : "finding_already_profile", {
                name: result.profileName,
              })
            );
            close();
          } catch (err) {
            showStatus(err instanceof Error ? err.message : String(err), true);
          }
        })();
      });
      profileSection.append(item);
    }
  };

  // ---- Never block section ----
  const neverSection = el("div", "finding-menu__section");
  neverSection.hidden = true;
  const radioName = `finding-menu-${menuSeq}`;
  const mkRadio = (
    name: string,
    value: string,
    labelText: string,
    checked: boolean,
    disabled = false
  ): { label: HTMLLabelElement; input: HTMLInputElement } => {
    const label = el("label", "finding-menu__radio");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.checked = checked;
    input.disabled = disabled;
    const span = el("span", undefined, labelText);
    label.append(input, span);
    return { label, input };
  };

  const categoryLabel = getCategoryLabel(lang, opts.category);
  const scopePage = mkRadio(
    `${radioName}-scope`,
    "page",
    t(lang, opts.surface === "document" ? "never_block_scope_document" : "never_block_scope_page"),
    opts.scopeKey !== null,
    opts.scopeKey === null
  );
  const scopeGeneral = mkRadio(
    `${radioName}-scope`,
    "general",
    t(lang, "never_block_scope_general"),
    opts.scopeKey === null
  );
  const matchValue = mkRadio(
    `${radioName}-match`,
    "value",
    t(lang, "never_block_match_value", { preview: opts.preview }),
    true
  );
  const matchCategory = mkRadio(`${radioName}-match`, "category", "", false);
  const refreshMatchCategoryLabel = (): void => {
    const span = matchCategory.label.querySelector("span");
    if (span) {
      span.textContent = t(
        lang,
        scopePage.input.checked
          ? "never_block_match_category_page"
          : "never_block_match_category_general",
        { category: categoryLabel }
      );
    }
  };
  scopePage.input.addEventListener("change", refreshMatchCategoryLabel);
  scopeGeneral.input.addEventListener("change", refreshMatchCategoryLabel);
  refreshMatchCategoryLabel();

  const justificationLabel = el("label", "finding-menu__field");
  justificationLabel.append(el("span", undefined, t(lang, "never_block_justification")));
  const justificationSelect = document.createElement("select");
  justificationSelect.className = "finding-menu__select";
  for (const justification of EXCEPTION_JUSTIFICATIONS) {
    const option = document.createElement("option");
    option.value = justification;
    option.textContent = t(lang, `just_${justification.replace(/-/g, "_")}`);
    justificationSelect.append(option);
  }
  justificationLabel.append(justificationSelect);
  const refreshJustificationScope = (): void => {
    const tied = justificationRequiresPage(justificationSelect.value as ExceptionJustification);
    // A page-tied justification saves the page: force page scope, and never
    // let the user pick "in general" under it (that would guess the place).
    scopeGeneral.input.disabled = tied;
    if (tied && opts.scopeKey !== null) {
      scopePage.input.checked = true;
      refreshMatchCategoryLabel();
    }
  };
  justificationSelect.addEventListener("change", refreshJustificationScope);

  const noteLabel = el("label", "finding-menu__field");
  noteLabel.append(el("span", undefined, t(lang, "never_block_note_label")));
  const noteInput = document.createElement("input");
  noteInput.type = "text";
  noteInput.className = "finding-menu__input";
  noteInput.maxLength = 200;
  noteLabel.append(noteInput);

  const saveBtn = el("button", "finding-menu__save", t(lang, "never_block_save"));
  saveBtn.type = "button";
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void (async () => {
      try {
        const scope: ExceptionScope = scopePage.input.checked ? "page" : "general";
        const match: ExceptionMatch = matchValue.input.checked ? "value" : "category";
        const value = match === "value" ? await opts.getValue() : undefined;
        if (match === "value" && !value) {
          showStatus(t(lang, "finding_value_unavailable"), true);
          return;
        }
        const rule = buildFindingExceptionRule({
          scope,
          scopeKey: opts.scopeKey,
          category: opts.category,
          match,
          value: value ?? undefined,
          valuePreview: opts.preview,
          justification: justificationSelect.value as ExceptionJustification,
          note: noteInput.value,
        });
        const { added } = await addFindingException(rule);
        showStatus(t(lang, added ? "never_block_saved" : "never_block_saved_existing"));
        opts.onRuleSaved?.();
        close();
      } catch (err) {
        showStatus(err instanceof Error ? err.message : String(err), true);
      }
    })();
  });
  const cancelBtn = el("button", "finding-menu__item", t(lang, "never_block_cancel"));
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close(true);
  });

  neverSection.append(
    el("strong", "finding-menu__title", t(lang, "never_block_title")),
    scopePage.label,
    scopeGeneral.label,
    matchValue.label,
    matchCategory.label,
    justificationLabel,
    noteLabel,
    saveBtn,
    cancelBtn
  );

  // ---- Top-level menu items ----
  const addProfileBtn = el("button", "finding-menu__item", t(lang, "finding_menu_add_profile"));
  addProfileBtn.type = "button";
  addProfileBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    neverSection.hidden = true;
    profileSection.hidden = false;
    void renderProfiles();
  });
  const neverBlockBtn = el("button", "finding-menu__item", t(lang, "finding_menu_never_block"));
  neverBlockBtn.type = "button";
  neverBlockBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    profileSection.hidden = true;
    neverSection.hidden = false;
    refreshJustificationScope();
  });

  panel.append(addProfileBtn, neverBlockBtn, profileSection, neverSection, status);

  button.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = panel.hidden;
    // One open menu at a time across the list.
    for (const other of Array.from(document.querySelectorAll<HTMLElement>(".finding-menu__panel"))) {
      if (other !== panel) other.hidden = true;
    }
    for (const other of Array.from(document.querySelectorAll<HTMLElement>(".finding-menu__btn"))) {
      if (other !== button) other.setAttribute("aria-expanded", "false");
    }
    panel.hidden = !opening;
    button.setAttribute("aria-expanded", opening ? "true" : "false");
    if (opening) addProfileBtn.focus();
  });
  wrap.addEventListener("click", (e) => e.stopPropagation());
  wrap.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape" && !panel.hidden) {
      e.preventDefault();
      close(true);
    }
  });
  document.addEventListener("click", (e) => {
    if (!panel.hidden && !wrap.contains(e.target as Node)) close();
  });

  wrap.append(button, panel);
  return wrap;
}
