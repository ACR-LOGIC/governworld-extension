import { describe, expect, it } from "vitest";
import { PrivateVault, type VaultStorage } from "../src/shared/privateVault.js";

function memoryStorage(): VaultStorage {
  const data = new Map<string, unknown>();
  return {
    get: async (key) => data.get(key),
    set: async (key, value) => { data.set(key, structuredClone(value)); },
    remove: async (key) => { data.delete(key); },
  };
}

describe("encrypted private vault", () => {
  it("requires a strong credential for setup and round-trips encrypted records", async () => {
    const storage = memoryStorage();
    const vault = await PrivateVault.open(storage);
    await expect(vault.setup("1234", "passcode")).rejects.toThrow();
    await vault.setup("correct horse battery staple", "passphrase");
    await vault.put("priority-items", "item-1", { value: "secret-value", enabled: true });

    const persisted = await storage.get("governworldPrivateVault");
    expect(JSON.stringify(persisted)).not.toContain("secret-value");

    vault.lock();
    await expect(vault.get("priority-items", "item-1")).rejects.toThrow("locked");
    expect(await vault.unlock("correct horse battery staple")).toBe(true);
    await expect(vault.get("priority-items", "item-1")).resolves.toEqual({ value: "secret-value", enabled: true });
  });

  it("does not allow a short passcode to cold-unlock the vault", async () => {
    const storage = memoryStorage();
    const vault = await PrivateVault.open(storage);
    await vault.setup("correct horse battery staple", "passphrase");
    await vault.addCredential("1234", "passcode");
    vault.lock();
    expect(await vault.unlock("1234")).toBe(false);
    expect(await vault.unlock("correct horse battery staple")).toBe(true);
    vault.lock();
    expect(await vault.unlock("1234")).toBe(false);
  });

  it("supports any configured strong credential and destructive reset", async () => {
    const storage = memoryStorage();
    const vault = await PrivateVault.open(storage);
    await vault.setup("first strong secret", "password");
    await vault.addCredential("second strong secret", "passphrase");
    vault.lock();
    expect(await vault.unlock("second strong secret")).toBe(true);
    await vault.reset();
    expect(vault.configured).toBe(false);
    expect(await storage.get("governworldPrivateVault")).toBeUndefined();
  });
});

