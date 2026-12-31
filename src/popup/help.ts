// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/** Sidebar tabs + language for the full-page help guide (help.html).
 *  Plain DOM only: no storage, no network, no extension APIs.
 *  One topic shows at a time; Info buttons deep-link by hash
 *  (#paste, #paste-es, ...) and land on the matching tab. */
export const HELP_TABS = ["start", "page", "documents", "paste", "send", "categories", "troubleshooting", "privacy"] as const;
export type HelpTab = (typeof HELP_TABS)[number];
export type HelpLang = "en" | "es";

export function pickHelpLanguage(search: string, hash: string): HelpLang {
  const params = new URLSearchParams(search);
  if (params.get("lang") === "es" || hash === "#es" || hash.endsWith("-es")) return "es";
  return "en";
}

export function pickHelpTab(hash: string): HelpTab {
  const id = hash.replace(/^#/, "").replace(/-es$/, "");
  const tab = HELP_TABS.find((t) => id === t || id.startsWith(`${t}-`));
  return tab ?? "start";
}

/** Submenu target inside a tab, e.g. #documents-passcode / #page-custom-es. */
export function pickHelpSub(hash: string): string | null {
  const id = hash.replace(/^#/, "").replace(/-es$/, "");
  const tab = pickHelpTab(hash);
  return id.startsWith(`${tab}-`) ? id : null;
}

let lang: HelpLang = "en";
let tab: HelpTab = "start";
let sub: string | null = null;

function render(): void {
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll<HTMLElement>("[data-help-panel]")) {
    el.hidden = el.dataset.helpPanel !== tab || el.dataset.helpLang !== lang;
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-help-lang-only]")) {
    el.hidden = el.dataset.helpLangOnly !== lang;
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-tab]")) {
    const active = btn.dataset.helpTab === tab;
    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
    const label = btn.querySelector<HTMLElement>("[data-help-tab-label]");
    if (label) label.textContent = lang === "es" ? label.dataset.es ?? "" : label.dataset.en ?? "";
  }
  for (const nav of document.querySelectorAll<HTMLElement>("[data-help-subnav]")) {
    nav.classList.toggle("open", nav.dataset.helpSubnav === tab);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-sub]")) {
    btn.setAttribute("aria-current", String(btn.dataset.helpSub === sub));
    const label = btn.querySelector<HTMLElement>("[data-help-tab-label]");
    if (label) label.textContent = lang === "es" ? label.dataset.es ?? "" : label.dataset.en ?? "";
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-set-lang]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.helpSetLang === lang));
  }
  const toggle = document.querySelector<HTMLButtonElement>("[data-help-sidebar-toggle]");
  if (toggle) {
    const collapsed = document.body.classList.contains("sidebar-collapsed");
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", lang === "es" ? (collapsed ? "Expandir menú" : "Minimizar menú") : collapsed ? "Expand menu" : "Minimize menu");
  }
}

function syncHash(): void {
  history.replaceState(null, "", `#${sub ?? tab}${lang === "es" ? "-es" : ""}`);
}

if (typeof document !== "undefined") {
  lang = pickHelpLanguage(window.location.search, window.location.hash);
  tab = pickHelpTab(window.location.hash);
  sub = pickHelpSub(window.location.hash);
  render();
  scrollToSub();

  const tabBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-help-tab]")];
  tabBtns.forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      tab = pickHelpTab(`#${btn.dataset.helpTab ?? "start"}`);
      sub = null;
      render();
      syncHash();
    });
    btn.addEventListener("keydown", (e) => {
      let next = idx;
      if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % tabBtns.length;
      else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = tabBtns.length - 1;
      else return;
      e.preventDefault();
      tabBtns.at(next)?.focus();
      tabBtns.at(next)?.click();
    });
  });

  for (const nav of document.querySelectorAll<HTMLElement>("[data-help-subnav]")) {
    nav.classList.toggle("open", nav.dataset.helpSubnav === tab);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-sub]")) {
    btn.setAttribute("aria-current", String(btn.dataset.helpSub === sub));
    const label = btn.querySelector<HTMLElement>("[data-help-tab-label]");
    if (label) label.textContent = lang === "es" ? label.dataset.es ?? "" : label.dataset.en ?? "";
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-set-lang]")) {
    btn.addEventListener("click", () => {
      lang = btn.dataset.helpSetLang === "es" ? "es" : "en";
      render();
      syncHash();
    });
  }

  document.querySelector("[data-help-sidebar-toggle]")?.addEventListener("click", () => {
    document.body.classList.toggle("sidebar-collapsed");
    render();
  });

  function scrollToSub(): void {
    if (!sub) return;
    document.getElementById(lang === "es" ? `${sub}-es` : sub)?.scrollIntoView({ block: "start" });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-help-sub]")) {
    btn.addEventListener("click", () => {
      sub = btn.dataset.helpSub ?? null;
      tab = pickHelpTab(`#${sub ?? "start"}`);
      render();
      syncHash();
      scrollToSub();
    });
  }

  window.addEventListener("hashchange", () => {
    lang = pickHelpLanguage(window.location.search, window.location.hash);
    tab = pickHelpTab(window.location.hash);
    sub = pickHelpSub(window.location.hash);
    render();
    scrollToSub();
  });
}
