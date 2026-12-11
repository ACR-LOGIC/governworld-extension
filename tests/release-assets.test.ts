// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error -- untyped ESM release helper in scripts/
import { parseSha256Sums, renderReleaseNotes, renderDownloadPage } from "../scripts/render-release-assets.mjs";

const releaseTemplate = readFileSync(resolve("docs/publishing/RELEASE_NOTES_TEMPLATE.md"), "utf8");
const downloadTemplate = readFileSync(resolve("download/index.html"), "utf8");

describe("release packaging templates & renderer", () => {
  const sampleSums = [
    `${"a".repeat(64)}  governworld-chrome-v0.6.0.zip`,
    `${"b".repeat(64)}  governworld-firefox-v0.6.0.zip`,
    `${"c".repeat(64)}  governworld-safari-handoff-v0.6.0.zip`,
    `${"d".repeat(64)}  governworld-v0.6.0.crx`,
  ].join("\n");

  it("parses SHA256SUMS lines keyed by basename", () => {
    const parsed = parseSha256Sums(`${"e".repeat(64)}  artifacts/governworld-chrome-v0.6.0.zip\n`);
    expect(parsed.get("governworld-chrome-v0.6.0.zip")).toBe("e".repeat(64));
  });

  it("renders RELEASE_NOTES_TEMPLATE.md with real hashes, PR titles, and compare link", () => {
    const out = renderReleaseNotes({
      template: releaseTemplate,
      tag: "v0.6.0",
      version: "0.6.0",
      checksumsText: sampleSums,
      prTitles: ["Delete community rules fetch (locked Nov 25)", "Release packaging: CRX pack step"],
      prevTag: "v0.5.0",
    });

    expect(out).toContain("## Install Files — GovernWorld Data Authority 0.6.0 (v0.6.0)");
    expect(out).toContain(`\`governworld-chrome-v0.6.0.zip\``);
    expect(out).toContain(`\`${"a".repeat(64)}\``);
    expect(out).toContain(`\`governworld-firefox-v0.6.0.zip\``);
    expect(out).toContain(`\`${"b".repeat(64)}\``);
    expect(out).toContain(`\`governworld-safari-handoff-v0.6.0.zip\``);
    expect(out).toContain(`\`${"c".repeat(64)}\``);
    expect(out).toContain(`\`governworld-v0.6.0.crx\``);
    expect(out).toContain(`\`${"d".repeat(64)}\``);
    expect(out).toContain("- Delete community rules fetch (locked Nov 25)");
    expect(out).toContain("- Release packaging: CRX pack step");
    expect(out).toContain("**Full Changelog:** https://github.com/ACR-LOGIC/governworld-extension/compare/v0.5.0...v0.6.0");
    expect(out).not.toContain("<SHA256>");
    expect(out).not.toContain("<TAG>");
    expect(out).not.toContain("<VERSION>");
  });

  it("explicitly marks CRX as not included instead of fabricating a hash when CRX_PRIVATE_KEY is unset", () => {
    const sumsWithoutCrx = [
      `${"a".repeat(64)}  governworld-chrome-v0.6.0.zip`,
      `${"b".repeat(64)}  governworld-firefox-v0.6.0.zip`,
      `${"c".repeat(64)}  governworld-safari-handoff-v0.6.0.zip`,
    ].join("\n");

    const notes = renderReleaseNotes({
      template: releaseTemplate,
      tag: "v0.6.0",
      version: "0.6.0",
      checksumsText: sumsWithoutCrx,
      prTitles: ["Initial multi-browser build"],
    });
    expect(notes).toContain("Not included (`CRX_PRIVATE_KEY` secret not configured)");

    const page = renderDownloadPage({
      htmlTemplate: downloadTemplate,
      tag: "v0.6.0",
      version: "0.6.0",
      checksumsText: sumsWithoutCrx,
    });
    expect(page).toContain("Not included in this release (CRX_PRIVATE_KEY secret not configured)");
    expect(page).toContain("a".repeat(64));
    expect(page).toContain("b".repeat(64));
    expect(page).toContain("c".repeat(64));
    expect(page).not.toContain("{{");
  });
});
