// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Renders release notes from docs/publishing/RELEASE_NOTES_TEMPLATE.md and the
// multi-browser download page from download/index.html using real SHA256SUMS.txt
// digests and real merged PR / commit titles.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Parses `sha256sum` output lines (`<64-hex>  <path>`) keyed by file basename.
 */
export function parseSha256Sums(checksumsText) {
  const map = new Map();
  for (const rawLine of String(checksumsText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const sha = match[1].toLowerCase();
    const file = basename(match[2].trim().replace(/\\/g, "/"));
    map.set(file, sha);
  }
  return map;
}

/**
 * Replaces every release asset row in RELEASE_NOTES_TEMPLATE.md with the real
 * file names and SHA-256 digests from `SHA256SUMS.txt`, plus real PR titles.
 */
export function renderReleaseNotes({
  template,
  tag,
  version,
  checksumsText,
  prTitles = [],
  prevTag = "",
  repoSlug = "ACR-LOGIC/governworld-extension",
}) {
  const cleanTag = String(tag).trim();
  const cleanVersion = String(version || cleanTag.replace(/^v/i, "")).trim();
  const sums = parseSha256Sums(checksumsText);

  const chromeFile = `governworld-chrome-${cleanTag}.zip`;
  const firefoxFile = `governworld-firefox-${cleanTag}.zip`;
  const safariFile = `governworld-safari-handoff-${cleanTag}.zip`;
  const crxFile = `governworld-${cleanTag}.crx`;

  const rowDefs = [
    { file: chromeFile, templateName: "`governworld-chrome-<TAG>.zip`", fallback: "MISSING" },
    { file: firefoxFile, templateName: "`governworld-firefox-<TAG>.zip`", fallback: "MISSING" },
    { file: safariFile, templateName: "`governworld-safari-handoff-<TAG>.zip`", fallback: "MISSING" },
    { file: crxFile, templateName: "`governworld-<TAG>.crx`", fallback: "Not included (`CRX_PRIVATE_KEY` secret not configured)" },
  ];

  let out = template
    .replaceAll("<VERSION>", cleanVersion)
    .replaceAll("<TAG>", cleanTag);

  for (const row of rowDefs) {
    const expectedPrefix = `| \`${row.file}\` |`;
    const hash = sums.get(row.file) ?? row.fallback;
    out = out
      .split(/\r?\n/)
      .map((line) => {
        if (line.startsWith(expectedPrefix)) {
          return line.replace("`<SHA256>`", hash === row.fallback && !/^[0-9a-f]{64}$/.test(hash) ? `_${hash}_` : `\`${hash}\``);
        }
        return line;
      })
      .join("\n");
  }

  const normalizedTitles = prTitles
    .map((line) => line.trim().replace(/^-\s+/, ""))
    .filter(Boolean);
  const changelogLines = normalizedTitles.length > 0
    ? normalizedTitles.map((title) => `- ${title}`).join("\n")
    : `- Release ${cleanTag}`;

  out = out.replace(
    "- <one line per merged PR since the last tag — real titles only, no invented entries>",
    changelogLines,
  );

  const compareUrl = prevTag
    ? `https://github.com/${repoSlug}/compare/${prevTag}...${cleanTag}`
    : `https://github.com/${repoSlug}/releases/tag/${cleanTag}`;
  out = out.replace("<link to the tag comparison>", compareUrl);

  return out;
}

/**
 * Renders download/index.html with concrete tag, version, and real SHA-256 digests.
 */
export function renderDownloadPage({ htmlTemplate, tag, version, checksumsText }) {
  const cleanTag = String(tag).trim();
  const cleanVersion = String(version || cleanTag.replace(/^v/i, "")).trim();
  const sums = parseSha256Sums(checksumsText);

  const chromeSha = sums.get(`governworld-chrome-${cleanTag}.zip`) ?? "Unavailable";
  const firefoxSha = sums.get(`governworld-firefox-${cleanTag}.zip`) ?? "Unavailable";
  const safariSha = sums.get(`governworld-safari-handoff-${cleanTag}.zip`) ?? "Unavailable";
  const crxSha = sums.get(`governworld-${cleanTag}.crx`) ?? "Not included in this release (CRX_PRIVATE_KEY secret not configured)";

  return htmlTemplate
    .replaceAll("{{TAG}}", cleanTag)
    .replaceAll("{{VERSION}}", cleanVersion)
    .replaceAll("{{CHROME_ZIP_SHA256}}", chromeSha)
    .replaceAll("{{FIREFOX_ZIP_SHA256}}", firefoxSha)
    .replaceAll("{{SAFARI_HANDOFF_ZIP_SHA256}}", safariSha)
    .replaceAll("{{CRX_SHA256}}", crxSha);
}

function readArg(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return "";
  return argv[idx + 1] ?? "";
}

function main() {
  const argv = process.argv.slice(2);
  const tag = readArg(argv, "--tag");
  if (!tag) {
    throw new Error("Missing required --tag argument (e.g. --tag v0.5.0)");
  }
  const version = readArg(argv, "--version") || tag.replace(/^v/i, "");
  const checksumsPath = resolve(readArg(argv, "--checksums") || "artifacts/SHA256SUMS.txt");
  const prTitlesPath = readArg(argv, "--pr-titles-file");
  const prevTag = readArg(argv, "--prev-tag");
  const repoSlug = readArg(argv, "--repo") || "ACR-LOGIC/governworld-extension";
  const notesTemplatePath = resolve(readArg(argv, "--notes-template") || "docs/publishing/RELEASE_NOTES_TEMPLATE.md");
  const downloadTemplatePath = resolve(readArg(argv, "--download-template") || "download/index.html");
  const outNotesPath = resolve(readArg(argv, "--out-notes") || "artifacts/RELEASE_NOTES.md");
  const outDownloadPath = resolve(readArg(argv, "--out-download") || "artifacts/download-index.html");

  const checksumsText = readFileSync(checksumsPath, "utf8");
  const prTitles = prTitlesPath
    ? readFileSync(resolve(prTitlesPath), "utf8").split(/\r?\n/).filter(Boolean)
    : [];

  const renderedNotes = renderReleaseNotes({
    template: readFileSync(notesTemplatePath, "utf8"),
    tag,
    version,
    checksumsText,
    prTitles,
    prevTag,
    repoSlug,
  });
  mkdirSync(dirname(outNotesPath), { recursive: true });
  writeFileSync(outNotesPath, renderedNotes, "utf8");

  const renderedHtml = renderDownloadPage({
    htmlTemplate: readFileSync(downloadTemplatePath, "utf8"),
    tag,
    version,
    checksumsText,
  });
  mkdirSync(dirname(outDownloadPath), { recursive: true });
  writeFileSync(outDownloadPath, renderedHtml, "utf8");

  console.log(`Rendered ${outNotesPath} and ${outDownloadPath} for ${tag}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  main();
}
