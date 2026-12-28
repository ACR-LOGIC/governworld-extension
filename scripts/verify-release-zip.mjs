// Load the actual release ZIP (not dist/) in a real browser and confirm it runs.
// Packaging bugs live in the gap between "dist/ works" and "the uploaded artifact
// works": a wrong zip root, a missing file, or a stale artifact all pass every
// other gate. This extracts the zip to a temp dir and loads that.
//
//   node scripts/verify-release-zip.mjs artifacts/governworld-chrome-<sha>.zip
//   node scripts/verify-release-zip.mjs artifacts/governworld-chrome-<sha>.zip --check-only
import { chromium } from "@playwright/test";
import { browserChannelArgs, browserProfileDir } from "./browser-launch.mjs";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { psQuote } from "./release-packaging.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const checkOnly = args.includes("--check-only");
const zipArg = args.find((a) => !a.startsWith("--"));
if (!zipArg) {
  console.error("usage: node scripts/verify-release-zip.mjs <zip> [--check-only]");
  process.exit(1);
}
const zip = resolve(root, zipArg);
if (!existsSync(zip)) {
  console.error(`zip not found: ${zip}`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "gw-zip-"));
const fail = [];
const ok = (label, detail = "") => console.log(`  [ok] ${label}${detail ? ` ${detail}` : ""}`);

try {
  if (process.platform === "win32") {
    try {
      execFileSync(
        "pwsh",
        [
          "-NoProfile",
          "-Command",
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${psQuote(zip)},${psQuote(work)})`,
        ],
        { stdio: "inherit" },
      );
    } catch {
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${psQuote(zip)},${psQuote(work)})`,
        ],
        { stdio: "inherit" },
      );
    }
  } else {
    execFileSync("unzip", ["-q", zip, "-d", work], { stdio: "inherit" });
  }

  // The store rejects a zip with a wrapping directory: manifest.json must be at
  // the archive root.
  const manifestPath = join(work, "manifest.json");
  if (!existsSync(manifestPath)) {
    console.error("FAIL: manifest.json is not at the zip root (the zip has a wrapping folder)");
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  ok("manifest.json at zip root", `mv${manifest.manifest_version} v${manifest.version}`);

  // Every path the manifest resolves must exist in the archive.
  const referenced = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.side_panel?.default_path,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ].filter(Boolean);
  for (const rel of referenced) {
    if (existsSync(join(work, rel))) ok(`referenced: ${rel}`);
    else fail.push(`manifest references ${rel} but it is absent from the zip`);
  }

  // The OCR pipeline must be self-contained: no network fetch at runtime.
  for (const asset of [
    "assets/pdf.worker.min.mjs",
    "assets/tesseract.worker.min.js",
    "assets/tesseract-core.wasm",
    "assets/tessdata/eng.traineddata.gz",
    "assets/tessdata/spa.traineddata.gz",
  ]) {
    if (existsSync(join(work, asset))) ok(`offline asset: ${asset}`);
    else fail.push(`offline asset missing from zip: ${asset}`);
  }

  // Both legal documents must ship and be linked from the popup.
  for (const page of ["privacy.html", "legal.html", "redact.html"]) {
    if (existsSync(join(work, page))) ok(`legal page packaged: ${page}`);
    else fail.push(`${page} missing from zip`);
  }
  const popupHtml = readFileSync(join(work, manifest.action.default_popup), "utf8");
  for (const id of ["privacy-link", "terms-link"]) {
    if (popupHtml.includes(`id="${id}"`)) ok(`popup links ${id}`);
    else fail.push(`popup has no ${id}; the legal page would be unreachable`);
  }

  // Ensure internal repo directories, raw master assets, audit reports, and sourcemaps never leak into release zips.
  const walkAllArchiveFiles = (dir) => {
    const out = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkAllArchiveFiles(p));
      else out.push(p);
    }
    return out;
  };
  const forbiddenArchivePatterns = [
    { label: "internal repo directory", pattern: /^(docs|tests|scripts|repomix|supabase|brand|node_modules|\.git)\//i },
    { label: "brand master asset", pattern: /(^|\/)logo-master\.png$/i },
    { label: "raw markdown doc", pattern: /\.md$/i },
    { label: "internal benchmark output", pattern: /(^|\/)results-[^/]+\.json$/i },
    { label: "sourcemap", pattern: /\.map$/i },
  ];
  const allArchiveFiles = walkAllArchiveFiles(work);
  for (const full of allArchiveFiles) {
    const rel = full.slice(work.length + 1).replace(/\\/g, "/");
    for (const { label, pattern } of forbiddenArchivePatterns) {
      if (pattern.test(rel)) {
        fail.push(`forbidden ${label} packaged in zip: ${rel}`);
      }
    }
  }
  ok("forbidden repo-artifact exclusion scan", `${allArchiveFiles.length} archive file(s) clean`);

  // Static store remote-code scan across the exact extracted archive contents.
  const walkArchiveFiles = (dir) => {
    const out = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkArchiveFiles(p));
      else if (/\.(js|mjs|html|json)$/i.test(ent.name)) out.push(p);
    }
    return out;
  };
  const cdnPattern = /cdn\.jsdelivr\.net|unpkg\.com|cdn\.skypack\.dev|ajax\.googleapis\.com|gstatic\.com/i;
  const archiveFiles = walkArchiveFiles(work);
  for (const full of archiveFiles) {
    const rel = full.slice(work.length + 1).replace(/\\/g, "/");
    const content = readFileSync(full, "utf8");
    const cdnHit = content.match(cdnPattern);
    if (cdnHit) {
      fail.push(`forbidden CDN host "${cdnHit[0]}" in packaged file ${rel}`);
    }
    if (rel.endsWith(".html") && /<script[^>]+src\s*=\s*["']https?:/i.test(content)) {
      fail.push(`remote <script src> found in packaged HTML ${rel}`);
    }
  }
  const tessWorkerPath = join(work, "assets/tesseract.worker.min.js");
  if (existsSync(tessWorkerPath)) {
    const tessWorker = readFileSync(tessWorkerPath, "utf8");
    if (/https?:\/\//i.test(tessWorker)) fail.push("assets/tesseract.worker.min.js contains an http(s) URL");
    if (/\bnew\s+Function\s*\(/.test(tessWorker)) fail.push("assets/tesseract.worker.min.js contains new Function()");
  }
  const offscreenPath = join(work, "offscreen.js");
  if (existsSync(offscreenPath)) {
    const offscreen = readFileSync(offscreenPath, "utf8");
    if (/\bimportScripts\s*\(/.test(offscreen)) fail.push("offscreen.js contains importScripts()");
  }
  ok("remote-code & CDN zip scan", `${archiveFiles.length} archive file(s) clean`);

  if (fail.length) {
    console.error(`\nFAIL: ${fail.length} packaging problem(s):`);
    for (const f of fail) console.error(`  - ${f}`);
    process.exit(1);
  }

  if (checkOnly) {
    console.log(`\nRelease zip structure verified: ${zipArg}`);
    console.log(`  ${referenced.length} manifest references, offline assets, and both legal pages present at zip root.`);
    process.exit(0);
  }

  // Load the extracted artifact in a real browser and open every page.
  const profile = browserProfileDir(join(work, "profile"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    ...browserChannelArgs(),
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${work}`,
      `--load-extension=${work}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30_000 }));
  const id = new URL(worker.url()).host;
  console.log(`\n  extension id: ${id} (loaded from the extracted zip)`);

  const pages = ["popup.html", "sidepanel.html", "privacy.html", "legal.html", "redact.html"];
  const pageErrors = [];
  for (const name of pages) {
    const p = await context.newPage();
    p.on("pageerror", (e) => pageErrors.push(`${name}: ${e.message}`));
    p.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      if (/favicon/i.test(t) || /404/.test(t)) return;
      pageErrors.push(`${name}: ${t}`);
    });
    const url = `chrome-extension://${id}/${name}`;
    await p.goto(url, { waitUntil: "domcontentloaded" });
    // Let any sync DOM scripts and resource loads settle.
    await p.waitForTimeout(300);
    ok(`page loaded: ${name}`);
    await p.close();
  }

  // The service worker must answer a real message from the artifact.
  const alive = await worker.evaluate(async () => {
    try {
      const r = await chrome.runtime.getManifest();
      return { ok: true, name: r.name, version: r.version };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });
  if (alive.ok) ok("service worker alive", `${alive.name} v${alive.version}`);
  else fail.push(`service worker: ${alive.error}`);

  await context.close();

  if (pageErrors.length) {
    console.error(`\nFAIL: page errors from the packaged extension:`);
    for (const e of pageErrors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log(`\nRelease zip verified: ${zipArg}`);
  console.log(`  ${referenced.length} manifest references, offline assets, both legal pages,`);
  console.log(`  and all ${pages.length} pages load from the extracted artifact.`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
