// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Fixed-shape records read from extension storage under constant keys. */

/**
 * Checkout Guard + Parental Control panels (My Logic → More Tools).
 *
 * Flow, exactly as specified: each button opens its own panel. First save
 * creates a code with a confirm field. After setup, opening the panel asks
 * for the code first, and every change + Save asks for the code again —
 * nothing saves until it is re-entered. Disabling never deletes saved
 * settings. Settings live in the encrypted vault (familyGuardVault.ts);
 * saving also rewrites the enforcement record the content script reads.
 *
 * Site access is requested only from the explicit "Grant site access"
 * button (a user gesture), never silently: without it the guard cannot be
 * present on pages the user has not opened GovernWorld on, and the panel
 * says protection is not active yet instead of implying otherwise.
 */

import { t } from "../shared/i18n.js";
import type { LanguageCode } from "../shared/settings.js";
import { ALWAYS_ON_ORIGINS, queryAlwaysOnCapability } from "../shared/siteAccess.js";
import {
  CHECKOUT_GUARD_ENFORCEMENT_KEY,
  PARENTAL_CONTROL_ENFORCEMENT_KEY,
  normalizeWhitelist,
  type CardFragment,
  type CheckoutGuardConfig,
  type ParentalControlConfig,
} from "../shared/familyGuardCore.js";
import {
  checkoutVault,
  isAcceptableCode,
  parentalVault,
  writeCheckoutEnforcement,
  writeParentalEnforcement,
  type FamilyGuardStorage,
  type FamilyGuardVault,
} from "../shared/familyGuardVault.js";

function chromeStorage(): FamilyGuardStorage {
  return {
    async get(key: string) {
      const raw = await chrome.storage.local.get(key);
      return raw[key];
    },
    async set(key: string, value: unknown) {
      await chrome.storage.local.set({ [key]: value });
    },
    async remove(key: string) {
      await chrome.storage.local.remove(key);
    },
  };
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

interface PanelElements {
  dialog: HTMLDialogElement;
  unlockView: HTMLElement;
  formView: HTMLElement;
  unlockCode: HTMLInputElement;
  unlockError: HTMLElement;
  createFields: HTMLElement;
  createCode: HTMLInputElement;
  confirmCode: HTMLInputElement;
  saveCodeField: HTMLElement;
  saveCode: HTMLInputElement;
  error: HTMLElement;
  status: HTMLElement;
  accessWarning: HTMLElement;
  whitelistList: HTMLUListElement;
  whitelistEmpty: HTMLElement;
}

function panelElements(prefix: "cg" | "pc", dialogId: string): PanelElements | null {
  const dialog = el<HTMLDialogElement>(dialogId);
  const unlockView = el(`${prefix}-unlock-view`);
  const formView = el(`${prefix}-form-view`);
  const unlockCode = el<HTMLInputElement>(`${prefix}-unlock-code`);
  const unlockError = el(`${prefix}-unlock-error`);
  const createFields = el(`${prefix}-create-code-fields`);
  const createCode = el<HTMLInputElement>(`${prefix}-create-code`);
  const confirmCode = el<HTMLInputElement>(`${prefix}-confirm-code`);
  const saveCodeField = el(`${prefix}-save-code-field`);
  const saveCode = el<HTMLInputElement>(`${prefix}-save-code`);
  const error = el(`${prefix}-error`);
  const status = el(`${prefix}-status`);
  const accessWarning = el(`${prefix}-access-warning`);
  const whitelistList = el<HTMLUListElement>(`${prefix}-whitelist`);
  const whitelistEmpty = el(`${prefix}-whitelist-empty`);
  if (
    !dialog || !unlockView || !formView || !unlockCode || !unlockError || !createFields ||
    !createCode || !confirmCode || !saveCodeField || !saveCode || !error || !status ||
    !accessWarning || !whitelistList || !whitelistEmpty
  ) {
    return null;
  }
  return {
    dialog, unlockView, formView, unlockCode, unlockError, createFields, createCode,
    confirmCode, saveCodeField, saveCode, error, status, accessWarning, whitelistList,
    whitelistEmpty,
  };
}

function showError(target: HTMLElement, message: string | null): void {
  target.textContent = message ?? "";
  target.hidden = !message;
}

function showStatus(target: HTMLElement, message: string | null): void {
  target.textContent = message ?? "";
  target.hidden = !message;
}

async function enforcementWhitelist(key: string): Promise<string[]> {
  try {
    const raw = await chrome.storage.local.get(key);
    const record = raw[key] as { whitelist?: unknown } | undefined;
    return normalizeWhitelist(record?.whitelist);
  } catch {
    return [];
  }
}

interface PanelController<T> {
  open: () => Promise<void>;
}

function createPanel<T extends { enabled: boolean; whitelist: string[] }>(input: {
  prefix: "cg" | "pc";
  dialogId: string;
  openButtonId: string;
  vault: FamilyGuardVault<T>;
  enforcementKey: string;
  defaultConfig: () => T;
  fillForm: (config: T) => void;
  readForm: (whitelist: string[]) => { config: T } | { errorKey: string };
  writeEnforcement: (storage: FamilyGuardStorage, code: string, config: T) => Promise<unknown>;
  getLang: () => LanguageCode;
}): PanelController<T> | null {
  const els = panelElements(input.prefix, input.dialogId);
  const openButton = el<HTMLButtonElement>(input.openButtonId);
  if (!els || !openButton) return null;
  const storage = chromeStorage();
  let configured = false;
  let whitelist: string[] = [];

  const renderWhitelist = (): void => {
    els.whitelistList.replaceChildren();
    els.whitelistEmpty.hidden = whitelist.length > 0;
    for (const host of whitelist) {
      const item = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = host;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn btn--ghost btn--sm";
      remove.textContent = t(input.getLang(), "family_guard_whitelist_remove");
      remove.setAttribute("aria-label", `${t(input.getLang(), "family_guard_whitelist_remove")}: ${host}`);
      remove.addEventListener("click", () => {
        whitelist = whitelist.filter((entry) => entry !== host);
        renderWhitelist();
      });
      item.append(label, remove);
      els.whitelistList.appendChild(item);
    }
  };

  const showForm = async (config: T): Promise<void> => {
    // Sites allowed from a block overlay live in the enforcement record;
    // merge them in so the next save cannot silently drop them.
    const fromEnforcement = await enforcementWhitelist(input.enforcementKey);
    whitelist = normalizeWhitelist([...config.whitelist, ...fromEnforcement]);
    input.fillForm(config);
    renderWhitelist();
    els.createFields.hidden = configured;
    els.saveCodeField.hidden = !configured;
    els.unlockView.hidden = true;
    els.formView.hidden = false;
    showError(els.error, null);
    showStatus(els.status, null);
    els.accessWarning.hidden = true;
  };

  const open = async (): Promise<void> => {
    configured = await input.vault.isConfigured();
    els.unlockCode.value = "";
    els.createCode.value = "";
    els.confirmCode.value = "";
    els.saveCode.value = "";
    showError(els.unlockError, null);
    if (configured) {
      els.formView.hidden = true;
      els.unlockView.hidden = false;
    } else {
      await showForm(input.defaultConfig());
    }
    if (typeof els.dialog.showModal === "function" && !els.dialog.open) els.dialog.showModal();
    (configured ? els.unlockCode : els.formView.querySelector<HTMLElement>("input, button"))?.focus();
  };

  const unlock = async (): Promise<void> => {
    const result = await input.vault.unlock(els.unlockCode.value);
    if (!result.ok) {
      showError(
        els.unlockError,
        t(input.getLang(), result.reason === "locked-out" ? "family_guard_locked_out" : "family_guard_wrong_code"),
      );
      els.unlockCode.value = "";
      els.unlockCode.focus();
      return;
    }
    els.unlockCode.value = "";
    await showForm(result.config);
  };

  const save = async (): Promise<void> => {
    showError(els.error, null);
    showStatus(els.status, null);
    const read = input.readForm(whitelist);
    if ("errorKey" in read) {
      showError(els.error, t(input.getLang(), read.errorKey));
      return;
    }
    let code: string;
    if (!configured) {
      code = els.createCode.value;
      if (!isAcceptableCode(code)) {
        showError(els.error, t(input.getLang(), "family_guard_code_too_short"));
        return;
      }
      if (code !== els.confirmCode.value) {
        showError(els.error, t(input.getLang(), "family_guard_code_mismatch"));
        return;
      }
      await input.vault.setup(code, read.config);
      configured = true;
      els.createFields.hidden = true;
      els.saveCodeField.hidden = false;
    } else {
      code = els.saveCode.value;
      const result = await input.vault.save(code, read.config);
      if (!result.ok) {
        showError(
          els.error,
          t(input.getLang(), result.reason === "locked-out" ? "family_guard_locked_out" : "family_guard_wrong_code"),
        );
        els.saveCode.value = "";
        els.saveCode.focus();
        return;
      }
    }
    await input.writeEnforcement(storage, code, read.config);
    els.createCode.value = "";
    els.confirmCode.value = "";
    els.saveCode.value = "";
    showStatus(els.status, t(input.getLang(), "family_guard_saved"));
    if (read.config.enabled) {
      const capability = await queryAlwaysOnCapability();
      els.accessWarning.hidden = capability.siteAccessGranted;
    } else {
      els.accessWarning.hidden = true;
    }
  };

  openButton.addEventListener("click", () => void open());
  el(`${input.prefix}-unlock-btn`)?.addEventListener("click", () => void unlock());
  els.unlockCode.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void unlock();
  });
  el(`${input.prefix}-unlock-cancel-btn`)?.addEventListener("click", () => els.dialog.close());
  el(`${input.prefix}-cancel-btn`)?.addEventListener("click", () => els.dialog.close());
  el(`${input.prefix}-save-btn`)?.addEventListener("click", () => void save());
  el(`${input.prefix}-grant-access-btn`)?.addEventListener("click", () => {
    void (async () => {
      let granted = false;
      try {
        granted = await chrome.permissions.request({ origins: [...ALWAYS_ON_ORIGINS] });
      } catch {
        granted = false;
      }
      showStatus(
        els.status,
        t(input.getLang(), granted ? "family_guard_access_granted" : "family_guard_access_denied"),
      );
      if (granted) els.accessWarning.hidden = true;
    })();
  });

  return { open };
}

function cardRow(getLang: () => LanguageCode, card: CardFragment, index: number): HTMLElement {
  const row = document.createElement("div");
  row.className = "cg-card-row";
  const makeField = (labelKey: string, value: string, className: string): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "form-row";
    const label = document.createElement("label");
    const id = `cg-card-${index}-${className}`;
    label.htmlFor = id;
    label.textContent = t(getLang(), labelKey);
    const input = document.createElement("input");
    input.id = id;
    input.className = className;
    input.type = "text";
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.maxLength = 4;
    input.pattern = "[0-9]{4}";
    input.value = value;
    input.setAttribute("aria-label", `${t(getLang(), labelKey)} — ${index + 1}`);
    wrap.append(label, input);
    return wrap;
  };
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "btn btn--ghost btn--sm";
  remove.textContent = t(getLang(), "checkout_guard_remove_card");
  remove.addEventListener("click", () => row.remove());
  row.append(
    makeField("checkout_guard_first4", card.first4, "cg-first4"),
    makeField("checkout_guard_last4", card.last4, "cg-last4"),
    remove,
  );
  return row;
}

export function initFamilyGuardUi(getLang: () => LanguageCode): void {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  const storage = chromeStorage();
  const cardsContainer = el("cg-cards");
  const enabledToggle = el<HTMLInputElement>("cg-enabled-toggle");
  const watchToggle = el<HTMLInputElement>("cg-watch-any-toggle");
  let cardIndex = 0;
  const addCard = (card: CardFragment): void => {
    if (!cardsContainer) return;
    cardsContainer.appendChild(cardRow(getLang, card, cardIndex));
    cardIndex += 1;
  };
  el("cg-add-card-btn")?.addEventListener("click", () => addCard({ first4: "", last4: "" }));

  createPanel<CheckoutGuardConfig>({
    prefix: "cg",
    dialogId: "checkout-guard-dialog",
    openButtonId: "checkout-guard-btn",
    vault: checkoutVault(storage),
    enforcementKey: CHECKOUT_GUARD_ENFORCEMENT_KEY,
    defaultConfig: () => ({ enabled: true, watchAnySite: false, cards: [], whitelist: [] }),
    fillForm: (config) => {
      if (cardsContainer) cardsContainer.replaceChildren();
      cardIndex = 0;
      const cards = config.cards.length > 0 ? config.cards : [{ first4: "", last4: "" }];
      for (const card of cards) addCard(card);
      if (enabledToggle) enabledToggle.checked = config.enabled;
      if (watchToggle) watchToggle.checked = config.watchAnySite;
    },
    readForm: (whitelist) => {
      const cards: CardFragment[] = [];
      const rows = cardsContainer?.querySelectorAll(".cg-card-row") ?? [];
      for (const row of rows) {
        const first4 = row.querySelector<HTMLInputElement>(".cg-first4")?.value.trim() ?? "";
        const last4 = row.querySelector<HTMLInputElement>(".cg-last4")?.value.trim() ?? "";
        if (!first4 && !last4) continue;
        if (!/^\d{4}$/.test(first4) || !/^\d{4}$/.test(last4)) {
          return { errorKey: "family_guard_card_invalid" };
        }
        cards.push({ first4, last4 });
      }
      const enabled = enabledToggle?.checked === true;
      if (enabled && cards.length === 0) return { errorKey: "family_guard_need_card" };
      return {
        config: {
          enabled,
          watchAnySite: watchToggle?.checked === true,
          cards,
          whitelist,
        },
      };
    },
    writeEnforcement: writeCheckoutEnforcement,
    getLang,
  });

  const parentalToggle = el<HTMLInputElement>("pc-enabled-toggle");
  createPanel<ParentalControlConfig>({
    prefix: "pc",
    dialogId: "parental-control-dialog",
    openButtonId: "parental-control-btn",
    vault: parentalVault(storage),
    enforcementKey: PARENTAL_CONTROL_ENFORCEMENT_KEY,
    defaultConfig: () => ({ enabled: true, whitelist: [] }),
    fillForm: (config) => {
      if (parentalToggle) parentalToggle.checked = config.enabled;
    },
    readForm: (whitelist) => ({
      config: { enabled: parentalToggle?.checked === true, whitelist },
    }),
    writeEnforcement: writeParentalEnforcement,
    getLang,
  });
}
