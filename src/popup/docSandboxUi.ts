// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { docSandbox, type DocSandboxState } from "../shared/docSandbox.js";
import { migratePlaintextStagedRecords, wipeAllStagedRecords } from "../shared/docStore.js";
import { clearStagedMarker } from "../shared/docDb.js";
import type { LanguageCode } from "../shared/i18n.js";
import { docSandboxString } from "./docSandboxStrings.js";

/**
 * Document sandbox passcode dialog (setup / unlock / security questions /
 * 24-hour lockout / reset wipe). One dialog, driven by the persisted state
 * machine in shared/docSandbox.ts; this module only renders it and collects
 * input. The passcode and answers go straight to the sandbox module and are
 * never stored, logged, or sent anywhere.
 *
 * `ensureDocSandboxReady` is the gate every document entry point calls:
 * first upload shows setup, a locked sandbox shows unlock, an unlocked one
 * passes through. Cancelling returns false and the caller must not stage,
 * resume, export, print, or review anything.
 */

type View = "setup" | "passcode" | "question" | "locked24h" | "reset-required" | "reset-confirm" | "skip-confirm" | "skip-ask";

let activeResolve: ((ready: boolean) => void) | null = null;
let currentLang: LanguageCode = "en";
let currentView: View = "setup";
let busy = false;

const $ = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

function setError(message: string | null): void {
  const el = $("doc-sandbox-error");
  if (!el) return;
  el.hidden = !message;
  el.textContent = message ?? "";
}

function inputValue(id: string): string {
  return $<HTMLInputElement>(id)?.value ?? "";
}

function clearInputs(): void {
  for (const id of [
    "doc-sandbox-passcode",
    "doc-sandbox-passcode-confirm",
    "doc-sandbox-question1",
    "doc-sandbox-answer1",
    "doc-sandbox-question2",
    "doc-sandbox-answer2",
    "doc-sandbox-secret",
  ]) {
    const el = $<HTMLInputElement>(id);
    if (el) el.value = "";
  }
}

function render(state: DocSandboxState, view?: View): void {
  const dialog = $("doc-sandbox-dialog") as HTMLDialogElement | null;
  if (!dialog) return;
  currentView =
    view ??
    (state.configState === "corrupt"
      ? "reset-required"
      : !state.configured
        ? "setup"
      : state.resetRequired
        ? "reset-required"
        : state.lockedUntil !== null
          ? "locked24h"
          : state.stage === "question1" || state.stage === "question2"
            ? "question"
            : "passcode");

  const title = $("doc-sandbox-title");
  const explain = $("doc-sandbox-explain");
  const setupFields = $("doc-sandbox-setup-fields");
  const unlockFields = $("doc-sandbox-unlock-fields");
  const questionText = $("doc-sandbox-question-text");
  const secretLabel = $("doc-sandbox-secret-label");
  const secret = $<HTMLInputElement>("doc-sandbox-secret");
  const attempts = $("doc-sandbox-attempts");
  const primary = $<HTMLButtonElement>("doc-sandbox-primary-btn");
  const resetBtn = $<HTMLButtonElement>("doc-sandbox-reset-btn");
  const cancelBtn = $<HTMLButtonElement>("doc-sandbox-cancel-btn");
  const altBtn = $<HTMLButtonElement>("doc-sandbox-alt-btn");
  if (altBtn) {
    altBtn.hidden = !(currentView === "setup" || currentView === "skip-confirm" || currentView === "skip-ask");
    altBtn.textContent = docSandboxString(
      currentLang,
      currentView === "setup" ? "doc_sandbox_skip_btn" : currentView === "skip-confirm" ? "doc_sandbox_skip_no_btn" : "doc_sandbox_skip_dont_ask_btn",
    );
  }

  if (setupFields) setupFields.hidden = currentView !== "setup";
  const labelKeys: Array<[string, string]> = [
    ["doc-sandbox-passcode-label", "doc_sandbox_passcode_label"],
    ["doc-sandbox-passcode-confirm-label", "doc_sandbox_passcode_confirm_label"],
    ["doc-sandbox-question1-label", "doc_sandbox_question1_label"],
    ["doc-sandbox-answer1-label", "doc_sandbox_answer1_label"],
    ["doc-sandbox-question2-label", "doc_sandbox_question2_label"],
    ["doc-sandbox-answer2-label", "doc_sandbox_answer2_label"],
  ];
  for (const [id, key] of labelKeys) {
    const el = $(id);
    if (el) el.textContent = docSandboxString(currentLang, key);
  }
  if (unlockFields) {
    unlockFields.hidden = !(
      currentView === "passcode" ||
      currentView === "question" ||
      currentView === "locked24h" ||
      currentView === "reset-required" ||
      currentView === "reset-confirm"
    );
  }
  if (questionText) {
    questionText.hidden = currentView !== "question";
    questionText.textContent = state.currentQuestion ?? "";
  }
  if (resetBtn) {
    resetBtn.hidden = !(currentView === "locked24h" || currentView === "reset-required");
    resetBtn.textContent = docSandboxString(currentLang, "doc_sandbox_reset_btn");
  }
  if (cancelBtn) cancelBtn.textContent = docSandboxString(currentLang, "doc_sandbox_cancel_btn");
  if (secret) {
    secret.type = currentView === "question" ? "text" : "password";
    secret.autocomplete = currentView === "question" ? "off" : "current-password";
    secret.disabled = currentView === "locked24h" || currentView === "reset-required" || currentView === "reset-confirm";
  }
  if (secretLabel) {
    secretLabel.textContent =
      currentView === "question" ? docSandboxString(currentLang, "doc_sandbox_answer_label") : docSandboxString(currentLang, "doc_sandbox_passcode_label");
  }
  if (attempts) {
    attempts.textContent =
      currentView === "passcode"
        ? docSandboxString(currentLang, "doc_sandbox_attempts_left", { count: String(state.passcodeAttemptsRemaining) })
        : "";
  }

  switch (currentView) {
    case "setup":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_setup_title");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_setup_explain");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_setup_btn");
      break;
    case "passcode":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_title");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_explain");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_btn");
      break;
    case "question":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_title");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_question_explain");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_btn");
      break;
    case "locked24h": {
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_title");
      const when = state.lockedUntil ? new Date(state.lockedUntil).toLocaleString() : "";
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_locked_24h", { time: when });
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_btn");
      break;
    }
    case "reset-required":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_title");
      if (explain) explain.textContent = docSandboxString(currentLang, state.configState === "corrupt" ? "doc_sandbox_reset_warn" : "doc_sandbox_reset_required");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_unlock_btn");
      break;
    case "skip-confirm":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_skip_title");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_skip_warn");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_skip_yes_btn");
      break;
    case "skip-ask":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_skip_ask_title");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_skip_ask_explain");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_skip_ask_again_btn");
      break;
    case "reset-confirm":
      if (title) title.textContent = docSandboxString(currentLang, "doc_sandbox_reset_btn");
      if (explain) explain.textContent = docSandboxString(currentLang, "doc_sandbox_reset_warn");
      if (primary) primary.textContent = docSandboxString(currentLang, "doc_sandbox_reset_confirm_btn");
      break;
  }
  if (primary) {
    primary.disabled = currentView === "locked24h" || currentView === "reset-required";
  }
}

function close(ready: boolean): void {
  const dialog = $("doc-sandbox-dialog") as HTMLDialogElement | null;
  clearInputs();
  setError(null);
  if (dialog?.open) dialog.close();
  else dialog?.removeAttribute("open");
  const resolve = activeResolve;
  activeResolve = null;
  resolve?.(ready);
}

/**
 * Wipe every staged sandbox copy and the lock configuration, then show
 * setup for a new passcode. Only reached after the plain-language warning
 * in the reset-confirm view. The user's original file outside the sandbox
 * is not in this store and is never touched.
 */
async function wipeStagedCopies(): Promise<void> {
  await wipeAllStagedRecords();
  try {
    await chrome.storage?.local?.remove("pendingRedactedDownloads");
  } catch {
    // The staged bytes are gone; a stale pending record reconciles to
    // interrupted and can be discarded from its banner.
  }
  try {
    await chrome.storage?.session?.remove(["lastDocId", "lastDocSession", "reviewSession"]);
  } catch {
    // Session descriptors expire with the browser session.
  }
  await clearStagedMarker().catch(() => undefined);
  try {
    await chrome.runtime?.sendMessage?.({ type: "POPUP_PENDING_DOWNLOADS_GET", requestId: crypto.randomUUID() });
  } catch {
    // Banner refresh is best-effort; storage already reflects the wipe.
  }
}

async function performResetWipe(): Promise<void> {
  await wipeStagedCopies();
  await docSandbox().clearConfig();
}

async function onPrimary(): Promise<void> {
  if (busy) return;
  busy = true;
  setError(null);
  try {
    const sandbox = docSandbox();
    if (currentView === "setup") {
      const passcode = inputValue("doc-sandbox-passcode");
      const confirm = inputValue("doc-sandbox-passcode-confirm");
      const question1 = inputValue("doc-sandbox-question1");
      const answer1 = inputValue("doc-sandbox-answer1");
      const question2 = inputValue("doc-sandbox-question2");
      const answer2 = inputValue("doc-sandbox-answer2");
      if (!passcode || !question1.trim() || !answer1.trim() || !question2.trim() || !answer2.trim()) {
        setError(docSandboxString(currentLang, "doc_sandbox_required"));
        return;
      }
      if (passcode !== confirm) {
        setError(docSandboxString(currentLang, "doc_sandbox_mismatch"));
        return;
      }
      await sandbox.setup({ passcode, question1, answer1, question2, answer2 });
      // Anything staged before setup (plaintext) is encrypted now. H4: a
      // migration failure keeps the dialog open with the error — never
      // close(true) as if staged copies were protected when they are not.
      await migratePlaintextStagedRecords();
      close(true);
      return;
    }
    if (currentView === "skip-confirm") {
      // Yes: keep saved without a passcode; then ask about re-entry offers.
      render(await sandbox.getState(), "skip-ask");
      return;
    }
    if (currentView === "skip-ask") {
      await sandbox.setSkipPreference("keep-unprotected", true);
      close(true);
      return;
    }
    if (currentView === "reset-confirm") {
      await performResetWipe();
      clearInputs();
      render(await sandbox.getState(), "setup");
      return;
    }
    const secret = inputValue("doc-sandbox-secret");
    const result =
      currentView === "question" ? await sandbox.tryAnswer(secret) : await sandbox.tryPasscode(secret);
    if (result.ok) {
      await migratePlaintextStagedRecords();
      close(true);
      return;
    }
    const secretEl = $<HTMLInputElement>("doc-sandbox-secret");
    if (secretEl) secretEl.value = "";
    setError(
      currentView === "question" ? docSandboxString(currentLang, "doc_sandbox_wrong_answer") : docSandboxString(currentLang, "doc_sandbox_wrong_passcode"),
    );
    render(result.state);
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error));
  } finally {
    busy = false;
  }
}

async function onAlt(): Promise<void> {
  if (busy) return;
  busy = true;
  setError(null);
  try {
    const sandbox = docSandbox();
    if (currentView === "setup") {
      render(await sandbox.getState(), "skip-confirm");
    } else if (currentView === "skip-confirm") {
      // No: delete staged copies on timeout/browser close; re-enter later.
      await sandbox.setSkipPreference("delete-on-timeout", false);
      close(true);
    } else if (currentView === "skip-ask") {
      await sandbox.setSkipPreference("keep-unprotected", false);
      close(true);
    }
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error));
  } finally {
    busy = false;
  }
}

let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  $("doc-sandbox-primary-btn")?.addEventListener("click", () => void onPrimary());
  $("doc-sandbox-cancel-btn")?.addEventListener("click", () => close(false));
  $("doc-sandbox-alt-btn")?.addEventListener("click", () => void onAlt());
  $("doc-sandbox-reset-btn")?.addEventListener("click", () => {
    void (async () => {
      setError(null);
      render(await docSandbox().getState(), "reset-confirm");
    })();
  });
  const dialog = $("doc-sandbox-dialog") as HTMLDialogElement | null;
  dialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    close(false);
  });
  dialog?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && currentView !== "setup") {
      event.preventDefault();
      void onPrimary();
    }
  });
}

/**
 * Gate for document entry points. Resolves true only when the sandbox is
 * set up and unlocked, or in a chosen skip-passcode mode (prompting for
 * setup/skip choices/unlock/questions as needed);
 * false when the user cancels or the sandbox is in its 24-hour lockout and
 * they choose not to reset.
 */
export async function ensureDocSandboxReady(
  lang: LanguageCode,
  options?: { requireSetup?: boolean },
): Promise<boolean> {
  currentLang = lang;
  const sandbox = docSandbox();
  // H4: no storage cannot prove the sandbox is unconfigured — fail closed.
  if (!sandbox.storageAvailable) return false;
  // Skip-passcode delete-on-timeout: expiry (idle/browser close) deletes the
  // staged copies before anything can open them, exactly as chosen.
  const wiped = await sandbox.enforceSkipExpiry(wipeStagedCopies).catch(() => false);
  if (wiped && !options?.requireSetup) return false;
  const state = await sandbox.getState().catch(() => null);
  if (!state) return false;
  if (state.configured && state.unlocked) return true;
  if (!state.configured && state.skipPreference) {
    const status = await sandbox.skipSessionStatus();
    if (status === "active") {
      await sandbox.touchSkipActivity();
      return true;
    }
    // Re-entry after timeout/browser close in keep mode.
    if (!state.skipPreference.askAgain) {
      await sandbox.beginSkipSession();
      return true;
    }
    // askAgain: fall through to the setup dialog, which offers setting a
    // passcode now or skipping again (with the same warned choices).
  } else if (!state.configured && !options?.requireSetup) {
    // Setup is prompted when a document is first staged (upload/capture).
    // Other gates only prompt once a passcode is set and locked, so existing
    // flows are not interrupted mid-job.
    return true;
  }
  wire();
  const dialog = $("doc-sandbox-dialog") as HTMLDialogElement | null;
  if (!dialog) return false;
  if (activeResolve) return false;
  setError(null);
  clearInputs();
  render(state);
  const ready = new Promise<boolean>((resolve) => {
    activeResolve = resolve;
  });
  try {
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    else dialog.setAttribute("open", "");
  } catch {
    // Another modal (e.g. resume) is already open; show non-modally rather
    // than failing the gate.
    dialog.setAttribute("open", "");
  }
  return ready;
}

/** True when a passcode is set and the sandbox is currently locked. */
export async function isDocSandboxLockedForUi(): Promise<boolean> {
  const sandbox = docSandbox();
  if (!sandbox.storageAvailable) return true;
  const state = await sandbox.getState().catch(() => null);
  return !state || state.configState === "corrupt" || (state.configured && !state.unlocked);
}

/** Lock immediately (Lock sandbox now button). */
export async function lockDocSandboxNow(): Promise<void> {
  await docSandbox().lock();
}

/** Whether the Lock button should be visible (configured and unlocked). */
export async function docSandboxLockButtonVisible(): Promise<boolean> {
  const sandbox = docSandbox();
  if (!sandbox.storageAvailable) return false;
  const state = await sandbox.getState().catch(() => null);
  return !!state && state.configured && state.unlocked;
}
