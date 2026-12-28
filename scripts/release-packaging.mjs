// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Shared release-packaging primitives: provenance, checksums, archive readback.
//
// Pure Node on purpose: `sha256sum` and `unzip` do not exist on stock
// Windows, so packaging/verification must not shell out to them. Everything
// here (hashing, sums parse/verify, zip central-directory listing, gzip-tar
// header listing) runs identically on win32, darwin, and linux.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";

export function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Normalize an archive entry name to forward slashes, no leading ./ */
export function normalizeEntryName(name) {
  return name.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * List entry names in a zip by parsing the central directory directly.
 * No external unzip needed (absent on Windows).
 */
export function listZipEntries(file) {
  const buf = readFileSync(file);
  // End of central directory record: signature 0x06054b50, searched from EOF
  // (comment may follow, up to 64KiB).
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file}: not a zip (no end-of-central-directory)`);
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`${file}: corrupt central directory at entry ${n}`);
    }
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    names.push(normalizeEntryName(buf.toString("utf8", offset + 46, offset + 46 + nameLen)));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

/**
 * List entry names in a .tar.gz by gunzipping and walking ustar headers.
 * Handles the GNU longname ('L') and pax path ('x') extensions our payloads
 * can produce; no external tar needed for readback.
 */
export function listTarGzEntries(file) {
  const buf = gunzipSync(readFileSync(file));
  const names = [];
  let offset = 0;
  let pendingLongName = null;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break; // end-of-archive blocks
    const readStr = (start, len) =>
      header.toString("utf8", start, start + len).replace(/\0.*$/, "");
    const size = parseInt(readStr(124, 12).trim() || "0", 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const prefix = readStr(345, 155);
    const name = prefix ? `${prefix}/${readStr(0, 100)}` : readStr(0, 100);
    const dataStart = offset + 512;
    if (type === "L") {
      pendingLongName = buf.toString("utf8", dataStart, dataStart + size).replace(/\0.*$/, "");
    } else if (type === "x") {
      const pax = buf.toString("utf8", dataStart, dataStart + size);
      const m = /(?:^|\n)\d+ path=([^\n]*)/.exec(pax);
      if (m) pendingLongName = m[1];
    } else if (type === "0" || type === "\0" || type === "5") {
      names.push(normalizeEntryName(pendingLongName ?? name));
      pendingLongName = null;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return names;
}

/** Assert manifest.json + LICENSE sit at the archive root (zip or tar.gz). */
export function assertArchiveRoot(file, required = ["manifest.json", "LICENSE"]) {
  const names = file.endsWith(".zip") ? listZipEntries(file) : listTarGzEntries(file);
  for (const req of required) {
    if (!names.includes(req)) throw new Error(`${file} missing ${req} at root`);
  }
  return names;
}

/** Parse SHA256SUMS.txt text into a Map(basename -> hash). Rejects dupes. */
export function parseSums(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (!m) throw new Error(`malformed SHA256SUMS line: ${line}`);
    const name = basename(m[2].trim());
    if (map.has(name)) throw new Error(`duplicate SHA256SUMS entry: ${name}`);
    map.set(name, m[1]);
  }
  return map;
}

/**
 * Verify every entry in <dir>/SHA256SUMS.txt against the file on disk.
 * Pure-Node replacement for `sha256sum -c` (absent on Windows).
 */
export function verifySums(dir) {
  const sumsPath = join(dir, "SHA256SUMS.txt");
  const entries = parseSums(readFileSync(sumsPath, "utf8"));
  if (entries.size === 0) throw new Error(`${sumsPath}: no entries`);
  for (const [name, expected] of entries) {
    const file = join(dir, name);
    if (!existsSync(file)) throw new Error(`SHA256SUMS entry missing on disk: ${name}`);
    const actual = sha256File(file);
    if (actual !== expected) {
      throw new Error(`checksum mismatch for ${name}: sums=${expected} actual=${actual}`);
    }
    console.log(`${name}: OK`);
  }
  return entries;
}

/**
 * Write provenance sidecar + merge checksums, then verify.
 *
 * Provenance ties the exact artifact bytes to the reviewed source commit,
 * version, and (in CI) tag/run, so a downloaded zip+SHA256SUMS pair can be
 * traced to its source instead of floating as an anonymous version number.
 * The provenance file itself is checksummed in SHA256SUMS.txt.
 *
 * Sums are MERGED, never clobbered: release:zip and release:browsers share
 * release/, and each must preserve the other's entries for files still on
 * disk. Entries whose files are gone are dropped; new entries win.
 */
export function finalizeRelease(dir, { provenanceName = "PROVENANCE.json", provenance, artifactNames }) {
  const artifacts = artifactNames.map((name) => {
    const file = join(dir, name);
    if (!existsSync(file)) throw new Error(`artifact missing: ${file}`);
    return { name, sha256: sha256File(file), size: statSync(file).size };
  });
  const record = {
    schema: "governworld-release-provenance/1",
    ...provenance,
    artifacts,
  };
  const provenancePath = join(dir, provenanceName);
  writeFileSync(provenancePath, JSON.stringify(record, null, 2) + "\n");

  const sumsPath = join(dir, "SHA256SUMS.txt");
  const merged = existsSync(sumsPath) ? parseSums(readFileSync(sumsPath, "utf8")) : new Map();
  for (const name of [...merged.keys()]) {
    if (!existsSync(join(dir, name))) merged.delete(name);
  }
  for (const a of artifacts) merged.set(a.name, a.sha256);
  merged.set(provenanceName, sha256File(provenancePath));
  const lines = [...merged.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, hash]) => `${hash}  ${name}`);
  writeFileSync(sumsPath, lines.join("\n") + "\n");
  verifySums(dir);
  return { provenancePath, sumsPath, record };
}

/** Escape a path for a PowerShell single-quoted string literal. */
export function psQuote(path) {
  return `'${String(path).replace(/'/g, "''")}'`;
}
