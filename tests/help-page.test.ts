// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELP_TABS, pickHelpLanguage, pickHelpSub, pickHelpTab } from "../src/popup/help";

const html = readFileSync("src/popup/help.html", "utf8");
const shell = readFileSync("src/ui/shell.html", "utf8");
const popup = readFileSync("src/popup/popup.ts", "utf8");

describe("full-page help guide", () => {
  it("covers the plain-language quickstart in English and Spanish", () => {
    for (const text of ["Add to Chrome", "Scan This Page", "Apply Masks", "Paste Shield", "Send Gate", "I can't see the icon", "I forgot my passcode"]) {
      expect(html).toContain(text);
    }
    for (const text of ["Añadir a Chrome", "Escanear esta página", "Escudo al Pegar", "Puerta de Envío", "No veo el ícono", "Olvidé mi código"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('data-help-lang="en"');
    expect(html).toContain('data-help-lang="es"');
  });

  it("has no inline script and loads only packaged scripts", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    expect(html).toContain('<script src="help.js"></script>');
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("is wired from the welcome card and the about links", () => {
    expect(shell).toContain('id="welcome-help-btn"');
    expect(shell).toContain('id="help-link"');
    expect(popup).toContain("help.html?lang=es");
    expect(popup).toContain("chrome.tabs.create");
    // Every Info (data-guide) button opens the help tab at a section,
    // and every mapped section exists in both languages.
    expect(popup).toContain("openHelpGuide(HELP_SECTION_BY_GUIDE.get(guideId)");
    for (const id of ["start", "paste", "send", "categories", "troubleshooting", "privacy"]) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`id="${id}-es"`);
    }
    // Quick start is a labeled first-page entry point opening help #start,
    // wired synchronously in initTabs (before initPopup awaits), and a
    // refused tabs.create falls back instead of failing silently.
    expect(shell).toContain('data-guide="guide-quick-start"');
    expect(shell).toContain("Quick start");
    expect(popup).toContain('getElementById("welcome-help-btn")?.addEventListener("click", () => openHelpGuide("start"))');
    expect(popup).toContain(".catch(() => window.open(url");
    const guides = [...shell.matchAll(/data-guide="([^"]+)"/g)].map((m) => m[1]);
    expect(guides.length).toBeGreaterThan(0);
  });

  it("is one page with sidebar tabs, one topic at a time, with visuals", () => {
    expect(html).toContain('role="tablist"');
    expect(html).toContain("data-help-sidebar-toggle");
    expect(html).toContain("sidebar-collapsed");
    for (const tab of HELP_TABS) {
      expect(html).toContain(`data-help-tab="${tab}"`);
      expect(html).toContain(`data-help-panel="${tab}" data-help-lang="en"`);
      expect(html).toContain(`data-help-panel="${tab}" data-help-lang="es"`);
    }
    // Inline SVG/CSS visuals per topic, no external images/network.
    expect((html.match(/class="visual"/g) ?? []).length).toBeGreaterThanOrEqual(12);
    expect(html).not.toContain("<img");
    expect(pickHelpTab("#paste")).toBe("paste");
    expect(pickHelpTab("#paste-es")).toBe("paste");
    expect(pickHelpTab("#troubleshooting-es")).toBe("troubleshooting");
    expect(pickHelpTab("#bogus")).toBe("start");
    expect(pickHelpTab("")).toBe("start");
  });

  it("has submenus under every tab incl. documents/passcode/custom, EN+ES deep links", () => {
    for (const tab of HELP_TABS) expect(html).toContain(`data-help-subnav="${tab}"`);
    for (const sub of ["page-custom","documents-upload","documents-review","documents-passcode","documents-skip"]) {
      expect(html).toContain(`data-help-sub="${sub}"`);
      expect(html).toContain(`id="${sub}"`);
      expect(html).toContain(`id="${sub}-es"`);
    }
    for (const t of ["Upload a Document","Choose File","Draw Box","Redact &amp; Download","Set passcode and continue","NOT encrypted","Skip passcode","Custom editing: cover anything","solid black with no label"]) expect(html).toContain(t);
    for (const t of ["Subir un documento","Elegir archivo","NO se cifran","Omitir código","negro sólido sin etiqueta"]) expect(html).toContain(t);
    expect(pickHelpTab("#documents-passcode")).toBe("documents");
    expect(pickHelpTab("#page-custom-es")).toBe("page");
    expect(pickHelpSub("#documents-skip-es")).toBe("documents-skip");
    expect(pickHelpSub("#paste")).toBeNull();
  });

  it("warns prominently EN+ES that page/custom covers are session-only", () => {
    // In both Page scan and Custom redaction, both languages.
    expect((html.match(/Covers live only on this page, right now/g) ?? []).length).toBe(2);
    expect((html.match(/Las cubiertas viven solo en esta página, ahora mismo/g) ?? []).length).toBe(2);
    for (const t of ["does <strong>not</strong> change the actual page", "Refreshing, closing, or clearing the page removes the masks", "Before a presentation or screen-share, check the masks are still there"]) expect(html).toContain(t);
    for (const t of ["<strong>no</strong> cambia la página real", "Recargar, cerrar o limpiar la página quita las máscaras", "Antes de una presentación o de compartir tu pantalla"]) expect(html).toContain(t);
  });

  it("picks Spanish only when asked", () => {
    expect(pickHelpLanguage("?lang=es", "")).toBe("es");
    expect(pickHelpLanguage("", "#es")).toBe("es");
    expect(pickHelpLanguage("", "#paste-es")).toBe("es");
    expect(pickHelpLanguage("", "")).toBe("en");
    expect(pickHelpLanguage("?lang=fr", "")).toBe("en");
  });

  it("is copied by every browser build", () => {
    for (const file of ["build.mjs", "scripts/build-firefox.mjs", "scripts/build-safari.mjs"]) {
      const build = readFileSync(file, "utf8");
      expect(build).toContain("help.html");
      expect(build).toContain("help.js");
    }
  });
});

describe("every scanner covered EN+ES", () => {
  it("custom names, personal logic, priority, OCR, always-on, paste/send FYIs", () => {
    for (const sub of ["categories-names","categories-logic","categories-priority","documents-ocr","page-always"]) {
      expect(html).toContain(`data-help-sub="${sub}"`);
      expect(html).toContain(`id="${sub}"`); expect(html).toContain(`id="${sub}-es"`);
    }
    for (const t of ["Custom Name Profile","on this device only","Personal Logic","Save &amp; Enable","Locked = not checked","English and Spanish","No site access = no always-on","cannot take it back"]) expect(html).toContain(t);
    for (const t of ["Perfil de Nombres","solo en este dispositivo","Lógica Personal","Bloqueado = no se revisa","inglés y español","Sin acceso a sitios","no puede recuperarlo"]) expect(html).toContain(t);
    expect(pickHelpTab("#categories-names-es")).toBe("categories");
    expect(pickHelpSub("#documents-ocr")).toBe("documents-ocr");
  });
});

describe("missed-scan FYI", () => {
  it("in Page/Documents/Paste/Send EN+ES with links to add-it-yourself steps", () => {
    expect((html.match(/Did a scan miss something you wanted covered\?/g) ?? []).length).toBe(4);
    expect((html.match(/no detectó algo que querías cubrir\?/g) ?? []).length).toBe(4);
    for (const t of ["deterministic rules","does <strong>not</strong> mean it can never catch it",'href="#categories-names"','href="#categories-logic"','href="#categories-priority"']) expect(html).toContain(t);
    for (const t of ["reglas deterministas",'href="#categories-names-es"','href="#categories-logic-es"','href="#categories-priority-es"']) expect(html).toContain(t);
    expect(html).not.toContain("Favorites");
  });
});

describe("scan state indicator", () => {
  it("shows not-scanned, scanning, and done states by the scan button", () => {
    expect(shell).toContain('id="scan-state"');
    expect(shell).toContain('data-state="not-scanned"');
    expect(shell).toContain("Not scanned yet");
    expect(shell).toContain('aria-busy="false"');
    for (const key of ["scan_state_scanning", "scan_state_done_found", "scan_state_done_clean", "scan_state_done_partial", "scan_state_error"]) {
      expect(popup).toContain(key);
    }
  });
  it("plain About replaces guide cards and the dead dialog", () => {
    expect(shell).not.toContain('class="guide-card"');
    expect(shell).not.toContain('id="contextual-guide-dialog"');
    expect(shell).not.toContain("21 Guides");
    expect(shell).toContain("deterministic data governance extension built by ACR LOGIC");
    expect(shell).toContain('id="gw-proxy-status-bar"');
    expect(shell).toContain('id="diag-version-value"');
  });
});
