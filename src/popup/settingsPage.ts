// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
//
// Settings as its own clear page/view wiring, split out of popup.ts:
// section navigation, settings search (sections + individual controls),
// back button, and coverage-details entry. Behavior preserved verbatim;
// popup.ts owns tab switching and passes callbacks in. No theme/colors.

import { findSettingsControlMatches } from "./uxBlockers.js";
import { markActionButton } from "../ui/findings.js";

export interface SettingsPageController {
  switchSettingsPage: (pageId: string, scrollIntoView?: boolean) => void;
}

export function initSettingsPage(opts: {
  onBack: () => void;
  onOpenSettings: () => void;
}): SettingsPageController {
  const settingsNavBtns = document.querySelectorAll<HTMLButtonElement>(".settings-nav-btn");
  const settingsPages = document.querySelectorAll<HTMLElement>(".settings-page");

  function switchSettingsPage(pageId: string, scrollIntoView = false): void {
    let activePage: HTMLElement | null = null;
    settingsNavBtns.forEach((btn) => {
      const isActive = btn.dataset.settingsPage === pageId;
      btn.classList.toggle("settings-nav-btn--active", isActive);
      if (isActive) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    settingsPages.forEach((page) => {
      const isActive = page.dataset.settingsPage === pageId;
      page.hidden = !isActive;
      page.classList.toggle("settings-page--active", isActive);
      if (isActive) activePage = page;
    });
    if (scrollIntoView && activePage) {
      const target = activePage as HTMLElement;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      const heading = target.querySelector<HTMLElement>("h3, h2");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }
  }

  switchSettingsPage("profile");

  settingsNavBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const pageId = btn.dataset.settingsPage;
      if (pageId) switchSettingsPage(pageId, true);
    });
  });

  // Settings search: filter the section list by the text inside each
  // settings page, so a setting can be found by name without opening
  // every section. Clearing the search restores the full list.
  const settingsSearchInput = document.getElementById("settings-search-input") as HTMLInputElement | null;
  const settingsSearchEmpty = document.getElementById("settings-search-empty") as HTMLElement | null;
  const settingsSearchResults = document.getElementById("settings-search-results") as HTMLElement | null;
  // Search locates individual controls, not only the section list.
  const collectSettingsControls = (): Array<{ pageId: string; controlId: string; label: string }> => {
    const refs: Array<{ pageId: string; controlId: string; label: string }> = [];
    settingsPages.forEach((page) => {
      const pageId = page.dataset.settingsPage ?? "";
      page
        .querySelectorAll<HTMLElement>("label, button, summary, h3, h4, select, input, textarea")
        .forEach((el) => {
          const label = (el.textContent ?? "").trim().replace(/\s+/g, " ");
          if (!label || label.length > 120) return;
          const controlId =
            el.id ||
            (el as HTMLLabelElement).htmlFor ||
            el.querySelector<HTMLElement>("[id]")?.id ||
            "";
          if (!controlId) return;
          refs.push({ pageId, controlId, label });
        });
    });
    return refs;
  };
  settingsSearchInput?.addEventListener("input", () => {
    const query = settingsSearchInput.value.trim().toLowerCase();
    let anyVisible = false;
    settingsNavBtns.forEach((btn) => {
      const pageId = btn.dataset.settingsPage;
      const page = pageId
        ? Array.from(settingsPages).find((el) => el.dataset.settingsPage === pageId) ?? null
        : null;
      const haystack = `${btn.textContent ?? ""} ${page?.textContent ?? ""}`.toLowerCase();
      const visible = query.length === 0 || haystack.includes(query);
      btn.hidden = !visible;
      if (visible) anyVisible = true;
    });
    const matches = findSettingsControlMatches(collectSettingsControls(), query).slice(0, 12);
    if (settingsSearchResults) {
      settingsSearchResults.replaceChildren();
      for (const match of matches) {
        const btn = document.createElement("button");
        btn.className = "btn btn--ghost btn--sm settings-search-result";
        btn.textContent = match.label;
        markActionButton(btn, match.label);
        btn.dataset.pageId = match.pageId;
        btn.dataset.controlId = match.controlId;
        btn.addEventListener("click", () => {
          switchSettingsPage(match.pageId);
          const target = document.getElementById(match.controlId) as HTMLElement | null;
          if (!target) return;
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          target.classList.add("settings-search-highlight");
          setTimeout(() => target.classList.remove("settings-search-highlight"), 2400);
          if (typeof target.focus === "function") target.focus({ preventScroll: true });
        });
        settingsSearchResults.appendChild(btn);
      }
    }
    if (settingsSearchEmpty) {
      settingsSearchEmpty.hidden = query.length === 0 || anyVisible || matches.length > 0;
    }
  });

  document.getElementById("settings-back-btn")?.addEventListener("click", opts.onBack);

  const coverageDetailsBtn = document.getElementById("coverage-details-btn");
  coverageDetailsBtn?.addEventListener("click", () => {
    opts.onOpenSettings();
    switchSettingsPage("privacy");
  });

  return { switchSettingsPage };
}
