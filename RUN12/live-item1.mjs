// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Live Playwright proof for Run 12 Item 1: Category-off false reassurance.
//
// Scenario:
//   - Disable the SSN category in Settings -> Protection.
//   - Open a fixture page containing a visible SSN.
//   - Scan the page.
//   - Assert: coverage is NOT "Full" (downgraded to PARTIALLY_SCANNED),
//     coverage warning names ssn (category_off), SSN remains visible (not masked),
//     and pasting an SSN is allowed (disclosed rule: SSN checking is off).
//
// Prereq: `npm run build` has been run (dist/ exists).
// Run:    node RUN12/live-item1.mjs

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

// Fixture page: a visible SSN plus a paste input. Only the SSN category matches;
// with SSN disabled there are zero enabled-category findings but readable text > 0,
// so resolveScanCoverageStatus returns NO_SENSITIVE_DATA_DETECTED and my downgrade
// must flip it to PARTIALLY_SCANNED + a category_off warning.
const FIXTURE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Item 1 Fixture</title></head>
<body>
  <h1>Clinic intake (synthetic)</h1>
  <p id="ssn-node">Patient SSN: 219-09-9999 verified.</p>
  <p id="note-node">Follow-up note: routine visit, no other identifiers.</p>
  <input id="paste-input" type="text" placeholder="Paste here" style="width:340px;padding:8px;">
  <div id="paste-result">not-pasted</div>
</body></html>`;

const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(FIXTURE_HTML);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const work = mkdtempSync(join(tmpdir(), "gw-item1-"));
const extDir = join(work, "ext");
mkdirSync(extDir, { recursive: true });
cpSync(dist, extDir, { recursive: true });

// Grant the fixture origin so the content script can run on it.
const mp = join(extDir, "manifest.json");
const manifest = JSON.parse(readFileSync(mp, "utf8"));
manifest.host_permissions = [...(manifest.host_permissions ?? []), `http://127.0.0.1:${port}/*`];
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
  permissions: ["clipboard-read", "clipboard-write"],
});

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 20_000 }));
  const extId = new URL(sw.url()).host;
  console.log(`extension id: ${extId}`);

  // ── 1. Open popup, disable SSN category (same state the UI toggle writes) ──
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await waitForPopupReady(popup);

  const ALL_CATS = ["email","phone","ssn","dob","medical_record_number","member_id","npi","dea","mbi","address","payment_card","secrets","possible_name","canadian_sin","uk_nhs","aadhaar","pan_india","australian_tfn","cpf","ip_address","username","bank_account","financial"];

  const beforeCats = await sw.evaluate(async () => {
    const res = await chrome.storage.local.get("settings");
    return res?.settings?.enabledCategories ?? null;
  });
  console.log("  settings.enabledCategories before change:", JSON.stringify(beforeCats));

  const current = beforeCats !== null ? beforeCats : ALL_CATS;
  await sw.evaluate(async (enabled) => {
    const res = await chrome.storage.local.get("settings");
    const settings = { ...(res?.settings ?? {}), enabledCategories: enabled };
    await chrome.storage.local.set({ settings });
  }, current.filter((c) => c !== "ssn"));
  await popup.waitForTimeout(400);

  const afterCats = await sw.evaluate(async () => {
    const res = await chrome.storage.local.get("settings");
    return res?.settings?.enabledCategories ?? [];
  });
  check("ssn disabled in storage", !afterCats.includes("ssn"), ` (${JSON.stringify(afterCats)})`);

  // ── 2. Open fixture page, inject content script, scan ──
  console.log("STEP: opening fixture page");
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  console.log("STEP: fixture page loaded");

  console.log("STEP: querying active tab + injecting content.js");
  const [tab] = await sw.evaluate(async () => {
    return await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  });
  console.log("STEP: tab found", tab?.id, tab?.url);
  await sw.evaluate(async (tabId) => {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }, tab.id);
  console.log("STEP: content.js injected");
  await page.waitForTimeout(700);

  // Screenshot before scan (SSN visible).
  await page.screenshot({ path: join(evidenceDir, "screenshots", "item1-before-scan.png"), fullPage: true });

  console.log("STEP: sending POPUP_SCAN from popup");
  // Make the fixture tab the active tab so the scan targets it (no pinned target in a fresh profile).
  await page.bringToFront();
  await page.waitForTimeout(300);
  // Trigger the scan from the popup context: background receives POPUP_SCAN, scans the active tab,
  // then notifies the popup, which renders the coverage verdict in its DOM.
  await popup.evaluate(() => {
    chrome.runtime.sendMessage({ type: "POPUP_SCAN", requestId: "item1", mode: "local" }).catch(() => undefined);
  });

  // Poll the popup coverage DOM until a verdict is painted.
  let coverageText = "";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    coverageText = await popup.evaluate(() => {
      const el = document.getElementById("coverage-status");
      return el && !el.hidden ? (el.textContent || "") : "";
    }).catch(() => "");
    if (coverageText) break;
    await popup.waitForTimeout(200);
  }
  // Read warnings from the same rendered state (renderCoverage paints both together).
  const warningsInfo = await popup.evaluate(() => {
    const banner = document.getElementById("coverage-warnings-banner");
    const list = document.getElementById("coverage-warnings-list");
    return {
      bannerHidden: banner ? banner.hidden : null,
      liCount: list ? list.children.length : -1,
      texts: list ? Array.from(list.children).map((li) => li.textContent) : [],
      html: list ? list.innerHTML : "",
    };
  }).catch(() => ({}));
  const warningsText = (warningsInfo.texts ?? []).join(" | ");
  check("popup coverage verdict reported", coverageText.length > 0, ` (${coverageText})`);
  const notFull = coverageText !== "Fully scanned" && coverageText !== "No sensitive data detected";
  check("coverage is not Full while ssn is off", notFull, ` (${coverageText})`);
  check("coverage reports partial while ssn is off", /partial/i.test(coverageText), ` (${coverageText})`);
  check("coverage warning names ssn", /ssn/i.test(warningsText), ` warnings=${JSON.stringify(warningsInfo)}`);

  // Debug: inspect stored session stats for coverageWarnings.
  const dbg = await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const out = [];
    for (const [k, v] of Object.entries(all)) {
      if (k.includes("session") || k.includes("tab")) {
        out.push([k, v && v.stats ? { coverageStatus: v.stats.coverageStatus, coverageWarnings: v.stats.coverageWarnings, findings: v.findings?.length } : v]);
      }
    }
    return out.slice(0, 10);
  });
  console.log("STORAGE SESSIONS:", JSON.stringify(dbg));

  // ── 3. SSN remains visible (not masked) ──
  const ssnStillVisible = await page.evaluate(() => {
    const node = document.getElementById("ssn-node");
    return node ? node.textContent : null;
  });
  check("SSN text still visible after scan (category off)", ssnStillVisible && ssnStillVisible.includes("219-09-9999"), ` (${ssnStillVisible})`);

  // ── 4. Paste of SSN is allowed (disclosed rule: ssn checking off) ──
  const pasteResult = await page.evaluate(async () => {
    const input = document.getElementById("paste-input");
    input.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "Patient SSN is 219-09-9999 please file.");
    const event = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    const dispatched = input.dispatchEvent(event);
    document.getElementById("paste-result").textContent = dispatched ? "dispatched" : "not-dispatched";
    return { defaultPrevented: event.defaultPrevented, value: input.value, dispatched };
  });
  check("paste of ssn is allowed (not intercepted)", pasteResult.defaultPrevented === false, ` (defaultPrevented=${pasteResult.defaultPrevented})`);

  // ── 5. Evidence: popup coverage panel + page screenshot ──
  await popup.bringToFront();
  await popup.waitForTimeout(500);
  await popup.screenshot({ path: join(evidenceDir, "screenshots", "item1-popup-coverage.png"), fullPage: true });
  await page.screenshot({ path: join(evidenceDir, "screenshots", "item1-after-scan.png"), fullPage: true });

  console.log(`\nCoverage status: ${coverageText}`);
  console.log(`Warnings: ${warningsText}`);
  console.log(`SSN visible: ${ssnStillVisible}`);
  console.log(`Paste defaultPrevented: ${pasteResult?.defaultPrevented}`);
} finally {
  await context.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
}

console.log("\n-------------------------------------------");
if (failures.length === 0) {
  console.log("ITEM 1 LIVE PROOF: ALL CHECKS PASSED");
  process.exit(0);
} else {
  console.error(`ITEM 1 LIVE PROOF: FAILED CHECKS (${failures.length}):`, failures);
  process.exit(1);
}
