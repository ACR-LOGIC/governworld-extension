// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * GovernWorld Universal Proxy auto-pairing & out-of-band attestation bridge.
 * Strictly additive: never alters or replaces Supabase pairing state.
 */

export const NATIVE_HOST_NAME = "com.acrlogic.governworld.proxy";
/** Dedicated DNR session rule ID reserved for proxy session posture header. */
export const PROXY_SESSION_HEADER_RULE_ID = 94001;
const STORAGE_KEY_PROXY_SEQ = "gw_proxy_attest_seq";
const STORAGE_KEY_PROXY_DIRECTIVE = "gw_proxy_activation_directive";
const STORAGE_KEY_PROXY_CERT_THUMB = "gw_proxy_cert_x5t_s256";

export type ProxyPairState =
  | "STANDALONE_LOCAL"
  | "DISCOVERING"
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
  attest_ref?: string;
  expires_at?: string;
}

interface PendingRequest {
  resolve: (value: NativeHostResponse) => void;
  reject: (reason?: unknown) => void;
}

export class ProxyAutoPairClient {
  private state: ProxyPairState = "STANDALONE_LOCAL";
  private port: chrome.runtime.Port | null = null;
  private directive: ActivationDirective | null = null;
  private certThumbprint: string | null = null;
  private seq = 0;
  private hydrated = false;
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

  public getCurrentSeq(): number {
    return this.seq;
  }

  /**
   * Restore persisted monotonic seq from chrome.storage.local (survives full
   * browser restarts) and active directive from chrome.storage.session.
   */
  public async hydrateFromSession(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
      try {
        const localData = await chrome.storage.local.get([STORAGE_KEY_PROXY_SEQ]);
        const savedSeq = localData[STORAGE_KEY_PROXY_SEQ];
        if (typeof savedSeq === "number" && Number.isFinite(savedSeq) && savedSeq > this.seq) {
          this.seq = Math.floor(savedSeq);
        }
      } catch {
        // Non-fatal in restricted or mocked environments.
      }
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session?.get) {
      try {
        const data = await chrome.storage.session.get([
          STORAGE_KEY_PROXY_DIRECTIVE,
          STORAGE_KEY_PROXY_CERT_THUMB,
        ]);
        const savedDirective = data[STORAGE_KEY_PROXY_DIRECTIVE] as ActivationDirective | undefined;
        if (savedDirective && typeof savedDirective.proxy_id === "string") {
          this.directive = savedDirective;
        }
        const savedThumb = data[STORAGE_KEY_PROXY_CERT_THUMB];
        if (typeof savedThumb === "string" && savedThumb.length > 0) {
          this.certThumbprint = savedThumb;
        }
      } catch {
        // Non-fatal in restricted or mocked environments.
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
        [STORAGE_KEY_PROXY_CERT_THUMB]: this.certThumbprint,
      });
    } catch {
      // Non-fatal.
    }
  }

  public start(): void {
    if (this.port) return;
    void this.hydrateFromSession();
    // Fail quietly when nativeMessaging permission is absent or unsupported.
    if (typeof chrome === "undefined" || typeof chrome.runtime?.connectNative !== "function") {
      this.transition("STANDALONE_LOCAL");
      return;
    }
    this.transition("DISCOVERING");
    this.connectAndPair();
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
    this.certThumbprint = null;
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
        this.port = null;
        while (this.queue.length > 0) {
          this.queue.shift()?.reject(new Error("native_host_disconnected"));
        }
        this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
        this.scheduleReconnect();
      });

      void this.send({ command: "pair" }).then(
        (resp) => {
          if (resp.ok && resp.directive) {
            this.directive = resp.directive;
            this.certThumbprint = resp.cert_x5t_s256 ?? null;
            this.persistDirective();
            this.backoffMs = 1_000;
            this.transition("PROXY_ATTESTED");
          } else {
            this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
            this.scheduleReconnect();
          }
        },
        () => {
          this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
          this.scheduleReconnect();
        }
      );
    } catch {
      this.transition(this.directive ? "PROXY_LOST_RATCHET" : "STANDALONE_LOCAL");
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.maxBackoffMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (typeof chrome !== "undefined" && typeof chrome.runtime?.connectNative === "function") {
        this.transition("DISCOVERING");
        this.connectAndPair();
      }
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

  public async commitAttestationReceipt(
    payloadBytes: Uint8Array,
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
    const view = payloadBytes.buffer.slice(
      payloadBytes.byteOffset,
      payloadBytes.byteOffset + payloadBytes.byteLength
    ) as ArrayBuffer;
    const hashBuf = await crypto.subtle.digest("SHA-256", view);
    const payloadSHA256 = Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const seq = await this.nextSeq();
    const receiptJWT = await signReceiptJWT({
      payload_sha256: payloadSHA256,
      dest_host: destHost,
      dest_path_prefix: destPath,
      outcome,
      categories_checked: categories,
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

  /**
   * Pattern B: installs or clears the `X-GW-Session-Attest` header on governed
   * domains via Chrome DNR session rules using dedicated rule ID 94001.
   * No-ops cleanly if declarativeNetRequest permission is not granted.
   */
  public async syncSessionHeaderRule(
    sessionJWT: string | null,
    governedDomains: string[]
  ): Promise<void> {
    if (
      typeof chrome === "undefined" ||
      typeof chrome.declarativeNetRequest?.updateSessionRules !== "function"
    ) {
      return;
    }

    if (!sessionJWT || governedDomains.length === 0) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [PROXY_SESSION_HEADER_RULE_ID],
      });
      return;
    }

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [PROXY_SESSION_HEADER_RULE_ID],
      addRules: [
        {
          id: PROXY_SESSION_HEADER_RULE_ID,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
            requestHeaders: [
              {
                header: "X-GW-Session-Attest",
                operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                value: sessionJWT,
              },
            ],
          },
          condition: {
            requestDomains: governedDomains,
            resourceTypes: [
              chrome.declarativeNetRequest.ResourceType.MAIN_FRAME,
              chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
              chrome.declarativeNetRequest.ResourceType.OTHER,
            ],
          },
        },
      ],
    });
  }
}
