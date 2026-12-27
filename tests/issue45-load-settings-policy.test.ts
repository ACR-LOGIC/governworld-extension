// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect, vi, afterEach } from "vitest";
import { loadSettings, ALL_CATEGORIES } from "../src/shared/settings.js";

// Issue 45: loadSettings must re-verify stored policy categories and fail
// closed; raw gw_applied_managed_policy / governworld.device.pin values
// (especially an empty array) must never silently turn categories off.

function mockChrome(local: Record<string, unknown> = {}, managed: Record<string, unknown> = {}) {
  const getFrom = (store: Record<string, unknown>, keys: string | string[] | null) => {
    if (keys === null) return { ...store };
    if (typeof keys === "string") return { [keys]: store[keys] };
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = store[k];
    return out;
  };
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: vi.fn(async (k: string | string[] | null) => getFrom(local, k)) },
      managed: { get: vi.fn(async (k: string | string[] | null) => getFrom(managed, k)) },
    },
  });
}

const userSettings = { settings: { enabledCategories: ["email", "phone"] } };

afterEach(() => vi.unstubAllGlobals());

describe("Issue 45 loadSettings stored-policy verification", () => {
  it("keeps user categories when no policy exists", async () => {
    mockChrome({ ...userSettings });
    expect((await loadSettings()).enabledCategories).toEqual(["email", "phone"]);
  });

  it("fails closed (all categories) on unverified stored managed policy with empty enforcedCategories", async () => {
    mockChrome({ ...userSettings, gw_applied_managed_policy: { settings: { enforcedCategories: [] } } });
    expect((await loadSettings()).enabledCategories).toEqual(ALL_CATEGORIES);
  });

  it("fails closed on unverified stored managed policy narrowing categories", async () => {
    mockChrome({ ...userSettings, gw_applied_managed_policy: { settings: { enforcedCategories: ["email"] } } });
    expect((await loadSettings()).enabledCategories).toEqual(ALL_CATEGORIES);
  });

  it("fails closed on legacy device pin (no verifier exists), even empty", async () => {
    mockChrome({ ...userSettings, "governworld.device.pin": { policy: { enabledCategories: [] } } });
    expect((await loadSettings()).enabledCategories).toEqual(ALL_CATEGORIES);
  });

  it("applies exact enforced set from valid chrome.storage.managed policy (deliberate F-55 semantics)", async () => {
    mockChrome({ ...userSettings }, { protectionMode: "always-on", userCanDisable: false, enforcedCategories: ["ssn", "email"] });
    expect((await loadSettings()).enabledCategories).toEqual(["ssn", "email"]);
  });

  it("empty enforced set in valid managed policy is no mandate, not disable-all", async () => {
    mockChrome({ ...userSettings }, { protectionMode: "this-tab", userCanDisable: true, enforcedCategories: [] });
    expect((await loadSettings()).enabledCategories).toEqual(["email", "phone"]);
  });

  it("fails closed on invalid chrome.storage.managed policy", async () => {
    mockChrome({ ...userSettings }, { enforcedCategories: ["not-a-category"] });
    expect((await loadSettings()).enabledCategories).toEqual(ALL_CATEGORIES);
  });
});
