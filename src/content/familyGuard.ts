// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Fixed-shape records read from extension storage under constant keys. */

/**
 * Checkout Guard + Parental Control enforcement in the page.
 *
 * Reads only the enforcement records (enabled flags, whitelisted hostnames,
 * HMAC hashes of card first4/last4 fragments, and a code verifier) — never
 * the encrypted settings vault, never the code, never a full card number.
 * Nothing here is logged or sent anywhere; page text and field values are
 * inspected in memory to decide block/allow and then dropped.
 *
 * The guard is only present on a page when the content script is: either
 * the user invoked GovernWorld on this tab, or site access was granted and
 * the always-on registration covers the page (siteProtection.ts). Without
 * site access there is no always-on coverage, and the settings panel says
 * so instead of implying protection.
 */

import {
  CHECKOUT_GUARD_ENFORCEMENT_KEY,
  FAMILY_GUARD_ATTEMPTS_KEY,
  PARENTAL_CONTROL_ENFORCEMENT_KEY,
  countCheckoutSignals,
  detectMatureLabel,
  evaluateAnySiteWatch,
  evaluateCheckout,
  evaluateParental,
  extractCardFragmentCandidates,
  extractSavedCardLast4,
  isPayActionLabel,
  isWhitelistedHost,
  type CardFragment,
  type FamilyGuardFeature,
  type MetaSignal,
} from "../shared/familyGuardCore.js";

interface CodeVerifier {
  saltB64: string;
  hashB64: string;
  iterations: number;
}

interface CheckoutEnforcement {
  enabled: boolean;
  watchAnySite: boolean;
  whitelist: string[];
  first4Hashes: string[];
  last4Hashes: string[];
  hmacKeyB64: string;
  verifier: CodeVerifier;
}

interface ParentalEnforcement {
  enabled: boolean;
  whitelist: string[];
  verifier: CodeVerifier;
}

interface Attempts {
  failed: number;
  lockedUntil?: number;
}

const MAX_FAILED = 5;
const LOCKOUT_MS = 30_000;
const CHECKOUT_BYPASS_MS = 5 * 60 * 1000;

const STRINGS = {
  en: {
    checkoutTitle: "Checkout Guard",
    checkoutBody:
      "This payment step is protected by a code. Enter the code to continue, or go back. Nothing was charged.",
    parentalTitle: "Parental Control",
    parentalBody:
      "This site labels itself as mature content, so it is protected by a code. Enter the code to continue, or go back.",
    codeLabel: "Code",
    unlock: "Unlock",
    back: "Return to previous page",
    whitelist: "Do not block this site again",
    wrongCode: "That code is not correct. Nothing was changed.",
    lockedOut: "Too many wrong codes. Wait a moment and try again.",
    checking: "Checking…",
  },
  es: {
    checkoutTitle: "Protección de pago",
    checkoutBody:
      "Este paso de pago está protegido con un código. Ingresa el código para continuar o regresa. No se hizo ningún cargo.",
    parentalTitle: "Control parental",
    parentalBody:
      "Este sitio se marca a sí mismo como contenido para adultos, por lo que está protegido con un código. Ingresa el código para continuar o regresa.",
    codeLabel: "Código",
    unlock: "Desbloquear",
    back: "Volver a la página anterior",
    whitelist: "No bloquear este sitio de nuevo",
    wrongCode: "Ese código no es correcto. No se cambió nada.",
    lockedOut: "Demasiados códigos incorrectos. Espera un momento e inténtalo de nuevo.",
    checking: "Comprobando…",
  },
} as const;

type GuardStrings = { [K in keyof (typeof STRINGS)["en"]]: string };

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

async function verifyCode(code: string, verifier: CodeVerifier): Promise<boolean> {
  try {
    const material = await crypto.subtle.importKey(
      "raw",
      asBufferSource(new TextEncoder().encode(code.normalize("NFKC"))),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const bits = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: asBufferSource(base64ToBytes(verifier.saltB64)), iterations: verifier.iterations, hash: "SHA-256" },
        material,
        256,
      ),
    );
    const expected = base64ToBytes(verifier.hashB64);
    if (bits.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bits.length; i += 1) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

function storageLocal(): chrome.storage.StorageArea | null {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) return chrome.storage.local;
  } catch {
    // ignore
  }
  return null;
}

export interface InitFamilyGuardOptions {
  /** Seed enforcement records (tests); storage still overrides when present. */
  checkout?: CheckoutEnforcement | null;
  parental?: ParentalEnforcement | null;
  language?: "en" | "es";
}

export function initFamilyGuard(doc: Document = document, opts?: InitFamilyGuardOptions): () => void {
  let checkout: CheckoutEnforcement | null = opts?.checkout ?? null;
  let parental: ParentalEnforcement | null = opts?.parental ?? null;
  let strings: GuardStrings = STRINGS[opts?.language ?? "en"];
  let overlayHost: HTMLElement | null = null;
  let checkoutBypassUntil = 0;
  let parentalUnlocked = false;
  let releaseBypassUntil = 0;
  const host = (): string => {
    try {
      return doc.location?.hostname?.toLowerCase() ?? "";
    } catch {
      return "";
    }
  };

  try {
    parentalUnlocked = sessionStorage.getItem(`gw-parental-unlocked:${host()}`) === "1";
  } catch {
    parentalUnlocked = false;
  }

  async function loadEnforcement(): Promise<void> {
    const store = storageLocal();
    if (!store) return;
    try {
      const raw = await store.get([
        CHECKOUT_GUARD_ENFORCEMENT_KEY,
        PARENTAL_CONTROL_ENFORCEMENT_KEY,
        "settings",
      ]);
      const nextCheckout = raw[CHECKOUT_GUARD_ENFORCEMENT_KEY] as CheckoutEnforcement | undefined;
      const nextParental = raw[PARENTAL_CONTROL_ENFORCEMENT_KEY] as ParentalEnforcement | undefined;
      if (nextCheckout && typeof nextCheckout.enabled === "boolean") checkout = nextCheckout;
      if (nextParental && typeof nextParental.enabled === "boolean") parental = nextParental;
      const language = (raw.settings as { language?: string } | undefined)?.language;
      if (language === "es") strings = STRINGS.es;
      checkParental();
    } catch {
      // Enforcement unreadable: keep whatever was seeded; never throw in page.
    }
  }

  async function readAttempts(feature: FamilyGuardFeature): Promise<Attempts> {
    const store = storageLocal();
    if (!store) return { failed: 0 };
    try {
      const raw = await store.get(FAMILY_GUARD_ATTEMPTS_KEY);
      const all = raw[FAMILY_GUARD_ATTEMPTS_KEY] as Partial<Record<FamilyGuardFeature, Attempts>> | undefined;
      const attempts = all?.[feature];
      if (attempts && typeof attempts.failed === "number") return attempts;
    } catch {
      // ignore
    }
    return { failed: 0 };
  }

  async function writeAttempts(feature: FamilyGuardFeature, attempts: Attempts): Promise<void> {
    const store = storageLocal();
    if (!store) return;
    try {
      const raw = await store.get(FAMILY_GUARD_ATTEMPTS_KEY);
      const all = (raw[FAMILY_GUARD_ATTEMPTS_KEY] as Record<string, Attempts> | undefined) ?? {};
      all[feature] = attempts;
      await store.set({ [FAMILY_GUARD_ATTEMPTS_KEY]: all });
    } catch {
      // ignore
    }
  }

  async function addToWhitelist(feature: FamilyGuardFeature): Promise<void> {
    const store = storageLocal();
    const hostname = host();
    if (!store || !hostname) return;
    const key = feature === "checkout" ? CHECKOUT_GUARD_ENFORCEMENT_KEY : PARENTAL_CONTROL_ENFORCEMENT_KEY;
    try {
      const raw = await store.get(key);
      const record = raw[key] as { whitelist?: string[] } | undefined;
      if (!record) return;
      const whitelist = Array.isArray(record.whitelist) ? record.whitelist : [];
      if (!whitelist.includes(hostname)) {
        record.whitelist = [...whitelist, hostname];
        await store.set({ [key]: record });
        if (feature === "checkout" && checkout) checkout.whitelist = record.whitelist;
        if (feature === "parental" && parental) parental.whitelist = record.whitelist;
      }
    } catch {
      // ignore
    }
  }

  async function fragmentMatches(candidates: CardFragment[], savedLast4: string[]): Promise<boolean> {
    if (!checkout) return false;
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        asBufferSource(base64ToBytes(checkout.hmacKeyB64)),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const encoder = new TextEncoder();
      const hash = async (kind: string, fragment: string): Promise<string> =>
        bytesToBase64(
          new Uint8Array(await crypto.subtle.sign("HMAC", key, asBufferSource(encoder.encode(`${kind}:${fragment}`)))),
        );
      for (const candidate of candidates) {
        if (checkout.first4Hashes.includes(await hash("first4", candidate.first4))) return true;
        if (checkout.last4Hashes.includes(await hash("last4", candidate.last4))) return true;
      }
      for (const last4 of savedLast4) {
        if (checkout.last4Hashes.includes(await hash("last4", last4))) return true;
      }
      return false;
    } catch {
      // No WebCrypto (non-secure page): fail closed when a candidate exists.
      return candidates.length > 0 || savedLast4.length > 0;
    }
  }

  function pageText(): string {
    const parts: string[] = [];
    try {
      parts.push(doc.title ?? "");
      parts.push(doc.body?.innerText?.slice(0, 20000) ?? "");
      const fields = doc.querySelectorAll<HTMLInputElement>("input");
      fields.forEach((field) => {
        if (field.value) parts.push(field.value.slice(0, 64));
        const label = `${field.name} ${field.id} ${field.autocomplete} ${field.placeholder}`;
        if (/card|cc-|expir|cvv|cvc|tarjeta/i.test(label)) parts.push("card number expiry cvv");
      });
    } catch {
      // ignore
    }
    return parts.join("\n");
  }

  function closeOverlay(): void {
    overlayHost?.remove();
    overlayHost = null;
  }

  function goBack(): void {
    closeOverlay();
    try {
      if (window.history.length > 1) window.history.back();
      else window.location.href = "about:blank";
    } catch {
      // ignore
    }
  }

  function showOverlay(feature: FamilyGuardFeature, onUnlock: () => void): void {
    if (overlayHost) return;
    const verifier = feature === "checkout" ? checkout?.verifier : parental?.verifier;
    if (!verifier) return;
    const hostEl = doc.createElement("div");
    hostEl.setAttribute("data-governworld-family-guard", feature);
    const shadow = hostEl.attachShadow({ mode: "closed" });
    const title = feature === "checkout" ? strings.checkoutTitle : strings.parentalTitle;
    const body = feature === "checkout" ? strings.checkoutBody : strings.parentalBody;
    shadow.innerHTML = `
      <style>
        .backdrop{position:fixed;inset:0;background:rgba(10,12,20,.72);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,sans-serif}
        .card{background:#fff;color:#14161f;max-width:420px;width:100%;border-radius:14px;padding:22px;box-shadow:0 18px 50px rgba(0,0,0,.4)}
        @media (prefers-color-scheme:dark){.card{background:#1b1e2a;color:#f2f3f8}}
        h2{margin:0 0 8px;font-size:20px} p{margin:0 0 14px;line-height:1.45}
        label{display:block;margin:0 0 10px;font-weight:600}
        input[type=password]{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:10px;border:1px solid #8a8fa3;border-radius:8px;font-size:16px;background:transparent;color:inherit}
        .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
        button{padding:10px 16px;border-radius:8px;border:1px solid #8a8fa3;background:transparent;color:inherit;cursor:pointer;font-size:15px}
        button.primary{background:#2f5cff;border-color:#2f5cff;color:#fff}
        .check{display:flex;gap:8px;align-items:center;font-weight:400}
        .error{color:#c81e1e;min-height:1.2em}
        button:focus-visible,input:focus-visible{outline:3px solid #2f5cff;outline-offset:2px}
      </style>
      <div class="backdrop">
        <div class="card" role="alertdialog" aria-modal="true" aria-labelledby="gw-fg-title" aria-describedby="gw-fg-body">
          <h2 id="gw-fg-title"></h2>
          <p id="gw-fg-body"></p>
          <label><span class="code-label"></span>
            <input type="password" autocomplete="off" />
          </label>
          <label class="check"><input type="checkbox" /> <span class="whitelist-label"></span></label>
          <p class="error" role="alert" hidden></p>
          <div class="row">
            <button type="button" class="back"></button>
            <button type="button" class="primary unlock"></button>
          </div>
        </div>
      </div>`;
    const titleEl = shadow.querySelector("#gw-fg-title");
    const bodyEl = shadow.querySelector("#gw-fg-body");
    const codeLabelEl = shadow.querySelector(".code-label");
    const whitelistLabelEl = shadow.querySelector(".whitelist-label");
    const codeInput = shadow.querySelector<HTMLInputElement>("input[type=password]");
    const whitelistInput = shadow.querySelector<HTMLInputElement>("input[type=checkbox]");
    const errorEl = shadow.querySelector<HTMLElement>(".error");
    const backBtn = shadow.querySelector<HTMLButtonElement>(".back");
    const unlockBtn = shadow.querySelector<HTMLButtonElement>(".unlock");
    if (titleEl) titleEl.textContent = title;
    if (bodyEl) bodyEl.textContent = body;
    if (codeLabelEl) codeLabelEl.textContent = strings.codeLabel;
    if (whitelistLabelEl) whitelistLabelEl.textContent = strings.whitelist;
    if (backBtn) backBtn.textContent = strings.back;
    if (unlockBtn) unlockBtn.textContent = strings.unlock;
    backBtn?.addEventListener("click", goBack);
    const submit = async (): Promise<void> => {
      if (!codeInput || !unlockBtn || !errorEl) return;
      const attempts = await readAttempts(feature);
      if (attempts.lockedUntil && attempts.lockedUntil > Date.now()) {
        errorEl.textContent = strings.lockedOut;
        errorEl.hidden = false;
        return;
      }
      unlockBtn.disabled = true;
      unlockBtn.textContent = strings.checking;
      const ok = await verifyCode(codeInput.value, verifier);
      unlockBtn.disabled = false;
      unlockBtn.textContent = strings.unlock;
      if (!ok) {
        const failed = attempts.failed + 1;
        await writeAttempts(
          feature,
          failed >= MAX_FAILED ? { failed: 0, lockedUntil: Date.now() + LOCKOUT_MS } : { failed },
        );
        errorEl.textContent = failed >= MAX_FAILED ? strings.lockedOut : strings.wrongCode;
        errorEl.hidden = false;
        codeInput.value = "";
        codeInput.focus();
        return;
      }
      await writeAttempts(feature, { failed: 0 });
      if (whitelistInput?.checked) await addToWhitelist(feature);
      closeOverlay();
      onUnlock();
    };
    unlockBtn?.addEventListener("click", () => void submit());
    codeInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void submit();
      if (event.key === "Escape") goBack();
    });
    overlayHost = hostEl;
    (doc.body ?? doc.documentElement).appendChild(hostEl);
    codeInput?.focus();
  }

  function checkParental(): void {
    if (!parental?.enabled || parentalUnlocked || overlayHost) return;
    if (isWhitelistedHost(host(), parental.whitelist)) return;
    const metas: MetaSignal[] = [];
    doc.querySelectorAll("meta").forEach((meta) => {
      metas.push({
        name: meta.getAttribute("name") ?? "",
        property: meta.getAttribute("property") ?? "",
        content: meta.getAttribute("content") ?? "",
      });
    });
    const decision = evaluateParental({
      enabled: true,
      whitelisted: false,
      matureLabeled: detectMatureLabel(metas),
    });
    if (decision === "block") {
      showOverlay("parental", () => {
        parentalUnlocked = true;
        try {
          sessionStorage.setItem(`gw-parental-unlocked:${host()}`, "1");
        } catch {
          // ignore
        }
      });
    }
  }

  async function checkoutShouldBlock(payAction: boolean): Promise<boolean> {
    if (!checkout?.enabled || Date.now() < checkoutBypassUntil) return false;
    if (isWhitelistedHost(host(), checkout.whitelist)) return false;
    const text = pageText();
    const candidates = extractCardFragmentCandidates(text);
    const savedLast4 = extractSavedCardLast4(text);
    const match = await fragmentMatches(candidates, savedLast4);
    return (
      evaluateCheckout({
        enabled: true,
        whitelisted: false,
        payAction,
        signalCount: countCheckoutSignals(text),
        fragmentMatch: match,
        candidateSeen: candidates.length > 0 || savedLast4.length > 0,
      }) === "block"
    );
  }

  function unlockCheckout(): void {
    checkoutBypassUntil = Date.now() + CHECKOUT_BYPASS_MS;
  }

  const onClick = (event: MouseEvent): void => {
    if (!checkout?.enabled || overlayHost || Date.now() < releaseBypassUntil) return;
    const target = event.target as Element | null;
    const control = target?.closest?.("button, a, input[type=submit], input[type=image]");
    if (!control) return;
    const label = [
      control.textContent ?? "",
      control.getAttribute("aria-label") ?? "",
      control.getAttribute("value") ?? "",
      control.getAttribute("title") ?? "",
    ].join(" ");
    const isSubmit = control instanceof HTMLInputElement || (control as HTMLButtonElement).type === "submit";
    if (!isPayActionLabel(label) && !isSubmit) return;
    // Hold the pay step until the check decides; release re-clicks once.
    event.preventDefault();
    event.stopPropagation();
    void (async () => {
      if (await checkoutShouldBlock(isPayActionLabel(label) || isSubmit)) {
        showOverlay("checkout", () => {
          unlockCheckout();
          releaseBypassUntil = Date.now() + 1000;
          (control as HTMLElement).click();
        });
      } else {
        releaseBypassUntil = Date.now() + 1000;
        (control as HTMLElement).click();
      }
    })();
  };

  const onSubmit = (event: SubmitEvent): void => {
    if (!checkout?.enabled || overlayHost || Date.now() < releaseBypassUntil) return;
    const form = event.target as HTMLFormElement | null;
    if (!form) return;
    event.preventDefault();
    event.stopPropagation();
    void (async () => {
      if (await checkoutShouldBlock(true)) {
        showOverlay("checkout", () => {
          unlockCheckout();
          releaseBypassUntil = Date.now() + 1000;
          form.requestSubmit();
        });
      } else {
        releaseBypassUntil = Date.now() + 1000;
        form.requestSubmit();
      }
    })();
  };

  async function anySiteMatch(text: string): Promise<boolean> {
    if (!checkout?.enabled || !checkout.watchAnySite || overlayHost) return false;
    if (Date.now() < checkoutBypassUntil) return false;
    if (isWhitelistedHost(host(), checkout.whitelist)) return false;
    const candidates = extractCardFragmentCandidates(text);
    if (candidates.length === 0) return false;
    const match = await fragmentMatches(candidates, []);
    return (
      evaluateAnySiteWatch({ enabled: true, watchAnySite: true, whitelisted: false, fragmentMatch: match }) ===
      "block"
    );
  }

  const onPaste = (event: ClipboardEvent): void => {
    if (!checkout?.enabled || !checkout.watchAnySite) return;
    const text = event.clipboardData?.getData("text") ?? "";
    if (extractCardFragmentCandidates(text).length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void (async () => {
      if (await anySiteMatch(text)) {
        showOverlay("checkout", unlockCheckout);
      } else {
        const active = doc.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
        if (active && "value" in active) {
          const start = active.selectionStart ?? active.value.length;
          const end = active.selectionEnd ?? active.value.length;
          active.value = active.value.slice(0, start) + text + active.value.slice(end);
          active.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    })();
  };

  const onInput = (event: Event): void => {
    if (!checkout?.enabled || !checkout.watchAnySite || overlayHost) return;
    const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
    const value = target && "value" in target ? target.value : "";
    if (!value || extractCardFragmentCandidates(value).length === 0) return;
    void (async () => {
      if (await anySiteMatch(value)) showOverlay("checkout", unlockCheckout);
    })();
  };

  doc.addEventListener("click", onClick, true);
  doc.addEventListener("submit", onSubmit, true);
  doc.addEventListener("paste", onPaste, true);
  doc.addEventListener("input", onInput, true);

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined" && doc.documentElement) {
    observer = new MutationObserver(() => checkParental());
    observer.observe(doc.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer?.disconnect(), 30_000);
  }
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", () => checkParental(), { once: true });
  } else {
    checkParental();
  }
  void loadEnforcement();

  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== "local") return;
    if (changes[CHECKOUT_GUARD_ENFORCEMENT_KEY] || changes[PARENTAL_CONTROL_ENFORCEMENT_KEY]) {
      void loadEnforcement();
    }
  };
  try {
    chrome.storage?.onChanged?.addListener(onStorageChanged);
  } catch {
    // ignore
  }

  return () => {
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("submit", onSubmit, true);
    doc.removeEventListener("paste", onPaste, true);
    doc.removeEventListener("input", onInput, true);
    observer?.disconnect();
    closeOverlay();
    try {
      chrome.storage?.onChanged?.removeListener(onStorageChanged);
    } catch {
      // ignore
    }
  };
}
