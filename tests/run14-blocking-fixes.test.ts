// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Run14 blocking fixes (Dec 27, 2026):
 * 1. Sandbox/offscreen P0 — offscreen has no chrome.storage; the service
 *    worker delegates the resolved sandbox mode per job. Encrypted staged
 *    records must decrypt under delegation, writes must encrypt, and an
 *    absent/invalid delegation must fail closed (never plaintext staging).
 * 2. Popup tile count must use the same count summary as the compact bar
 *    while a scan is on screen (tile 16 vs compact/masks 5).
 * 3. Scan Complete banner must not show while scanning.
 * (Undo-all stepwise coalescing is covered in mask-undo-worker.test.ts.)
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  decryptFromStaging,
  encryptForStaging,
  encryptStagedBytes,
  isDelegatedStagedCrypto,
  isEncryptedStagedBytes,
  withDelegatedStagedCrypto,
  DocSandboxLockedError,
} from "../src/shared/docSandbox.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

function keyB64(): { key: Uint8Array; b64: string } {
  const key = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const b of key) binary += String.fromCharCode(b);
  return { key, b64: btoa(binary) };
}

const text = (buf: ArrayBuffer): string => new TextDecoder().decode(buf);
const bytes = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("Run14 P0: delegated staged crypto (offscreen has no chrome.storage)", () => {
  it("encrypted staged record decrypts under delegated unlocked mode", async () => {
    const { key, b64 } = keyB64();
    const envelope = await encryptStagedBytes(key, "doc1", bytes("123-45-6789"));
    expect(isEncryptedStagedBytes(envelope)).toBe(true);
    const plain = await withDelegatedStagedCrypto({ mode: "unlocked", keyB64: b64 }, () =>
      decryptFromStaging("doc1", envelope),
    );
    expect(text(plain)).toBe("123-45-6789");
  });

  it("writes under delegated unlocked mode are encrypted, never plaintext", async () => {
    const { b64 } = keyB64();
    const stored = await withDelegatedStagedCrypto({ mode: "unlocked", keyB64: b64 }, () =>
      encryptForStaging("preview1", bytes("page image bytes")),
    );
    expect(isEncryptedStagedBytes(stored)).toBe(true);
    expect(text(stored)).not.toContain("page image bytes");
  });

  it("absent or invalid delegation fails closed for reads and writes", async () => {
    const { key } = keyB64();
    const envelope = await encryptStagedBytes(key, "doc1", bytes("secret"));
    for (const bad of [undefined, null, {}, { mode: "unlocked" }, { mode: "unlocked", keyB64: "AAAA" }, { mode: "locked" }]) {
      await expect(
        withDelegatedStagedCrypto(bad, () => decryptFromStaging("doc1", envelope)),
      ).rejects.toBeInstanceOf(DocSandboxLockedError);
      await expect(
        withDelegatedStagedCrypto(bad, () => encryptForStaging("doc1", bytes("secret"))),
      ).rejects.toBeInstanceOf(DocSandboxLockedError);
    }
  });

  it("delegated skipped-unprotected stays honestly plaintext; unconfigured passes through", async () => {
    const skipped = await withDelegatedStagedCrypto({ mode: "skipped-unprotected" }, () =>
      encryptForStaging("doc1", bytes("plain")),
    );
    expect(text(skipped)).toBe("plain");
    const unconfigured = await withDelegatedStagedCrypto({ mode: "unconfigured" }, () =>
      encryptForStaging("doc1", bytes("plain")),
    );
    expect(text(unconfigured)).toBe("plain");
    // But an encrypted record under skipped/unconfigured still refuses.
    const { key } = keyB64();
    const envelope = await encryptStagedBytes(key, "doc1", bytes("secret"));
    await expect(
      withDelegatedStagedCrypto({ mode: "skipped-unprotected" }, () => decryptFromStaging("doc1", envelope)),
    ).rejects.toBeInstanceOf(DocSandboxLockedError);
  });

  it("delegation validator rejects wrong-length keys", () => {
    expect(isDelegatedStagedCrypto({ mode: "unlocked", keyB64: keyB64().b64 })).toBe(true);
    expect(isDelegatedStagedCrypto({ mode: "unlocked", keyB64: btoa("short") })).toBe(false);
    expect(isDelegatedStagedCrypto({ mode: "whatever" })).toBe(false);
  });

  it("wiring: worker delegates per job, offscreen wraps job + blob, no setAccessLevel fix", () => {
    const browser = read("src/document-pipeline/browser.ts");
    expect(browser).toContain("delegatedStagedCryptoForOffscreen");
    expect(browser).toContain("stagedCrypto,");
    const offscreen = read("src/offscreen/offscreen.ts");
    expect(offscreen).toContain("withDelegatedStagedCrypto(raw.stagedCrypto");
    expect(offscreen).toContain("withDelegatedStagedCrypto(req.stagedCrypto");
    const sw = read("src/service-worker/index.ts");
    expect(sw).not.toContain("setAccessLevel?.");
    expect(sw).toContain("stagedCrypto: await delegatedStagedCryptoForOffscreen()");
  });
});

describe("Run14 popup count + banner", () => {
  it("tiles use the current count summary while a scan is on screen", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain("if (stateToUse?.scanned) {");
    expect(popup).toContain("totalProtected = summary.protectedCount;");
    expect(popup).not.toContain("if (events.length === 0 && stateToUse?.scanned)");
  });

  it("Scan Complete banner is hidden while scanning", () => {
    const popup = read("src/popup/popup.ts");
    expect(popup).toContain("state.scanned && !state.scanning && !state.error");
  });
});

describe("Run14fix concurrency: delegated mode is serialized", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
  };
  const tick = () => new Promise((r) => setTimeout(r, 10));

  it("concurrent skipped blob delegation cannot make an unlocked job stage plaintext", async () => {
    const { b64 } = keyB64();
    const gate = deferred();
    const order: string[] = [];
    const job = withDelegatedStagedCrypto({ mode: "unlocked", keyB64: b64 }, async () => {
      order.push("job-start");
      await gate.promise;
      const stored = await encryptForStaging("doc1", bytes("123-45-6789"));
      order.push("job-staged");
      return stored;
    });
    await tick();
    // Blob-URL-shaped concurrent delegation with a plaintext mode.
    const blob = withDelegatedStagedCrypto({ mode: "skipped-unprotected" }, async () => {
      order.push("blob-ran");
      return encryptForStaging("copy", bytes("plain copy"));
    });
    await tick();
    expect(order).toEqual(["job-start"]); // blob serialized behind job
    gate.resolve();
    const stored = await job;
    expect(isEncryptedStagedBytes(stored)).toBe(true);
    expect(text(stored)).not.toContain("123-45-6789");
    expect(text(await blob)).toBe("plain copy");
    expect(order).toEqual(["job-start", "job-staged", "blob-ran"]);
  });

  it("interleaved completion leaves no unlocked mode or key behind", async () => {
    const { key, b64 } = keyB64();
    const gate = deferred();
    const first = withDelegatedStagedCrypto({ mode: "unlocked", keyB64: b64 }, async () => {
      await gate.promise;
    });
    await tick();
    const second = withDelegatedStagedCrypto({ mode: "locked" }, async () => undefined);
    await tick();
    gate.resolve();
    await Promise.all([first, second]);
    // No delegation in force now: test env has no chrome.storage, which
    // cannot prove the sandbox is unconfigured, so H4 fails closed as
    // locked (previously this encoded a fail-open plaintext passthrough).
    // A leftover unlocked mode would encrypt here instead of refusing.
    await expect(encryptForStaging("doc1", bytes("after"))).rejects.toBeInstanceOf(
      DocSandboxLockedError,
    );
    const envelope = await encryptStagedBytes(key, "doc1", bytes("secret"));
    await expect(decryptFromStaging("doc1", envelope)).rejects.toBeInstanceOf(
      DocSandboxLockedError,
    );
  });

  it("a throwing delegation releases the queue; order stays FIFO", async () => {
    const order: string[] = [];
    const boom = withDelegatedStagedCrypto({ mode: "locked" }, async () => {
      order.push("boom");
      throw new Error("boom");
    });
    const next = withDelegatedStagedCrypto({ mode: "skipped-unprotected" }, async () => {
      order.push("next");
      return 42;
    });
    await expect(boom).rejects.toThrow("boom");
    await expect(next).resolves.toBe(42);
    expect(order).toEqual(["boom", "next"]);
  });

  it("wiring: delegation is held until executeJob settles after timeout", () => {
    const offscreen = read("src/offscreen/offscreen.ts");
    expect(offscreen).toContain("const job = executeJob();");
    expect(offscreen).toContain("await job.catch(() => undefined);");
    const sandbox = read("src/shared/docSandbox.ts");
    expect(sandbox).toContain("delegatedQueue");
    expect(sandbox).not.toContain("delegatedMode = previous");
  });
});
