// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Phase 4 frontend cleanup: one shared HTML shell template
// (src/ui/shell.html) generating both the popup and sidepanel pages.
// The surfaces differ in exactly three slots: the stylesheet name, the
// script name, and the category-list block (the side panel is a narrow
// surface and carries a fieldset legend instead of the popup's
// live-region label paragraph). Everything else is shared markup, so a
// markup change lands once and cannot drift between surfaces.
//
// Rendering is byte-identical to the previous per-surface source files;
// tests/shared-shell.test.ts pins the slots and the build wiring.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SHELL_TEMPLATE_PATH = "src/ui/shell.html";
export const SHELL_SURFACES = ["popup", "sidepanel"];

const CATEGORY_LINES = {
  popup: [
    '            <p class="footnote" data-i18n="categories_label">Protection Categories</p>',
    '            <fieldset id="category-list" class="category-list" aria-label="Detection categories list"></fieldset>',
  ],
  sidepanel: [
    '            <fieldset id="category-list" class="category-fieldset">',
    '              <legend data-i18n="categories_label">Protection Categories</legend>',
    "            </fieldset>",
  ],
};

/** CRLF when the template uses it, otherwise LF (Windows checkouts). */
function newlineOf(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/**
 * Render one surface ("popup" | "sidepanel") from the shell template.
 * Fails closed: an unknown surface, a missing slot, or any placeholder
 * left unsubstituted throws instead of shipping broken markup.
 */
export function renderShell(template, surface) {
  if (!SHELL_SURFACES.includes(surface)) {
    throw new Error(`unknown shell surface: ${surface}`);
  }
  for (const slot of ["{{surface}}.css", "{{surface}}.js", "{{category_list}}"]) {
    if (!template.includes(slot)) {
      throw new Error(`${SHELL_TEMPLATE_PATH} is missing slot ${slot}`);
    }
  }
  const nl = newlineOf(template);
  const out = template
    .replaceAll("{{surface}}", surface)
    .replace("{{category_list}}", CATEGORY_LINES[surface].join(nl));
  if (out.includes("{{")) {
    throw new Error(`${SHELL_TEMPLATE_PATH} has an unsubstituted placeholder for ${surface}`);
  }
  return out;
}

/** Read the template under `root` and render one surface. */
export function renderSurfaceHtml(root, surface) {
  const template = readFileSync(join(root, ...SHELL_TEMPLATE_PATH.split("/")), "utf8");
  return renderShell(template, surface);
}
