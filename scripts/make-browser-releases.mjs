// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Per-browser release packaging: one verified artifact per browser family.
//
// Run from the repository root:
//   npm run release:browsers <commit>   # build all payloads + zip Chromium & Firefox
//
// Output (all recorded in release/SHA256SUMS.txt, never fabricated):
//   release/governworld-chrome-v<V>.zip (+ .tar.gz mirror)
//   release/governworld-firefox-v<V>.zip  (+ .tar.gz mirror)
//   release/governworld-safari-handoff-v<V>.zip (+ .tar.gz mirror)
//   release/SHA256SUMS.txt
//
// The Safari handoff is a packaging *input*, not an installable extension:
// the payload plus docs/DEV-MODE-INSTALL.md staged as INSTALL.txt, for
// `xcrun safari-web-extension-packager` or the App Store Connect web
// packager. The "-handoff" suffix and the sums note say so explicitly, so no
// row reads as a distributable Safari release.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertArchiveRoot, finalizeRelease, psQuote } from "./release-packaging.mjs";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(root, "..");
const commit = process.argv[2];

if (!commit) {
  throw new Error(
    "Refusing to package an un-reviewed commit: pass the approved commit SHA explicitly, e.g. `npm run release:browsers <sha>`."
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

const dirty = execFileSync("git", ["status", "--porcelain"], shell).trim();
if (dirty.length > 0) {
  throw new Error(`Refusing to package a dirty working tree. Commit or stash changes first:\n${dirty}`);
}

console.log(`Packaging reviewed commit ${shortSha} for every browser target`);

execFileSync("npm", ["run", "build"], { shell: true, cwd: pkgRoot, stdio: "inherit" });
execFileSync("npm", ["run", "build:firefox"], { shell: true, cwd: pkgRoot, stdio: "inherit" });
execFileSync("npm", ["run", "build:safari"], { shell: true, cwd: pkgRoot, stdio: "inherit" });

const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
const version = pkg.version;

const releaseDir = join(pkgRoot, "release");
mkdirSync(releaseDir, { recursive: true });

const artifactNames = [];

/** Zip + tar one payload directory. Returns the artifact file names. */
function packageTarget(family, distName) {
  const distDir = join(pkgRoot, distName);
  if (!existsSync(distDir)) throw new Error(`${distName}/ missing after build`);
  const base = `governworld-${family}-v${version}`;
  const outZip = join(releaseDir, `${base}.zip`);
  const outTar = join(releaseDir, `${base}.tar.gz`);
  copyFileSync(join(pkgRoot, "LICENSE"), join(distDir, "LICENSE"));
  if (existsSync(outZip)) rmSync(outZip);
  if (existsSync(outTar)) rmSync(outTar);
  if (process.platform === "win32") {
    try {
      execFileSync(
        "pwsh",
        ["-NoProfile", "-Command", `Compress-Archive -Path ${psQuote(distDir + '\\*')} -DestinationPath ${psQuote(outZip)}`],
        { cwd: pkgRoot, stdio: "inherit" }
      );
    } catch {
      execFileSync(
        "powershell",
        ["-NoProfile", "-Command", `Compress-Archive -Path ${psQuote(distDir + '\\*')} -DestinationPath ${psQuote(outZip)}`],
        { cwd: pkgRoot, stdio: "inherit" }
      );
    }
  } else {
    execFileSync("zip", ["-r", "-q", outZip, "."], { cwd: distDir, stdio: "inherit" });
  }
  execFileSync("tar", ["-czf", outTar, "-C", distDir, "."], { cwd: pkgRoot, stdio: "inherit" });
  console.log(`Release ${family}: ${outZip}`);
  // Readback: manifest+LICENSE at root in both archives (pure Node; no unzip/sha256sum on win32).
  assertArchiveRoot(outZip);
  assertArchiveRoot(outTar);
  artifactNames.push(`${base}.zip`, `${base}.tar.gz`);
}

packageTarget("chrome", "dist");
packageTarget("firefox", "dist-firefox");

// Safari handoff: stage the payload plus the install rules, then package it
// under an explicit -handoff name. Not a distributable; see header comment.
{
  copyFileSync(
    join(pkgRoot, "docs", "DEV-MODE-INSTALL.md"),
    join(pkgRoot, "dist-safari", "INSTALL.txt")
  );
  packageTarget("safari-handoff", "dist-safari");
}

const { provenancePath, sumsPath } = finalizeRelease(releaseDir, {
  provenance: {
    product: "GovernWorld Data Authority",
    version,
    sourceCommit: fullSha,
    builder: { node: process.version, platform: process.platform, arch: process.arch },
  },
  artifactNames,
});
console.log(`Provenance: ${provenancePath}`);
console.log(`Checksums:  ${sumsPath}`);
