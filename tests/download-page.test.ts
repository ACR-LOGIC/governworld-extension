// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const html = readFileSync(resolve("download/index.html"), "utf8");
const styleBlock = html.match(/<style>([\s\S]*?)<\/style>/i)?.[1] ?? "";

const EXPECTED_FILES = [
  "governworld-chrome-{{TAG}}.zip",
  "governworld-firefox-{{TAG}}.zip",
  "governworld-safari-handoff-{{TAG}}.zip",
  "governworld-{{TAG}}.crx",
] as const;

const EXPECTED_HASH_TOKENS = [
  "{{CHROME_ZIP_SHA256}}",
  "{{FIREFOX_ZIP_SHA256}}",
  "{{SAFARI_HANDOFF_ZIP_SHA256}}",
  "{{CRX_SHA256}}",
] as const;

const REPO_URL = "https://github.com/ACR-LOGIC/governworld-extension";
const TEMPLATED_RELEASE_URL = "https://github.com/ACR-LOGIC/governworld-extension/releases/tag/{{TAG}}";
const TEMPLATED_SUMS_URL =
  "https://github.com/ACR-LOGIC/governworld-extension/releases/download/{{TAG}}/SHA256SUMS.txt";

describe("/download self-contained release page template", () => {
  it("sets exact page title, heading, and embedded PNG logo", () => {
    expect(html).toContain("<title>Download GovernWorld Data Authority</title>");
    expect(html).toContain("<h1>Download GovernWorld Data Authority</h1>");
    expect(html).toMatch(/<img[^>]+src="data:image\/png;base64,/);
  });

  it("is self-contained with zero external stylesheets, scripts, or images", () => {
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/i);
    expect(html).not.toMatch(/<img[^>]+src="https?:/i);
  });

  it("uses zero gold, amber, or yellow styling", () => {
    expect(styleBlock).not.toMatch(/\b(gold|amber|yellow)\b/i);
    expect(styleBlock).not.toMatch(/#(d4af37|f59e0b|eab308|fbbf24|fcd34d|b45309|ffd700)/i);
  });

  it("places the full transparency notice strictly before the download buttons", () => {
    const noticeIdx = html.indexOf("GovernWorld Data Authority is live on the Chrome Web Store.");
    const codeIdx = html.indexOf("You get 100 percent of the code as promised.");
    const localIdx = html.indexOf("This is local first. Nothing leaves the device until you choose to link it with a pairing code.");
    const firstDownloadIdx = html.indexOf('id="download-chrome-btn"');
    const crxDownloadIdx = html.indexOf('id="download-crx-btn"');

    expect(noticeIdx).toBeGreaterThan(-1);
    expect(codeIdx).toBeGreaterThan(noticeIdx);
    expect(localIdx).toBeGreaterThan(codeIdx);
    expect(firstDownloadIdx).toBeGreaterThan(localIdx);
    expect(crxDownloadIdx).toBeGreaterThan(firstDownloadIdx);
  });

  it("lists all four release files and SHA-256 tokens with zero hardcoded version or hash", () => {
    expect(html).not.toContain("[INSERT_");
    expect(html).not.toContain("v0.5.0");
    expect(html).not.toContain("9a9e3640c27b1e7ea6a70989532f22f434c1501b0045610c865ee6eab175d750");

    for (const file of EXPECTED_FILES) {
      expect(html).toContain(file);
      expect(html).toContain(`${REPO_URL}/releases/download/{{TAG}}/${file}`);
    }
    for (const token of EXPECTED_HASH_TOKENS) {
      expect(html).toContain(token);
    }
    expect(html).toContain(REPO_URL);
    expect(html).toContain(TEMPLATED_RELEASE_URL);
    expect(html).toContain(TEMPLATED_SUMS_URL);
  });

  it("includes hash verification instructions for Windows, Mac, and Android", () => {
    expect(html).toContain("Verify the hash before you install");
    expect(html).toContain("Get-FileHash");
    expect(html).toContain("-Algorithm SHA256");
    expect(html).toContain("shasum -a 256");
    expect(html).toContain("Verify on desktop if you can.");
  });

  it("accurately describes Chromium, Firefox, and Mac Safari handoff packaging", () => {
    const installCards = html.match(/class="install-card"/g) ?? [];
    expect(installCards).toHaveLength(3);
    expect(html).toContain("Chrome, Edge or Brave");
    expect(html).toContain("Firefox (Desktop)");
    expect(html).toContain("Safari on Mac (Handoff Input)");
    expect(html).toContain("xcrun safari-web-extension-packager");
    expect(html).toContain("INSTALL.txt");
    expect(html).toContain("NOT directly installable");
    expect(html).not.toContain("Safari is not supported on Windows");
    expect(html).not.toMatch(/iphone|ipad/i);
  });

  it("includes bottom GitHub links, manual install note, and local promise closing line", () => {
    expect(html).toContain("View full source on GitHub");
    expect(html).toContain("Get it from the GitHub release instead");
    expect(html).toContain("If you do not want to use this page, you can always go to the GitHub release yourself");
    expect(html).toContain(
      "The local promise still holds on download. The full package downloads to your device and runs locally."
    );
  });
});
