// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Release packaging for the Chrome Web Store.
// Builds from the current (reviewed) commit and archives the exact dist output.
// Run from the repository root:
//   npm run release:zip            # build + zip current HEAD
//   npm run release:zip <commit>   # build + zip a specific reviewed commit
// Output:
//   release/governworld-redaction-<commit>.zip      (what the store accepts)
//   release/governworld-redaction-<commit>.tar.gz   (same payload, for mirrors)
//   release/SHA256SUMS.txt                              (checksums for both)
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertArchiveRoot, finalizeRelease, psQuote } from "./release-packaging.mjs";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(root, "..");
const commit = process.argv[2];

if (!commit) {
  throw new Error(
    "Refusing to package an un-reviewed commit: pass the approved commit SHA explicitly, e.g. `npm run release:zip <sha>`."
  );
}

const shell = { shell: true, cwd: pkgRoot, encoding: "utf8" };
const fullSha = execFileSync("git", ["rev-parse", commit], shell).trim();
const shortSha = execFileSync("git", ["rev-parse", "--short", commit], shell).trim();

{
  const headSha = execFileSync("git", ["rev-parse", "HEAD"], shell).trim();
  const targetSha = execFileSync("git", ["rev-parse", commit], shell).trim();
  if (headSha !== targetSha) {
    throw new Error(`Refusing to package un-reviewed commit: HEAD is ${headSha}, requested ${targetSha}. Check out the reviewed commit first.`);
  }
}

// The build consumes the working tree, so refuse to package a dirty tree:
// only the reviewed commit's exact content may be shipped.
const dirty = execFileSync("git", ["status", "--porcelain"], shell).trim();
if (dirty.length > 0) {
  throw new Error(`Refusing to package a dirty working tree. Commit or stash changes first:\n${dirty}`);
}

console.log(`Packaging reviewed commit ${shortSha}`);

execFileSync("npm", ["run", "build"], { shell: true, cwd: pkgRoot, stdio: "inherit" });

const distDir = join(pkgRoot, "dist");
if (!existsSync(distDir)) throw new Error("dist/ missing after build");

copyFileSync(join(pkgRoot, "LICENSE"), join(distDir, "LICENSE"));
const releaseDir = join(pkgRoot, "release");
mkdirSync(releaseDir, { recursive: true });
const outZip = join(releaseDir, `governworld-redaction-${shortSha}.zip`);
if (existsSync(outZip)) rmSync(outZip);

if (process.platform === "win32") {
  try {
    execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path ${psQuote(distDir + '\\*')} -DestinationPath ${psQuote(outZip)}`,
      ],
      { cwd: pkgRoot, stdio: "inherit" }
    );
  } catch {
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path ${psQuote(distDir + '\\*')} -DestinationPath ${psQuote(outZip)}`,
      ],
      { cwd: pkgRoot, stdio: "inherit" }
    );
  }
} else {
  execFileSync("zip", ["-r", "-q", outZip, "."], { cwd: distDir, stdio: "inherit" });
}
console.log(`Release zip: ${outZip}`);

// Same payload as a gzip tar, for mirrors that prefer it. Built from the same
// dist/ so the two can never disagree, and -C dist keeps the archive root flat
// like the zip. Windows bsdtar has no --sort/--owner, so timestamps and ownership
// are whatever the platform writes; the SHA256SUMS file below is the integrity
// record, not reproducibility of the bytes.
const outTar = join(releaseDir, `governworld-redaction-${shortSha}.tar.gz`);
if (existsSync(outTar)) rmSync(outTar);
execFileSync("tar", ["-czf", outTar, "-C", distDir, "."], { cwd: pkgRoot, stdio: "inherit" });
console.log(`Release tar: ${outTar}`);

assertArchiveRoot(outZip);
assertArchiveRoot(outTar);
const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
const artifactNames = [outZip, outTar].map((f) => f.split(/[\/]/).pop());
const { provenancePath, sumsPath, record } = finalizeRelease(releaseDir, {
  provenanceName: `governworld-redaction-${shortSha}.provenance.json`,
  provenance: {
    product: "GovernWorld Data Authority",
    version: pkg.version,
    sourceCommit: fullSha,
    builder: { node: process.version, platform: process.platform, arch: process.arch },
  },
  artifactNames,
});
console.log(`Provenance: ${provenancePath}`);
console.log(`Checksums:  ${sumsPath}`);
for (const a of record.artifacts) console.log(`  ${a.sha256}  ${a.name}`);
