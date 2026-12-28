// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Background script routing logic for Supabase network requests vs.
 * local proxy native messaging.
 *
 * Implements the founder-supplied "Supabase Network Router Script"
 * (Dec 27, 2026) routing split exactly:
 *   - useLocalProxy && localProxyExtensionId: send via a long-lived
 *     chrome.runtime port ("supabase-local-proxy") to the local proxy
 *     extension; on ANY native-messaging failure (connect error, proxy
 *     error response, disconnect, 10s timeout) fall back to a direct
 *     Supabase request.
 *   - otherwise: direct Supabase request.
 * Direct requests target `${supabaseUrl}/rest/v1/${endpoint}` for a bare
 * endpoint (per the script); an endpoint already starting with "/" (the
 * extension's existing Edge Function paths, e.g. /functions/v1/...) is
 * appended to the origin unchanged so existing traffic keeps its route.
 * Headers default to apikey + Authorization: Bearer <key> +
 * Content-Type: application/json, with caller headers overriding.
 *
 * Config is admin-controlled only: chrome.storage.managed keys
 * `useLocalProxy` / `localProxyExtensionId` (schema/policy.json). No
 * user-writable storage can redirect Supabase traffic (which carries
 * seat-session headers) to an arbitrary extension. Absent/invalid
 * managed config = direct, exactly as before this router existed.
 * No secrets are embedded here: supabaseUrl/supabaseKey come from the
 * existing pinned config (src/api/config.ts, publishable key only).
 *
 * TRUSTED COMPONENT (H3): when the local proxy is configured, routed
 * requests carry the same headers as the direct request — including the
 * `x-seat-session` device credential. The proxy extension is therefore
 * part of the trusted computing base for the seat token: administrators
 * must only configure a proxy they control and trust with that credential.
 * It is never sent to any other extension or host.
 */

import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, validateSupabaseUrl } from "../api/config.js";

export interface RoutingConfig {
  useLocalProxy: boolean;
  localProxyExtensionId?: string;
  supabaseUrl: string;
  supabaseKey: string;
}

/** Serializable subset of RequestInit that can cross a runtime port. */
export interface RoutedRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  keepalive?: boolean;
}

export interface RoutedResponse {
  status: number;
  ok: boolean;
  data: unknown;
}

interface ProxyResponseMessage {
  id?: unknown;
  status?: unknown;
  data?: unknown;
  error?: unknown;
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
type ConnectFn = (extensionId: string, connectInfo: { name: string }) => chrome.runtime.Port;

const EXTENSION_ID_RE = /^[a-p]{32}$/;
export const LOCAL_PROXY_PORT_NAME = "supabase-local-proxy";
export const NATIVE_MESSAGING_TIMEOUT_MS = 10_000;

export class NetworkRouter {
  private config: RoutingConfig;
  private nativePort: chrome.runtime.Port | null = null;
  private pending = new Map<string, { reject: (err: Error) => void }>();
  private fetchFn: FetchFn;
  private connectFn: ConnectFn;

  constructor(
    config: RoutingConfig,
    deps: { fetchFn?: FetchFn; connectFn?: ConnectFn } = {},
  ) {
    this.config = config;
    this.fetchFn = deps.fetchFn ?? ((url, init) => fetch(url, init));
    this.connectFn =
      deps.connectFn ??
      ((extensionId, connectInfo) => chrome.runtime.connect(extensionId, connectInfo));
  }

  /**
   * Exact routing split from the supplied script: local proxy first when
   * configured, direct Supabase fallback on any proxy failure, direct
   * otherwise. Returns the parsed JSON body; throws on HTTP failure.
   */
  public async routeRequest<T = unknown>(
    endpoint: string,
    options: RoutedRequestOptions = {},
    timeoutMs: number = NATIVE_MESSAGING_TIMEOUT_MS,
  ): Promise<T> {
    const res = await this.routeRequestWithStatus(endpoint, options, timeoutMs);
    if (!res.ok) {
      throw new Error(`Supabase direct request failed: ${res.status}`);
    }
    return res.data as T;
  }

  /**
   * Same split, but preserves the HTTP status so existing callers keep
   * their 402/410/409 handling whether the proxy or direct path served
   * the request. The proxy answers { id, status, data } (or { id, error }
   * for a transport failure, which triggers the direct fallback; a bare
   * { id, data } is treated as status 200 per the supplied script).
   */
  public async routeRequestWithStatus(
    endpoint: string,
    options: RoutedRequestOptions = {},
    timeoutMs: number = NATIVE_MESSAGING_TIMEOUT_MS,
  ): Promise<RoutedResponse> {
    if (this.config.useLocalProxy && this.config.localProxyExtensionId) {
      try {
        return await this.sendViaNativeMessaging(endpoint, options, timeoutMs);
      } catch (error) {
        console.warn(
          "Native proxy messaging failed, falling back to direct Supabase request:",
          error,
        );
        return this.sendDirectSupabaseRequest(endpoint, options, timeoutMs);
      }
    }
    return this.sendDirectSupabaseRequest(endpoint, options, timeoutMs);
  }

  private resolveUrl(endpoint: string): string {
    const base = this.config.supabaseUrl.replace(/\/+$/, "");
    return endpoint.startsWith("/") ? `${base}${endpoint}` : `${base}/rest/v1/${endpoint}`;
  }

  private async sendDirectSupabaseRequest(
    endpoint: string,
    options: RoutedRequestOptions,
    timeoutMs: number,
  ): Promise<RoutedResponse> {
    const url = this.resolveUrl(endpoint);
    const headers = Object.assign(
      {
        apikey: this.config.supabaseKey,
        Authorization: `Bearer ${this.config.supabaseKey}`,
        "Content-Type": "application/json",
      },
      options.headers || {},
    );
    const response = await this.fetchFn(url, {
      method: options.method,
      headers,
      body: options.body,
      keepalive: options.keepalive,
      signal: AbortSignal.timeout(timeoutMs),
    });
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { status: response.status, ok: response.ok, data };
  }

  private sendViaNativeMessaging(
    endpoint: string,
    options: RoutedRequestOptions,
    timeoutMs: number,
  ): Promise<RoutedResponse> {
    return new Promise((resolve, reject) => {
      if (!this.config.localProxyExtensionId) {
        return reject(new Error("Local proxy extension ID is not configured."));
      }
      if (!this.nativePort) {
        try {
          this.nativePort = this.connectFn(this.config.localProxyExtensionId, {
            name: LOCAL_PROXY_PORT_NAME,
          });
          this.nativePort.onDisconnect.addListener(() => {
            this.nativePort = null;
            const err =
              typeof chrome !== "undefined" ? chrome.runtime?.lastError : undefined;
            console.warn("Native proxy disconnected:", err && err.message);
            // Fail every in-flight request now (instead of hanging to the
            // timeout) so the exact-script fallback runs immediately.
            const pending = [...this.pending.values()];
            this.pending.clear();
            for (const p of pending) {
              p.reject(new Error("Native proxy disconnected."));
            }
          });
        } catch (e) {
          return reject(e instanceof Error ? e : new Error(String(e)));
        }
      }

      const messageId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : Math.random().toString(36).substring(2);
      const port = this.nativePort;

      const settle = (fn: () => void) => {
        clearTimeout(timer);
        this.pending.delete(messageId);
        port.onMessage.removeListener(listener);
        fn();
      };
      const listener = (response: ProxyResponseMessage) => {
        if (response && response.id === messageId) {
          if (response.error) {
            settle(() => reject(new Error(String(response.error))));
          } else {
            const status =
              typeof response.status === "number" && response.status > 0
                ? response.status
                : 200;
            settle(() =>
              resolve({ status, ok: status >= 200 && status < 300, data: response.data }),
            );
          }
        }
      };
      const timer = setTimeout(() => {
        settle(() => reject(new Error("Native messaging request timed out.")));
      }, timeoutMs);

      this.pending.set(messageId, {
        reject: (err) => settle(() => reject(err)),
      });
      port.onMessage.addListener(listener);
      try {
        port.postMessage({ id: messageId, endpoint, options });
      } catch (e) {
        settle(() => reject(e instanceof Error ? e : new Error(String(e))));
      }
    });
  }
}

/**
 * Loads the routing config from admin-managed storage only. Any absent,
 * malformed, or untrusted value resolves to direct Supabase traffic with
 * the existing pinned URL/publishable key.
 */
export async function loadRoutingConfig(): Promise<RoutingConfig> {
  const direct: RoutingConfig = {
    useLocalProxy: false,
    supabaseUrl: SUPABASE_URL,
    supabaseKey: SUPABASE_PUBLISHABLE_KEY,
  };
  const urlCheck = validateSupabaseUrl(SUPABASE_URL);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) return direct;
  direct.supabaseUrl = urlCheck.normalizedUrl;
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.managed) return direct;
    const raw = (await chrome.storage.managed.get([
      "useLocalProxy",
      "localProxyExtensionId",
    ])) as Record<string, unknown>;
    const useLocalProxy = raw.useLocalProxy === true;
    const localProxyExtensionId =
      typeof raw.localProxyExtensionId === "string" &&
      EXTENSION_ID_RE.test(raw.localProxyExtensionId.trim())
        ? raw.localProxyExtensionId.trim()
        : undefined;
    if (!useLocalProxy || !localProxyExtensionId) return direct;
    return { ...direct, useLocalProxy: true, localProxyExtensionId };
  } catch {
    return direct;
  }
}

let sharedRouter: NetworkRouter | null = null;
let sharedRouterKey = "";

/** Process-wide router so the native port is reused across requests. */
export async function getNetworkRouter(): Promise<NetworkRouter> {
  const config = await loadRoutingConfig();
  const key = `${config.useLocalProxy}|${config.localProxyExtensionId ?? ""}|${config.supabaseUrl}`;
  if (!sharedRouter || sharedRouterKey !== key) {
    sharedRouter = new NetworkRouter(config);
    sharedRouterKey = key;
  }
  return sharedRouter;
}
