// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import {
  assertArchiveRoot,
  finalizeRelease,
  listTarGzEntries,
  listZipEntries,
  normalizeEntryName,
  parseSums,
  psQuote,
  verifySums,
} from "../scripts/release-packaging.mjs";

/** Minimal stored (no compression) zip with the given entry names. */
function makeZip(names: string[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

/** Minimal ustar .tar.gz with the given entry names (empty files). */
function makeTarGz(names: string[]): Buffer {
  const blocks: Buffer[] = [];
  for (const name of names) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write("00000000000\0", 124, 12, "utf8"); // size 0
    header[156] = "0".charCodeAt(0);
    header.write("ustar\0", 257, 6, "utf8");
    blocks.push(header);
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

describe("release packaging (provenance / sums / win32)", () => {
  it("lists zip entries from the central directory, normalizing win32 backslashes", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-pkg-"));
    const zip = join(dir, "a.zip");
    writeFileSync(zip, makeZip(["manifest.json", "LICENSE", "assets\\icon.png"]));
    expect(listZipEntries(zip)).toEqual(["manifest.json", "LICENSE", "assets/icon.png"]);
    expect(assertArchiveRoot(zip)).toContain("manifest.json");
    expect(normalizeEntryName("./manifest.json")).toBe("manifest.json");
  });

  it("lists tar.gz entries from ustar headers", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-pkg-"));
    const tar = join(dir, "a.tar.gz");
    writeFileSync(tar, makeTarGz(["./manifest.json", "./LICENSE"]));
    expect(listTarGzEntries(tar)).toEqual(["manifest.json", "LICENSE"]);
    expect(assertArchiveRoot(tar)).toContain("LICENSE");
  });

  it("rejects an archive missing LICENSE at root", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-pkg-"));
    const zip = join(dir, "a.zip");
    writeFileSync(zip, makeZip(["manifest.json"]));
    expect(() => assertArchiveRoot(zip)).toThrow(/missing LICENSE/);
  });

  it("finalizeRelease writes provenance, checksums it, merges sums, verifies", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-pkg-"));
    writeFileSync(join(dir, "governworld-chrome-v0.7.0.zip"), "chrome-bytes");
    const first = finalizeRelease(dir, {
      provenance: { version: "0.7.0", sourceCommit: "a".repeat(40) },
      artifactNames: ["governworld-chrome-v0.7.0.zip"],
    });
    const record = JSON.parse(readFileSync(first.provenancePath, "utf8"));
    expect(record.sourceCommit).toBe("a".repeat(40));
    expect(record.artifacts[0].name).toBe("governworld-chrome-v0.7.0.zip");
    expect(record.artifacts[0].sha256).toMatch(/^[0-9a-f]{64}$/);

    // Second script sharing the dir must merge, not clobber, prior entries.
    writeFileSync(join(dir, "governworld-redaction-abc.zip"), "redaction-bytes");
    finalizeRelease(dir, {
      provenanceName: "governworld-redaction-abc.provenance.json",
      provenance: { version: "0.7.0", sourceCommit: "a".repeat(40) },
      artifactNames: ["governworld-redaction-abc.zip"],
    });
    const sums = parseSums(readFileSync(join(dir, "SHA256SUMS.txt"), "utf8"));
    expect([...sums.keys()].sort()).toEqual([
      "PROVENANCE.json",
      "governworld-chrome-v0.7.0.zip",
      "governworld-redaction-abc.provenance.json",
      "governworld-redaction-abc.zip",
    ]);
    expect(verifySums(dir).size).toBe(4);
  });

  it("verifySums fails closed on tampered or missing files and duplicate lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-pkg-"));
    writeFileSync(join(dir, "a.zip"), "original");
    finalizeRelease(dir, {
      provenance: { version: "0.7.0", sourceCommit: "b".repeat(40) },
      artifactNames: ["a.zip"],
    });
    writeFileSync(join(dir, "a.zip"), "tampered");
    expect(() => verifySums(dir)).toThrow(/checksum mismatch/);
    expect(() => parseSums(`${"c".repeat(64)}  a.zip\n${"d".repeat(64)}  a.zip\n`)).toThrow(/duplicate/);
  });

  it("quotes PowerShell paths with embedded single quotes (win32)", () => {
    expect(psQuote("C:\\Users\\O'Brien\\dist\\*")).toBe("'C:\\Users\\O''Brien\\dist\\*'");
  });

  it("packaging scripts do not shell out to sha256sum/unzip (absent on win32)", () => {
    for (const script of ["make-browser-releases.mjs", "make-release.mjs", "write-provenance.mjs"]) {
      const src = readFileSync(resolve("scripts", script), "utf8");
      expect(src).not.toMatch(/execFileSync\("(sha256sum|unzip)"/);
    }
    for (const wf of ["release.yml", "store-zip-artifact.yml"]) {
      const src = readFileSync(resolve(".github/workflows", wf), "utf8");
      expect(src).toContain("PROVENANCE.json");
      expect(src).toContain("write-provenance.mjs");
      expect(src).not.toContain("sha256sum");
    }
  });
});
