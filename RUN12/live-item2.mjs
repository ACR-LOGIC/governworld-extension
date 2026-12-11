// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Live Playwright proof for Run 12 Item 2: Frame-coverage honesty.
//
// Fixture: a top page plus:
//   - iframe-ok:  same-origin iframe that loads (scanned).
//   - iframe-hang: same-origin iframe whose src hangs (never reaches contentDocument -> inaccessible, not scanned).
//   - iframe-xorigin: cross-origin iframe on a different port (inaccessible).
//
// Assertion: the popup reports Partial (never "All frames scanned") with an
// honest per-frame breakdown, because not every frame completed.
import { chromium } from "playwright";
import { browserChannelArgs, browserProfileDir, waitForPopupReady } from "../scripts/browser-launch.mjs";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
if (!existsSync(join(dist, "manifest.json"))) {
  console.error("dist/ is missing - run `npm run build` first");
  process.exit(1);
}

// Cross-origin iframe content served on a second port.
const XORIGIN_PORT = 12347;
const xoriginServer = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<html><body><p id='x'>Cross-origin frame content</p></body></html>");
});
await new Promise((r) => xoriginServer.listen(XORIGIN_PORT, "127.0.0.1", r));

// Top + same-origin frames served on the main port. The /slow endpoint never
// settles, simulating a hanging iframe.
const mainHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>Item 2 Fixture</title></head>
<body>
  <h1>Top page (synthetic)</h1>
  <p id="top-text">Top page readable text.</p>
  <iframe id="frame-ok" src="/iframe-ok"></iframe>
  <iframe id="frame-hang" src="/slow"></iframe>
  <iframe id="frame-xorigin" src="http://127.0.0.1:${XORIGIN_PORT}/"></iframe>
</body></html>`;
const iframeOkHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>OK frame</title></head>
<body><p id="ok">Same-origin OK frame content.</p></body></html>`;

const mainServer = createServer((req, res) => {
  const url = req.url || "/";
  if (url === "/iframe-ok") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(iframeOkHtml);
  }
  if (url === "/slow") {
    // Hang forever: do not respond.
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  return res.end(mainHtml);
});
await new Promise((r) => mainServer.listen(0, "127.0.0.1", r));
const port = mainServer.address().port;

const work = mkdtempSync(join(tmpdir(), "gw-item2-"));
const extDir = join(work, "ext");
mkdirSync(extDir, { recursive: true });
cpSync(dist, extDir, { recursive: true });
const mp = join(extDir, "manifest.json");
const manifest = JSON.parse(readFileSync(mp, "utf8"));
manifest.host_permissions = [...(manifest.host_permissions ?? []), `http://127.0.0.1:${port}/*`, `http://127.0.0.1:${XORIGIN_PORT}/*`];
writeFileSync(mp, JSON.stringify(manifest, null, 2));

const evidenceDir = join(root, "RUN12", "evidence");
mkdirSync(evidenceDir, { recursive: true });

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
  if (!ok) failures.push(name);
};

const context = await chromium.launchPersistentContext(browserProfileDir(join(work, "profile")), {
  headless: false,
  ...browserChannelArgs(),
  acceptDownloads: true,
  recordVideo: { dir: join(evidenceDir, "videos"), size: { width: 1280, height: 800 } },
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--no-first-run"],
});

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 20_000 }));
  const extId = new URL(sw.url()).host;
  console.log(`extension id: ${extId}`);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await waitForPopupReady(popup);

  // Open the fixture page (top + frames). Bring it to front so it is the active tab.
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
  await page.bringToFront();

  const [tab] = await sw.evaluate(async () => {
    return await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  });
  await sw.evaluate(async (tabId) => {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }, tab.id);
  await page.waitForTimeout(700);

  await page.bringToFront();
  await popup.evaluate(() => {
    chrome.runtime.sendMessage({ type: "POPUP_SCAN", requestId: "item2", mode: "local" }).catch(() => undefined);
  });

  // Poll the popup frame coverage summary line until it reports a verdict.
  let frameLine = "";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    frameLine = await popup.evaluate(() => {
      const el = document.getElementById("coverage-status");
      return el && !el.hidden ? (el.textContent || "") : "";
    }).catch(() => "");
    if (frameLine) break;
    await popup.waitForTimeout(200);
  }

  check("popup coverage verdict reported", frameLine.length > 0, ` (${frameLine})`);
  check("coverage is NOT 'All frames scanned' (not every frame completed)", !/all frames scanned/i.test(frameLine), ` (${frameLine})`);
  check("coverage reports partial", /partial/i.test(frameLine), ` (${frameLine})`);

  // Read the compact coverage badge + any frame breakdown for honest wording.
  const frameDetail = await popup.evaluate(() => {
    const el = document.getElementById("protection-compact-coverage");
    return el ? (el.textContent || "") : "";
  }).catch(() => "");
  console.log("compact coverage badge:", JSON.stringify(frameDetail));

  await popup.bringToFront();
  await popup.waitForTimeout(400);
  await popup.screenshot({ path: join(evidenceDir, "screenshots", "item2-popup-coverage.png"), fullPage: true });
  await page.screenshot({ path: join(evidenceDir, "screenshots", "item2-page-frames.png"), fullPage: true });

  console.log(`\nCoverage status line: ${frameLine}`);
} finally {
  await context.close();
  mainServer.close();
  xoriginServer.close();
  rmSync(work, { recursive: true, force: true });
}

console.log("\n-------------------------------------------");
if (failures.length === 0) {
  console.log("ITEM 2 LIVE PROOF: ALL CHECKS PASSED");
  process.exit(0);
} else {
  console.error(`ITEM 2 LIVE PROOF: FAILED CHECKS (${failures.length}):`, failures);
  process.exit(1);
}
