// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// The document pipeline is the one part of this extension that must have no
// network path: it is handed raw document bytes and image pixels, and a remote
// fetch from inside it would mean protected content could reach a third party
// by a route nobody audits.
//
// tesseract.js makes that easy to get wrong by accident. Its defaults are
// remote: `workerPath` defaults to a jsDelivr URL, and inside the worker
// `langPath` defaults to a jsDelivr URL for @tesseract.js-data. We override all
// three. This file exists because "we override them" is a comment, and a
// comment does not fail when someone deletes a line.
//
// These assertions are deliberately about the *shape* of the configuration
// rather than about the contents of dist/, because dist/ is gitignored and
// absent in a clean checkout. The build-time pairing between the configured
// filenames and the files actually copied is covered separately by
// tests/dist-manifest.test.ts and tests/ocr-bundled-languages.test.ts.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function walkBuiltFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkBuiltFiles(p));
    else if (/\.(js|mjs|html|json)$/i.test(ent.name)) out.push(p);
  }
  return out;
}

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// assetUrl() calls chrome.runtime.getURL, which does not exist outside an
// extension context. Stubbing it lets this test assert the *shape* of the path
// - that it is a chrome-extension:// URL inside the package - which is the part
// that decides whether a fetch can leave the device.
beforeAll(() => {
  vi.stubGlobal("chrome", {
    runtime: { getURL: (p: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}` },
  });
});

const { buildOcrWorkerOptions } = await import("../src/document-pipeline/ocr.js");
const { BUNDLED_OCR_CODES, traineddataFile } = await import("../src/shared/ocrLanguages.js");
const { langDataPresent } = await import("../src/document-pipeline/ocr.js");

describe("OCR worker configuration has no remote path", () => {
  it("points worker, core, and language data at packaged assets", () => {
    const opts = buildOcrWorkerOptions();
    // Every path must be a chrome-extension:// asset URL, i.e. it carries the
    // extension origin rather than a host on the internet.
    for (const key of ["workerPath", "corePath", "langPath"] as const) {
      const value = opts[key];
      expect(typeof value, `${key} must be a string`).toBe("string");
      expect(value.length, `${key} must not be empty`).toBeGreaterThan(0);
      expect(value, `${key} must be a packaged extension asset`).toMatch(
        /^chrome-extension:\/\/[a-p]{32}\/assets\//,
      );
      expect(value, `${key} must not be an absolute URL`).not.toMatch(/^https?:\/\//i);
      expect(value, `${key} must not be protocol-relative`).not.toMatch(/^\/\//);
    }
  });

  it("disables the blob URL worker path", () => {
    // workerBlobURL: true would build a blob from the fetched script; false
    // keeps the packaged file authoritative.
    expect(buildOcrWorkerOptions().workerBlobURL).toBe(false);
  });

  it("never logs recognition output", () => {
    const opts = buildOcrWorkerOptions();
    expect(typeof opts.logger).toBe("function");
    // tesseract's logger is called with progress objects and, depending on
    // version, may include recognised text. It must swallow everything.
    expect(opts.logger("secret text" as never)).toBeUndefined();
  });

it("does not reintroduce a CDN fallback anywhere in the OCR source", () => {
    const src = readFileSync(join(extRoot, "src/document-pipeline/ocr.ts"), "utf8");
    // Only allowed in a comment explaining what is being overridden.
    const codeLines = src
      .split("\n")
      .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*"));
    const offenders = codeLines.filter((l) => /https?:\/\//i.test(l));
    expect(offenders, `remote URL in executable OCR code: ${offenders.join(" | ")}`).toEqual([]);
  });
});

describe("bundled language data and the selector cannot drift", () => {
  it("every advertised language has a traineddata file name", () => {
    for (const code of BUNDLED_OCR_CODES) {
      expect(traineddataFile(code), `no traineddata file for ${code}`).not.toBeNull();
    }
  });

  it("a single bundled language is the current, deliberate state", () => {
    // Not a wish, a record: the docs promise English only, and the store copy
    // says so. If this ever changes, the size decision has to be made again and
    // the guide-card copy updated with it.
    expect(BUNDLED_OCR_CODES).toEqual(["eng"]);
  });
});

const builtManifest = join(extRoot, "dist", "manifest.json");

describe.skipIf(!existsSync(builtManifest))("built dist/ contains no remote OCR or CDN code paths", () => {
  it("contains zero CDN host strings across all built .js/.mjs/.html/.json files", () => {
    const cdnRe = /cdn\.jsdelivr\.net|unpkg\.com|cdn\.skypack\.dev|ajax\.googleapis\.com|gstatic\.com/i;
    const files = walkBuiltFiles(join(extRoot, "dist"));
    const hits = files.filter((f) => cdnRe.test(readFileSync(f, "utf8")));
    expect(hits, `CDN host found in built files: ${hits.join(", ")}`).toEqual([]);
  });

  it("ships tesseract.worker.min.js without remote URLs or new Function() and guards importScripts()", () => {
    const worker = readFileSync(join(extRoot, "dist/assets/tesseract.worker.min.js"), "utf8");
    expect(worker).not.toMatch(/https?:\/\//i);
    expect(worker).not.toMatch(/\bnew\s+Function\s*\(/);
    expect(worker).toContain("Refusing remote importScripts");
  });

  it("bundles offscreen.js without tesseract CDN defaults or importScripts() blob loaders", () => {
    const offscreen = readFileSync(join(extRoot, "dist/offscreen.js"), "utf8");
    expect(offscreen).not.toMatch(/cdn\.jsdelivr\.net|unpkg\.com/i);
    expect(offscreen).not.toMatch(/\bimportScripts\s*\(/);
    expect(offscreen).toContain("Refusing to load Tesseract worker outside packaged extension assets");
  });

  it("loads zero remote <script src='http...'> elements in any built HTML page", () => {
    const htmlFiles = walkBuiltFiles(join(extRoot, "dist")).filter((f) => f.endsWith(".html"));
    const remoteScript = /<script[^>]+src\s*=\s*["']https?:/i;
    const offenders = htmlFiles.filter((f) => remoteScript.test(readFileSync(f, "utf8")));
    expect(offenders, `Remote <script src> in built HTML: ${offenders.join(", ")}`).toEqual([]);
  });
});
