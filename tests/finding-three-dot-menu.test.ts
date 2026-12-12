// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFindingExceptionRule,
  documentScopeKeyForName,
  exceptionValueHash,
  loadFindingExceptions,
  normalizeExceptionValue,
  pageScopeKeyForUrl,
  parseFindingExceptionRules,
  partitionByExceptions,
  removeFindingException,
  addFindingException,
  sha256HexSync,
} from "../src/shared/findingExceptions.js";
import { addValueToProfile, type CustomNameProfile } from "../src/shared/nameProfiles.js";
import { createFindingMenu } from "../src/popup/findingMenu.js";
import { detectPasteFindingsWithExceptions } from "../src/content/pasteGuard.js";
import { findingsFromOcrPages } from "../src/document-pipeline/core.js";
import { t, UI_TRANSLATIONS } from "../src/shared/i18n.js";
import { ALL_CATEGORIES } from "../src/shared/settings.js";

const store: Record<string, unknown> = {};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  document.body.replaceChildren();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) if (k in store) out[k] = store[k];
          return out;
        },
        set: async (items: Record<string, unknown>) => Object.assign(store, items),
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const LOGIN = "https://example.com/login?next=/home#top";
const LOGIN_KEY = "https://example.com/login";

describe("exception rule model", () => {
  it("sha256 known vector", () => {
    expect(sha256HexSync("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });
  it("normalizes email case, digit grouping, accents", () => {
    expect(normalizeExceptionValue("email", " Andres@Example.COM ")).toBe("andres@example.com");
    expect(normalizeExceptionValue("ssn", "123-45-6789")).toBe(
      normalizeExceptionValue("ssn", "123 45 6789")
    );
    expect(normalizeExceptionValue("possible_name", "José")).toBe("jose");
  });
  it("scope keys drop query/hash; invalid urls null; document lowercases", () => {
    expect(pageScopeKeyForUrl(LOGIN)).toBe(LOGIN_KEY);
    expect(pageScopeKeyForUrl("chrome://extensions")).toBeNull();
    expect(pageScopeKeyForUrl("not a url")).toBeNull();
    expect(documentScopeKeyForName(" Report.PDF ")).toBe("doc:report.pdf");
    expect(documentScopeKeyForName("")).toBeNull();
  });
  it("page-tied justification cannot be general; page scope needs key; value needs value", () => {
    expect(() =>
      buildFindingExceptionRule({
        scope: "general", category: "email", match: "value",
        value: "a@b.com", justification: "email-login-page",
      })
    ).toThrow(/this page/);
    expect(() =>
      buildFindingExceptionRule({
        scope: "page", category: "email", match: "value",
        value: "a@b.com", justification: "training-data",
      })
    ).toThrow(/cannot be saved/);
    expect(() =>
      buildFindingExceptionRule({
        scope: "general", category: "email", match: "value", justification: "training-data",
      })
    ).toThrow(/no longer available/);
  });
  it("exact-value rule stores hash + masked preview, never the raw value", () => {
    const rule = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "value",
      value: "andres@example.com", valuePreview: "a***@example.com",
      justification: "email-login-page", note: "my login",
    });
    expect(rule.valueHash).toBe(exceptionValueHash("email", "ANDRES@example.com"));
    expect(JSON.stringify(rule)).not.toContain("andres@example.com");
    expect(rule.note).toBe("my login");
  });
  it("category rule stores no hash", () => {
    const rule = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "category",
      justification: "safe-page",
    });
    expect(rule.valueHash).toBeUndefined();
  });
  it("stored rules parse fail-closed", () => {
    const good = buildFindingExceptionRule({
      scope: "general", category: "email", match: "category", justification: "training-data",
    });
    const parsed = parseFindingExceptionRules([
      good,
      { ...good, id: "x1", justification: "email-login-page" }, // page-tied + general
      { ...good, id: "x2", match: "value", valueHash: "zz" },
      { ...good, id: "x3", scope: "page", scopeKey: undefined },
      "junk",
    ]);
    expect(parsed.map((r) => r.id)).toEqual([good.id]);
  });
  it("partition: exact/page, category/page, general, wrong category, protected", () => {
    const email = { category: "email" as const, value: "andres@example.com" };
    const otherEmail = { category: "email" as const, value: "other@example.com" };
    const ssn = { category: "ssn" as const, value: "123-45-6789" };
    const exact = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "value",
      value: email.value, justification: "email-login-page",
    });
    let p = partitionByExceptions([email, otherEmail, ssn], [exact], LOGIN_KEY);
    expect(p.excepted).toEqual([email]);
    expect(p.kept).toEqual([otherEmail, ssn]);
    p = partitionByExceptions([email], [exact], "https://example.com/other");
    expect(p.kept).toEqual([email]);

    const catPage = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "category",
      justification: "safe-page",
    });
    p = partitionByExceptions([email, otherEmail, ssn], [catPage], LOGIN_KEY);
    expect(p.excepted).toHaveLength(2);
    expect(p.kept).toEqual([ssn]);

    const general = buildFindingExceptionRule({
      scope: "general", category: "email", match: "value",
      value: email.value, justification: "training-data",
    });
    p = partitionByExceptions([email], [general], "https://elsewhere.test/x");
    expect(p.excepted).toEqual([email]);

    // Administrator-enforced categories outrank user rules.
    p = partitionByExceptions([email], [general], LOGIN_KEY, new Set(["email"]));
    expect(p.kept).toEqual([email]);
    expect(p.excepted).toEqual([]);
  });
  it("storage add dedupes and remove works", async () => {
    const rule = buildFindingExceptionRule({
      scope: "general", category: "email", match: "category", justification: "training-data",
    });
    expect((await addFindingException(rule)).added).toBe(true);
    expect((await addFindingException({ ...rule, id: "different" })).added).toBe(false);
    expect(await loadFindingExceptions()).toHaveLength(1);
    await removeFindingException(rule.id);
    expect(await loadFindingExceptions()).toEqual([]);
  });
});

describe("addValueToProfile", () => {
  const profile: CustomNameProfile = {
    id: "monica", name: "Monica", mode: "only-if-selected",
    schedule: null, entries: [], enabled: true,
  };
  it("adds name as person/mask, other as watchlist/mask; mode unchanged", () => {
    const r1 = addValueToProfile([profile], "monica", "Monica Garcia", "possible_name");
    expect(r1.added).toBe(true);
    expect(r1.profiles[0].entries[0]).toMatchObject({ type: "person", action: "mask" });
    expect(r1.profiles[0].mode).toBe("only-if-selected");
    const r2 = addValueToProfile(r1.profiles, "monica", "monica@example.com", "email");
    expect(r2.profiles[0].entries[1]).toMatchObject({ type: "watchlist", action: "mask" });
  });
  it("dedupes case-insensitively; missing profile and bad length throw", () => {
    const r1 = addValueToProfile([profile], "monica", "Monica Garcia", "possible_name");
    expect(addValueToProfile(r1.profiles, "monica", "monica garcia", "possible_name").added).toBe(false);
    expect(() => addValueToProfile([profile], "nope", "Monica Garcia", "possible_name")).toThrow();
    expect(() => addValueToProfile([profile], "monica", "x", "possible_name")).toThrow();
  });
});

describe("finding menu component", () => {
  function mount(over: Partial<Parameters<typeof createFindingMenu>[0]> = {}) {
    const statuses: string[] = [];
    const menu = createFindingMenu({
      lang: "en", category: "email", preview: "a***@example.com", surface: "page",
      scopeKey: LOGIN_KEY, getValue: async () => "andres@example.com",
      onStatus: (m) => statuses.push(m), onCreateProfile: vi.fn(), ...over,
    });
    document.body.append(menu);
    const btn = menu.querySelector<HTMLButtonElement>(".finding-menu__btn")!;
    return { menu, btn, statuses };
  }
  it("button is keyboard reachable, toggles aria-expanded, Escape closes + refocuses", () => {
    const { menu, btn } = mount();
    expect(btn.textContent).toContain("⋯");
    btn.focus();
    expect(document.activeElement).toBe(btn);
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    const panel = menu.querySelector<HTMLElement>(".finding-menu__panel")!;
    expect(panel.hidden).toBe(false);
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(btn);
  });
  it("no profiles: plain message + create path, never silent", async () => {
    store.customNameProfiles = [];
    store.customNameProfilesSeeded = true;
    const onCreateProfile = vi.fn();
    const { menu, btn } = mount({ onCreateProfile });
    btn.click();
    const items = menu.querySelectorAll<HTMLButtonElement>(".finding-menu__item");
    items[0].click();
    await vi.waitFor(() => expect(menu.textContent).toContain("No custom profiles"));
    const create = [...menu.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Create a profile")
    )!;
    create.click();
    expect(onCreateProfile).toHaveBeenCalled();
  });
  it("add to profile saves value; second time says already there", async () => {
    store.customNameProfiles = [{
      id: "monica", name: "Monica", mode: "always", schedule: null, entries: [], enabled: true,
    }];
    store.customNameProfilesSeeded = true;
    const { menu, btn, statuses } = mount();
    btn.click();
    menu.querySelectorAll<HTMLButtonElement>(".finding-menu__item")[0].click();
    await vi.waitFor(() =>
      expect(menu.textContent).toContain("Monica")
    );
    [...menu.querySelectorAll("button")].find((b) => b.textContent?.includes("Monica"))!.click();
    await vi.waitFor(() => expect(statuses.join(" ")).toContain("Monica"));
    const saved = store.customNameProfiles as CustomNameProfile[];
    expect(JSON.stringify(saved)).toContain("andres@example.com");
  });
  it("never block: page-tied justification forces page scope; rule saved + callback", async () => {
    const onRuleSaved = vi.fn();
    const { menu, btn } = mount({ onRuleSaved });
    btn.click();
    menu.querySelectorAll<HTMLButtonElement>(".finding-menu__item")[1].click();
    const select = menu.querySelector<HTMLSelectElement>("select")!;
    select.value = "email-login-page";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const radios = menu.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const general = [...radios].find((r) => r.value === "general")!;
    expect(general.disabled).toBe(true);
    const save = [...menu.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Save")
    )!;
    save.click();
    await vi.waitFor(() => expect(onRuleSaved).toHaveBeenCalled());
    const rules = await loadFindingExceptions();
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      scope: "page", scopeKey: LOGIN_KEY, category: "email",
      match: "value", justification: "email-login-page",
    });
    expect(JSON.stringify(rules)).not.toContain("andres@example.com");
  });
  it("value unavailable is said plainly", async () => {
    const { menu, btn, statuses } = mount({ getValue: async () => null });
    btn.click();
    menu.querySelectorAll<HTMLButtonElement>(".finding-menu__item")[1].click();
    [...menu.querySelectorAll("button")].find((b) => b.textContent?.includes("Save"))!.click();
    await vi.waitFor(() => expect(statuses.length).toBeGreaterThan(0));
    expect(await loadFindingExceptions()).toEqual([]);
  });
});

describe("paste shield exceptions", () => {
  const text = "email me at andres@example.com please";
  it("page-scoped exact email rule excepts on that page only, count disclosed", () => {
    const rule = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "value",
      value: "andres@example.com", justification: "email-login-page",
    });
    const onLogin = detectPasteFindingsWithExceptions(text, [...ALL_CATEGORIES], [], {
      exceptionRules: [rule], pageUrl: LOGIN,
    });
    expect(onLogin.matches.filter((m) => m.category === "email")).toEqual([]);
    expect(onLogin.exceptedCount).toBe(1);
    const elsewhere = detectPasteFindingsWithExceptions(text, [...ALL_CATEGORIES], [], {
      exceptionRules: [rule], pageUrl: "https://example.com/other",
    });
    expect(elsewhere.matches.some((m) => m.category === "email")).toBe(true);
    expect(elsewhere.exceptedCount).toBe(0);
  });
  it("category page rule allows any future email there, not other categories", () => {
    const rule = buildFindingExceptionRule({
      scope: "page", scopeKey: LOGIN_KEY, category: "email", match: "category",
      justification: "safe-page",
    });
    const r = detectPasteFindingsWithExceptions(
      "other@example.com and 123-45-6789", [...ALL_CATEGORIES], [],
      { exceptionRules: [rule], pageUrl: LOGIN }
    );
    expect(r.matches.some((m) => m.category === "email")).toBe(false);
    expect(r.matches.some((m) => m.category === "ssn")).toBe(true);
  });
});

describe("document pipeline exceptions", () => {
  it("document-scoped rule removes finding, counts excepted, collects kept values", () => {
    const page = {
      pageIndex: 0, widthPx: 800, heightPx: 1000,
      tokens: [
        { text: "andres@example.com", confidence: 98, lineIndex: 0, bbox: { x: 0, y: 0, width: 160, height: 16 } },
        { text: "other@example.com", confidence: 98, lineIndex: 1, bbox: { x: 0, y: 20, width: 160, height: 16 } },
      ],
      fullText: "andres@example.com other@example.com",
    };
    const rule = buildFindingExceptionRule({
      scope: "page", scopeKey: "doc:report.pdf", category: "email", match: "value",
      value: "andres@example.com", valuePreview: "a***@example.com",
      justification: "training-data",
    });
    const exceptedOut = { count: 0 };
    const collectValues = new Map<string, string>();
    const findings = findingsFromOcrPages([page], [...ALL_CATEGORIES], undefined, {
      exceptionRules: [rule], documentName: "Report.pdf", exceptedOut, collectValues,
    });
    expect(findings).toHaveLength(1);
    expect(exceptedOut.count).toBe(1);
    expect([...collectValues.values()]).toEqual(["other@example.com"]);
    expect(findings[0].preview).not.toContain("other@example.com");
    // Same rule, different document name: no exception.
    const other = findingsFromOcrPages([page], [...ALL_CATEGORIES], undefined, {
      exceptionRules: [rule], documentName: "Other.pdf",
    });
    expect(other).toHaveLength(2);
  });
});

describe("i18n", () => {
  it("new keys exist in every locale; Spanish is real Spanish", () => {
    const keys = [
      "finding_menu_add_profile", "finding_menu_never_block", "never_block_save",
      "just_email_login_page", "excepted_count_note", "settings_exceptions_title",
    ];
    for (const lang of Object.keys(UI_TRANSLATIONS) as Array<keyof typeof UI_TRANSLATIONS>) {
      for (const k of keys) expect(UI_TRANSLATIONS[lang][k], `${lang}.${k}`).toBeTruthy();
    }
    expect(t("es", "finding_menu_never_block")).toBe("Nunca bloquear");
    expect(t("es", "excepted_count_note", { count: 2 })).toContain("2");
  });
});
