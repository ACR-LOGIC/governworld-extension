// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Fresh-checkout install contract.
//
// typescript-eslint declares @typescript/native as an optional peer whose
// range points at a TypeScript 7.1 prerelease, while this repo deliberately
// pins the stable native compiler as a direct devDependency. npm 10 treated
// that optional peer as a missing lockfile entry and refused `npm ci`;
// npm 11 accepted the same lockfile. The self-referential override tells
// both npm generations to resolve the peer to the direct dependency, so a
// fresh checkout installs with the documented npm 10+ toolchain.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("fresh-checkout toolchain install", () => {
  it("pins the optional native-TypeScript peer to the direct dependency", () => {
    const pkg = JSON.parse(readFileSync(join(extRoot, "package.json"), "utf8"));
    expect(pkg.engines?.npm).toBe(">=10");
    expect(pkg.devDependencies?.["@typescript/native"]).toBe(
      "npm:typescript@^7.0.2",
    );
    expect(pkg.overrides?.["@typescript/native"]).toBe("$@typescript/native");
  });

  it("accepts the committed lockfile in an isolated npm ci dry run", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-npm-ci-"));
    try {
      copyFileSync(join(extRoot, "package.json"), join(dir, "package.json"));
      copyFileSync(
        join(extRoot, "package-lock.json"),
        join(dir, "package-lock.json"),
      );
      // npm.cmd is a Windows batch file; spawnSync cannot execute it directly
      // (EINVAL). Use `npm`, which Windows resolves via PATHEXT on all platforms.
      const npm = "npm";
      const out = execFileSync(
        npm,
        [
          "ci",
          "--dry-run",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
        ],
        { cwd: dir, encoding: "utf8", timeout: 60_000, shell: true },
      );
      expect(out).toMatch(/added \d+ packages/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
