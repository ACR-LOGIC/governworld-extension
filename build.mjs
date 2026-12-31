// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { copyPatchedTesseractWorker, inputSwitchPolyfillPlugin, minifyInlineCssPlugin, tesseractOfflineOnlyPlugin } from "./scripts/lib/esbuild-plugins.mjs";
import { renderSurfaceHtml } from "./scripts/lib/render-shell.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const outDir = join(root, "dist");
const dev = process.argv.includes("--dev");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const common = {
  bundle: true,
  sourcemap: false,
  legalComments: "none",
  // Emit UTF-8 instead of \uXXXX escapes: locale strings are smaller
  // on disk and extension scripts/pages are UTF-8.
  charset: "utf8",
  minify: !dev,
  target: "chrome116",
  logLevel: "info",
  plugins: [inputSwitchPolyfillPlugin(), tesseractOfflineOnlyPlugin(), minifyInlineCssPlugin()],
};

const entries = [
  { entry: "src/service-worker/index.ts", out: "service-worker.js", format: "esm" },
  { entry: "src/content/content.ts", out: "content.js", format: "iife" },
  { entry: "src/content/mainWorldShadowRecorder.ts", out: "main-world-shadow-recorder.js", format: "iife" },
  { entry: "src/offscreen/offscreen.ts", out: "offscreen.js", format: "esm" },
  // Print/PDF view. Its own entry so the print path never pulls the popup's
  // controller into the page, and so the page has no scan logic at all.
  { entry: "src/popup/redact.ts", out: "redact.js", format: "iife" },
  // Theme-only bootstrap for the static legal/privacy pages.
  { entry: "src/popup/staticTheme.ts", out: "static-theme.js", format: "iife" },
  { entry: "src/popup/help.ts", out: "help.js", format: "iife" },
  // Full-screen document review: the document at natural size, controls beside
  // it. Separate entry so a review page never loads the popup controller.
  { entry: "src/popup/review.ts", out: "review.js", format: "iife" },
  { entry: "src/service-worker/telemetryWorker.ts", out: "telemetry-worker.js", format: "esm" },
];

for (const { entry, out, format } of entries) {
  await build({
    ...common,
    entryPoints: [join(root, entry)],
    outfile: join(outDir, out),
    format,
  });
}

// Build popup and sidepanel together as ESM with code-splitting so they share
// a single compiled UI chunk instead of duplicating ~954 KB of JS twice.
await build({
  ...common,
  entryPoints: {
    popup: join(root, "src/popup/entry.ts"),
    sidepanel: join(root, "src/sidepanel/sidepanel.ts"),
  },
  outdir: outDir,
  format: "esm",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
});

// Popup/sidepanel pages are generated from the one shared shell template.
writeFileSync(join(outDir, "popup.html"), renderSurfaceHtml(root, "popup"));
copyFileSync(join(root, "src/ui", "shared.css"), join(outDir, "popup.css"));
copyFileSync(join(root, "src/offscreen", "offscreen.html"), join(outDir, "offscreen.html"));
writeFileSync(join(outDir, "sidepanel.html"), renderSurfaceHtml(root, "sidepanel"));
copyFileSync(join(root, "src/ui", "shared.css"), join(outDir, "sidepanel.css"));
  copyFileSync(join(root, "src/popup", "privacy.html"), join(outDir, "privacy.html"));
  copyFileSync(join(root, "src/popup", "legal.html"), join(outDir, "legal.html"));
  copyFileSync(join(root, "src/popup", "help.html"), join(outDir, "help.html"));
  copyFileSync(join(root, "src/popup", "redact.html"), join(outDir, "redact.html"));
  // Full-screen document review. Its own entry so the review surface never
  // pulls the popup controller into a page that only reads a document.
  copyFileSync(join(root, "src/popup", "review.html"), join(outDir, "review.html"));
  copyFileSync(join(root, "src/popup", "review.css"), join(outDir, "review.css"));
copyFileSync(join(root, "manifest.json"), join(outDir, "manifest.json"));
// Enterprise managed-storage schema declared by the manifest above.
mkdirSync(join(outDir, "schema"), { recursive: true });
copyFileSync(join(root, "schema", "policy.json"), join(outDir, "schema", "policy.json"));

// Extension icons (generated deterministically via scripts/make-icons.mjs).
const iconsDir = join(outDir, "icons");
mkdirSync(iconsDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  copyFileSync(join(root, "icons", `icon-${size}.png`), join(iconsDir, `icon-${size}.png`));
}

// Bundled worker assets (pdf.js worker + tesseract worker/core). Loaded via
// chrome.runtime.getURL so the pipeline never hits the network in local mode.
const assetsDir = join(outDir, "assets");
mkdirSync(assetsDir, { recursive: true });
copyFileSync(
  join(root, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
  join(assetsDir, "pdf.worker.min.mjs")
);
copyPatchedTesseractWorker(
  join(root, "node_modules/tesseract.js/dist/worker.min.js"),
  join(assetsDir, "tesseract.worker.min.js")
);
copyFileSync(
  join(root, "node_modules/tesseract.js-core/tesseract-core.wasm.js"),
  join(assetsDir, "tesseract-core.wasm.js")
);
copyFileSync(
  join(root, "node_modules/tesseract.js-core/tesseract-core.wasm"),
  join(assetsDir, "tesseract-core.wasm")
);
copyFileSync(
  join(root, "vendor/name-dictionaries.json"),
  join(assetsDir, "name-dictionaries.json")
);
copyFileSync(
  join(root, "vendor/medical-dictionary.json"),
  join(assetsDir, "medical-dictionary.json")
);
if (existsSync(join(root, "vendor/medical"))) {
  cpSync(join(root, "vendor/medical"), join(assetsDir, "medical"), { recursive: true });
}

// Vendor OCR language data.
//
// The set copied here is read from src/shared/ocrLanguages.ts, the same list the
// language selector and the OCR engine use, so the package cannot ship without
// a language the UI offers, and the UI cannot offer a language the package
// lacks. The build fails closed if any declared traineddata is missing, so a
// build can never silently ship without offline OCR for a listed language.
const tessdataDir = join(assetsDir, "tessdata");
mkdirSync(tessdataDir, { recursive: true });
const langSource = readFileSync(join(root, "src", "shared", "ocrLanguages.ts"), "utf8");
const langEntries = [...langSource.matchAll(/code:\s*"([a-z]{3})"[^}]*?file:\s*"([^"]+)"/g)].map((m) => ({
  code: m[1],
  file: m[2],
}));
if (langEntries.length === 0) {
  throw new Error("Could not read BUNDLED_OCR_LANGUAGES from src/shared/ocrLanguages.ts; refusing to build.");
}
for (const { code, file } of langEntries) {
  const src = join(root, "vendor", "tessdata", file);
  if (!existsSync(src)) {
    throw new Error(
      `Missing vendored OCR language data at vendor/tessdata/${file} (declared for "${code}" in ` +
        "src/shared/ocrLanguages.ts). Add the traineddata or remove the language, then retry."
    );
  }
  copyFileSync(src, join(tessdataDir, file));
}
console.log(`Vendored OCR languages: ${langEntries.map((l) => l.code).join(", ")}`);

console.log("Built extension to dist/");
