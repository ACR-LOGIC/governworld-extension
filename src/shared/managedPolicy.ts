// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Managed Policy Receiving, Cryptographic Verification, Targeting, and Anti-Rollback.
 *
 * Requirements (GovernWorld Engineering Directive v0.3.0 - Section 3):
 * - Identify assigned organization, employee, and device.
 * - Authenticate management connection securely.
 * - Retrieve approved policy payload.
 * - Verify cryptographic signature (Ed25519) against pinned trusted key.
 * - Validate organization, assignment, target, schema, and version.
 * - Reject unsigned, malformed, unauthorized, replayed, or downgraded policies.
 * - Automatically apply valid administrator-approved policies.
 * - Store last successfully applied policy locally; preserve offline.
 * - Acknowledge policy application using minimal status information (zero sensitive leak).
 * - Safe-state fail-closed design for expired, revoked, or invalid policies.
 */

import type { BrowserFamily } from "./browserFamily.js";
import type { FindingCategory, RedactionStyle } from "./types.js";
import type { ProtectionMode } from "./settings.js";
import type { NetworkDestinationPolicy } from "./networkGuard.js";
import { ALL_CATEGORIES, isCategory, isProtectionMode } from "./settings.js";
import type { EnterprisePolicy } from "./enterprisePolicy.js";
import { isTrustedPolicyPublicKeyConfigured, TRUSTED_POLICY_PUBLIC_KEY_JWK } from "../api/config.js";
import type { PolicyRule } from "../api/types.js";
import { canonicalizePolicyRules, computeSha256Hex } from "../api/policies.js";

export const STORAGE_KEY_MANAGED_POLICY = "gw_applied_managed_policy";
export const STORAGE_KEY_ENROLLMENT = "gw_management_enrollment";
export const STORAGE_KEY_LAST_POLICY_ACK = "gw_last_policy_ack";

export interface ManagedPolicyTarget {
  organization_id: string;
  /** Specific employee ID or email, or "*" for all employees in organization. */
  employee_id?: string;
  /** Specific device installation UUID, or "*" for all devices. */
  device_id?: string;
}

export interface ManagedPolicySettings {
  protectionMode?: ProtectionMode;
  userCanDisable?: boolean;
  enforcedCategories?: FindingCategory[];
  networkDestinationPolicy?: NetworkDestinationPolicy;
  networkAllowlist?: string[];
  confidenceThresholds?: Partial<Record<FindingCategory, number>>;
  defaultRedactionStyle?: RedactionStyle;
  defaultStampText?: string;
  autoMaskSingleNames?: boolean;
  maxVisibleChars?: number;
  maxNodeChars?: number;
  customRules?: PolicyRule[];
  unlockedFeatures?: string[];
}

export interface ComponentPolicyRef {
  policy_id: string;
  policy_version: number;
  policy_hash: string;
  scope: "base" | "group" | "seat" | "temporary";
}
export const MAX_COMPONENT_POLICIES = 50;
export const MAX_MANAGED_RULES = 500;
export const MAX_MANAGED_ENVELOPE_BYTES = 262144;
export interface ManagedPolicyEnvelope {
  policy_id: string;
  organization_id: string;
  organization_name?: string;
  target: ManagedPolicyTarget;
  /** Strictly monotonic positive integer version for anti-rollback / downgrade defense. */
  policy_version: number;
  schema_version: string;
  effective_at: string; // ISO 8601
  expires_at?: string;  // ISO 8601
  key_id?: string;
  created_at: string;   // ISO 8601
  nonce: string;        // Cryptographic nonce to prevent replay attacks
  policy_hash: string;  // SHA-256 hex digest of canonical rules + settings
  rules: PolicyRule[];
  settings: ManagedPolicySettings;
  /** Named admin policies compiled into this signed effective envelope. */
  component_policies?: ComponentPolicyRef[];
  /** Base64-encoded 64-byte Ed25519 signature. */
  policy_signature: string;
  signature_algorithm: "Ed25519";
}

export interface ManagementEnrollment {
  organization_id: string;
  organization_name?: string;
  employee_id: string;
  employee_email?: string;
  user_email_hash?: string;
  browser_family?: BrowserFamily;
  device_activation_hash?: string;
  seat_id?: string;
  subscription_lapsed?: boolean;
  lapsed_at?: string;
  unlocked_features?: string[];
  device_id: string; // installation UUID
  enrolled_at: string; // ISO 8601
  management_mode: "LOCAL" | "MANAGE";
}

export interface PolicyApplicationAcknowledgment {
  organization_id: string;
  employee_id: string;
  device_id: string;
  policy_id: string;
  policy_version: number;
  status: "applied" | "rejected";
  reason?: string;
  applied_at: string; // ISO 8601
}

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    // eslint-disable-next-line security/detect-object-injection
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Deterministically canonicalizes settings for hashing.
 */
export function canonicalizeManagedPolicySettings(settings: ManagedPolicySettings): string {
  const sortedKeys = Object.keys(settings).sort();
  const obj: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    // eslint-disable-next-line security/detect-object-injection
    const val = (settings as Record<string, unknown>)[k];
    if (val !== undefined) {
      if (k === "customRules" && Array.isArray(val)) {
        // eslint-disable-next-line security/detect-object-injection
        obj[k] = JSON.parse(canonicalizePolicyRules(val as PolicyRule[]));
      } else if (Array.isArray(val)) {
        // eslint-disable-next-line security/detect-object-injection
        obj[k] = val.toSorted();
      } else if (typeof val === "object" && val !== null) {
        const subKeys = Object.keys(val).sort();
        const subObj: Record<string, unknown> = {};
        for (const sk of subKeys) {
          // eslint-disable-next-line security/detect-object-injection
          subObj[sk] = (val as Record<string, unknown>)[sk];
        }
        // eslint-disable-next-line security/detect-object-injection
        obj[k] = subObj;
      } else {
        // eslint-disable-next-line security/detect-object-injection
        obj[k] = val;
      }
    }
  }
  return JSON.stringify(obj);
}

/**
 * Canonicalizes the complete envelope for Ed25519 signing / verification.
 */
export function canonicalizeManagedPolicyEnvelope(
  envelope: Omit<ManagedPolicyEnvelope, "policy_signature" | "signature_algorithm">,
): string {
  return JSON.stringify({
    ...(envelope.component_policies ? { component_policies: [...envelope.component_policies].sort((a,b)=>a.policy_id.localeCompare(b.policy_id)).map(c=>({policy_hash:c.policy_hash.toLowerCase(),policy_id:c.policy_id,policy_version:c.policy_version,scope:c.scope})) } : {}),
    created_at: envelope.created_at,
    effective_at: envelope.effective_at,
    expires_at: envelope.expires_at ?? null,
    key_id: envelope.key_id ?? "v1",
    nonce: envelope.nonce,
    organization_id: envelope.organization_id,
    organization_name: envelope.organization_name ?? null,
    policy_hash: envelope.policy_hash.toLowerCase(),
    policy_id: envelope.policy_id,
    policy_version: envelope.policy_version,
    rules: JSON.parse(canonicalizePolicyRules(envelope.rules)),
    schema_version: envelope.schema_version,
    settings: JSON.parse(canonicalizeManagedPolicySettings(envelope.settings)),
    target: {
      device_id: envelope.target.device_id ?? "*",
      employee_id: envelope.target.employee_id ?? "*",
      organization_id: envelope.target.organization_id,
    },
  });
}

/**
 * Computes the SHA-256 hash of rules + settings.
 */
export async function computeManagedPolicyContentHash(
  rules: PolicyRule[],
  settings: ManagedPolicySettings,
): Promise<string> {
  const canonicalRules = canonicalizePolicyRules(rules);
  const canonicalSettings = canonicalizeManagedPolicySettings(settings);
  return await computeSha256Hex(`${canonicalRules}|${canonicalSettings}`);
}

/**
 * Verifies an Ed25519 signature over a canonicalized managed policy envelope.
 */
export async function verifyManagedPolicySignature(
  envelope: ManagedPolicyEnvelope,
  trustedKey: JsonWebKey | CryptoKey = TRUSTED_POLICY_PUBLIC_KEY_JWK,
): Promise<boolean> {
  if (!envelope.policy_signature || typeof envelope.policy_signature !== "string") {
    return false;
  }
  const sigBytes = base64ToBytes(envelope.policy_signature);
  if (!sigBytes || sigBytes.byteLength !== 64) {
    return false;
  }
  if (envelope.signature_algorithm !== "Ed25519") {
    return false;
  }
  if (!isTrustedPolicyPublicKeyConfigured(trustedKey)) {
    return false;
  }
  if (typeof crypto === "undefined" || !crypto.subtle) {
    return false;
  }

  const canonical = canonicalizeManagedPolicyEnvelope(envelope);
  const data = new TextEncoder().encode(canonical);

  try {
    const publicKey: CryptoKey =
      trustedKey instanceof CryptoKey
        ? trustedKey
        : await crypto.subtle.importKey("jwk", trustedKey, { name: "Ed25519" }, false, ["verify"]);

    return await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      sigBytes as unknown as BufferSource,
      data as unknown as BufferSource,
    );
  } catch {
    return false;
  }
}

export interface VerifyManagedPolicyResult {
  valid: boolean;
  reason?: string;
  code?: "MALFORMED" | "UNAUTHORIZED" | "DOWNGRADE" | "REPLAY" | "EXPIRED" | "HASH_MISMATCH" | "SIGNATURE_INVALID" | "SCHEMA_INVALID";
  policy?: ManagedPolicyEnvelope;
}

/**
 * Validates and verifies an incoming administrator-approved policy payload against:
 * 1. Schema & Structure (including mandatory valid `expires_at` and `Ed25519`)
 * 2. Organization Assignment (Unauthorized check)
 * 3. Target Employee & Device (Target mismatch check)
 * 4. Expiration (Validity window)
 * 5. Settings Schema Validation
 * 6. Content Hash Integrity (SHA-256)
 * 7. Cryptographic Signature (Ed25519 against pinned public key)
 * 8. Post-verification Version Monotonicity (Anti-downgrade) & Nonce Replay check
 */
export async function verifyAndValidateManagedPolicy(
  raw: unknown,
  enrollment: ManagementEnrollment,
  lastAppliedPolicy: ManagedPolicyEnvelope | null,
  nowMs = Date.now(),
  trustedKey?: JsonWebKey | CryptoKey,
): Promise<VerifyManagedPolicyResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, code: "MALFORMED", reason: "Policy payload is not a valid object." };
  }

  const pkg = raw as Partial<ManagedPolicyEnvelope>;

  // 1. Structural check
  if (
    typeof pkg.policy_id !== "string" ||
    pkg.policy_id.trim().length === 0 ||
    typeof pkg.organization_id !== "string" ||
    pkg.organization_id.trim().length === 0 ||
    !pkg.target ||
    typeof pkg.target !== "object" ||
    Array.isArray(pkg.target) ||
    typeof pkg.target.organization_id !== "string" ||
    pkg.target.organization_id.trim().length === 0 ||
    typeof pkg.policy_version !== "number" ||
    !Number.isInteger(pkg.policy_version) ||
    pkg.policy_version <= 0 ||
    typeof pkg.nonce !== "string" ||
    pkg.nonce.length < 8 ||
    typeof pkg.policy_hash !== "string" ||
    pkg.policy_hash.trim().length === 0 ||
    !Array.isArray(pkg.rules) ||
    !pkg.settings ||
    typeof pkg.settings !== "object" ||
    Array.isArray(pkg.settings) ||
    typeof pkg.policy_signature !== "string" ||
    pkg.policy_signature.trim().length === 0 ||
    pkg.signature_algorithm !== "Ed25519" ||
    typeof pkg.effective_at !== "string" ||
    !Number.isFinite(Date.parse(pkg.effective_at)) ||
    typeof pkg.created_at !== "string" ||
    !Number.isFinite(Date.parse(pkg.created_at)) ||
    typeof pkg.expires_at !== "string" ||
    pkg.expires_at.trim().length === 0 ||
    !Number.isFinite(Date.parse(pkg.expires_at)) ||
    (pkg.key_id !== undefined &&
      (typeof pkg.key_id !== "string" || pkg.key_id.trim().length === 0 || pkg.key_id.length > 64))
  ) {
    return { valid: false, code: "MALFORMED", reason: "Policy payload has invalid or missing required envelope fields." };
  }

  if (pkg.rules.length > MAX_MANAGED_RULES || JSON.stringify(pkg).length > MAX_MANAGED_ENVELOPE_BYTES) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Managed policy exceeds rule or envelope size cap." };
  }
  if (pkg.component_policies !== undefined) {
    const ids = new Set<string>();
    const ok = Array.isArray(pkg.component_policies) && pkg.component_policies.length <= MAX_COMPONENT_POLICIES && pkg.component_policies.every(c => c && typeof c.policy_id === "string" && c.policy_id.length > 0 && c.policy_id.length <= 128 && !ids.has(c.policy_id) && ids.add(c.policy_id) && Number.isInteger(c.policy_version) && c.policy_version > 0 && /^[0-9a-f]{64}$/i.test(c.policy_hash) && ["base","group","seat","temporary"].includes(c.scope) && Object.keys(c).every(k => ["policy_id","policy_version","policy_hash","scope"].includes(k)));
    if (!ok) return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid component_policies." };
  }
  // 2. Organization check
  if (
    pkg.organization_id !== enrollment.organization_id ||
    pkg.target.organization_id !== enrollment.organization_id
  ) {
    return {
      valid: false,
      code: "UNAUTHORIZED",
      reason: `Policy organization ID (${pkg.organization_id}) does not match enrolled organization (${enrollment.organization_id}).`,
    };
  }

  // 3. Target check
  if (pkg.target.employee_id && pkg.target.employee_id !== "*" && pkg.target.employee_id !== enrollment.employee_id) {
    return {
      valid: false,
      code: "UNAUTHORIZED",
      reason: `Policy target employee (${pkg.target.employee_id}) does not match enrolled employee (${enrollment.employee_id}).`,
    };
  }
  if (pkg.target.device_id && pkg.target.device_id !== "*" && pkg.target.device_id !== enrollment.device_id) {
    return {
      valid: false,
      code: "UNAUTHORIZED",
      reason: `Policy target device (${pkg.target.device_id}) does not match current device (${enrollment.device_id}).`,
    };
  }

  // 4. Expiration check (mandatory valid timestamp verified in step 1)
  const expiresMs = Date.parse(pkg.expires_at);
  if (nowMs > expiresMs) {
    return {
      valid: false,
      code: "EXPIRED",
      reason: `Policy expired at ${pkg.expires_at}.`,
    };
  }

  // 5. Schema checks on settings
  const settings = pkg.settings;
  if (settings.protectionMode !== undefined && !isProtectionMode(settings.protectionMode)) {
    return { valid: false, code: "SCHEMA_INVALID", reason: `Invalid protectionMode: ${settings.protectionMode}` };
  }
  if (settings.userCanDisable !== undefined && typeof settings.userCanDisable !== "boolean") {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid userCanDisable flag." };
  }
  if (settings.enforcedCategories !== undefined) {
    if (!Array.isArray(settings.enforcedCategories) || !settings.enforcedCategories.every(isCategory)) {
      return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid enforcedCategories list." };
    }
  }
  if (settings.confidenceThresholds !== undefined) {
    if (typeof settings.confidenceThresholds !== "object" || settings.confidenceThresholds === null || Array.isArray(settings.confidenceThresholds)) {
      return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid confidenceThresholds object." };
    }
    for (const [k, v] of Object.entries(settings.confidenceThresholds)) {
      if (!isCategory(k) || typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
        return { valid: false, code: "SCHEMA_INVALID", reason: `Invalid confidenceThreshold entry for ${k}.` };
      }
    }
  }
  if (
    settings.defaultRedactionStyle !== undefined &&
    settings.defaultRedactionStyle !== "blackout" &&
    settings.defaultRedactionStyle !== "whiteout" &&
    settings.defaultRedactionStyle !== "stamp"
  ) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid defaultRedactionStyle." };
  }
  if (
    settings.defaultStampText !== undefined &&
    (typeof settings.defaultStampText !== "string" || settings.defaultStampText.trim().length === 0 || settings.defaultStampText.length > 50)
  ) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid defaultStampText." };
  }
  if (settings.autoMaskSingleNames !== undefined && typeof settings.autoMaskSingleNames !== "boolean") {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid autoMaskSingleNames flag." };
  }
  if (
    settings.maxVisibleChars !== undefined &&
    (typeof settings.maxVisibleChars !== "number" || !Number.isFinite(settings.maxVisibleChars) || settings.maxVisibleChars < 100)
  ) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid maxVisibleChars." };
  }
  if (
    settings.maxNodeChars !== undefined &&
    (typeof settings.maxNodeChars !== "number" || !Number.isFinite(settings.maxNodeChars) || settings.maxNodeChars < 10)
  ) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid maxNodeChars." };
  }
  if (
    settings.networkDestinationPolicy !== undefined &&
    settings.networkDestinationPolicy !== "public_only" &&
    settings.networkDestinationPolicy !== "managed_intranet" &&
    settings.networkDestinationPolicy !== "disabled"
  ) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid networkDestinationPolicy." };
  }
  if (settings.networkAllowlist !== undefined) {
    if (!Array.isArray(settings.networkAllowlist) || !settings.networkAllowlist.every((s) => typeof s === "string" && s.length <= 512)) {
      return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid networkAllowlist." };
    }
  }
  if (settings.customRules !== undefined && !Array.isArray(settings.customRules)) {
    return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid customRules." };
  }
  if (settings.unlockedFeatures !== undefined) {
    if (
      !Array.isArray(settings.unlockedFeatures) ||
      !settings.unlockedFeatures.every((f) => typeof f === "string" && f.trim().length > 0 && f.length <= 64)
    ) {
      return { valid: false, code: "SCHEMA_INVALID", reason: "Invalid unlockedFeatures." };
    }
  }

  // 6. Content Hash Check
  let computedHash: string;
  try {
    computedHash = await computeManagedPolicyContentHash(pkg.rules, settings);
  } catch {
    return {
      valid: false,
      code: "HASH_MISMATCH",
      reason: "Integrity check failed: cryptographic hash verification is unavailable.",
    };
  }
  if (computedHash.toLowerCase() !== pkg.policy_hash.toLowerCase()) {
    return {
      valid: false,
      code: "HASH_MISMATCH",
      reason: `Integrity check failed: Computed hash (${computedHash}) does not match declared hash (${pkg.policy_hash}).`,
    };
  }

  // 7. Cryptographic Signature Verification (Ed25519)
  const fullEnvelope = pkg as ManagedPolicyEnvelope;
  const signatureOk = await verifyManagedPolicySignature(fullEnvelope, trustedKey);
  if (!signatureOk) {
    return {
      valid: false,
      code: "SIGNATURE_INVALID",
      reason: "Cryptographic signature verification failed: signature does not match trusted administrator key.",
    };
  }

  // 8. Post-verification Anti-rollback & Anti-replay checks
  if (lastAppliedPolicy) {
    if (pkg.policy_version < lastAppliedPolicy.policy_version) {
      return {
        valid: false,
        code: "DOWNGRADE",
        reason: `Rollback attack detected: incoming policy version (${pkg.policy_version}) is lower than currently applied version (${lastAppliedPolicy.policy_version}).`,
      };
    }

    if (pkg.policy_version === lastAppliedPolicy.policy_version && pkg.nonce === lastAppliedPolicy.nonce) {
      const sameEnvelope =
        pkg.policy_id === lastAppliedPolicy.policy_id &&
        pkg.policy_hash.toLowerCase() === lastAppliedPolicy.policy_hash.toLowerCase() &&
        pkg.policy_signature === lastAppliedPolicy.policy_signature;
      if (!sameEnvelope) {
        return {
          valid: false,
          code: "REPLAY",
          reason: "Policy replay detected: nonce reused with differing policy payload.",
        };
      }
      return { valid: true, policy: fullEnvelope };
    }
  }

  return { valid: true, policy: fullEnvelope };
}

/**
 * Translates a verified ManagedPolicyEnvelope into an active EnterprisePolicy.
 */
export function managedPolicyToEnterprisePolicy(envelope: ManagedPolicyEnvelope): EnterprisePolicy {
  const settings = envelope.settings;
  const customRules = settings.customRules ?? (envelope.rules.length > 0 ? envelope.rules : undefined);
  return {
    managed: true,
    valid: true,
    protectionMode: settings.protectionMode ?? "always-on",
    userCanDisable: settings.userCanDisable ?? false,
    enforcedCategories: settings.enforcedCategories ?? [...ALL_CATEGORIES],
    networkDestinationPolicy: settings.networkDestinationPolicy ?? "public_only",
    networkAllowlist: settings.networkAllowlist ?? [],
    ...(settings.confidenceThresholds ? { confidenceThresholds: { ...settings.confidenceThresholds } } : {}),
    ...(settings.defaultRedactionStyle ? { defaultRedactionStyle: settings.defaultRedactionStyle } : {}),
    ...(settings.defaultStampText !== undefined ? { defaultStampText: settings.defaultStampText } : {}),
    ...(settings.autoMaskSingleNames !== undefined ? { autoMaskSingleNames: settings.autoMaskSingleNames } : {}),
    ...(settings.maxVisibleChars !== undefined ? { maxVisibleChars: settings.maxVisibleChars } : {}),
    ...(settings.maxNodeChars !== undefined ? { maxNodeChars: settings.maxNodeChars } : {}),
    ...(customRules ? { customRules: [...customRules] } : {}),
    ...(Array.isArray(settings.unlockedFeatures) && settings.unlockedFeatures.length > 0
      ? { unlockedFeatures: [...new Set(settings.unlockedFeatures)] }
      : {}),
    coordinatorOrigin: envelope.organization_id,
    organizationName: envelope.organization_name || envelope.organization_id,
    policyVersion: envelope.policy_version,
  };
}

/**
 * Generates an application acknowledgment object containing minimal status information.
 * ZERO sensitive data: no browsing history, no page text, no findings, no documents.
 */
export function createPolicyAcknowledgment(
  enrollment: ManagementEnrollment,
  policyId: string,
  policyVersion: number,
  status: "applied" | "rejected",
  reason?: string,
): PolicyApplicationAcknowledgment {
  return {
    organization_id: enrollment.organization_id,
    employee_id: enrollment.employee_id,
    device_id: enrollment.device_id,
    policy_id: policyId,
    policy_version: policyVersion,
    status,
    ...(reason ? { reason } : {}),
    applied_at: new Date().toISOString(),
  };
}

/**
 * Loads the active management enrollment from local storage.
 */
export async function loadManagementEnrollment(): Promise<ManagementEnrollment | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY_ENROLLMENT);
    // eslint-disable-next-line security/detect-object-injection
    const enrollment = stored[STORAGE_KEY_ENROLLMENT] as ManagementEnrollment | undefined;
    if (enrollment && enrollment.organization_id && enrollment.employee_id && enrollment.device_id) {
      return enrollment;
    }
  } catch {
    // Storage read error
  }
  return null;
}

/**
 * Saves management enrollment into local storage.
 */
export async function saveManagementEnrollment(enrollment: ManagementEnrollment): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY_ENROLLMENT]: enrollment });
  }
}

/**
 * Clears management enrollment (switching back to LOCAL mode).
 */
export async function clearManagementEnrollment(): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.remove([STORAGE_KEY_ENROLLMENT, STORAGE_KEY_MANAGED_POLICY]);
  }
}

/**
 * Retrieves the last successfully applied managed policy from local storage.
 */
export async function loadLastAppliedManagedPolicy(): Promise<ManagedPolicyEnvelope | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY_MANAGED_POLICY);
    // eslint-disable-next-line security/detect-object-injection
    const policy = stored[STORAGE_KEY_MANAGED_POLICY] as ManagedPolicyEnvelope | undefined;
    if (policy && policy.policy_id && policy.policy_version) {
      return policy;
    }
  } catch {
    // Storage read error
  }
  return null;
}

/**
 * Stores the successfully applied managed policy locally for offline persistence.
 */
export async function saveAppliedManagedPolicy(policy: ManagedPolicyEnvelope): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [STORAGE_KEY_MANAGED_POLICY]: policy });
  }
}
