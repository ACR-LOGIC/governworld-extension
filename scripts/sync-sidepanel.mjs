// Validates the shared HTML shell: src/ui/shell.html is the single source
// generating both popup.html and sidepanel.html at build time (Phase 4
// frontend cleanup). CSS likewise has one source, src/ui/shared.css,
// copied to dist/popup.css and dist/sidepanel.css.
//
// There is nothing to sync any more — the per-surface source files
// (src/popup/index.html, src/sidepanel/sidepanel.html) are gone, so the
// surfaces cannot drift. This check (kept for CI) fails if a duplicate
// surface file reappears, if a template slot goes missing, or if the two
// rendered surfaces differ anywhere outside the three known slots
// (stylesheet name, script name, category-list block).
//
// Run: npm run sync:sidepanel   (--check accepted; same validation)

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderShell, SHELL_TEMPLATE_PATH } from "./lib/render-shell.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

let failed = 0;
for (const duplicate of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
  if (existsSync(join(root, ...duplicate.split("/")))) {
    console.error(`DRIFT   ${duplicate} exists — edit ${SHELL_TEMPLATE_PATH} instead`);
    failed += 1;
  }
}

const template = readFileSync(join(root, ...SHELL_TEMPLATE_PATH.split("/")), "utf8");
const popup = renderShell(template, "popup");
const sidepanel = renderShell(template, "sidepanel");

// Normalise the three slots away; the remainder must be identical.
function normalise(html, surface) {
  return html
    .replaceAll(`${surface}.css`, "{{surface}}.css")
    .replaceAll(`${surface}.js`, "{{surface}}.js")
    .replace(
      /<p class="footnote" data-i18n="categories_label">[\s\S]*?<\/fieldset>|<fieldset id="category-list" class="category-fieldset">[\s\S]*?<\/fieldset>/,
      "{{category_list}}",
    );
}
if (normalise(popup, "popup") !== normalise(sidepanel, "sidepanel")) {
  console.error("DRIFT   rendered popup/sidepanel differ outside the shell slots");
  failed += 1;
}

if (failed > 0) process.exit(1);
console.log(`ok      ${SHELL_TEMPLATE_PATH} renders popup + sidepanel`);
