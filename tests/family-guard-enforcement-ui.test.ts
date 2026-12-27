// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
// Checkout Guard + Parental Control: in-page enforcement (block overlay,
// held pay step, any-site watch, whitelist) and popup UI wiring.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initFamilyGuard } from "../src/content/familyGuard.js";
import {
  writeCheckoutEnforcement,
  writeParentalEnforcement,
  type CheckoutEnforcement,
  type FamilyGuardStorage,
  type ParentalEnforcement,
} from "../src/shared/familyGuardVault.js";
import { UI_TRANSLATIONS } from "../src/shared/i18n.js";
import { renderPopupHtml } from "./helpers/shell-html.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const CODE = "my-code-1234";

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

async function checkoutEnforcement(
  overrides: Partial<{ enabled: boolean; watchAnySite: boolean; whitelist: string[] }> = {},
): Promise<CheckoutEnforcement> {
  return writeCheckoutEnforcement(
    memoryStorage(),
    CODE,
    {
      enabled: overrides.enabled ?? true,
      watchAnySite: overrides.watchAnySite ?? false,
      cards: [{ first4: "4111", last4: "4242" }],
      whitelist: overrides.whitelist ?? [],
    },
    1000,
  );
}

async function parentalEnforcement(
  overrides: Partial<{ enabled: boolean; whitelist: string[] }> = {},
): Promise<ParentalEnforcement> {
  return writeParentalEnforcement(
    memoryStorage(),
    CODE,
    { enabled: overrides.enabled ?? true, whitelist: overrides.whitelist ?? [] },
    1000,
  );
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 60));
};

let teardown: (() => void) | null = null;

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  try {
    sessionStorage.clear();
  } catch {
    // ignore
  }
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => undefined,
      },
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
  };
});

afterEach(() => {
  teardown?.();
  teardown = null;
  document.body.innerHTML = "";
});

function overlay(feature: string): Element | null {
  return document.querySelector(`[data-governworld-family-guard="${feature}"]`);
}

describe("checkout enforcement in the page", () => {
  it("holds the pay step and blocks when a saved card ending is shown", async () => {
    document.body.innerHTML = `
      <h1>Checkout</h1><p>Amount due $42.00, tax included.</p>
      <p>Saved card Visa •••• 4242</p>
      <button id="pay" type="button">Pay now</button>`;
    let payClicks = 0;
    document.getElementById("pay")?.addEventListener("click", () => {
      payClicks += 1;
    });
    teardown = initFamilyGuard(document, { checkout: await checkoutEnforcement() });
    document.getElementById("pay")?.click();
    await flush();
    expect(overlay("checkout")).not.toBeNull();
    expect(payClicks).toBe(0);
  });

  it("releases the pay step when the visible card matches nothing saved", async () => {
    document.body.innerHTML = `
      <h1>Checkout</h1><p>Amount due $42.00, tax included. Card number</p>
      <input id="card" value="5555 5555 5555 4444" />
      <button id="pay" type="button">Pay now</button>`;
    let payClicks = 0;
    document.getElementById("pay")?.addEventListener("click", () => {
      payClicks += 1;
    });
    teardown = initFamilyGuard(document, { checkout: await checkoutEnforcement() });
    document.getElementById("pay")?.click();
    await flush();
    expect(overlay("checkout")).toBeNull();
    expect(payClicks).toBe(1);
  });

  it("does not intercept ordinary buttons or non-checkout pages", async () => {
    document.body.innerHTML = `<p>Saved card •••• 4242</p><button id="read" type="button">Read more</button>`;
    let clicks = 0;
    document.getElementById("read")?.addEventListener("click", () => {
      clicks += 1;
    });
    teardown = initFamilyGuard(document, { checkout: await checkoutEnforcement() });
    document.getElementById("read")?.click();
    await flush();
    expect(clicks).toBe(1);
    expect(overlay("checkout")).toBeNull();
  });

  it("whitelisted sites are not blocked", async () => {
    document.body.innerHTML = `
      <h1>Checkout</h1><p>Amount due, tax. Saved card •••• 4242</p>
      <button id="pay" type="button">Pay now</button>`;
    let payClicks = 0;
    document.getElementById("pay")?.addEventListener("click", () => {
      payClicks += 1;
    });
    teardown = initFamilyGuard(document, {
      checkout: await checkoutEnforcement({ whitelist: [document.location.hostname] }),
    });
    document.getElementById("pay")?.click();
    await flush();
    expect(overlay("checkout")).toBeNull();
    expect(payClicks).toBe(1);
  });

  it("any-site watch blocks pasting a matching card number anywhere", async () => {
    document.body.innerHTML = `<textarea id="chat"></textarea>`;
    teardown = initFamilyGuard(document, {
      checkout: await checkoutEnforcement({ watchAnySite: true }),
    });
    const chat = document.getElementById("chat") as HTMLTextAreaElement;
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "here is the card 4111 1111 1111 4242 ok" },
    });
    chat.dispatchEvent(event);
    await flush();
    expect(overlay("checkout")).not.toBeNull();
    expect(chat.value).toBe("");
  });

  it("any-site watch off leaves pastes alone", async () => {
    document.body.innerHTML = `<textarea id="chat"></textarea>`;
    teardown = initFamilyGuard(document, {
      checkout: await checkoutEnforcement({ watchAnySite: false }),
    });
    const chat = document.getElementById("chat") as HTMLTextAreaElement;
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: { getData: () => "4111 1111 1111 4242" },
    });
    chat.dispatchEvent(event);
    await flush();
    expect(overlay("checkout")).toBeNull();
  });
});

describe("parental enforcement in the page", () => {
  it("blocks a site that labels itself mature", async () => {
    document.head.innerHTML = `<meta name="rating" content="adult" />`;
    document.body.innerHTML = `<p>content</p>`;
    teardown = initFamilyGuard(document, { parental: await parentalEnforcement() });
    await flush();
    expect(overlay("parental")).not.toBeNull();
  });

  it("does not block an unlabeled site", async () => {
    document.body.innerHTML = `<p>ordinary page</p>`;
    teardown = initFamilyGuard(document, { parental: await parentalEnforcement() });
    await flush();
    expect(overlay("parental")).toBeNull();
  });

  it("whitelisted mature sites are not blocked", async () => {
    document.head.innerHTML = `<meta name="rating" content="RTA-5042-1996-1400-1577-RTA" />`;
    document.body.innerHTML = `<p>content</p>`;
    teardown = initFamilyGuard(document, {
      parental: await parentalEnforcement({ whitelist: [document.location.hostname] }),
    });
    await flush();
    expect(overlay("parental")).toBeNull();
  });
});

describe("popup UI wiring", () => {
  const html = renderPopupHtml();
  const popupTs = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
  const contentTs = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");
  const siteProtectionTs = readFileSync(join(extRoot, "src/service-worker/siteProtection.ts"), "utf8");

  it("buttons sit in My Logic More Tools next to Export/Import, not a new tab", () => {
    const exportIdx = html.indexOf('id="export-custom-rules-btn"');
    const importIdx = html.indexOf('id="import-custom-rules-btn"');
    const checkoutIdx = html.indexOf('id="checkout-guard-btn"');
    const parentalIdx = html.indexOf('id="parental-control-btn"');
    expect(exportIdx).toBeGreaterThan(-1);
    expect(importIdx).toBeGreaterThan(exportIdx);
    expect(checkoutIdx).toBeGreaterThan(importIdx);
    expect(parentalIdx).toBeGreaterThan(checkoutIdx);
    expect(html).toContain('id="checkout-guard-dialog"');
    expect(html).toContain('id="parental-control-dialog"');
    // Buttons, not toggles, and no extra tab panel was added for them.
    expect(html).not.toContain('id="tab-checkout"');
    expect(html).not.toContain('id="tab-parental"');
  });

  it("popup and content script initialize the guard; registration covers enabled guards", () => {
    expect(popupTs).toContain("initFamilyGuardUi");
    expect(contentTs).toContain("initFamilyGuard()");
    expect(siteProtectionTs).toContain("familyGuardEnforcementEnabled");
  });

  it("every new string exists in English and Spanish", () => {
    const keys = Object.keys(UI_TRANSLATIONS.en).filter(
      (key) => key.startsWith("checkout_guard_") || key.startsWith("parental_control_") || key.startsWith("family_guard_"),
    );
    expect(keys.length).toBeGreaterThanOrEqual(40);
    for (const key of keys) {
      expect(UI_TRANSLATIONS.en[key], key).toBeTruthy();
      expect(UI_TRANSLATIONS.es[key], key).toBeTruthy();
    }
    // Spanish is a real translation, not a copy of the English.
    expect(UI_TRANSLATIONS.es.checkout_guard_btn).not.toBe(UI_TRANSLATIONS.en.checkout_guard_btn);
    expect(UI_TRANSLATIONS.es.parental_control_limits).toContain("no se marca");
    expect(UI_TRANSLATIONS.en.parental_control_limits).toContain("may not be recognized or blocked");
    expect(UI_TRANSLATIONS.en.checkout_guard_cards_why).toContain("first 4");
    expect(UI_TRANSLATIONS.en.checkout_guard_cards_why).toContain("last 4");
    // Just "code" — never parent-only labeling for Checkout Guard.
    expect(JSON.stringify(UI_TRANSLATIONS.en).toLowerCase()).not.toContain("adult code");
  });
});
