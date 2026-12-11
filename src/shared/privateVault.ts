// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Bounded local in-memory maps/records keyed by internal IDs; no prototype mutation or untrusted sink. */

/**
 * Small encrypted local vault used for Priority Items, client profiles, and
 * durable document metadata. The vault stores ciphertext only; the decrypted
 * key exists in the active extension context until lock or worker shutdown.
 */

export const PRIVATE_VAULT_VERSION = 1;
export const PRIVATE_VAULT_ALGORITHM = "AES-256-GCM" as const;
export const PRIVATE_VAULT_KDF = "PBKDF2-HMAC-SHA-256" as const;
export const PRIVATE_VAULT_PBKDF2_ITERATIONS = 600_000;
export const PRIVATE_VAULT_KEY_BYTES = 32;
export const PRIVATE_VAULT_NONCE_BYTES = 12;
export const PRIVATE_VAULT_SALT_BYTES = 16;
export const PRIVATE_VAULT_MAX_FAILED_ATTEMPTS = 5;
export const PRIVATE_VAULT_LOCKOUT_MS = 30_000;

export type VaultCredentialKind = "password" | "passphrase" | "passcode";

export interface VaultCredentialWrap {
  version: number;
  kind: VaultCredentialKind;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  iterations: number;
}

export interface VaultRecord {
  version: number;
  namespace: string;
  recordId: string;
  ivB64: string;
  ciphertextB64: string;
}

export interface PrivateVaultSnapshot {
  version: number;
  credentials: VaultCredentialWrap[];
  records: VaultRecord[];
  failedAttempts: number;
  lockedUntil?: number;
}

export interface VaultStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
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

function normalizeSecret(secret: string): string {
  return secret.normalize("NFKC");
}

function validateSecret(secret: string, kind: VaultCredentialKind): void {
  const normalized = normalizeSecret(secret);
  if (kind === "passcode" && !/^\d{4,6}$/.test(normalized)) {
    throw new Error("Passcodes must contain 4 to 6 digits.");
  }
  if (kind !== "passcode" && normalized.trim().length < 8) {
    throw new Error("Passwords and passphrases must contain at least 8 characters.");
  }
}

function isStrongCredential(kind: VaultCredentialKind): boolean {
  return kind === "password" || kind === "passphrase";
}

async function deriveWrappingKey(secret: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(normalizeSecret(secret)),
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

async function encryptBytes(key: CryptoKey, plaintext: Uint8Array, aad: string): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = randomBytes(PRIVATE_VAULT_NONCE_BYTES);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(textEncoder.encode(aad)), tagLength: 128 },
    key,
    asBufferSource(plaintext),
  ));
  return { iv, ciphertext };
}

async function decryptBytes(key: CryptoKey, iv: Uint8Array, ciphertext: Uint8Array, aad: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(textEncoder.encode(aad)), tagLength: 128 },
    key,
    asBufferSource(ciphertext),
  ));
}

function credentialAad(kind: VaultCredentialKind, version: number): string {
  return `governworld:vault:credential:${version}:${kind}`;
}

function recordAad(namespace: string, recordId: string, version: number): string {
  return `governworld:vault:record:${version}:${namespace}:${recordId}`;
}

async function wrapVaultKey(vaultKey: Uint8Array, secret: string, kind: VaultCredentialKind): Promise<VaultCredentialWrap> {
  validateSecret(secret, kind);
  const salt = randomBytes(PRIVATE_VAULT_SALT_BYTES);
  const iterations = PRIVATE_VAULT_PBKDF2_ITERATIONS;
  const wrappingKey = await deriveWrappingKey(secret, salt, iterations);
  const encrypted = await encryptBytes(wrappingKey, vaultKey, credentialAad(kind, PRIVATE_VAULT_VERSION));
  return {
    version: PRIVATE_VAULT_VERSION,
    kind,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(encrypted.iv),
    ciphertextB64: bytesToBase64(encrypted.ciphertext),
    iterations,
  };
}

async function unwrapVaultKey(wrap: VaultCredentialWrap, secret: string): Promise<Uint8Array> {
  validateSecret(secret, wrap.kind);
  const wrappingKey = await deriveWrappingKey(secret, base64ToBytes(wrap.saltB64), wrap.iterations);
  return decryptBytes(
    wrappingKey,
    base64ToBytes(wrap.ivB64),
    base64ToBytes(wrap.ciphertextB64),
    credentialAad(wrap.kind, wrap.version),
  );
}

function freshSnapshot(): PrivateVaultSnapshot {
  return { version: PRIVATE_VAULT_VERSION, credentials: [], records: [], failedAttempts: 0 };
}

function isSnapshot(value: unknown): value is PrivateVaultSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PrivateVaultSnapshot>;
  return candidate.version === PRIVATE_VAULT_VERSION &&
    Array.isArray(candidate.credentials) &&
    Array.isArray(candidate.records) &&
    typeof candidate.failedAttempts === "number";
}

export class PrivateVault {
  private constructor(
    private readonly storage: VaultStorage,
    private readonly storageKey: string,
    private snapshot: PrivateVaultSnapshot,
    private vaultKey: Uint8Array | null,
    private strongSession = false,
  ) {}

  static async open(storage: VaultStorage, storageKey = "governworldPrivateVault"): Promise<PrivateVault> {
    const raw = await storage.get(storageKey);
    return new PrivateVault(storage, storageKey, isSnapshot(raw) ? raw : freshSnapshot(), null, false);
  }

  get configured(): boolean {
    return this.snapshot.credentials.length > 0;
  }

  get unlocked(): boolean {
    return this.vaultKey !== null;
  }

  get failedAttempts(): number {
    return this.snapshot.failedAttempts;
  }

  async setup(secret: string, kind: VaultCredentialKind): Promise<void> {
    if (this.configured) throw new Error("The private vault is already configured.");
    validateSecret(secret, kind);
    if (!isStrongCredential(kind)) throw new Error("A password or passphrase is required for initial vault setup.");
    this.vaultKey = randomBytes(PRIVATE_VAULT_KEY_BYTES);
    this.strongSession = true;
    this.snapshot.credentials = [await wrapVaultKey(this.vaultKey, secret, kind)];
    this.snapshot.failedAttempts = 0;
    this.snapshot.lockedUntil = undefined;
    await this.persist();
  }

  async addCredential(secret: string, kind: VaultCredentialKind): Promise<void> {
    if (!this.vaultKey) throw new Error("Unlock the private vault before adding a credential.");
    if (!isStrongCredential(kind) && !this.strongSession) {
      throw new Error("A short passcode can only be added during a strong unlocked session.");
    }
    const wrap = await wrapVaultKey(this.vaultKey, secret, kind);
    this.snapshot.credentials.push(wrap);
    await this.persist();
  }

  async unlock(secret: string): Promise<boolean> {
    const now = Date.now();
    if (this.snapshot.lockedUntil && this.snapshot.lockedUntil > now) return false;
    for (const wrap of this.snapshot.credentials) {
      // A8: a configured passcode must cold-unlock the vault. Skipping
      // passcode wraps unless a strong session was already active made the
      // passcode useless exactly when it is needed (fresh open / after
      // lock). A passcode unlock is still not a strong session, so adding
      // another passcode keeps requiring the password/passphrase, and the
      // failed-attempt lockout above still applies.
      try {
        const key = await unwrapVaultKey(wrap, secret);
        if (key.length !== PRIVATE_VAULT_KEY_BYTES) throw new Error("Invalid vault key.");
        this.vaultKey = key;
        this.strongSession = isStrongCredential(wrap.kind) || this.strongSession;
        this.snapshot.failedAttempts = 0;
        this.snapshot.lockedUntil = undefined;
        await this.persist();
        return true;
      } catch {
        // Try the remaining configured credentials without revealing which one
        // matched or whether a credential exists.
      }
    }
    this.snapshot.failedAttempts += 1;
    if (this.snapshot.failedAttempts >= PRIVATE_VAULT_MAX_FAILED_ATTEMPTS) {
      this.snapshot.lockedUntil = now + PRIVATE_VAULT_LOCKOUT_MS;
    }
    await this.persist();
    return false;
  }

  lock(): void {
    this.vaultKey = null;
    this.strongSession = false;
  }

  async put<T>(namespace: string, recordId: string, value: T): Promise<void> {
    const key = this.requireKey();
    const version = PRIVATE_VAULT_VERSION;
    const encrypted = await encryptBytes(
      await crypto.subtle.importKey("raw", asBufferSource(key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
      textEncoder.encode(JSON.stringify(value)),
      recordAad(namespace, recordId, version),
    );
    const next: VaultRecord = {
      version,
      namespace,
      recordId,
      ivB64: bytesToBase64(encrypted.iv),
      ciphertextB64: bytesToBase64(encrypted.ciphertext),
    };
    const index = this.snapshot.records.findIndex((record) => record.namespace === namespace && record.recordId === recordId);
    if (index >= 0) this.snapshot.records[index] = next;
    else this.snapshot.records.push(next);
    await this.persist();
  }

  async get<T>(namespace: string, recordId: string): Promise<T | null> {
    const key = this.requireKey();
    const record = this.snapshot.records.find((candidate) => candidate.namespace === namespace && candidate.recordId === recordId);
    if (!record) return null;
    const aesKey = await crypto.subtle.importKey("raw", asBufferSource(key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    const plaintext = await decryptBytes(
      aesKey,
      base64ToBytes(record.ivB64),
      base64ToBytes(record.ciphertextB64),
      recordAad(namespace, recordId, record.version),
    );
    return JSON.parse(textDecoder.decode(plaintext)) as T;
  }

  async remove(namespace: string, recordId: string): Promise<void> {
    this.requireKey();
    this.snapshot.records = this.snapshot.records.filter(
      (record) => !(record.namespace === namespace && record.recordId === recordId),
    );
    await this.persist();
  }

  async reset(): Promise<void> {
    this.lock();
    this.snapshot = freshSnapshot();
    await this.storage.remove(this.storageKey);
  }

  private requireKey(): Uint8Array {
    if (!this.vaultKey) throw new Error("The private vault is locked.");
    return this.vaultKey;
  }

  private async persist(): Promise<void> {
    await this.storage.set(this.storageKey, this.snapshot);
  }
}

