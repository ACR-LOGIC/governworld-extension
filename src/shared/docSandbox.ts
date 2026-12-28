// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/* eslint-disable security/detect-object-injection -- Fixed-shape records read from extension storage under constant keys. */

/**
 * Document sandbox passcode lock.
 *
 * Staged document bytes (the uploaded original, page previews, redacted pages
 * and waiting redacted copies) live in the extension's private IndexedDB
 * store. Before this module they sat there as plaintext: anyone who opened
 * the browser profile could read a staged document that still contained the
 * very PII/PHI the user was about to redact.
 *
 * The first time a document is staged, the user sets a passcode (any length
 * they choose) plus two security questions. A random sandbox key encrypts
 * every staged record at rest (AES-256-GCM, per-record IV, record key as
 * additional data). The sandbox key itself is never stored in the clear: it
 * is wrapped under a key derived from the passcode and, separately, under a
 * key derived from each normalized security answer, so either backup answer
 * can unlock. Answers are also kept as salted PBKDF2 hashes so a wrong
 * answer is rejected without touching the wrapped key. The passcode and the
 * answers are never stored in plaintext anywhere.
 *
 * Unlock state lives only in `chrome.storage.session` (browser memory,
 * cleared when the browser closes) and expires after
 * DOC_SANDBOX_IDLE_LOCK_MS without document activity, so walking away from
 * an open browser does not leave staged documents reachable. Locking never
 * deletes anything; deletion paths (clear, purge, TTL, discard) never need
 * the key.
 *
 * Failure flow (the owner's design, exactly): 5 wrong passcode attempts move
 * to security question 1; a wrong answer gets one second try, then question
 * 2; failing question 2 locks the sandbox for 24 hours. After the 24 hours
 * the user may try again, for up to 3 cycles total. After the third failed
 * cycle the only path is reset: wipe the staged sandbox copies (the user's
 * original file outside the sandbox is never touched) and set a new
 * passcode and questions. Attempt/cycle/lockout state is persisted in
 * `chrome.storage.local`, so it survives browser restarts and works offline.
 * A monotonic last-seen timestamp stops a rolled-back clock from shortening
 * a lockout; a clock set forward can still end one early, which is a known
 * limit of any offline lock.
 *
 * This is separate from the Priority Items vault password (privateVault.ts):
 * different credential, different key, different data. Neither unlocks the
 * other, and a forgotten vault password remains unrecoverable.
 *
 * This module must never be imported by the content script: content.js is
 * within bytes of its size gate, and page code has no business holding the
 * sandbox key.
 */

export const DOC_SANDBOX_VERSION = 1;
export const DOC_SANDBOX_STORAGE_KEY = "docSandboxLock";
export const DOC_SANDBOX_SESSION_KEY = "docSandboxUnlock";
export const DOC_SANDBOX_PBKDF2_ITERATIONS = 600_000;
export const DOC_SANDBOX_MAX_PASSCODE_ATTEMPTS = 5;
export const DOC_SANDBOX_LOCKOUT_MS = 24 * 60 * 60 * 1000;
export const DOC_SANDBOX_MAX_CYCLES = 3;
export const DOC_SANDBOX_IDLE_LOCK_MS = 5 * 60 * 1000;
export const DOC_SANDBOX_SKIP_STORAGE_KEY = "docSandboxSkipPreference";
export const DOC_SANDBOX_SKIP_SESSION_KEY = "docSandboxSkipSession";

/**
 * Founder spec (Dec 26, 2026): the passcode is optional. Skipping is an
 * explicit, warned choice, never a silent downgrade:
 * - "keep-unprotected": staged copies stay in the sandbox without passcode
 *   encryption across timeout/browser close. Honestly unprotected.
 * - "delete-on-timeout": staged copies are deleted when the sandbox times
 *   out (idle) or the browser closes; the user re-enters the document later.
 * `askAgain` (keep mode only) offers passcode setup again on re-entry.
 */
export type DocSandboxSkipMode = "keep-unprotected" | "delete-on-timeout";
export interface DocSandboxSkipPreference {
  mode: DocSandboxSkipMode;
  askAgain: boolean;
  chosenAt: number;
}
export type DocSandboxSkipSessionStatus = "none" | "active" | "expired";

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;
/** Envelope magic: "GWSB1" + NUL. Plaintext legacy records lack it. */
const ENVELOPE_MAGIC = new Uint8Array([0x47, 0x57, 0x53, 0x42, 0x31, 0x00]);

export type DocSandboxStage = "passcode" | "question1" | "question2" | "locked24h" | "reset-required";

export interface DocSandboxStorage {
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

interface SecurityQuestionRecord {
  question: string;
  /** Salted PBKDF2 hash of the normalized answer; never the answer itself. */
  hashSaltB64: string;
  hashB64: string;
  iterations: number;
  /** Sandbox key wrapped under a key derived from the normalized answer. */
  wrap: WrappedKey;
}

export interface DocSandboxConfig {
  version: number;
  passcodeWrap: WrappedKey;
  questions: [SecurityQuestionRecord, SecurityQuestionRecord];
  stage: DocSandboxStage;
  failedPasscodeAttempts: number;
  question1Attempts: number;
  cyclesFailed: number;
  lockedUntil?: number;
  lastSeenAt: number;
  createdAt: number;
}

export interface DocSandboxState {
  configured: boolean;
  /**
   * Tri-state config load (H4): only "absent" (proven: storage read
   * succeeded and no config exists) may resolve to unconfigured/setup.
   * "corrupt" covers unreadable storage, a throwing read, and any stored
   * value failing validation — all fail closed as locked, and setup must
   * refuse to overwrite it (recovery is the warned reset wipe).
   */
  configState: "absent" | "present" | "corrupt";
  unlocked: boolean;
  stage: DocSandboxStage;
  /** Passcode attempts left in this cycle (stage "passcode" only). */
  passcodeAttemptsRemaining: number;
  /** The question to show now, for question stages; otherwise null. */
  currentQuestion: string | null;
  question1AttemptsRemaining: number;
  cyclesFailed: number;
  cyclesRemaining: number;
  lockedUntil: number | null;
  resetRequired: boolean;
  /** Non-null when the user skipped the passcode (never encrypted). */
  skipPreference: DocSandboxSkipPreference | null;
}

export type DocSandboxAttemptResult =
  | { ok: true }
  | {
      ok: false;
      reason: "wrong" | "wrong-stage" | "locked24h" | "reset-required" | "not-configured" | "corrupt";
      state: DocSandboxState;
    };

export class DocSandboxLockedError extends Error {
  readonly code = "DOC_SANDBOX_LOCKED";
  constructor(message = "The document sandbox is locked. Unlock it with your passcode to continue.") {
    super(message);
    this.name = "DocSandboxLockedError";
  }
}

export function isDocSandboxLockedError(error: unknown): boolean {
  return (
    error instanceof DocSandboxLockedError ||
    (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "DOC_SANDBOX_LOCKED")
  );
}

/**
 * Deterministic answer normalization: case, surrounding/repeated whitespace
 * and accents do not matter (" José  María " and "jose maria" are the same
 * answer), everything else does.
 */
export function normalizeSecurityAnswer(answer: string): string {
  return answer
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ");
}

const textEncoder = new TextEncoder();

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

async function deriveKey(secret: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret.normalize("NFKC")),
    "PBKDF2",
    false,
    ["deriveKey", "deriveBits"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: asBufferSource(salt), iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function deriveHash(secret: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret.normalize("NFKC")),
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

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function wrapSandboxKey(sandboxKey: Uint8Array, secret: string, aad: string): Promise<WrappedKey> {
  const salt = randomBytes(SALT_BYTES);
  const iterations = DOC_SANDBOX_PBKDF2_ITERATIONS;
  const kek = await deriveKey(secret, salt, iterations);
  const iv = randomBytes(IV_BYTES);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: asBufferSource(iv), additionalData: asBufferSource(textEncoder.encode(aad)), tagLength: 128 },
      kek,
      asBufferSource(sandboxKey),
    ),
  );
  return { saltB64: bytesToBase64(salt), ivB64: bytesToBase64(iv), ciphertextB64: bytesToBase64(ciphertext), iterations };
}

async function unwrapSandboxKey(wrap: WrappedKey, secret: string, aad: string): Promise<Uint8Array> {
  const kek = await deriveKey(secret, base64ToBytes(wrap.saltB64), wrap.iterations);
  const key = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: asBufferSource(base64ToBytes(wrap.ivB64)),
        additionalData: asBufferSource(textEncoder.encode(aad)),
        tagLength: 128,
      },
      kek,
      asBufferSource(base64ToBytes(wrap.ciphertextB64)),
    ),
  );
  if (key.length !== KEY_BYTES) throw new Error("Invalid sandbox key.");
  return key;
}

const passcodeAad = (): string => `governworld:docsandbox:passcode:${DOC_SANDBOX_VERSION}`;
const answerAad = (index: number): string => `governworld:docsandbox:answer:${DOC_SANDBOX_VERSION}:${index}`;

/** Encrypt one staged record. The record key is bound as additional data. */
export async function encryptStagedBytes(
  sandboxKey: Uint8Array,
  recordKey: string,
  plaintext: ArrayBuffer,
): Promise<ArrayBuffer> {
  const aesKey = await crypto.subtle.importKey("raw", asBufferSource(sandboxKey), { name: "AES-GCM" }, false, [
    "encrypt",
  ]);
  const iv = randomBytes(IV_BYTES);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: asBufferSource(iv),
        additionalData: asBufferSource(textEncoder.encode(`governworld:docsandbox:record:${recordKey}`)),
        tagLength: 128,
      },
      aesKey,
      plaintext,
    ),
  );
  const out = new Uint8Array(ENVELOPE_MAGIC.length + IV_BYTES + ciphertext.length);
  out.set(ENVELOPE_MAGIC, 0);
  out.set(iv, ENVELOPE_MAGIC.length);
  out.set(ciphertext, ENVELOPE_MAGIC.length + IV_BYTES);
  return out.buffer as ArrayBuffer;
}

export function isEncryptedStagedBytes(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < ENVELOPE_MAGIC.length + IV_BYTES + 16) return false;
  const head = new Uint8Array(bytes, 0, ENVELOPE_MAGIC.length);
  return ENVELOPE_MAGIC.every((b, i) => head[i] === b);
}

export async function decryptStagedBytes(
  sandboxKey: Uint8Array,
  recordKey: string,
  envelope: ArrayBuffer,
): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(envelope);
  const iv = bytes.subarray(ENVELOPE_MAGIC.length, ENVELOPE_MAGIC.length + IV_BYTES);
  const ciphertext = bytes.subarray(ENVELOPE_MAGIC.length + IV_BYTES);
  const aesKey = await crypto.subtle.importKey("raw", asBufferSource(sandboxKey), { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  return crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: asBufferSource(iv),
      additionalData: asBufferSource(textEncoder.encode(`governworld:docsandbox:record:${recordKey}`)),
      tagLength: 128,
    },
    aesKey,
    asBufferSource(ciphertext),
  );
}

interface SessionUnlock {
  keyB64: string;
  unlockedAt: number;
  lastActivityAt: number;
}

function isB64OfLength(value: unknown, bytes: number): boolean {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return base64ToBytes(value).length === bytes;
  } catch {
    return false;
  }
}

function isWrappedKey(value: unknown): value is WrappedKey {
  if (typeof value !== "object" || value === null) return false;
  const w = value as Partial<WrappedKey>;
  return (
    isB64OfLength(w.saltB64, SALT_BYTES) &&
    isB64OfLength(w.ivB64, IV_BYTES) &&
    // AES-256-GCM wrap of the 32-byte sandbox key: 32 + 16-byte tag.
    isB64OfLength(w.ciphertextB64, KEY_BYTES + 16) &&
    typeof w.iterations === "number" &&
    Number.isInteger(w.iterations) &&
    w.iterations >= 100_000 &&
    w.iterations <= 5_000_000
  );
}

function isQuestionRecord(value: unknown): value is SecurityQuestionRecord {
  if (typeof value !== "object" || value === null) return false;
  const q = value as Partial<SecurityQuestionRecord>;
  return (
    typeof q.question === "string" &&
    q.question.trim().length > 0 &&
    q.question.length <= 500 &&
    isB64OfLength(q.hashSaltB64, SALT_BYTES) &&
    isB64OfLength(q.hashB64, 32) &&
    typeof q.iterations === "number" &&
    Number.isInteger(q.iterations) &&
    q.iterations >= 100_000 &&
    q.iterations <= 5_000_000 &&
    isWrappedKey(q.wrap)
  );
}

const DOC_SANDBOX_STAGES = new Set(["passcode", "question1", "question2", "locked24h", "reset-required"]);

function isConfig(value: unknown): value is DocSandboxConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const c = value as Partial<DocSandboxConfig>;
  const counter = (v: unknown, max: number): boolean =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
  const timestamp = (v: unknown): boolean =>
    typeof v === "number" && Number.isFinite(v) && v >= 0;
  return (
    c.version === DOC_SANDBOX_VERSION &&
    isWrappedKey(c.passcodeWrap) &&
    Array.isArray(c.questions) &&
    c.questions.length === 2 &&
    c.questions.every(isQuestionRecord) &&
    typeof c.stage === "string" &&
    DOC_SANDBOX_STAGES.has(c.stage) &&
    counter(c.failedPasscodeAttempts, DOC_SANDBOX_MAX_PASSCODE_ATTEMPTS) &&
    counter(c.question1Attempts, 2) &&
    counter(c.cyclesFailed, DOC_SANDBOX_MAX_CYCLES) &&
    (c.lockedUntil === undefined || timestamp(c.lockedUntil)) &&
    timestamp(c.lastSeenAt) &&
    timestamp(c.createdAt)
  );
}

export type DocSandboxConfigLoad =
  | { kind: "absent" }
  | { kind: "present"; config: DocSandboxConfig }
  | { kind: "corrupt"; reason: string };

function isSessionUnlock(value: unknown): value is SessionUnlock {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Partial<SessionUnlock>;
  return typeof s.keyB64 === "string" && typeof s.lastActivityAt === "number";
}

function isSkipPreference(value: unknown): value is DocSandboxSkipPreference {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<DocSandboxSkipPreference>;
  return (v.mode === "keep-unprotected" || v.mode === "delete-on-timeout") && typeof v.askAgain === "boolean";
}

interface SkipSession { lastActivityAt: number }
function isSkipSession(value: unknown): value is SkipSession {
  return typeof value === "object" && value !== null && typeof (value as Partial<SkipSession>).lastActivityAt === "number";
}

/**
 * Storage adapters over chrome.storage. `local` persists the lock config and
 * failure state across restarts; `session` holds the unlocked key in browser
 * memory only. Where chrome.storage.session is unavailable the unlock falls
 * back to this context's memory, which still locks on context teardown.
 */
const memorySession = new Map<string, unknown>();

function chromeArea(area: "local" | "session"): DocSandboxStorage | null {
  try {
    const storage = (globalThis as { chrome?: { storage?: Record<string, unknown> } }).chrome?.storage;
    const candidate = storage?.[area] as
      | {
          get(key: string): Promise<Record<string, unknown>>;
          set(items: Record<string, unknown>): Promise<void>;
          remove(key: string): Promise<void>;
        }
      | undefined;
    if (!candidate || typeof candidate.get !== "function" || typeof candidate.set !== "function") return null;
    return {
      async get(key: string): Promise<unknown> {
        const raw = await candidate.get(key);
        return raw?.[key];
      },
      async set(key: string, value: unknown): Promise<void> {
        await candidate.set({ [key]: value });
      },
      async remove(key: string): Promise<void> {
        await candidate.remove(key);
      },
    };
  } catch {
    return null;
  }
}

export function defaultDocSandboxStorage(): { local: DocSandboxStorage | null; session: DocSandboxStorage } {
  const session =
    chromeArea("session") ??
    ({
      async get(key: string): Promise<unknown> {
        return memorySession.get(key);
      },
      async set(key: string, value: unknown): Promise<void> {
        memorySession.set(key, value);
      },
      async remove(key: string): Promise<void> {
        memorySession.delete(key);
      },
    } satisfies DocSandboxStorage);
  return { local: chromeArea("local"), session };
}

export interface DocSandboxOptions {
  local?: DocSandboxStorage | null;
  session?: DocSandboxStorage;
  now?: () => number;
}

export class DocSandbox {
  private readonly local: DocSandboxStorage | null;
  private readonly session: DocSandboxStorage;
  private readonly now: () => number;

  constructor(options: DocSandboxOptions = {}) {
    const defaults = defaultDocSandboxStorage();
    this.local = options.local !== undefined ? options.local : defaults.local;
    this.session = options.session ?? defaults.session;
    this.now = options.now ?? (() => Date.now());
  }

  /** False where extension storage is absent (unit tests, non-extension pages). */
  get storageAvailable(): boolean {
    return this.local !== null;
  }

  /**
   * Tri-state config load (H4). "absent" is proven only by a successful
   * storage read returning no value. No storage, a throwing read, or a
   * stored value failing validation is "corrupt" and fails closed.
   */
  async loadConfigState(): Promise<DocSandboxConfigLoad> {
    if (!this.local) return { kind: "corrupt", reason: "Extension storage is unavailable." };
    let raw: unknown;
    try {
      raw = await this.local.get(DOC_SANDBOX_STORAGE_KEY);
    } catch {
      return { kind: "corrupt", reason: "The document sandbox lock could not be read." };
    }
    if (raw === undefined || raw === null) return { kind: "absent" };
    return isConfig(raw)
      ? { kind: "present", config: raw }
      : { kind: "corrupt", reason: "The document sandbox lock data is damaged." };
  }

  private async loadConfig(): Promise<DocSandboxConfig | null> {
    const loaded = await this.loadConfigState();
    return loaded.kind === "present" ? loaded.config : null;
  }

  private async saveConfig(config: DocSandboxConfig): Promise<void> {
    if (!this.local) throw new Error("Extension storage is unavailable.");
    await this.local.set(DOC_SANDBOX_STORAGE_KEY, config);
  }

  /**
   * Effective clock for lockout decisions: never earlier than the last time
   * this sandbox was seen, so rolling the system clock back cannot shorten
   * a 24-hour lockout. Persists the high-water mark.
   */
  private async effectiveNow(config: DocSandboxConfig): Promise<number> {
    const now = Math.max(this.now(), config.lastSeenAt || 0);
    if (now !== config.lastSeenAt) {
      config.lastSeenAt = now;
      await this.saveConfig(config).catch(() => undefined);
    }
    return now;
  }

  private async loadSession(): Promise<SessionUnlock | null> {
    const raw = await this.session.get(DOC_SANDBOX_SESSION_KEY).catch(() => undefined);
    return isSessionUnlock(raw) ? raw : null;
  }

  private async setSession(sandboxKey: Uint8Array): Promise<void> {
    const now = this.now();
    const record: SessionUnlock = { keyB64: bytesToBase64(sandboxKey), unlockedAt: now, lastActivityAt: now };
    await this.session.set(DOC_SANDBOX_SESSION_KEY, record);
  }

  /** Lock now: drop the unlocked key. Staged bytes stay encrypted at rest. */
  async lock(): Promise<void> {
    await this.session.remove(DOC_SANDBOX_SESSION_KEY).catch(() => undefined);
  }

  /**
   * Skip-preference load distinguishing proven-absent from unreadable /
   * corrupt (H4): an unreadable preference must not read as "never
   * skipped" (that would bypass delete-on-timeout enforcement).
   */
  async loadSkipPreferenceState(): Promise<
    | { kind: "absent" }
    | { kind: "present"; preference: DocSandboxSkipPreference }
    | { kind: "corrupt" }
  > {
    if (!this.local) return { kind: "corrupt" };
    const config = await this.loadConfigState();
    if (config.kind === "present") return { kind: "absent" };
    if (config.kind === "corrupt") return { kind: "corrupt" };
    let raw: unknown;
    try {
      raw = await this.local.get(DOC_SANDBOX_SKIP_STORAGE_KEY);
    } catch {
      return { kind: "corrupt" };
    }
    if (raw === undefined || raw === null) return { kind: "absent" };
    return isSkipPreference(raw) ? { kind: "present", preference: raw } : { kind: "corrupt" };
  }

  /** The persisted skip-passcode choice, or null when never skipped / set up. */
  async getSkipPreference(): Promise<DocSandboxSkipPreference | null> {
    const loaded = await this.loadSkipPreferenceState();
    return loaded.kind === "present" ? loaded.preference : null;
  }

  /**
   * Record the warned skip choice and start the skip session. Staged copies
   * are NOT encrypted in either mode; callers must label them unprotected.
   */
  async setSkipPreference(mode: DocSandboxSkipMode, askAgain: boolean): Promise<DocSandboxSkipPreference> {
    if (!this.local) throw new Error("Extension storage is unavailable.");
    const existing = await this.loadConfigState();
    if (existing.kind === "present") throw new Error("The document sandbox already has a passcode.");
    if (existing.kind === "corrupt") throw new Error("The document sandbox lock data is damaged, so skipping is not available. Reset the sandbox to continue.");
    const preference: DocSandboxSkipPreference = {
      mode,
      askAgain: mode === "keep-unprotected" ? askAgain : false,
      chosenAt: this.now(),
    };
    await this.local.set(DOC_SANDBOX_SKIP_STORAGE_KEY, preference);
    await this.beginSkipSession();
    return preference;
  }

  async clearSkipPreference(): Promise<void> {
    if (this.local) await this.local.remove(DOC_SANDBOX_SKIP_STORAGE_KEY).catch(() => undefined);
    await this.session.remove(DOC_SANDBOX_SKIP_SESSION_KEY).catch(() => undefined);
  }

  /** Mark skip-mode document activity in browser-session storage. */
  async beginSkipSession(): Promise<void> {
    await this.session.set(DOC_SANDBOX_SKIP_SESSION_KEY, { lastActivityAt: this.now() } satisfies SkipSession).catch(() => undefined);
  }

  async touchSkipActivity(): Promise<void> {
    const raw = await this.session.get(DOC_SANDBOX_SKIP_SESSION_KEY).catch(() => undefined);
    if (!isSkipSession(raw)) return;
    const now = this.now();
    if (now - raw.lastActivityAt < 30_000) return;
    if (now - raw.lastActivityAt > DOC_SANDBOX_IDLE_LOCK_MS) return; // expired: never resurrect
    await this.session.set(DOC_SANDBOX_SKIP_SESSION_KEY, { lastActivityAt: now }).catch(() => undefined);
  }

  /**
   * "active" only within this browser session and the idle window. A missing
   * session marker with a persisted preference means the browser closed
   * (session storage is cleared), which is an expiry for delete mode and a
   * re-entry for keep mode.
   */
  async skipSessionStatus(): Promise<DocSandboxSkipSessionStatus> {
    if (!(await this.getSkipPreference())) return "none";
    const raw = await this.session.get(DOC_SANDBOX_SKIP_SESSION_KEY).catch(() => undefined);
    if (!isSkipSession(raw)) return "expired";
    return this.now() - raw.lastActivityAt > DOC_SANDBOX_IDLE_LOCK_MS ? "expired" : "active";
  }

  /**
   * Delete-on-timeout enforcement: when the skip session expired (idle or
   * browser close), wipe staged copies via the caller's wipe, then clear the
   * preference so the next upload asks fresh. Returns true when it wiped.
   */
  async enforceSkipExpiry(wipe: () => Promise<unknown>): Promise<boolean> {
    const preference = await this.getSkipPreference();
    if (!preference || preference.mode !== "delete-on-timeout") return false;
    if ((await this.skipSessionStatus()) !== "expired") return false;
    await wipe();
    await this.clearSkipPreference();
    return true;
  }

  /**
   * The unlocked sandbox key, or null when locked (never unlocked, browser
   * restarted, explicitly locked, or idle past the limit — idle expiry also
   * clears the session record so the key does not linger).
   */
  async unlockedKey(): Promise<Uint8Array | null> {
    const session = await this.loadSession();
    if (!session) return null;
    if (this.now() - session.lastActivityAt > DOC_SANDBOX_IDLE_LOCK_MS) {
      await this.lock();
      return null;
    }
    try {
      const key = base64ToBytes(session.keyB64);
      return key.length === KEY_BYTES ? key : null;
    } catch {
      return null;
    }
  }

  /** Record document activity so an active session does not idle-lock mid-job. */
  async touchActivity(): Promise<void> {
    const session = await this.loadSession();
    if (!session) return;
    const now = this.now();
    if (now - session.lastActivityAt < 30_000) return;
    session.lastActivityAt = now;
    await this.session.set(DOC_SANDBOX_SESSION_KEY, session).catch(() => undefined);
  }

  private stateFrom(config: DocSandboxConfig | null, unlocked: boolean, now: number, skipPreference: DocSandboxSkipPreference | null = null, configState: DocSandboxState["configState"] = config ? "present" : "absent"): DocSandboxState {
    if (!config) {
      return {
        configured: configState === "corrupt",
        configState,
        unlocked: false,
        stage: "passcode",
        passcodeAttemptsRemaining: DOC_SANDBOX_MAX_PASSCODE_ATTEMPTS,
        currentQuestion: null,
        question1AttemptsRemaining: 2,
        cyclesFailed: 0,
        cyclesRemaining: DOC_SANDBOX_MAX_CYCLES,
        lockedUntil: null,
        resetRequired: configState === "corrupt",
        skipPreference: configState === "corrupt" ? null : skipPreference,
      };
    }
    const lockedUntil =
      config.stage === "locked24h" && typeof config.lockedUntil === "number" && config.lockedUntil > now
        ? config.lockedUntil
        : null;
    return {
      configured: true,
      configState: "present",
      unlocked,
      stage: config.stage,
      passcodeAttemptsRemaining: Math.max(0, DOC_SANDBOX_MAX_PASSCODE_ATTEMPTS - config.failedPasscodeAttempts),
      currentQuestion:
        config.stage === "question1"
          ? config.questions[0].question
          : config.stage === "question2"
            ? config.questions[1].question
            : null,
      question1AttemptsRemaining: Math.max(0, 2 - config.question1Attempts),
      cyclesFailed: config.cyclesFailed,
      cyclesRemaining: Math.max(0, DOC_SANDBOX_MAX_CYCLES - config.cyclesFailed),
      lockedUntil,
      resetRequired: config.stage === "reset-required",
      skipPreference: null,
    };
  }

  /**
   * Load config and apply any time-based lockout expiry in one place so
   * callers never inspect a stale stage snapshot after a 24-hour lockout ends.
   */
  private async loadNormalizedConfig(): Promise<{ config: DocSandboxConfig | null; now: number; configState: DocSandboxState["configState"] }> {
    const loaded = await this.loadConfigState();
    if (loaded.kind !== "present") return { config: null, now: this.now(), configState: loaded.kind };
    const config = loaded.config;
    const now = await this.effectiveNow(config);
    if (config.stage === "locked24h" && typeof config.lockedUntil === "number" && now >= config.lockedUntil) {
      config.stage = "passcode";
      config.failedPasscodeAttempts = 0;
      config.question1Attempts = 0;
      config.lockedUntil = undefined;
      await this.saveConfig(config).catch(() => undefined);
    }
    return { config, now, configState: "present" };
  }

  /**
   * Current state, applying time-based transitions: a 24-hour lockout that
   * has elapsed returns to the passcode stage for the next cycle (attempt
   * counters reset; failed cycles are remembered until a successful unlock).
   */
  async getState(): Promise<DocSandboxState> {
    const { config, now, configState } = await this.loadNormalizedConfig();
    if (!config) {
      if (configState === "corrupt") return this.stateFrom(null, false, now, null, "corrupt");
      const skip = await this.loadSkipPreferenceState();
      if (skip.kind === "corrupt") return this.stateFrom(null, false, now, null, "corrupt");
      return this.stateFrom(null, false, now, skip.kind === "present" ? skip.preference : null, "absent");
    }
    const unlocked = (await this.unlockedKey()) !== null;
    return this.stateFrom(config, unlocked, now);
  }

  /**
   * First-time setup (or setup after a reset wipe). The passcode may be any
   * non-empty length the user chooses; both questions and answers are
   * required. Leaves the sandbox unlocked for the document being staged.
   */
  async setup(input: {
    passcode: string;
    question1: string;
    answer1: string;
    question2: string;
    answer2: string;
  }): Promise<void> {
    if (!this.local) throw new Error("Extension storage is unavailable.");
    const existing = await this.loadConfigState();
    if (existing.kind === "present") throw new Error("The document sandbox is already set up.");
    // H4: setup must never overwrite corrupt/unreadable lock data — that
    // would silently orphan staged copies encrypted under the old key.
    // Recovery is the warned reset wipe, then setup.
    if (existing.kind === "corrupt") {
      throw new Error("The document sandbox lock data is damaged, so setup cannot overwrite it. Reset the sandbox (this wipes staged copies) to continue.");
    }
    const passcode = input.passcode.normalize("NFKC");
    if (passcode.length === 0) throw new Error("Choose a passcode for the document sandbox.");
    const questions = [input.question1.trim(), input.question2.trim()];
    const answers = [normalizeSecurityAnswer(input.answer1), normalizeSecurityAnswer(input.answer2)];
    if (!questions[0] || !questions[1]) throw new Error("Both security questions are required.");
    if (!answers[0] || !answers[1]) throw new Error("Both security answers are required.");

    const sandboxKey = randomBytes(KEY_BYTES);
    const passcodeWrap = await wrapSandboxKey(sandboxKey, passcode, passcodeAad());
    const questionRecords: SecurityQuestionRecord[] = [];
    for (let i = 0; i < 2; i += 1) {
      const hashSalt = randomBytes(SALT_BYTES);
      const hash = await deriveHash(answers[i]!, hashSalt, DOC_SANDBOX_PBKDF2_ITERATIONS);
      questionRecords.push({
        question: questions[i]!,
        hashSaltB64: bytesToBase64(hashSalt),
        hashB64: bytesToBase64(hash),
        iterations: DOC_SANDBOX_PBKDF2_ITERATIONS,
        wrap: await wrapSandboxKey(sandboxKey, answers[i]!, answerAad(i)),
      });
    }
    const now = this.now();
    const config: DocSandboxConfig = {
      version: DOC_SANDBOX_VERSION,
      passcodeWrap,
      questions: [questionRecords[0]!, questionRecords[1]!],
      stage: "passcode",
      failedPasscodeAttempts: 0,
      question1Attempts: 0,
      cyclesFailed: 0,
      lastSeenAt: now,
      createdAt: now,
    };
    await this.saveConfig(config);
    await this.clearSkipPreference();
    await this.setSession(sandboxKey);
  }

  private async succeed(config: DocSandboxConfig, sandboxKey: Uint8Array): Promise<DocSandboxAttemptResult> {
    config.stage = "passcode";
    config.failedPasscodeAttempts = 0;
    config.question1Attempts = 0;
    config.cyclesFailed = 0;
    config.lockedUntil = undefined;
    config.lastSeenAt = Math.max(config.lastSeenAt || 0, this.now());
    await this.saveConfig(config);
    await this.clearSkipPreference();
    await this.setSession(sandboxKey);
    return { ok: true };
  }

  private async failCycle(config: DocSandboxConfig, now: number): Promise<DocSandboxState> {
    config.cyclesFailed += 1;
    config.failedPasscodeAttempts = 0;
    config.question1Attempts = 0;
    if (config.cyclesFailed >= DOC_SANDBOX_MAX_CYCLES) {
      config.stage = "reset-required";
      config.lockedUntil = undefined;
    } else {
      config.stage = "locked24h";
      config.lockedUntil = now + DOC_SANDBOX_LOCKOUT_MS;
    }
    await this.saveConfig(config);
    return this.stateFrom(config, false, now);
  }

  /** One passcode attempt. Only counted in the passcode stage. */
  async tryPasscode(passcode: string): Promise<DocSandboxAttemptResult> {
    const { config, now, configState } = await this.loadNormalizedConfig();
    if (!config) {
      return configState === "corrupt"
        ? { ok: false, reason: "corrupt", state: this.stateFrom(null, false, now, null, "corrupt") }
        : { ok: false, reason: "not-configured", state: this.stateFrom(null, false, now) };
    }
    const unlocked = (await this.unlockedKey()) !== null;
    const state = this.stateFrom(config, unlocked, now);
    if (state.resetRequired) return { ok: false, reason: "reset-required", state };
    if (state.lockedUntil !== null) return { ok: false, reason: "locked24h", state };
    if (config.stage !== "passcode") return { ok: false, reason: "wrong-stage", state };

    try {
      const key = await unwrapSandboxKey(config.passcodeWrap, passcode.normalize("NFKC"), passcodeAad());
      return this.succeed(config, key);
    } catch {
      config.failedPasscodeAttempts += 1;
      if (config.failedPasscodeAttempts >= DOC_SANDBOX_MAX_PASSCODE_ATTEMPTS) {
        config.stage = "question1";
        config.question1Attempts = 0;
      }
      config.lastSeenAt = Math.max(config.lastSeenAt || 0, now);
      await this.saveConfig(config);
      return { ok: false, reason: "wrong", state: this.stateFrom(config, false, now) };
    }
  }

  /**
   * One security-answer attempt, for whichever question stage is current.
   * Question 1 allows a second try; failing it moves to question 2, and
   * failing question 2 ends the cycle (24-hour lockout, or reset after the
   * third cycle). A correct answer to either question unlocks.
   */
  async tryAnswer(answer: string): Promise<DocSandboxAttemptResult> {
    const { config, now, configState } = await this.loadNormalizedConfig();
    if (!config) {
      return configState === "corrupt"
        ? { ok: false, reason: "corrupt", state: this.stateFrom(null, false, now, null, "corrupt") }
        : { ok: false, reason: "not-configured", state: this.stateFrom(null, false, now) };
    }
    const unlocked = (await this.unlockedKey()) !== null;
    const state = this.stateFrom(config, unlocked, now);
    if (state.resetRequired) return { ok: false, reason: "reset-required", state };
    if (state.lockedUntil !== null) return { ok: false, reason: "locked24h", state };
    if (config.stage !== "question1" && config.stage !== "question2") {
      return { ok: false, reason: "wrong-stage", state };
    }
    const index = config.stage === "question1" ? 0 : 1;
    const record = config.questions[index];
    const normalized = normalizeSecurityAnswer(answer);
    const hash = await deriveHash(normalized, base64ToBytes(record.hashSaltB64), record.iterations);
    if (normalized.length > 0 && timingSafeEqual(hash, base64ToBytes(record.hashB64))) {
      try {
        const key = await unwrapSandboxKey(record.wrap, normalized, answerAad(index));
        return this.succeed(config, key);
      } catch {
        // Hash matched but the wrap did not open: treat as a wrong answer
        // rather than leaking which half failed.
      }
    }
    if (index === 0) {
      config.question1Attempts += 1;
      if (config.question1Attempts >= 2) config.stage = "question2";
      config.lastSeenAt = Math.max(config.lastSeenAt || 0, now);
      await this.saveConfig(config);
      return { ok: false, reason: "wrong", state: this.stateFrom(config, false, now) };
    }
    const nextState = await this.failCycle(config, now);
    return { ok: false, reason: "wrong", state: nextState };
  }

  /**
   * Remove the lock configuration entirely. The caller must wipe the staged
   * sandbox copies first (they are encrypted under the old key and would
   * otherwise become unreadable orphans); the user's original file outside
   * the sandbox is never touched by either step.
   */
  async clearConfig(): Promise<void> {
    await this.lock();
    await this.clearSkipPreference();
    if (this.local) await this.local.remove(DOC_SANDBOX_STORAGE_KEY);
  }
}

/** Shared instance for extension contexts; tests construct their own. */
let shared: DocSandbox | null = null;
export function docSandbox(): DocSandbox {
  if (!shared) shared = new DocSandbox();
  return shared;
}

export type StagedCryptoMode =
  | { mode: "unconfigured" }
  /** User skipped the passcode: staged copies are plaintext, never claim encrypted. */
  | { mode: "skipped-unprotected"; preference: DocSandboxSkipPreference }
  | { mode: "unlocked"; key: Uint8Array }
  | { mode: "locked" };

/**
 * Wire form of the staged-crypto decision, for contexts that cannot read
 * chrome.storage at all. The offscreen document is the case that matters
 * (Run14 P0): Chrome gives offscreen documents `chrome.runtime` only, so
 * `chrome.storage` is undefined there and `setAccessLevel` cannot grant it.
 * Without delegation the offscreen fell back to "unconfigured": encrypted
 * staged records threw locked on read, and anything it wrote (previews,
 * redacted pages, output) would have been staged as plaintext.
 *
 * The service worker — which can read storage — resolves the mode and
 * delegates it per job over the trusted 1:1 port (sender verified as this
 * extension's offscreen.html). One exception: OFFSCREEN_CREATE_BLOB_URL is
 * sent with chrome.runtime.sendMessage, which broadcasts to every
 * extension context with a runtime listener (popup, side panel, review),
 * not just the offscreen document — so on that path keyB64 is visible to
 * any of this extension's own pages that happen to be listening. Web
 * pages cannot receive runtime messages, and no other extension can, so
 * the key stays inside this extension's trust domain, but it is NOT a
 * 1:1 delivery and must not be described as one. Routing the blob
 * request over the port would close that residual.
 * The unlocked key therefore exists in offscreen memory only for the
 * duration of one serialized delegation (see withDelegatedStagedCrypto),
 * the same trust domain that already holds the decrypted document bytes
 * while processing them. It is never persisted by the offscreen document.
 */
export type DelegatedStagedCrypto =
  | { mode: "unconfigured" }
  | { mode: "skipped-unprotected" }
  | { mode: "unlocked"; keyB64: string }
  | { mode: "locked" };

export function isDelegatedStagedCrypto(value: unknown): value is DelegatedStagedCrypto {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { mode?: unknown; keyB64?: unknown };
  if (v.mode === "unconfigured" || v.mode === "skipped-unprotected" || v.mode === "locked") return true;
  if (v.mode !== "unlocked" || typeof v.keyB64 !== "string") return false;
  try {
    return base64ToBytes(v.keyB64).length === KEY_BYTES;
  } catch {
    return false;
  }
}

/** Resolve here (storage-capable context) and package for delegation. */
export async function delegatedStagedCryptoForOffscreen(
  sandbox: DocSandbox = docSandbox(),
): Promise<DelegatedStagedCrypto> {
  const mode = await resolveStagedCrypto(sandbox);
  switch (mode.mode) {
    case "unlocked":
      return { mode: "unlocked", keyB64: bytesToBase64(mode.key) };
    case "skipped-unprotected":
      return { mode: "skipped-unprotected" };
    case "locked":
      return { mode: "locked" };
    default:
      return { mode: "unconfigured" };
  }
}

let delegatedMode: StagedCryptoMode | null = null;
/** FIFO mutex tail serializing every delegated-mode critical section. */
let delegatedQueue: Promise<void> = Promise.resolve();

/**
 * Run `work` with a delegated staged-crypto mode in force.
 *
 * The mode is module-global, so delegations MUST serialize: document jobs
 * already run one at a time, but OFFSCREEN_CREATE_BLOB_URL arrives on
 * runtime.onMessage outside the job slot. Unserialized, a blob request
 * landing mid-job overwrote the job's mode (an unlocked job then staged
 * plaintext under a skipped/unconfigured blob delegation), and
 * interleaved completion restored a stale previous mode, leaving an
 * unlocked mode + key resident after locking. The FIFO mutex below makes
 * every delegation atomic: a concurrent caller waits, its mode is only
 * installed once the prior section has fully settled and cleared, and
 * completion always clears to null — never to a captured previous mode.
 *
 * Not reentrant: `work` must not call withDelegatedStagedCrypto again
 * (it would wait on itself). No caller nests; staged reads/writes inside
 * `work` consult resolveStagedCrypto, which reads the installed mode.
 *
 * An absent/invalid delegation is "locked", never "unconfigured": a
 * storage-less context must fail closed rather than stage plaintext it
 * cannot prove is allowed to be plaintext.
 */
export async function withDelegatedStagedCrypto<T>(
  delegated: unknown,
  work: () => Promise<T>,
): Promise<T> {
  const prior = delegatedQueue;
  let release!: () => void;
  delegatedQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prior;
  if (!isDelegatedStagedCrypto(delegated)) {
    delegatedMode = { mode: "locked" };
  } else if (delegated.mode === "unlocked") {
    delegatedMode = { mode: "unlocked", key: base64ToBytes(delegated.keyB64) };
  } else if (delegated.mode === "skipped-unprotected") {
    delegatedMode = {
      mode: "skipped-unprotected",
      preference: { mode: "keep-unprotected", askAgain: false, chosenAt: 0 },
    };
  } else {
    delegatedMode = { mode: delegated.mode };
  }
  try {
    return await work();
  } finally {
    // Clear unconditionally (never restore a captured mode) and only then
    // admit the next delegation, so no key material outlives its section.
    delegatedMode = null;
    release();
  }
}

/**
 * How staged-record reads/writes must behave right now (H4). Only a
 * *proven absent* config (successful storage read, no config, no skip
 * preference) resolves to unconfigured plaintext staging. No storage, a
 * throwing read, corrupt config/preference, or any resolution error is
 * locked — never plaintext it cannot prove is allowed to be plaintext.
 * A delegated "unconfigured" from the service worker is that same proof,
 * made by the storage-capable context.
 */
export async function resolveStagedCrypto(sandbox: DocSandbox = docSandbox()): Promise<StagedCryptoMode> {
  // Delegated mode (offscreen document) outranks local storage, which that
  // context cannot read anyway. See DelegatedStagedCrypto above.
  if (delegatedMode) return delegatedMode;
  if (!sandbox.storageAvailable) return { mode: "locked" };
  const state = await sandbox.getState().catch(() => null);
  if (!state || state.configState === "corrupt") return { mode: "locked" };
  if (!state.configured) {
    const preference = state?.skipPreference ?? null;
    if (!preference) return { mode: "unconfigured" };
    // Delete-on-timeout after expiry: refuse staged reads/writes until the
    // gate wipes them (enforceSkipExpiry). Never resurrect by touching.
    if (preference.mode === "delete-on-timeout" && (await sandbox.skipSessionStatus()) === "expired") {
      return { mode: "locked" };
    }
    void sandbox.touchSkipActivity();
    return { mode: "skipped-unprotected", preference };
  }
  const key = await sandbox.unlockedKey();
  if (!key) return { mode: "locked" };
  void sandbox.touchActivity();
  return { mode: "unlocked", key };
}

/** Encrypt for storage, or pass through when the sandbox is not set up yet. */
export async function encryptForStaging(recordKey: string, plaintext: ArrayBuffer): Promise<ArrayBuffer> {
  const cryptoMode = await resolveStagedCrypto();
  if (cryptoMode.mode === "unconfigured" || cryptoMode.mode === "skipped-unprotected") return plaintext;
  if (cryptoMode.mode === "locked") throw new DocSandboxLockedError();
  return encryptStagedBytes(cryptoMode.key, recordKey, plaintext);
}

/**
 * Decrypt a staged record. A legacy plaintext record (staged before setup)
 * is returned as-is only while unlocked or unconfigured; while locked,
 * nothing staged is readable, plaintext or not.
 */
export async function decryptFromStaging(recordKey: string, stored: ArrayBuffer): Promise<ArrayBuffer> {
  const cryptoMode = await resolveStagedCrypto();
  if (cryptoMode.mode === "unconfigured" || cryptoMode.mode === "skipped-unprotected") {
    if (isEncryptedStagedBytes(stored)) throw new DocSandboxLockedError();
    return stored;
  }
  if (cryptoMode.mode === "locked") throw new DocSandboxLockedError();
  if (!isEncryptedStagedBytes(stored)) return stored;
  try {
    return await decryptStagedBytes(cryptoMode.key, recordKey, stored);
  } catch {
    throw new DocSandboxLockedError(
      "This staged document could not be decrypted with the current sandbox passcode.",
    );
  }
}
