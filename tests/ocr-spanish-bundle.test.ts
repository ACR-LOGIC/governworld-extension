// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const createWorkerMock = vi.fn();
vi.mock("tesseract.js", () => ({
  createWorker: (...args: unknown[]) => createWorkerMock(...args),
}));

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Item 9: Bundled Spanish OCR traineddata & bilingual spa+eng", () => {
  beforeEach(() => {
    createWorkerMock.mockReset();
    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (p: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
      },
    });
  });

  afterEach(async () => {
    const ocr = await import("../src/document-pipeline/ocr.js");
    await ocr.resetOcr();
    vi.unstubAllGlobals();
  });

  it("vendors a valid gzipped Spanish 4.0.0 traineddata file alongside English", () => {
    const spaPath = join(extRoot, "vendor", "tessdata", "spa.traineddata.gz");
    expect(existsSync(spaPath)).toBe(true);
    const gz = readFileSync(spaPath);
    expect(gz.byteLength).toBeGreaterThan(7_000_000);
    const raw = gunzipSync(gz);
    expect(raw.byteLength).toBeGreaterThan(10_000_000);
  });

  it("exposes three picker options (eng, spa, spa+eng) backed by two bundled files", async () => {
    const { BUNDLED_OCR_LANGUAGES, OCR_LANGUAGE_OPTIONS, parseOcrLanguageComponents, traineddataFilesForSelection } =
      await import("../src/shared/ocrLanguages.js");

    expect(BUNDLED_OCR_LANGUAGES.map((l) => l.code)).toEqual(["eng", "spa"]);
    // Bilingual is Spanish-first: measured, eng+spa dropped diacritics on a
    // Spanish page and spa alone mangled "@"; spa+eng read both languages
    // exactly. Legacy eng+spa still parses and normalizes to spa+eng.
    expect(OCR_LANGUAGE_OPTIONS.map((o) => o.code)).toEqual(["eng", "spa", "spa+eng"]);
    expect(parseOcrLanguageComponents("spa+eng")).toEqual(["spa", "eng"]);
    expect(traineddataFilesForSelection("spa+eng")).toEqual(["spa.traineddata.gz", "eng.traineddata.gz"]);
    expect(parseOcrLanguageComponents("eng+fra")).toBeNull();
    expect(parseOcrLanguageComponents("")).toBeNull();
  });

  it("lazy-loads spa on selection and supports spa+eng in a single pass without CDN URLs", async () => {
    const reinitialize = vi.fn().mockResolvedValue(undefined);
    const terminate = vi.fn().mockResolvedValue(undefined);
    createWorkerMock.mockResolvedValue({ reinitialize, terminate });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true })
    );

    const { getWorker } = await import("../src/document-pipeline/ocr.js");

    // Initially loads only English when English is requested
    await getWorker("eng");
    expect(createWorkerMock).toHaveBeenCalledTimes(1);
    expect(createWorkerMock.mock.calls[0][0]).toBe("eng");
    const opts = createWorkerMock.mock.calls[0][2] as { langPath: string };
    expect(opts.langPath).toBe("chrome-extension://abcdefghijklmnopabcdefghijklmnop/assets/tessdata");
    expect(opts.langPath.endsWith("/")).toBe(false);

    // Selecting Spanish lazy-loads spa via reinitialize on the worker
    await getWorker("spa");
    expect(reinitialize).toHaveBeenCalledWith("spa", 1);

    // Selecting bilingual runs Spanish-first as one combined pass, and a
    // legacy stored "eng+spa" request is normalized to the same order.
    await getWorker("spa+eng");
    expect(reinitialize).toHaveBeenCalledWith("spa+eng", 1);

    // A legacy stored "eng+spa" request normalizes to Spanish-first too.
    const ocr = await import("../src/document-pipeline/ocr.js");
    await ocr.resetOcr();
    await getWorker("eng+spa");
    expect(createWorkerMock.mock.calls.at(-1)?.[0]).toBe("spa+eng");
  });

  it("fails closed if spa.traineddata.gz is missing — never silently falls back to English", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("spa.traineddata.gz")) return Promise.resolve({ ok: false, status: 404 });
        return Promise.resolve({ ok: true, status: 200 });
      })
    );

    const { getWorker, verifyBundledOcrAssets } = await import("../src/document-pipeline/ocr.js");
    await expect(getWorker("spa")).rejects.toThrow(/Spanish.*missing/i);
    await expect(getWorker("spa+eng")).rejects.toThrow(/Spanish.*missing/i);
    expect(createWorkerMock).not.toHaveBeenCalled();

    const check = await verifyBundledOcrAssets();
    expect(check.ok).toBe(false);
    expect(check.available).toEqual(["eng"]);
    expect(check.missing).toEqual(["spa"]);
  });
});
