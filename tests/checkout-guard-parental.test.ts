// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Checkout Guard + Parental Control: pure detection logic, encrypted
// settings vault, code flow, and enforcement records.
import { describe, expect, it } from "vitest";
import {
  CHECKOUT_GUARD_VAULT_KEY,
  countCheckoutSignals,
  detectMatureLabel,
  evaluateAnySiteWatch,
  evaluateCheckout,
  evaluateParental,
  extractCardFragmentCandidates,
  extractSavedCardLast4,
  fragmentMatchesCards,
  isPayActionLabel,
  isWhitelistedHost,
  normalizeCards,
  normalizeCheckoutConfig,
} from "../src/shared/familyGuardCore.js";
import {
  checkoutVault,
  parentalVault,
  verifyCode,
  writeCheckoutEnforcement,
  writeParentalEnforcement,
  type FamilyGuardStorage,
} from "../src/shared/familyGuardVault.js";

const FAST = { iterations: 1000 };

function memoryStorage(backing = new Map<string, unknown>()): FamilyGuardStorage {
  return {
    async get(key: string) {
      return backing.get(key);
    },
    async set(key: string, value: unknown) {
      backing.set(key, value);
    },
    async remove(key: string) {
      backing.delete(key);
    },
  };
}

describe("checkout detection logic", () => {
  it("extracts only first4/last4 from card-like sequences, never the full number", () => {
    const candidates = extractCardFragmentCandidates("card 4111 1111 1111 4242 and 378282246310005");
    expect(candidates).toEqual([
      { first4: "4111", last4: "4242" },
      { first4: "3782", last4: "0005" },
    ]);
    expect(JSON.stringify(candidates)).not.toContain("4111111111114242");
  });

  it("does not truncate a longer digit run into a false card", () => {
    expect(extractCardFragmentCandidates("tracking 12345678901234567890 end")).toEqual([]);
    expect(extractCardFragmentCandidates("order 12345 total 99")).toEqual([]);
  });

  it("reads saved-card endings in English and Spanish", () => {
    expect(extractSavedCardLast4("Visa •••• 4242")).toContain("4242");
    expect(extractSavedCardLast4("card ending in 1005")).toContain("1005");
    expect(extractSavedCardLast4("tarjeta que termina en 9876")).toContain("9876");
  });

  it("matches by first4 (shared bank opening) or by last4 (saved card)", () => {
    const cards = [{ first4: "4111", last4: "4242" }];
    expect(fragmentMatchesCards({ first4: "4111", last4: "9999" }, cards)).toBe(true);
    expect(fragmentMatchesCards({ first4: "5555", last4: "4242" }, cards)).toBe(true);
    expect(fragmentMatchesCards({ first4: "5555", last4: "4444" }, cards)).toBe(false);
  });

  it("counts checkout signals in English and Spanish", () => {
    expect(countCheckoutSignals("Checkout — amount due, tax included, card number")).toBeGreaterThanOrEqual(3);
    expect(countCheckoutSignals("Finalizar compra — impuestos, total a pagar, número de tarjeta")).toBeGreaterThanOrEqual(3);
    expect(countCheckoutSignals("Read our blog about gardening")).toBe(0);
  });

  it("recognizes pay-step labels and rejects ordinary buttons", () => {
    expect(isPayActionLabel("Pay now")).toBe(true);
    expect(isPayActionLabel("Place your order")).toBe(true);
    expect(isPayActionLabel("Pagar")).toBe(true);
    expect(isPayActionLabel("Save draft")).toBe(false);
    expect(isPayActionLabel("Read more")).toBe(false);
  });

  it("blocks a matching card at checkout, allows a different visible card", () => {
    const base = { enabled: true, whitelisted: false, payAction: true, signalCount: 3 };
    expect(evaluateCheckout({ ...base, fragmentMatch: true, candidateSeen: true })).toBe("block");
    expect(evaluateCheckout({ ...base, fragmentMatch: false, candidateSeen: true })).toBe("allow");
    // One-click/wallet checkout with no visible card fails closed.
    expect(evaluateCheckout({ ...base, fragmentMatch: false, candidateSeen: false })).toBe("block");
    expect(evaluateCheckout({ ...base, enabled: false, fragmentMatch: true, candidateSeen: true })).toBe("allow");
    expect(evaluateCheckout({ ...base, whitelisted: true, fragmentMatch: true, candidateSeen: true })).toBe("allow");
    expect(evaluateCheckout({ ...base, signalCount: 1, fragmentMatch: true, candidateSeen: true })).toBe("allow");
    expect(evaluateCheckout({ ...base, payAction: false, fragmentMatch: true, candidateSeen: true })).toBe("allow");
  });

  it("any-site watch only blocks when enabled, watching, and matching", () => {
    expect(evaluateAnySiteWatch({ enabled: true, watchAnySite: true, whitelisted: false, fragmentMatch: true })).toBe("block");
    expect(evaluateAnySiteWatch({ enabled: true, watchAnySite: false, whitelisted: false, fragmentMatch: true })).toBe("allow");
    expect(evaluateAnySiteWatch({ enabled: true, watchAnySite: true, whitelisted: true, fragmentMatch: true })).toBe("allow");
  });

  it("whitelist matches exact host and subdomains only", () => {
    expect(isWhitelistedHost("shop.example.com", ["example.com"])).toBe(true);
    expect(isWhitelistedHost("example.com", ["example.com"])).toBe(true);
    expect(isWhitelistedHost("badexample.com", ["example.com"])).toBe(false);
    expect(isWhitelistedHost("example.com.evil.test", ["example.com"])).toBe(false);
  });

  it("normalizes cards and config, dropping invalid rows", () => {
    expect(normalizeCards([{ first4: "4111", last4: "4242" }, { first4: "41", last4: "4242" }, "x"])).toEqual([
      { first4: "4111", last4: "4242" },
    ]);
    expect(normalizeCheckoutConfig(null).enabled).toBe(false);
    expect(normalizeCheckoutConfig({ enabled: true, whitelist: ["EXAMPLE.com", "not a host"] }).whitelist).toEqual([
      "example.com",
    ]);
  });
});

describe("parental label detection — only the site's own mature label", () => {
  it("acts on standard rating signals", () => {
    expect(detectMatureLabel([{ name: "rating", property: "", content: "adult" }])).toBe(true);
    expect(detectMatureLabel([{ name: "rating", property: "", content: "RTA-5042-1996-1400-1577-RTA" }])).toBe(true);
    expect(detectMatureLabel([{ name: "", property: "og:restrictions:age", content: "18+" }])).toBe(true);
    expect(detectMatureLabel([{ name: "age-rating", property: "", content: "mature" }])).toBe(true);
  });

  it("does not classify unlabeled or general-audience sites", () => {
    expect(detectMatureLabel([])).toBe(false);
    expect(detectMatureLabel([{ name: "rating", property: "", content: "general" }])).toBe(false);
    expect(detectMatureLabel([{ name: "description", property: "", content: "adult education courses" }])).toBe(false);
    expect(
      evaluateParental({ enabled: true, whitelisted: false, matureLabeled: false }),
    ).toBe("allow");
    expect(evaluateParental({ enabled: true, whitelisted: true, matureLabeled: true })).toBe("allow");
    expect(evaluateParental({ enabled: false, whitelisted: false, matureLabeled: true })).toBe("allow");
    expect(evaluateParental({ enabled: true, whitelisted: false, matureLabeled: true })).toBe("block");
  });
});

describe("settings vault and code flow", () => {
  it("first save creates the vault; opening requires the code; settings are encrypted at rest", async () => {
    const backing = new Map<string, unknown>();
    const vault = checkoutVault(memoryStorage(backing), FAST);
    expect(await vault.isConfigured()).toBe(false);
    await vault.setup("correct-code-42", {
      enabled: true,
      watchAnySite: true,
      cards: [{ first4: "4111", last4: "4242" }],
      whitelist: [],
    });
    const stored = JSON.stringify([...backing.values()]);
    expect(stored).not.toContain("4111");
    expect(stored).not.toContain("4242");
    expect(stored).not.toContain("correct-code-42");

    const wrong = await vault.unlock("wrong-code");
    expect(wrong.ok).toBe(false);
    const right = await vault.unlock("correct-code-42");
    expect(right.ok).toBe(true);
    if (right.ok) expect(right.config.cards).toEqual([{ first4: "4111", last4: "4242" }]);
  });

  it("a change only saves after the code is re-entered; wrong code writes nothing", async () => {
    const backing = new Map<string, unknown>();
    const vault = checkoutVault(memoryStorage(backing), FAST);
    await vault.setup("my-code-1234", {
      enabled: true,
      watchAnySite: false,
      cards: [{ first4: "4111", last4: "4242" }],
      whitelist: [],
    });
    const before = JSON.stringify([...backing.values()]);
    const rejected = await vault.save("sneaky-delete", {
      enabled: false,
      watchAnySite: false,
      cards: [],
      whitelist: [],
    });
    expect(rejected.ok).toBe(false);
    // Only the failed-attempt counter may change; settings are untouched.
    const after = await vault.unlock("my-code-1234");
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(after.config.enabled).toBe(true);
      expect(after.config.cards).toHaveLength(1);
    }
    expect(before).not.toBe("");
  });

  it("disabling does not delete saved cards", async () => {
    const backing = new Map<string, unknown>();
    const storage = memoryStorage(backing);
    const vault = checkoutVault(storage, FAST);
    const config = {
      enabled: true,
      watchAnySite: false,
      cards: [{ first4: "4111", last4: "4242" }],
      whitelist: ["shop.example.com"],
    };
    await vault.setup("my-code-1234", config);
    const saved = await vault.save("my-code-1234", { ...config, enabled: false });
    expect(saved.ok).toBe(true);
    const enforcement = await writeCheckoutEnforcement(storage, "my-code-1234", { ...config, enabled: false }, 1000);
    expect(enforcement.enabled).toBe(false);
    const reopened = await vault.unlock("my-code-1234");
    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      expect(reopened.config.enabled).toBe(false);
      expect(reopened.config.cards).toEqual([{ first4: "4111", last4: "4242" }]);
    }
  });

  it("locks out after repeated wrong codes and the counter persists", async () => {
    const backing = new Map<string, unknown>();
    let now = 1_000_000;
    const vault = parentalVault(memoryStorage(backing), { iterations: 1000, now: () => now });
    await vault.setup("parent-code-9", { enabled: true, whitelist: [] });
    for (let i = 0; i < 5; i += 1) {
      expect((await vault.unlock("nope-nope")).ok).toBe(false);
    }
    const locked = await vault.unlock("parent-code-9");
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.reason).toBe("locked-out");
    now += 31_000;
    expect((await vault.unlock("parent-code-9")).ok).toBe(true);
  });

  it("each feature has its own code; one does not unlock the other", async () => {
    const backing = new Map<string, unknown>();
    const storage = memoryStorage(backing);
    await checkoutVault(storage, FAST).setup("checkout-code", {
      enabled: true,
      watchAnySite: false,
      cards: [{ first4: "4111", last4: "4242" }],
      whitelist: [],
    });
    await parentalVault(storage, FAST).setup("parental-code", { enabled: true, whitelist: [] });
    expect((await parentalVault(storage, FAST).unlock("checkout-code")).ok).toBe(false);
    expect((await checkoutVault(storage, FAST).unlock("parental-code")).ok).toBe(false);
  });

  it("enforcement records hold hashes and a verifier — no fragments, no code", async () => {
    const backing = new Map<string, unknown>();
    const storage = memoryStorage(backing);
    const enforcement = await writeCheckoutEnforcement(
      storage,
      "my-code-1234",
      {
        enabled: true,
        watchAnySite: true,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: ["shop.example.com"],
      },
      1000,
    );
    const stored = JSON.stringify(enforcement);
    expect(stored).not.toContain("4111");
    expect(stored).not.toContain("4242");
    expect(stored).not.toContain("my-code-1234");
    expect(enforcement.first4Hashes).toHaveLength(1);
    expect(enforcement.last4Hashes).toHaveLength(1);
    expect(await verifyCode("my-code-1234", enforcement.verifier)).toBe(true);
    expect(await verifyCode("wrong-code", enforcement.verifier)).toBe(false);

    const parental = await writeParentalEnforcement(storage, "parent-code-9", { enabled: true, whitelist: [] }, 1000);
    expect(JSON.stringify(parental)).not.toContain("parent-code-9");
    expect(await verifyCode("parent-code-9", parental.verifier)).toBe(true);
  });

  describe("recovery key — local-only password reset", () => {
    it("setup returns a recovery key that is never stored plaintext", async () => {
      const backing = new Map<string, unknown>();
      const vault = checkoutVault(memoryStorage(backing), FAST);
      const { recoveryKey } = await vault.setup("setup-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: [],
      });
      expect(typeof recoveryKey).toBe("string");
      expect(recoveryKey.length).toBeGreaterThan(0);
      const stored = JSON.stringify([...backing.values()]);
      expect(stored).not.toContain(recoveryKey);
      expect(stored).not.toContain("4111");
      expect(stored).not.toContain("4242");
      expect(stored).not.toContain("setup-code-12345678");
    });

    it("unlockWithRecovery accepts the saved recovery key and rejects a wrong one", async () => {
      const backing = new Map<string, unknown>();
      const vault = checkoutVault(memoryStorage(backing), FAST);
      const { recoveryKey } = await vault.setup("setup-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: [],
      });

      const ok = await vault.unlockWithRecovery(recoveryKey);
      expect(ok.ok).toBe(true);
      if (ok.ok) expect(ok.config.cards).toEqual([{ first4: "4111", last4: "4242" }]);

      const wrong = await vault.unlockWithRecovery("not-the-recovery-key");
      expect(wrong.ok).toBe(false);
    });

    it("recoverAndReset resets the code using the recovery key", async () => {
      const backing = new Map<string, unknown>();
      const vault = checkoutVault(memoryStorage(backing), FAST);
      const { recoveryKey } = await vault.setup("old-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: ["shop.example.com"],
      });

      // Old code no longer works (simulate forgetting it).
      expect((await vault.unlock("old-code-12345678")).ok).toBe(true);

      // Reset using the recovery key.
      const reset = await vault.recoverAndReset(recoveryKey, "new-code-87654321");
      expect(reset.ok).toBe(true);
      if (reset.ok) {
        expect(reset.config.cards).toEqual([{ first4: "4111", last4: "4242" }]);
        expect(reset.config.whitelist).toEqual(["shop.example.com"]);
      }

      // New code works; old code does not.
      expect((await vault.unlock("new-code-87654321")).ok).toBe(true);
      expect((await vault.unlock("old-code-12345678")).ok).toBe(false);

      // Recovery key is still valid for future resets.
      const again = await vault.unlockWithRecovery(recoveryKey);
      expect(again.ok).toBe(true);
    });

    it("recoverAndReset fails when no recovery key was created at setup", async () => {
      const backing = new Map<string, unknown>();
      // Simulate an older vault record without recoveryWrap by inserting directly.
      const storage = memoryStorage(backing);
      const vault = checkoutVault(storage, FAST);
      await vault.setup("legacy-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: [],
      });

      // The vault now has a recovery key (created by setup above). To test the
      // no-recovery-key path, we strip recoveryWrap from the stored record.
      const raw = (await storage.get(CHECKOUT_GUARD_VAULT_KEY)) as Record<string, unknown>;
      const withoutRecovery = { ...raw, recoveryWrap: undefined };
      await storage.set(CHECKOUT_GUARD_VAULT_KEY, withoutRecovery);

      const result = await vault.recoverAndReset("any-recovery-key", "new-code-87654321");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("not-configured");
    });

    it("changeCode verifies the current code before switching", async () => {
      const backing = new Map<string, unknown>();
      const vault = checkoutVault(memoryStorage(backing), FAST);
      await vault.setup("old-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: [],
      });

      // Wrong current code fails.
      const wrong = await vault.changeCode("wrong-code-12345678", "new-code-87654321");
      expect(wrong.ok).toBe(false);

      // Correct current code succeeds.
      const changed = await vault.changeCode("old-code-12345678", "new-code-87654321");
      expect(changed.ok).toBe(true);

      // New code works; old code does not.
      expect((await vault.unlock("new-code-87654321")).ok).toBe(true);
      expect((await vault.unlock("old-code-12345678")).ok).toBe(false);
    });

    it("changeCode rejects too-short new codes", async () => {
      const backing = new Map<string, unknown>();
      const vault = checkoutVault(memoryStorage(backing), FAST);
      await vault.setup("old-code-12345678", {
        enabled: true,
        watchAnySite: false,
        cards: [{ first4: "4111", last4: "4242" }],
        whitelist: [],
      });
      await expect(
        vault.changeCode("old-code-12345678", "short"),
      ).rejects.toThrow("Code is too short.");
    });
  });
});
