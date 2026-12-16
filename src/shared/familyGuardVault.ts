// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Fixed-shape records read from extension storage under constant keys. */

/**
 * Checkout Guard / Parental Control settings vault.
 *
 * Same crypto pattern as the document sandbox (docSandbox.ts) and the
 * Priority Items vault (privateVault.ts): a random vault key encrypts the
 * settings record at rest (AES-256-GCM, per-record IV, record identity as
 * additional data), and the vault key itself is wrapped under a key derived
 * from the user's code (PBKDF2-HMAC-SHA-256, 600k iterations). The code is
 * never stored. Each feature has its own vault and its own code; neither
 * unlocks the other, and neither is the document-sandbox passcode or the
 * Priority Items password.
 *
 * Enforcement is separate from the vault on purpose. The content script must
 * be able to block a purchase when nobody has unlocked anything, so it can
 * never hold the code or the decrypted settings. What it reads instead is
 * an enforcement record: enabled flags, whitelisted hostnames, HMAC-SHA-256
 * hashes of the saved first4/last4 fragments (never the fragments), and a
 * salted PBKDF2 verifier for the code so the block overlay can check an
 * entered code. Honest limit: four digits have only 10,000 possibilities,
 * so someone with the browser profile files could brute-force the fragment
 * hashes or a short code offline. The code protects settings from casual
 * change or deletion at the keyboard — a kid, a stranger, an agent driving
 * the browser — which is the stated threat. It is not a secrecy guarantee
 * against profile-level access, and the UI says so.
 *
 * This module must never be imported by the content script.
 */

import {
  CHECKOUT_GUARD_ENFORCEMENT_KEY,
  CHECKOUT_GUARD_VAULT_KEY,
  PARENTAL_CONTROL_ENFORCEMENT_KEY,
  PARENTAL_CONTROL_VAULT_KEY,
  normalizeCheckoutConfig,
  normalizeParentalConfig,
  type CheckoutGuardConfig,
  type FamilyGuardFeature,
  type ParentalControlConfig,
} from "./familyGuardCore.js";

export const FAMILY_GUARD_VAULT_VERSION = 1;
export const FAMILY_GUARD_PBKDF2_ITERATIONS = 600_000;
export const FAMILY_GUARD_MAX_FAILED_ATTEMPTS = 5;
export const FAMILY_GUARD_LOCKOUT_MS = 30_000;
export const FAMILY_GUARD_MIN_CODE_LENGTH = 8;

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface FamilyGuardStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

interface WrappedKey {
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  iterations: number;
}

interface VaultRecord {
  version: number;
  wrap: WrappedKey;
  /** Vault key wrapped under a user-held recovery key — the only way to reset a forgotten code without the old code. Never stored plaintext. */
  recoveryWrap?: WrappedKey;
  configIvB64: string;
  configCiphertextB64: string;
  failedAttempts: number;
  lockedUntil?: number;
}

export interface CodeVerifier {
  saltB64: string;
  hashB64: string;
  iterations: number;
}

export interface CheckoutEnforcement {
  version: number;
  enabled: boolean;
  watchAnySite: boolean;
  whitelist: string[];
  first4Hashes: string[];
  last4Hashes: string[];
  hmacKeyB64: string;
  verifier: CodeVerifier;
}

export interface ParentalEnforcement {
  version: number;
  enabled: boolean;
  whitelist: string[];
  verifier: CodeVerifier;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

function normalizeCode(code: string): string {
  return code.normalize("NFKC");
}

export function isAcceptableCode(code: string): boolean {
  return normalizeCode(code).length >= FAMILY_GUARD_MIN_CODE_LENGTH;
}

async function deriveKey(code: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(normalizeCode(code)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: asBufferSource(salt), iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveBits(code: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(normalizeCode(code)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: asBufferSource(salt), iterations, hash: "SHA-256" },
    material,
    256,
  );
  return new Uint8Array(bits);
}

async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: string,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = randomBytes(IV_BYTES);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(textEncoder.encode(aad)), tagLength: 128 },
      key,
      asBufferSource(plaintext),
    ),
  );
  return { iv, ciphertext };
}

async function decryptBytes(key: CryptoKey, iv: Uint8Array, ciphertext: Uint8Array, aad: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(textEncoder.encode(aad)), tagLength: 128 },
      key,
      asBufferSource(ciphertext),
    ),
  );
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function vaultKeyFor(feature: FamilyGuardFeature): string {
  return feature === "checkout" ? CHECKOUT_GUARD_VAULT_KEY : PARENTAL_CONTROL_VAULT_KEY;
}

function enforcementKeyFor(feature: FamilyGuardFeature): string {
  return feature === "checkout" ? CHECKOUT_GUARD_ENFORCEMENT_KEY : PARENTAL_CONTROL_ENFORCEMENT_KEY;
}

function aadFor(feature: FamilyGuardFeature, part: "wrap" | "config" | "recovery-wrap"): string {
  return `governworld:family-guard:${FAMILY_GUARD_VAULT_VERSION}:${feature}:${part}`;
}

function isVaultRecord(value: unknown): value is VaultRecord {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<VaultRecord>;
  return (
    candidate.version === FAMILY_GUARD_VAULT_VERSION &&
    typeof candidate.wrap === "object" &&
    candidate.wrap !== null &&
    typeof candidate.configIvB64 === "string" &&
    typeof candidate.configCiphertextB64 === "string" &&
    typeof candidate.failedAttempts === "number"
  );
}

export type GuardUnlockResult<T> =
  | { ok: true; config: T }
  | { ok: false; reason: "not-configured" | "wrong-code" | "locked-out"; lockedUntil?: number };

export interface FamilyGuardVaultOptions {
  iterations?: number;
  now?: () => number;
}

/**
 * One feature's settings vault. `T` is the feature's config shape; the
 * caller supplies the normalizer so a tampered or legacy record can never
 * widen what the settings mean.
 */
export class FamilyGuardVault<T> {
  private readonly iterations: number;
  private readonly now: () => number;

  constructor(
    private readonly storage: FamilyGuardStorage,
    private readonly feature: FamilyGuardFeature,
    private readonly normalize: (value: unknown) => T,
    options: FamilyGuardVaultOptions = {},
  ) {
    this.iterations = options.iterations ?? FAMILY_GUARD_PBKDF2_ITERATIONS;
    this.now = options.now ?? (() => Date.now());
  }

  async isConfigured(): Promise<boolean> {
    return isVaultRecord(await this.storage.get(vaultKeyFor(this.feature)));
  }

  /** First save: create the vault under a new code. Refuses if configured. Returns a recovery key the user must save — it is the only way to reset a forgotten code. */
  async setup(code: string, config: T): Promise<{ recoveryKey: string }> {
    if (!isAcceptableCode(code)) throw new Error("Code is too short.");
    if (await this.isConfigured()) throw new Error("Already configured.");
    const vaultKey = randomBytes(KEY_BYTES);
    const recoveryKey = randomBytes(KEY_BYTES);
    const record = await this.buildRecord(code, vaultKey, config, 0, recoveryKey);
    await this.storage.set(vaultKeyFor(this.feature), record);
    return { recoveryKey: bytesToBase64(recoveryKey) };
  }

  /**
   * Recover access using a previously saved recovery key and reset the code.
   * Re-wraps the same vault key under the new code, keeps the recovery key
   * valid, and clears the lockout counter. Fails closed if the recovery key
   * is wrong or no recovery key was created at setup.
   */
  async recoverAndReset(recoveryKey: string, newCode: string): Promise<GuardUnlockResult<T>> {
    if (!isAcceptableCode(newCode)) throw new Error("Code is too short.");
    const raw = await this.storage.get(vaultKeyFor(this.feature));
    if (!isVaultRecord(raw)) return { ok: false, reason: "not-configured" };
    if (!raw.recoveryWrap) return { ok: false, reason: "not-configured" };
    const now = this.now();
    if (raw.lockedUntil && raw.lockedUntil > now) {
      return { ok: false, reason: "locked-out", lockedUntil: raw.lockedUntil };
    }
    let vaultKey: Uint8Array;
    try {
      vaultKey = await this.unwrapWithRecovery(raw, recoveryKey);
    } catch {
      const failedAttempts = raw.failedAttempts + 1;
      const lockedUntil =
        failedAttempts >= FAMILY_GUARD_MAX_FAILED_ATTEMPTS ? now + FAMILY_GUARD_LOCKOUT_MS : undefined;
      await this.storage.set(vaultKeyFor(this.feature), {
        ...raw,
        failedAttempts: lockedUntil ? 0 : failedAttempts,
        lockedUntil,
      });
      return lockedUntil
        ? { ok: false, reason: "locked-out", lockedUntil }
        : { ok: false, reason: "wrong-code" };
    }
    const newWrap = await this.wrapWithCode(vaultKey, newCode);
    const record: VaultRecord = {
      version: FAMILY_GUARD_VAULT_VERSION,
      wrap: newWrap,
      recoveryWrap: raw.recoveryWrap,
      configIvB64: raw.configIvB64,
      configCiphertextB64: raw.configCiphertextB64,
      failedAttempts: 0,
      lockedUntil: undefined,
    };
    await this.storage.set(vaultKeyFor(this.feature), record);
    const config = await this.decryptConfig(vaultKey, raw);
    return { ok: true, config };
  }

  /**
   * Verify a recovery key is valid and return the current config, without
   * changing anything. Used to confirm a saved recovery key works before
   * asking the user to pick a new code.
   */
  async unlockWithRecovery(recoveryKey: string): Promise<GuardUnlockResult<T>> {
    const raw = await this.storage.get(vaultKeyFor(this.feature));
    if (!isVaultRecord(raw)) return { ok: false, reason: "not-configured" };
    if (!raw.recoveryWrap) return { ok: false, reason: "not-configured" };
    const now = this.now();
    if (raw.lockedUntil && raw.lockedUntil > now) {
      return { ok: false, reason: "locked-out", lockedUntil: raw.lockedUntil };
    }
    try {
      const vaultKey = await this.unwrapWithRecovery(raw, recoveryKey);
      const config = await this.decryptConfig(vaultKey, raw);
      return { ok: true, config };
    } catch {
      return { ok: false, reason: "wrong-code" };
    }
  }

  /**
   * Change the user's code. Verifies the current code first, then re-wraps
   * the same vault key under the new code. The recovery key stays valid.
   * Fails closed on a wrong current code and counts toward lockout.
   */
  async changeCode(currentCode: string, newCode: string): Promise<GuardUnlockResult<T>> {
    if (!isAcceptableCode(newCode)) throw new Error("Code is too short.");
    const raw = await this.storage.get(vaultKeyFor(this.feature));
    if (!isVaultRecord(raw)) return { ok: false, reason: "not-configured" };
    const now = this.now();
    if (raw.lockedUntil && raw.lockedUntil > now) {
      return { ok: false, reason: "locked-out", lockedUntil: raw.lockedUntil };
    }
    let vaultKey: Uint8Array;
    try {
      vaultKey = await this.unwrap(currentCode, raw);
    } catch {
      const failedAttempts = raw.failedAttempts + 1;
      const lockedUntil =
        failedAttempts >= FAMILY_GUARD_MAX_FAILED_ATTEMPTS ? now + FAMILY_GUARD_LOCKOUT_MS : undefined;
      await this.storage.set(vaultKeyFor(this.feature), {
        ...raw,
        failedAttempts: lockedUntil ? 0 : failedAttempts,
        lockedUntil,
      });
      return lockedUntil
        ? { ok: false, reason: "locked-out", lockedUntil }
        : { ok: false, reason: "wrong-code" };
    }
    const newWrap = await this.wrapWithCode(vaultKey, newCode);
    const record: VaultRecord = {
      version: FAMILY_GUARD_VAULT_VERSION,
      wrap: newWrap,
      recoveryWrap: raw.recoveryWrap,
      configIvB64: raw.configIvB64,
      configCiphertextB64: raw.configCiphertextB64,
      failedAttempts: 0,
      lockedUntil: undefined,
    };
    await this.storage.set(vaultKeyFor(this.feature), record);
    const config = await this.decryptConfig(vaultKey, raw);
    return { ok: true, config };
  }

  /**
   * Open the settings. A wrong code counts toward the lockout; the counter
   * is persisted so restarting the browser does not reset it.
   */
  async unlock(code: string): Promise<GuardUnlockResult<T>> {
    const raw = await this.storage.get(vaultKeyFor(this.feature));
    if (!isVaultRecord(raw)) return { ok: false, reason: "not-configured" };
    const now = this.now();
    if (raw.lockedUntil && raw.lockedUntil > now) {
      return { ok: false, reason: "locked-out", lockedUntil: raw.lockedUntil };
    }
    try {
      const vaultKey = await this.unwrap(code, raw);
      const config = await this.decryptConfig(vaultKey, raw);
      if (raw.failedAttempts !== 0 || raw.lockedUntil) {
        await this.storage.set(vaultKeyFor(this.feature), { ...raw, failedAttempts: 0, lockedUntil: undefined });
      }
      return { ok: true, config };
    } catch {
      const failedAttempts = raw.failedAttempts + 1;
      const lockedUntil =
        failedAttempts >= FAMILY_GUARD_MAX_FAILED_ATTEMPTS ? now + FAMILY_GUARD_LOCKOUT_MS : undefined;
      await this.storage.set(vaultKeyFor(this.feature), {
        ...raw,
        failedAttempts: lockedUntil ? 0 : failedAttempts,
        lockedUntil,
      });
      return lockedUntil
        ? { ok: false, reason: "locked-out", lockedUntil }
        : { ok: false, reason: "wrong-code" };
    }
  }

  /**
   * Save changed settings. The code is re-entered and re-verified here —
   * an unlocked panel alone never saves — so walking away from an open
   * panel does not let someone else delete cards or turn protection off.
   * Nothing is written when the code is wrong.
   */
  async save(code: string, config: T): Promise<GuardUnlockResult<T>> {
    const raw = await this.storage.get(vaultKeyFor(this.feature));
    if (!isVaultRecord(raw)) return { ok: false, reason: "not-configured" };
    const now = this.now();
    if (raw.lockedUntil && raw.lockedUntil > now) {
      return { ok: false, reason: "locked-out", lockedUntil: raw.lockedUntil };
    }
    let vaultKey: Uint8Array;
    try {
      vaultKey = await this.unwrap(code, raw);
    } catch {
      return this.unlock(code) as Promise<GuardUnlockResult<T>>;
    }
    const record = await this.buildRecord(code, vaultKey, config, 0);
    await this.storage.set(vaultKeyFor(this.feature), record);
    return { ok: true, config: this.normalize(config) };
  }

  private async buildRecord(
    code: string,
    vaultKey: Uint8Array,
    config: T,
    failedAttempts: number,
    recoveryKey?: Uint8Array,
  ): Promise<VaultRecord> {
    const salt = randomBytes(SALT_BYTES);
    const wrappingKey = await deriveKey(code, salt, this.iterations);
    const wrapped = await encryptBytes(wrappingKey, vaultKey, aadFor(this.feature, "wrap"));
    let recoveryWrap: WrappedKey | undefined;
    if (recoveryKey) {
      const recoverySalt = randomBytes(SALT_BYTES);
      const recoveryWrappingKey = await deriveKey(
        bytesToBase64(recoveryKey),
        recoverySalt,
        this.iterations,
      );
      const encrypted = await encryptBytes(recoveryWrappingKey, vaultKey, aadFor(this.feature, "recovery-wrap"));
      recoveryWrap = {
        saltB64: bytesToBase64(recoverySalt),
        ivB64: bytesToBase64(encrypted.iv),
        ciphertextB64: bytesToBase64(encrypted.ciphertext),
        iterations: this.iterations,
      };
    }
    const aesKey = await crypto.subtle.importKey("raw", asBufferSource(vaultKey), { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);
    const encryptedConfig = await encryptBytes(
      aesKey,
      textEncoder.encode(JSON.stringify(this.normalize(config))),
      aadFor(this.feature, "config"),
    );
    return {
      version: FAMILY_GUARD_VAULT_VERSION,
      wrap: {
        saltB64: bytesToBase64(salt),
        ivB64: bytesToBase64(wrapped.iv),
        ciphertextB64: bytesToBase64(wrapped.ciphertext),
        iterations: this.iterations,
      },
      recoveryWrap,
      configIvB64: bytesToBase64(encryptedConfig.iv),
      configCiphertextB64: bytesToBase64(encryptedConfig.ciphertext),
      failedAttempts,
    };
  }

  private async unwrapWithRecovery(record: VaultRecord, recoveryKey: string): Promise<Uint8Array> {
    if (!record.recoveryWrap) throw new Error("No recovery key configured.");
    const recoveryWrappingKey = await deriveKey(
      recoveryKey,
      base64ToBytes(record.recoveryWrap.saltB64),
      record.recoveryWrap.iterations,
    );
    const vaultKey = await decryptBytes(
      recoveryWrappingKey,
      base64ToBytes(record.recoveryWrap.ivB64),
      base64ToBytes(record.recoveryWrap.ciphertextB64),
      aadFor(this.feature, "recovery-wrap"),
    );
    if (vaultKey.length !== KEY_BYTES) throw new Error("Invalid vault key.");
    return vaultKey;
  }

  private async wrapWithCode(vaultKey: Uint8Array, code: string): Promise<WrappedKey> {
    const salt = randomBytes(SALT_BYTES);
    const wrappingKey = await deriveKey(code, salt, this.iterations);
    const wrapped = await encryptBytes(wrappingKey, vaultKey, aadFor(this.feature, "wrap"));
    return {
      saltB64: bytesToBase64(salt),
      ivB64: bytesToBase64(wrapped.iv),
      ciphertextB64: bytesToBase64(wrapped.ciphertext),
      iterations: this.iterations,
    };
  }

  private async unwrap(code: string, record: VaultRecord): Promise<Uint8Array> {
    const wrappingKey = await deriveKey(code, base64ToBytes(record.wrap.saltB64), record.wrap.iterations);
    const vaultKey = await decryptBytes(
      wrappingKey,
      base64ToBytes(record.wrap.ivB64),
      base64ToBytes(record.wrap.ciphertextB64),
      aadFor(this.feature, "wrap"),
    );
    if (vaultKey.length !== KEY_BYTES) throw new Error("Invalid vault key.");
    return vaultKey;
  }

  private async decryptConfig(vaultKey: Uint8Array, record: VaultRecord): Promise<T> {
    const aesKey = await crypto.subtle.importKey("raw", asBufferSource(vaultKey), { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);
    const plaintext = await decryptBytes(
      aesKey,
      base64ToBytes(record.configIvB64),
      base64ToBytes(record.configCiphertextB64),
      aadFor(this.feature, "config"),
    );
    return this.normalize(JSON.parse(textDecoder.decode(plaintext)) as unknown);
  }
}

export function checkoutVault(storage: FamilyGuardStorage, options?: FamilyGuardVaultOptions): FamilyGuardVault<CheckoutGuardConfig> {
  return new FamilyGuardVault(storage, "checkout", normalizeCheckoutConfig, options);
}

export function parentalVault(storage: FamilyGuardStorage, options?: FamilyGuardVaultOptions): FamilyGuardVault<ParentalControlConfig> {
  return new FamilyGuardVault(storage, "parental", normalizeParentalConfig, options);
}

/** Salted PBKDF2 verifier the block overlay uses to check an entered code. */
export async function createCodeVerifier(code: string, iterations = FAMILY_GUARD_PBKDF2_ITERATIONS): Promise<CodeVerifier> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await deriveBits(code, salt, iterations);
  return { saltB64: bytesToBase64(salt), hashB64: bytesToBase64(hash), iterations };
}

export async function verifyCode(code: string, verifier: CodeVerifier): Promise<boolean> {
  try {
    const hash = await deriveBits(code, base64ToBytes(verifier.saltB64), verifier.iterations);
    return constantTimeEqual(hash, base64ToBytes(verifier.hashB64));
  } catch {
    return false;
  }
}

async function hmacFragment(key: CryptoKey, kind: "first4" | "last4", fragment: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", key, asBufferSource(textEncoder.encode(`${kind}:${fragment}`)));
  return bytesToBase64(new Uint8Array(signature));
}

/**
 * Build and store the enforcement record the content script reads. Called
 * on every successful save, with the just-verified code, so enforcement can
 * never drift from the vault settings. Disabling keeps the saved cards in
 * the vault; only the enabled flag flips here.
 */
export async function writeCheckoutEnforcement(
  storage: FamilyGuardStorage,
  code: string,
  config: CheckoutGuardConfig,
  iterations = FAMILY_GUARD_PBKDF2_ITERATIONS,
): Promise<CheckoutEnforcement> {
  const normalized = normalizeCheckoutConfig(config);
  const hmacKeyBytes = randomBytes(KEY_BYTES);
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    asBufferSource(hmacKeyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const first4Hashes: string[] = [];
  const last4Hashes: string[] = [];
  for (const card of normalized.cards) {
    first4Hashes.push(await hmacFragment(hmacKey, "first4", card.first4));
    last4Hashes.push(await hmacFragment(hmacKey, "last4", card.last4));
  }
  const enforcement: CheckoutEnforcement = {
    version: FAMILY_GUARD_VAULT_VERSION,
    enabled: normalized.enabled,
    watchAnySite: normalized.watchAnySite,
    whitelist: normalized.whitelist,
    first4Hashes: [...new Set(first4Hashes)],
    last4Hashes: [...new Set(last4Hashes)],
    hmacKeyB64: bytesToBase64(hmacKeyBytes),
    verifier: await createCodeVerifier(code, iterations),
  };
  await storage.set(CHECKOUT_GUARD_ENFORCEMENT_KEY, enforcement);
  return enforcement;
}

export async function writeParentalEnforcement(
  storage: FamilyGuardStorage,
  code: string,
  config: ParentalControlConfig,
  iterations = FAMILY_GUARD_PBKDF2_ITERATIONS,
): Promise<ParentalEnforcement> {
  const normalized = normalizeParentalConfig(config);
  const enforcement: ParentalEnforcement = {
    version: FAMILY_GUARD_VAULT_VERSION,
    enabled: normalized.enabled,
    whitelist: normalized.whitelist,
    verifier: await createCodeVerifier(code, iterations),
  };
  await storage.set(PARENTAL_CONTROL_ENFORCEMENT_KEY, enforcement);
  return enforcement;
}

export { enforcementKeyFor as familyGuardEnforcementKey };
