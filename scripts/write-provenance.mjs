// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// CI/local CLI: write PROVENANCE.json + merged SHA256SUMS.txt for a release
// directory and verify every checksum (pure Node; works on win32 too).
//
//   node scripts/write-provenance.mjs --dir artifacts --version 0.7.0 \
//     --commit <full-sha> [--tag v0.7.0] [--run-url <url>] \
//     --files a.zip a.tar.gz ...
import { finalizeRelease } from "./release-packaging.mjs";

const args = process.argv.slice(2);
const opts = {};
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--files") { files.push(...args.slice(i + 1)); break; }
  if (args[i].startsWith("--")) opts[args[i].slice(2)] = args[++i];
}
for (const req of ["dir", "version", "commit"]) {
  if (!opts[req]) throw new Error(`--${req} is required (provenance must name its source)`);
}
if (!/^[0-9a-f]{40}$/.test(opts.commit)) {
  throw new Error(`--commit must be a full 40-char SHA, got: ${opts.commit}`);
}
if (files.length === 0) throw new Error("--files must list at least one artifact");

const { provenancePath, sumsPath } = finalizeRelease(opts.dir, {
  provenance: {
    product: "GovernWorld Data Authority",
    version: opts.version,
    sourceCommit: opts.commit,
    ...(opts.tag ? { tag: opts.tag } : {}),
    ...(opts["run-url"] ? { ciRunUrl: opts["run-url"] } : {}),
    builder: { node: process.version, platform: process.platform, arch: process.arch },
  },
  artifactNames: files,
});
console.log(`Provenance: ${provenancePath}`);
console.log(`Checksums:  ${sumsPath}`);
