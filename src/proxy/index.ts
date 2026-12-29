// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Isolated dual-authority GovernWorld Universal Proxy integration entry point.
 * Leaves all Supabase pairing, D9 rotation, and standalone behavior untouched.
 */
import { ExtensionReceiptSigner } from "./es256Signer.js";
import {
  ProxyAutoPairClient,
  destPathPrefix,
  type ActivationDirective,
  type ProxyPairState,
  type ProxyTrustPin,
} from "./proxyAutoPair.js";

export { ExtensionReceiptSigner, ProxyAutoPairClient, destPathPrefix };
export type { ProxyTrustPin };
export type { ActivationDirective, ProxyPairState };

const signer = new ExtensionReceiptSigner();
const client = new ProxyAutoPairClient();
let startedOnce = false;

export function getProxyClient(): ProxyAutoPairClient {
  return client;
}

export function getProxySigner(): ExtensionReceiptSigner {
  return signer;
}

/**
 * True only when Chrome has confirmed the optional nativeMessaging grant
 * (checked in ProxyAutoPairClient.start). The mere presence of the
 * connectNative function is not a grant and must not be reported as one.
 */
export function hasNativeMessagingPermission(): boolean {
  return client.isPermissionGranted();
}

/**
 * Idempotent starter safe to invoke at service-worker top level, onStartup,
 * onInstalled, and when chrome.permissions.onAdded grants "nativeMessaging".
 */
export function ensureProxyAutoPairStarted(): void {
  if (startedOnce && client.getState() !== "STANDALONE_LOCAL") {
    return;
  }
  startedOnce = true;
  try {
    client.start();
  } catch {
    // Strictly fail-quiet on standalone/Supabase-only installs.
  }
}

export function startProxyAutoPair(): void {
  ensureProxyAutoPairStarted();
}

export function getProxyStatus(): {
  state: ProxyPairState;
  proxyId: string | null;
  policyVersionFloor: number;
  certThumbprint: string | null;
  nativeMessagingGranted: boolean;
  seq: number;
  pendingTrustPin: ProxyTrustPin | null;
  trustPinCorrupt: boolean;
} {
  const directive = client.getDirective();
  return {
    state: client.getState(),
    proxyId: directive?.proxy_id ?? null,
    policyVersionFloor: directive?.policy_version_floor ?? 0,
    certThumbprint: client.getCertThumbprint(),
    nativeMessagingGranted: hasNativeMessagingPermission(),
    seq: client.getCurrentSeq(),
    pendingTrustPin: client.getPendingTrustPin(),
    trustPinCorrupt: client.isTrustPinCorrupt(),
  };
}


export async function exportProxyPublicJWK(kid = "ext-es256-1") {
  return signer.exportPublicJWK(kid);
}

/**
 * Non-blocking post-scan attestation commit hook.
 * Complete no-op unless proxy client is in PROXY_ATTESTED state.
 */
export async function maybeCommitProxyReceipt(input: {
  destHost: string;
  destPath: string;
  outcome: "allow" | "allow_with_rules" | "redacted" | "block";
  categories: string[];
  kid?: string;
  targetClient?: ProxyAutoPairClient;
  targetSigner?: ExtensionReceiptSigner;
}): Promise<{ attest_ref: string; expires_at: string; payload_sha256: string; seq: number } | null> {
  const activeClient = input.targetClient ?? client;
  const activeSigner = input.targetSigner ?? signer;
  if (activeClient.getState() !== "PROXY_ATTESTED") {
    return null;
  }
  const directive = activeClient.getDirective();
  const certThumb = activeClient.getCertThumbprint() ?? "";
  const kid = input.kid ?? "ext-es256-1";
  const extId =
    (typeof chrome !== "undefined" && chrome.runtime?.id) ||
    "jecmnmobkklaenljchbepeddmjjnffan";
  const nowSec = Math.floor(Date.now() / 1000);

  return activeClient.commitAttestationReceipt(
    input.destHost,
    input.destPath,
    input.outcome,
    input.categories,
    async (c) =>
      activeSigner.signReceiptJWT(
        {
          iss: `chrome-extension://${extId}`,
          sub: `ext:${extId}`,
          aud: directive?.proxy_id ?? "gw-proxy.corp.internal",
          jti: crypto.randomUUID(),
          iat: nowSec,
          exp: nowSec + Math.min(directive?.receipt_ttl_seconds ?? 30, 30),
          seq: c.seq,
          policy_ver: Math.max(directive?.policy_version_floor ?? 1, 1),
          outcome: c.outcome,
          categories_checked: c.categories_checked,
          categories_redacted: c.outcome === "redacted" ? c.categories_checked : [],
          payload_sha256: c.payload_sha256,
          dest_host: c.dest_host,
          dest_path_prefix: destPathPrefix(c.dest_path_prefix),
          token_type: "receipt",
          cnf: { "x5t#S256": certThumb },
        },
        kid
      )
  );
}

/**
 * Non-blocking post-scan/redaction decision hook that extracts host/path
 * safely, degrades cleanly on errors/timeouts, and is a complete no-op
 * unless the proxy client is in PROXY_ATTESTED state.
 */
export async function commitProxyScanDecision(input: {
  pageUrl?: string;
  outcome: "allow" | "allow_with_rules" | "redacted" | "block";
  categories: string[];
  targetClient?: ProxyAutoPairClient;
  targetSigner?: ExtensionReceiptSigner;
}): Promise<{ attest_ref: string; expires_at: string; payload_sha256: string; seq: number } | null> {
  const activeClient = input.targetClient ?? client;
  if (activeClient.getState() !== "PROXY_ATTESTED") {
    return null;
  }
  let destHost = "unknown.local";
  let destPath = "/";
  if (input.pageUrl) {
    try {
      const parsed = new URL(input.pageUrl);
      destHost = parsed.hostname;
      destPath = parsed.pathname || "/";
    } catch {
      // Keep safe defaults for non-HTTP URLs.
    }
  }
  try {
    // Receipt hash covers bounded metadata only (host + first path
    // segment + outcome + categories, applied in the client). The full
    // path is never hashed, so it cannot confirm a guess about it.
    return await maybeCommitProxyReceipt({
      destHost,
      destPath,
      outcome: input.outcome,
      categories: input.categories,
      targetClient: activeClient,
      targetSigner: input.targetSigner,
    });
  } catch {
    // Degrade cleanly without interrupting standalone or Supabase-paired UX.
    return null;
  }
}

/**
 * Handles GW_PROXY_* extension-page messages additively without modifying
 * src/shared/messages.ts validation contracts.
 */
export async function handleProxyMessage(
  msgType: string,
  kid = "ext-es256-1",
  confirmJwkThumbprint?: string
): Promise<Record<string, unknown>> {
  switch (msgType) {
    case "GW_PROXY_GET_STATUS":
      return { ok: true, status: getProxyStatus() };
    case "GW_PROXY_EXPORT_JWK": {
      const jwk = await exportProxyPublicJWK(kid);
      return { ok: true, jwk };
    }
    case "GW_PROXY_REQUEST_PERMISSION": {
      if (typeof chrome !== "undefined" && typeof chrome.permissions?.contains === "function") {
        try {
          const granted = await chrome.permissions.contains({ permissions: ["nativeMessaging"] });
          if (granted) {
            ensureProxyAutoPairStarted();
            return { ok: true, status: getProxyStatus() };
          }
        } catch {
          // Fall through to explicit UI user-gesture error.
        }
      }
      return { ok: false, error: "must_request_permission_from_ui_gesture" };
    }
    case "GW_PROXY_CONFIRM_TRUST_PIN": {
      // Explicit user confirmation of the exact fingerprint shown in the
      // popup. Trusted-extension-page sender is enforced by the caller.
      const ok =
        typeof confirmJwkThumbprint === "string" &&
        (await client.confirmPendingTrust(confirmJwkThumbprint));
      return { ok, status: getProxyStatus() };
    }
    case "GW_PROXY_PAIR_NOW": {
      ensureProxyAutoPairStarted();
      return { ok: true, status: getProxyStatus() };
    }
    default:
      return { ok: false, error: "unknown_proxy_command" };
  }
}
