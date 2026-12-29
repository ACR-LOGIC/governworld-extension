// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * GovernWorld Universal Proxy auto-pairing & out-of-band attestation bridge.
 * Strictly additive: never alters or replaces Supabase pairing state.
 */

export const NATIVE_HOST_NAME = "com.acrlogic.governworld.proxy";
const STORAGE_KEY_PROXY_SEQ = "gw_proxy_attest_seq";
const STORAGE_KEY_PROXY_DIRECTIVE = "gw_proxy_activation_directive";
const STORAGE_KEY_PROXY_CERT_THUMB = "gw_proxy_cert_x5t_s256";
const STORAGE_KEY_PROXY_JWK = "gw_proxy_directive_public_jwk";
/**
 * Persistent (storage.local) confirmed trust pin; survives browser restart.
 * The stored record is { v: 2, pin, mac } where mac is HMAC-SHA256 over the
 * pin under a non-extractable key held only in IndexedDB. An unsigned or
 * MAC-invalid record (e.g. pre-seeded into storage.local by an attacker who
 * cannot read/use the IDB key) is tamper: fail closed, never trusted and
 * never silently reset to first-use confirmation.
 */
const STORAGE_KEY_PROXY_TRUST_PIN = "gw_proxy_trust_pin_v1";
const PIN_MAC_IDB_NAME = "gw-proxy-keystore";
const PIN_MAC_IDB_STORE = "keys";
const PIN_MAC_IDB_KEY_ID = "pin-mac-key";
/**
 * Administrator-provisioned trust pin (chrome.storage.managed, schema in
 * schema/policy.json). When present it is authoritative: pairing must match
 * it exactly and no first-use confirmation is needed or accepted instead.
 */
const MANAGED_PIN_KEYS = [
  "proxyTrustProxyId",
  "proxyTrustJwkThumbprint",
  "proxyTrustCertX5tS256",
] as const;

export interface ProxyTrustPin {
  proxy_id: string;
  /** RFC 7638 SHA-256 thumbprint (base64url) of the directive-signing JWK. */
  jwk_thumbprint: string;
  cert_x5t_s256: string | null;
}

const CERT_THUMB_RE = /^[A-Za-z0-9._~+/=-]{1,128}$/;

/**
 * Strict pin shape. Returns null for anything malformed — callers must
 * treat a present-but-malformed pin as tamper/corruption and fail closed,
 * never as "no pin" (which would silently re-enable first-use trust).
 */
export function parseTrustPin(value: unknown): ProxyTrustPin | null {
  if (!value || typeof value !== "object") return null;
  const pin = value as ProxyTrustPin;
  if (
    typeof pin.proxy_id !== "string" ||
    !/^\S{1,128}$/.test(pin.proxy_id) ||
    typeof pin.jwk_thumbprint !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(pin.jwk_thumbprint) ||
    !(
      pin.cert_x5t_s256 === null ||
      (typeof pin.cert_x5t_s256 === "string" && CERT_THUMB_RE.test(pin.cert_x5t_s256))
    )
  ) {
    return null;
  }
  return {
    proxy_id: pin.proxy_id,
    jwk_thumbprint: pin.jwk_thumbprint,
    cert_x5t_s256: pin.cert_x5t_s256,
  };
}

function pinsEqual(a: ProxyTrustPin, b: ProxyTrustPin): boolean {
  return (
    a.proxy_id === b.proxy_id &&
    a.jwk_thumbprint === b.jwk_thumbprint &&
    a.cert_x5t_s256 === b.cert_x5t_s256
  );
}

interface StoredTrustPinRecord {
  v: 2;
  pin: ProxyTrustPin;
  mac: string;
}

function parseStoredTrustPinRecord(value: unknown): StoredTrustPinRecord | null {
  if (!value || typeof value !== "object") return null;
  const r = value as StoredTrustPinRecord;
  const pin = parseTrustPin(r.pin);
  if (r.v !== 2 || !pin || typeof r.mac !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(r.mac)) {
    return null;
  }
  return { v: 2, pin, mac: r.mac };
}

function pinMacInput(pin: ProxyTrustPin): Uint8Array {
  return new TextEncoder().encode(
    `gw_proxy_trust_pin_v2|${pin.proxy_id}|${pin.jwk_thumbprint}|${pin.cert_x5t_s256 ?? ""}`
  );
}

function openPinMacStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PIN_MAC_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PIN_MAC_IDB_STORE)) {
        db.createObjectStore(PIN_MAC_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  });
}

function isPinMacKey(v: unknown): v is CryptoKey {
  const k = v as CryptoKey | null;
  return (
    !!k &&
    typeof k === "object" &&
    k.type === "secret" &&
    k.extractable === false &&
    (k.algorithm as HmacKeyGenParams)?.name === "HMAC" &&
    k.usages.includes("sign") &&
    k.usages.includes("verify")
  );
}

/** Existing IDB MAC key only; never generates (generation is confirm-time). */
async function idbGetPinMacKey(): Promise<CryptoKey | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openPinMacStore();
    return await new Promise<CryptoKey | null>((resolve) => {
      const tx = db.transaction(PIN_MAC_IDB_STORE, "readonly");
      const req = tx.objectStore(PIN_MAC_IDB_STORE).get(PIN_MAC_IDB_KEY_ID);
      req.onsuccess = () => resolve(isPinMacKey(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function idbPutPinMacKey(key: CryptoKey): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    const db = await openPinMacStore();
    const ok = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(PIN_MAC_IDB_STORE, "readwrite");
      tx.objectStore(PIN_MAC_IDB_STORE).put(key, PIN_MAC_IDB_KEY_ID);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    db.close();
    // Read back: a silently dropped key would orphan the pin record.
    return ok && isPinMacKey(await idbGetPinMacKey());
  } catch {
    return false;
  }
}

/**
 * MAC key for writing a newly confirmed/managed pin. Reuses the existing
 * key; generates a non-extractable one only when none exists. Callers must
 * only invoke this after user confirmation or managed-pin match — never
 * while evaluating a stored record, or a pre-seeded pin could be blessed.
 */
async function ensurePinMacKey(): Promise<CryptoKey | null> {
  const existing = await idbGetPinMacKey();
  if (existing) return existing;
  if (typeof indexedDB === "undefined") return null;
  try {
    const key = await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign", "verify"]
    );
    return (await idbPutPinMacKey(key)) ? key : null;
  } catch {
    return null;
  }
}

async function signTrustPin(pin: ProxyTrustPin, key: CryptoKey): Promise<string> {
  const mac = await crypto.subtle.sign("HMAC", key, pinMacInput(pin) as BufferSource);
  return b64urlEncode(new Uint8Array(mac));
}

/** Verify a stored record against the existing IDB key. No key => invalid. */
async function verifyStoredTrustPin(value: unknown): Promise<ProxyTrustPin | null> {
  const record = parseStoredTrustPinRecord(value);
  if (!record) return null;
  const key = await idbGetPinMacKey();
  if (!key) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      b64urlDecode(record.mac) as BufferSource,
      pinMacInput(record.pin) as BufferSource
    );
    return ok ? record.pin : null;
  } catch {
    return null;
  }
}

/**
 * Privacy bound for receipt destination paths: only a short, word-like
 * first segment ever leaves the extension. Full paths, and first segments
 * that look like IDs/tokens (long, numeric, UUID-like), collapse to "/".
 * The receipt hash is computed over this bounded prefix only, so it can
 * never be used to confirm a guess about the full path or page content.
 */
export function destPathPrefix(path: string): string {
  const match = /^\/([A-Za-z][A-Za-z0-9_-]{0,15})(?:\/|$)/.exec(path);
  if (!match) return "/";
  const segment = match[1]!;
  // Reject ID/token-like segments: long digit runs or mostly digits.
  if (/\d{4,}/.test(segment)) return "/";
  const digits = segment.replace(/\D/g, "").length;
  if (digits > 2 && digits / segment.length > 0.4) return "/";
  return `/${segment}/`;
}

/** Bounded hostname for receipts; anything else becomes unknown.local. */
export function sanitizeDestHost(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.length === 0 || h.length > 253) return "unknown.local";
  const labels = h.split(".");
  const valid = labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9-]+$/.test(label) &&
      !label.startsWith("-") &&
      !label.endsWith("-")
  );
  return valid ? h : "unknown.local";
}

/** Bounded, safe category names for receipts. */
export function sanitizeCategories(categories: string[]): string[] {
  return [...new Set(categories)]
    .filter((c) => /^[A-Za-z0-9_ -]{1,64}$/.test(c))
    .sort()
    .slice(0, 32);
}

export type ProxyPairState =
  | "STANDALONE_LOCAL"
  | "DISCOVERING"
  | "PROXY_PENDING_TRUST"
  | "PROXY_ATTESTED"
  | "PROXY_LOST_RATCHET";

export interface ActivationDirective {
  directive_version: number;
  proxy_id: string;
  topology: string;
  issued_at: string;
  expires_at: string;
  policy_version_floor: number;
  egress_rescan_mode: string;
  strict_bundles: string[];
  receipt_ttl_seconds: number;
  fail_closed_grace_seconds: number;
  governed_domains: string[];
  signature: string;
}

export interface NativeHostResponse {
  ok: boolean;
  command?: string;
  error?: string;
  reachable?: boolean;
  tls_version?: string;
  cert_x5t_s256?: string;
  secret_slot?: string;
  directive?: ActivationDirective;
  directive_public_jwk?: JsonWebKey;
  attest_ref?: string;
  expires_at?: string;
}

interface PendingRequest {
  resolve: (value: NativeHostResponse) => void;
  reject: (reason?: unknown) => void;
}


const MAX_DIRECTIVE_LIFETIME_MS = 7 * 24 * 3600 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function b64urlDecode(value: string): Uint8Array {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  const bin = atob(b64 + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function canonicalDirectivePayload(d: ActivationDirective): string {
  const { signature: _signature, ...rest } = d;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

/**
 * Strict shape check for a directive-signing public JWK: EC P-256 public
 * coordinates only. A private component (`d`) or any other key type is
 * rejected outright — the extension must never accept signing material.
 */
export function isValidDirectiveJwk(jwk: unknown): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== "object") return false;
  const k = jwk as JsonWebKey;
  return (
    k.kty === "EC" &&
    k.crv === "P-256" &&
    typeof k.x === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(k.x) &&
    typeof k.y === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(k.y) &&
    k.d === undefined
  );
}

/** RFC 7638 JWK thumbprint (SHA-256, base64url), or null for an invalid JWK. */
export async function jwkThumbprint(jwk: unknown): Promise<string | null> {
  if (!isValidDirectiveJwk(jwk)) return null;
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  return b64urlEncode(new Uint8Array(digest));
}

function isBoundedInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function isStringArray(v: unknown, maxItems: number, maxLen: number): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= maxItems &&
    v.every((item) => typeof item === "string" && item.length > 0 && item.length <= maxLen)
  );
}

/**
 * Fail-closed directive verification: strict shape/bounds, expiry window
 * (max 7-day lifetime, 5-minute future-issue skew), and ES256 signature over
 * the canonical payload. NOTE: a valid signature only proves the directive
 * was signed by whoever holds the supplied JWK — trust comes from the
 * persistent pin checked by ProxyAutoPairClient, never from the response
 * carrying its own key.
 */
export async function verifyActivationDirective(
  d: unknown,
  jwk: unknown,
  nowMs = Date.now()
): Promise<ActivationDirective | null> {
  if (!d || typeof d !== "object" || !isValidDirectiveJwk(jwk)) return null;
  const x = d as ActivationDirective;
  const issued = Date.parse(x.issued_at);
  const expires = Date.parse(x.expires_at);
  if (
    !Number.isFinite(issued) ||
    !Number.isFinite(expires) ||
    expires <= nowMs ||
    issued > nowMs + MAX_CLOCK_SKEW_MS ||
    expires - issued <= 0 ||
    expires - issued > MAX_DIRECTIVE_LIFETIME_MS
  ) {
    return null;
  }
  if (typeof x.proxy_id !== "string" || !x.proxy_id || x.proxy_id.length > 128) return null;
  if (x.directive_version !== 1) return null;
  if (!isBoundedInt(x.policy_version_floor, 0, 100_000)) return null;
  if (!isBoundedInt(x.receipt_ttl_seconds, 0, 3600)) return null;
  if (!isBoundedInt(x.fail_closed_grace_seconds, 0, 86_400)) return null;
  if (typeof x.topology !== "string" || !x.topology || x.topology.length > 64) return null;
  if (
    typeof x.egress_rescan_mode !== "string" ||
    !x.egress_rescan_mode ||
    x.egress_rescan_mode.length > 64
  ) {
    return null;
  }
  if (!isStringArray(x.strict_bundles, 64, 64)) return null;
  if (!isStringArray(x.governed_domains, 256, 253)) return null;
  if (x.governed_domains.some((h) => !/^[a-z0-9.-]+$/i.test(h))) return null;
  // ES256 raw signature is exactly 64 bytes => 86 base64url chars (unpadded).
  if (typeof x.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(x.signature)) {
    return null;
  }
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      b64urlDecode(x.signature) as BufferSource,
      new TextEncoder().encode(canonicalDirectivePayload(x))
    );
    return ok ? x : null;
  } catch {
    return null;
  }
}

export class ProxyAutoPairClient {
  private state: ProxyPairState = "STANDALONE_LOCAL";
  private port: chrome.runtime.Port | null = null;
  private directive: ActivationDirective | null = null;
  private directiveJwk: JsonWebKey | null = null;
  private certThumbprint: string | null = null;
  private trustPin: ProxyTrustPin | null = null;
  private managedPin: ProxyTrustPin | null = null;
  /** First-use candidate awaiting explicit user fingerprint confirmation. */
  private pendingTrust: {
    pin: ProxyTrustPin;
    directive: ActivationDirective;
    jwk: JsonWebKey;
  } | null = null;
  /** Present-but-malformed pin (local or managed): fail closed, never re-TOFU. */
  private pinCorrupt = false;
  /** Pin storage unreadable: trust state unknown, fail closed. */
  private pinLoadFailed = false;
  private starting = false;
  private rejectedPorts = new WeakSet<object>();
  private permissionGranted = false;
  private seq = 0;
  private hydratePromise: Promise<void> | null = null;
  private backoffMs = 1_000;
  private readonly maxBackoffMs = 60_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: PendingRequest[] = [];
  private readonly onStateChange?: (
    state: ProxyPairState,
    directive: ActivationDirective | null
  ) => void;

  constructor(
    onStateChange?: (state: ProxyPairState, directive: ActivationDirective | null) => void
  ) {
    this.onStateChange = onStateChange;
  }

  public getState(): ProxyPairState {
    return this.state;
  }

  public getDirective(): ActivationDirective | null {
    return this.directive;
  }

  public getCertThumbprint(): string | null {
    return this.certThumbprint;
  }

  public getTrustPin(): ProxyTrustPin | null {
    return this.managedPin ?? this.trustPin;
  }

  /** Candidate pin awaiting explicit user confirmation (never attested yet). */
  public getPendingTrustPin(): ProxyTrustPin | null {
    return this.pendingTrust?.pin ?? null;
  }

  public isTrustPinCorrupt(): boolean {
    return this.pinCorrupt || this.pinLoadFailed;
  }

  private effectivePin(): ProxyTrustPin | null {
    return this.managedPin ?? this.trustPin;
  }

  /** True only after chrome.permissions.contains confirmed the grant. */
  public isPermissionGranted(): boolean {
    return this.permissionGranted;
  }

  public getCurrentSeq(): number {
    return this.seq;
  }

  /**
   * Restore persisted monotonic seq from chrome.storage.local (survives full
   * browser restarts) and active directive from chrome.storage.session.
   */
  public hydrateFromSession(): Promise<void> {
    if (!this.hydratePromise) {
      this.hydratePromise = this.doHydrate();
    }
    return this.hydratePromise;
  }

  private async doHydrate(): Promise<void> {
    if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
      try {
        const localData = await chrome.storage.local.get([
          STORAGE_KEY_PROXY_SEQ,
          STORAGE_KEY_PROXY_TRUST_PIN,
        ]);
        const savedSeq = localData.gw_proxy_attest_seq;
        if (typeof savedSeq === "number" && Number.isFinite(savedSeq) && savedSeq > this.seq) {
          this.seq = Math.floor(savedSeq);
        }
        if (STORAGE_KEY_PROXY_TRUST_PIN in localData) {
          // Present-but-malformed, unsigned (legacy/pre-seeded), or
          // MAC-invalid = tamper/corruption. Fail closed: never fall back
          // to "no pin", which would silently re-enable first-use trust
          // for whoever answers next, and never trust a well-formed pin
          // that storage alone asserts.
          const pin = await verifyStoredTrustPin(localData.gw_proxy_trust_pin_v1);
          if (pin) this.trustPin = pin;
          else this.pinCorrupt = true;
        }
      } catch {
        this.pinLoadFailed = true;
      }
    } else if (typeof chrome !== "undefined" && chrome.storage) {
      // Storage exists but local area is unavailable: pin state unknown.
      this.pinLoadFailed = true;
    }
    // Administrator-provisioned pin (managed storage) is authoritative.
    if (typeof chrome !== "undefined" && chrome.storage?.managed?.get) {
      try {
        const raw = (await chrome.storage.managed.get([
          ...MANAGED_PIN_KEYS,
        ])) as Record<string, unknown>;
        if (
          raw.proxyTrustProxyId !== undefined ||
          raw.proxyTrustJwkThumbprint !== undefined ||
          raw.proxyTrustCertX5tS256 !== undefined
        ) {
          const pin = parseTrustPin({
            proxy_id: raw.proxyTrustProxyId,
            jwk_thumbprint: raw.proxyTrustJwkThumbprint,
            cert_x5t_s256: raw.proxyTrustCertX5tS256 ?? null,
          });
          if (pin) this.managedPin = pin;
          else this.pinCorrupt = true;
        }
      } catch {
        this.pinLoadFailed = true;
      }
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session?.get) {
      try {
        const data = await chrome.storage.session.get([
          STORAGE_KEY_PROXY_DIRECTIVE,
          STORAGE_KEY_PROXY_JWK,
          STORAGE_KEY_PROXY_CERT_THUMB,
        ]);
        const savedDirective = data.gw_proxy_activation_directive as
          | ActivationDirective
          | undefined;
        if (savedDirective) {
          // Hydration never trusts storage: the saved directive must carry a
          // valid signature AND match the effective trust pin exactly
          // (including cert thumbprint, null included). Anything else
          // (tampered, expired, pre-pin legacy, rotated key) is dropped
          // and cleared; re-pairing is required.
          const savedJwk = data.gw_proxy_directive_public_jwk as JsonWebKey | undefined;
          const savedThumb =
            typeof data.gw_proxy_cert_x5t_s256 === "string"
              ? data.gw_proxy_cert_x5t_s256
              : null;
          const verified = await verifyActivationDirective(savedDirective, savedJwk);
          const thumbprint = verified ? await jwkThumbprint(savedJwk) : null;
          const pin = this.effectivePin();
          if (
            verified &&
            thumbprint &&
            pin &&
            !this.isTrustPinCorrupt() &&
            pinsEqual(pin, {
              proxy_id: verified.proxy_id,
              jwk_thumbprint: thumbprint,
              cert_x5t_s256: savedThumb,
            })
          ) {
            this.directive = verified;
            this.directiveJwk = savedJwk ?? null;
            this.certThumbprint = savedThumb;
          } else if (typeof chrome.storage.session.remove === "function") {
            await chrome.storage.session.remove([
              STORAGE_KEY_PROXY_DIRECTIVE,
              STORAGE_KEY_PROXY_JWK,
              STORAGE_KEY_PROXY_CERT_THUMB,
            ]);
          }
        }
      } catch {
        // Session directive is an optimization only; dropping it is safe.
      }
    }
  }

  /**
   * Atomically increments and persists the monotonic anti-rollback seq counter
   * in chrome.storage.local so closing and reopening Chrome never resets seq to 1.
   */
  public async nextSeq(): Promise<number> {
    await this.hydrateFromSession();
    this.seq += 1;
    if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
      try {
        await chrome.storage.local.set({ [STORAGE_KEY_PROXY_SEQ]: this.seq });
      } catch {
        // Keep in-memory seq moving forward even if storage write fails.
      }
    }
    return this.seq;
  }

  private persistDirective(): void {
    if (typeof chrome === "undefined" || !chrome.storage?.session?.set) {
      return;
    }
    try {
      void chrome.storage.session.set({
        [STORAGE_KEY_PROXY_DIRECTIVE]: this.directive,
        [STORAGE_KEY_PROXY_JWK]: this.directiveJwk,
        [STORAGE_KEY_PROXY_CERT_THUMB]: this.certThumbprint,
      });
    } catch {
      // Non-fatal.
    }
  }

  /**
   * Persist the pin and read it back before attesting. A fire-and-forget
   * write would let a crash/restart erase the pin and silently re-enable
   * first-use trust, so any failure here means: do not attest.
   */
  private async persistTrustPin(pin: ProxyTrustPin): Promise<boolean> {
    if (
      typeof chrome === "undefined" ||
      !chrome.storage?.local?.set ||
      !chrome.storage?.local?.get
    ) {
      return false;
    }
    try {
      const key = await ensurePinMacKey();
      if (!key) return false;
      const record: StoredTrustPinRecord = {
        v: 2,
        pin,
        mac: await signTrustPin(pin, key),
      };
      await chrome.storage.local.set({ [STORAGE_KEY_PROXY_TRUST_PIN]: record });
      const readback = await chrome.storage.local.get([STORAGE_KEY_PROXY_TRUST_PIN]);
      const stored = await verifyStoredTrustPin(readback.gw_proxy_trust_pin_v1);
      return stored !== null && pinsEqual(stored, pin);
    } catch {
      return false;
    }
  }

  /**
   * Explicit first-use confirmation: the user compared the candidate
   * fingerprint (shown in the popup) with the proxy installer/administrator
   * and approved exactly that thumbprint. Only then is the pin persisted
   * (with readback) and the pending directive attested. A mismatched or
   * stale confirmation attests nothing.
   */
  public async confirmPendingTrust(jwkThumbprint: string): Promise<boolean> {
    await this.hydrateFromSession();
    const pending = this.pendingTrust;
    if (
      !pending ||
      this.isTrustPinCorrupt() ||
      this.effectivePin() !== null ||
      pending.pin.jwk_thumbprint !== jwkThumbprint
    ) {
      return false;
    }
    // Directive may have expired while awaiting confirmation.
    const verified = await verifyActivationDirective(pending.directive, pending.jwk);
    if (!verified) {
      this.pendingTrust = null;
      this.transition("STANDALONE_LOCAL");
      return false;
    }
    if (!(await this.persistTrustPin(pending.pin))) {
      return false;
    }
    this.trustPin = pending.pin;
    this.directive = verified;
    this.directiveJwk = pending.jwk;
    this.certThumbprint = pending.pin.cert_x5t_s256;
    this.pendingTrust = null;
    this.persistDirective();
    this.backoffMs = 1_000;
    this.transition("PROXY_ATTESTED");
    if (!this.port) this.start();
    return true;
  }

  public start(): void {
    if (this.port || this.starting || this.pendingTrust) return;
    this.starting = true;
    void (async () => {
      try {
      // Pin must be loaded before any pair response is evaluated, or a
      // rotated/impersonated key could win the race on worker wake.
      await this.hydrateFromSession();
      if (this.port) return;
      // Fail quietly when nativeMessaging permission is absent or unsupported.
      // Presence of the connectNative function is NOT a grant: only connect
      // after the user enabled pairing and Chrome confirms the permission.
      if (typeof chrome === "undefined" || typeof chrome.runtime?.connectNative !== "function") {
        this.permissionGranted = false;
        this.transition("STANDALONE_LOCAL");
        return;
      }
      if (typeof chrome.permissions?.contains === "function") {
        let granted = false;
        try {
          granted = await chrome.permissions.contains({
            permissions: ["nativeMessaging"],
          });
        } catch {
          granted = false;
        }
        this.permissionGranted = granted;
        if (!granted) {
          this.transition("STANDALONE_LOCAL");
          return;
        }
      } else {
        // Non-Chrome/test environments without the permissions API.
        this.permissionGranted = true;
      }
      if (this.port) return;
      this.transition("DISCOVERING");
      this.connectAndPair();
      } finally {
        this.starting = false;
      }
    })();
  }

  public stop(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {
        // Ignore disconnect errors on already-closed ports.
      }
      this.port = null;
    }
    this.directive = null;
    this.directiveJwk = null;
    this.certThumbprint = null;
    this.pendingTrust = null;
    // Trust pin intentionally retained: stopping must not enable silent
    // key rotation on the next pair.
    this.transition("STANDALONE_LOCAL");
  }

  private transition(next: ProxyPairState): void {
    this.state = next;
    if (this.onStateChange) {
      this.onStateChange(this.state, this.directive);
    }
  }

  private connectAndPair(): void {
    try {
      const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
      this.port = port;

      port.onMessage.addListener((msg: NativeHostResponse) => {
        const pending = this.queue.shift();
        if (pending) pending.resolve(msg);
      });

      port.onDisconnect.addListener(() => {
        // Read lastError quietly so Chrome logs zero unchecked runtime warnings.
        void chrome.runtime?.lastError;
        if (this.rejectedPorts.has(port)) return;
        if (this.port === port) this.port = null;
        while (this.queue.length > 0) {
          this.queue.shift()?.reject(new Error("native_host_disconnected"));
        }
        // A pending first-use candidate dies with its connection: the user
        // must confirm the fingerprint of a live pair, not a stale one.
        const wasPending = this.pendingTrust !== null;
        this.pendingTrust = null;
        this.transition(
          this.directive && !wasPending ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL"
        );
        this.scheduleReconnect();
      });

      void (async () => {
        try {
          const resp = await this.send({ command: "pair" });
          const verified = resp.ok
            ? await verifyActivationDirective(resp.directive, resp.directive_public_jwk)
            : null;
          const thumbprint = verified
            ? await jwkThumbprint(resp.directive_public_jwk)
            : null;
          // Cert thumbprint is part of the pin, exact match including null.
          // A present-but-malformed value is tamper, not "no cert".
          const certValid =
            resp.cert_x5t_s256 === undefined ||
            resp.cert_x5t_s256 === null ||
            (typeof resp.cert_x5t_s256 === "string" &&
              CERT_THUMB_RE.test(resp.cert_x5t_s256));
          const candidate: ProxyTrustPin | null =
            verified && thumbprint && certValid
              ? {
                  proxy_id: verified.proxy_id,
                  jwk_thumbprint: thumbprint,
                  cert_x5t_s256:
                    typeof resp.cert_x5t_s256 === "string" ? resp.cert_x5t_s256 : null,
                }
              : null;
          if (!verified || !candidate || this.isTrustPinCorrupt()) {
            this.rejectPair(port, !this.isTrustPinCorrupt());
            return;
          }
          const pin = this.effectivePin();
          if (pin) {
            // Known identity (admin-provisioned or user-confirmed): exact
            // match only. A changed key/cert/proxy is rejected; rotation
            // requires a new managed pin or explicit re-confirmation after
            // pin reset, never silent acceptance.
            if (!pinsEqual(pin, candidate)) {
              // Identity mismatch: do not auto-retry against an
              // impersonator/rotated key. Manual re-pair after admin
              // re-provisioning is required.
              this.rejectPair(port, false);
              return;
            }
            if (this.managedPin && (!this.trustPin || !pinsEqual(this.trustPin, pin))) {
              // Mirror the authoritative managed pin locally (admin
              // rotation supersedes a stale local pin), durably, first.
              if (!(await this.persistTrustPin(pin))) {
                this.rejectPair(port);
                return;
              }
              this.trustPin = pin;
            }
            this.directive = verified;
            this.directiveJwk = resp.directive_public_jwk ?? null;
            this.certThumbprint = candidate.cert_x5t_s256;
            this.persistDirective();
            this.backoffMs = 1_000;
            this.transition("PROXY_ATTESTED");
            return;
          }
          // No pin anywhere: NEVER silent first-use trust. Hold the
          // candidate as pending until the user explicitly confirms this
          // exact fingerprint in the popup (confirmPendingTrust). Until
          // then: no directive, no attestation, no receipts.
          this.pendingTrust = {
            pin: candidate,
            directive: verified,
            jwk: resp.directive_public_jwk as JsonWebKey,
          };
          this.transition("PROXY_PENDING_TRUST");
        } catch {
          this.rejectPair(port);
        }
      })();
    } catch {
      this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
      this.scheduleReconnect();
    }
  }

  private rejectPair(port: chrome.runtime.Port, retry = true): void {
    this.rejectedPorts.add(port);
    if (this.port === port) {
      this.port = null;
      try {
        port.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
    if (retry) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.maxBackoffMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.start();
    }, delay);
  }

  private send(payload: Record<string, unknown>): Promise<NativeHostResponse> {
    if (!this.port) {
      return Promise.reject(new Error("native_host_not_connected"));
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.port!.postMessage(payload);
    });
  }

  /**
   * Commit a receipt whose hash covers ONLY bounded metadata (sanitized
   * host, bounded first path segment, outcome, category names). Scanned
   * content, field values, and the full destination path are never hashed
   * or sent, so the receipt cannot confirm a guess about any of them.
   */
  public async commitAttestationReceipt(
    destHost: string,
    destPath: string,
    outcome: "allow" | "allow_with_rules" | "redacted" | "block",
    categories: string[],
    signReceiptJWT: (claims: {
      payload_sha256: string;
      dest_host: string;
      dest_path_prefix: string;
      outcome: "allow" | "allow_with_rules" | "redacted" | "block";
      categories_checked: string[];
      seq: number;
    }) => Promise<string>
  ): Promise<{ attest_ref: string; expires_at: string; payload_sha256: string; seq: number }> {
    if (this.state !== "PROXY_ATTESTED" || !this.directive) {
      throw new Error("proxy_not_attested");
    }
    const host = sanitizeDestHost(destHost);
    const prefix = destPathPrefix(destPath);
    const cats = sanitizeCategories(categories);
    const hashBuf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${host}|${prefix}|${outcome}|${cats.join(",")}`)
    );
    const payloadSHA256 = Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const seq = await this.nextSeq();
    const receiptJWT = await signReceiptJWT({
      payload_sha256: payloadSHA256,
      dest_host: host,
      dest_path_prefix: prefix,
      outcome,
      categories_checked: cats,
      seq,
    });

    const resp = await this.send({
      command: "attest_commit",
      receipt_jwt: receiptJWT,
      correlation_id: crypto.randomUUID(),
    });

    if (!resp.ok || !resp.attest_ref || !resp.expires_at) {
      throw new Error(resp.error ?? "attest_commit_failed");
    }

    return {
      attest_ref: resp.attest_ref,
      expires_at: resp.expires_at,
      payload_sha256: payloadSHA256,
      seq,
    };
  }

}
