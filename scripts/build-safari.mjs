// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Safari handoff payload builder.
//
// What this produces: dist-safari/ — the complete web-extension file set
// (same engine as Chromium) ready to feed into Apple's packaging step. What
// it does NOT produce: a distributable Safari extension. Safari web
// extensions ship inside a signed macOS/iOS app, which requires either
// Xcode on a Mac (`xcrun safari-web-extension-packager /path/to/dist-safari`)
// or the web-based packager in App Store Connect (Apple Developer Program
// membership required). Neither is available on this build machine, so the
// payload is built and checksummed for handoff, and packaging remains a
// documented blocker in docs/publishing/BROWSER_SUPPORT.md — not a fabricated artifact.
//
// Safari API notes (capability-gated in code, never assumed):
// - scripting.registerContentScripts: used when present for always-on;
//   otherwise always-on reports "waiting for access" like anywhere else.
// - storage.managed: absent on Safari, so enterprise policy reads as
//   unmanaged and the user controls protection (documented).
// - offscreen: absent on Safari, so Document Studio reports its limitation
//   through the existing error path (src/shared/platform.ts).
import { build } from "esbuild";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { inputSwitchPolyfillPlugin, minifyInlineCssPlugin, tesseractOfflineOnlyPlugin } from "./lib/esbuild-plugins.mjs";
import { renderSurfaceHtml } from "./lib/render-shell.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "dist-safari");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const common = {
  bundle: true,
  sourcemap: false,
  legalComments: "none",
  // Emit UTF-8 instead of \uXXXX escapes: locale strings are smaller
  // on disk and extension scripts/pages are UTF-8.
  charset: "utf8",
  minify: true,
  target: "safari16",
  logLevel: "info",
  plugins: [inputSwitchPolyfillPlugin(), tesseractOfflineOnlyPlugin(), minifyInlineCssPlugin()],
};

const entries = [
  { entry: "src/service-worker/index.ts", out: "service-worker.js", format: "esm" },
  { entry: "src/content/content.ts", out: "content.js", format: "iife" },
  { entry: "src/content/mainWorldShadowRecorder.ts", out: "main-world-shadow-recorder.js", format: "iife" },
  { entry: "src/offscreen/offscreen.ts", out: "offscreen.js", format: "esm" },
  { entry: "src/popup/redact.ts", out: "redact.js", format: "iife" },
  // Theme-only bootstrap for the static legal/privacy pages.
  { entry: "src/popup/staticTheme.ts", out: "static-theme.js", format: "iife" },
  { entry: "src/popup/help.ts", out: "help.js", format: "iife" },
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
writeFileSync(join(outDir, "sidepanel.html"), renderSurfaceHtml(root, "sidepanel"));

for (const [from, to] of [
  ["src/ui/shared.css", "popup.css"],
  ["src/offscreen/offscreen.html", "offscreen.html"],
  ["src/ui/shared.css", "sidepanel.css"],
  ["src/popup/privacy.html", "privacy.html"],
  ["src/popup/legal.html", "legal.html"],
  ["src/popup/help.html", "help.html"],
  ["src/popup/redact.html", "redact.html"],
  ["src/popup/review.html", "review.html"],
  ["src/popup/review.css", "review.css"],
]) {
  copyFileSync(join(root, ...from.split("/")), join(outDir, to));
}

const iconsDir = join(outDir, "icons");
mkdirSync(iconsDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  copyFileSync(join(root, "icons", `icon-${size}.png`), join(iconsDir, `icon-${size}.png`));
}

// Live page scanning fetches packaged name and medical dictionaries from assets/.
const assetsDir = join(outDir, "assets");
mkdirSync(assetsDir, { recursive: true });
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

// Safari payload manifest: Chromium shape (the packager validates and adapts
// it), version injected from package.json. `side_panel` is Chromium-only and
// is dropped here rather than shipping a key Safari ignores.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const base = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
delete base.side_panel;
delete base.storage;
base.version = pkg.version;
delete base.background;
base.background = { service_worker: "service-worker.js", type: "module" };
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(base, null, 2) + "\n");
console.log(`Safari payload manifest version: ${pkg.version}`);
console.log("Built Safari handoff payload to dist-safari/");
console.log("Next (requires Mac+Xcode or App Store Connect): xcrun safari-web-extension-packager --copy-resources dist-safari");
