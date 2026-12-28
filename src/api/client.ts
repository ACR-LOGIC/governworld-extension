// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Centralized, production-grade HTTP client for the GovernWorld API.
 * Enforces transport security, request correlation (X-Request-ID), idempotency keys,
 * installation tracking, token authorization, and privacy-safe error normalization.
 */

import { getApiUrl, getInstallationId, CURRENT_EXTENSION_VERSION, SUPABASE_URL, validateApiUrl, validateSupabaseUrl } from "./config.js";
import { getNetworkRouter } from "../service-worker/networkRouter.js";
import type { ApiErrorDetails } from "./types.js";

export interface RequestOptions {
  headers?: Record<string, string>;
  token?: string;
  timeoutMs?: number;
  idempotencyKey?: string;
}

/**
 * A backend-supplied message is only safe to show when it is short, single-purpose
 * prose — not a diagnostic dump. Rejects anything that looks like internal leakage
 * (SQL, stack traces, cloud internals) or is long enough to be a pasted log.
 */
const UNSAFE_MESSAGE_TERMS =
  /sql|postgres|azure|select|from|where|insert|update|delete|table|column|stack|traceback|exception|diagnostic/i;
const MAX_SERVER_MESSAGE_LENGTH = 300;

function isSafeServerMessage(value: string): boolean {
  if (value.length === 0 || value.length > MAX_SERVER_MESSAGE_LENGTH) return false;
  return !UNSAFE_MESSAGE_TERMS.test(value);
}

const KNOWN_OAUTH_ERRORS = new Set([
  "invalid_grant",
  "invalid_token",
  "invalid_request",
  "invalid_client",
  "unauthorized_client",
  "unsupported_grant_type",
]);

export class GovernWorldApiClient {
  private customBaseUrl?: string;

  constructor(customBaseUrl?: string) {
    if (customBaseUrl) {
      const check = validateApiUrl(customBaseUrl);
      if (!check.valid) {
        throw new Error(`Invalid API Base URL: ${check.error}`);
      }
      this.customBaseUrl = check.normalizedUrl;
    }
  }

  public async getBaseUrl(): Promise<string> {
    if (this.customBaseUrl) return this.customBaseUrl;
    return await getApiUrl();
  }

  /**
   * Normalizes any HTTP error response or network fault into a privacy-safe error description.
   * Internal database errors, SQL queries, stack traces, and Azure details are strictly stripped.
   */
  private normalizeError(status: number, responseBody: unknown, requestId?: string): ApiErrorDetails {
    let userMessage = "GovernWorld connection encountered an unexpected error.";
    let code = "SERVER_ERROR";
    let oauthError: string | undefined;

    if (status === 400) {
      code = "BAD_REQUEST";
      userMessage = "The request was rejected as invalid. Please check your configuration or sign in again.";
    } else if (status === 401) {
      code = "UNAUTHORIZED";
      userMessage = "Authentication required or your session has expired. Please reconnect.";
    } else if (status === 403) {
      code = "FORBIDDEN";
      userMessage = "You or your organization are not authorized for this operation.";
    } else if (status === 404) {
      code = "NOT_FOUND";
      userMessage = "The requested GovernWorld resource was not found.";
    } else if (status === 429) {
      code = "RATE_LIMITED";
      userMessage = "Rate limit reached. Please wait a moment before retrying.";
    } else if (status >= 500) {
      code = "SERVER_ERROR";
      userMessage = "GovernWorld server is temporarily unavailable. Local protection remains active.";
    } else if (status === 0) {
      code = "OFFLINE";
      userMessage = "Unable to reach GovernWorld API. Local on-device protection continues normally.";
    }

    if (typeof responseBody === "object" && responseBody !== null) {
      const bodyRec = responseBody as Record<string, unknown>;
      for (const field of ["error", "code", "oauth_error"] as const) {
        // eslint-disable-next-line security/detect-object-injection
        const val = bodyRec[field];
        if (typeof val === "string" && KNOWN_OAUTH_ERRORS.has(val.trim().toLowerCase())) {
          oauthError = val.trim().toLowerCase();
          break;
        }
      }
      if (!oauthError && typeof bodyRec.error_description === "string") {
        const desc = bodyRec.error_description.toLowerCase();
        if (desc.includes("invalid_grant")) oauthError = "invalid_grant";
        else if (desc.includes("invalid_token")) oauthError = "invalid_token";
      }
    }

    // Extract safe message if provided by backend in standard format.
    if (
      typeof responseBody === "object" &&
      responseBody !== null &&
      "user_message" in responseBody &&
      typeof (responseBody as Record<string, unknown>).user_message === "string"
    ) {
      const candidate = (responseBody as Record<string, unknown>).user_message as string;
      if (isSafeServerMessage(candidate)) {
        userMessage = candidate;
      }
    } else if (
      typeof responseBody === "object" &&
      responseBody !== null &&
      "error" in responseBody &&
      typeof (responseBody as Record<string, unknown>).error === "string"
    ) {
      const rawError = (responseBody as Record<string, unknown>).error as string;
      if (isSafeServerMessage(rawError)) {
        userMessage = rawError;
      }
    }

    return {
      code,
      user_message: userMessage,
      status_code: status,
      request_id: requestId,
      ...(oauthError ? { oauth_error: oauthError } : {}),
    };
  }

  /**
   * Core request dispatcher with bounded retry for transient failures.
   * Retries on TIMEOUT, OFFLINE, RATE_LIMITED, and HTTP 5xx responses with
   * exponential backoff (100ms, 300ms, 700ms) up to 3 attempts. Idempotent for
   * GET and idempotency-keyed mutation requests.
   */
  public async request<T>(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<{ ok: true; data: T; status: number; requestId: string } | { ok: false; error: ApiErrorDetails }> {
    const baseUrl = await this.getBaseUrl();
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const url = `${baseUrl}${cleanPath}`;

    // Re-verify transport security on the base origin (H2: validateApiUrl
    // accepts bare allowlisted origins only, never paths).
    const check = validateApiUrl(baseUrl);
    if (!check.valid) {
      return {
        ok: false,
        error: {
          code: "INSECURE_TRANSPORT",
          user_message: "Connection blocked: Remote GovernWorld API communication requires HTTPS.",
          status_code: 0,
        },
      };
    }

    const maxAttempts = 3;
    const backoffMs = [100, 300, 700];
    let lastError: ApiErrorDetails | undefined;

    // Jittered backoff prevents thundering herd when multiple extension
    // instances recover from an outage simultaneously.
    const sleepWithJitter = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms + Math.floor(Math.random() * 100)));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const requestId = crypto.randomUUID();
      const installationId = await getInstallationId();
      const timeoutMs = options.timeoutMs ?? 10_000;

      const headers: Record<string, string> = {
        "Accept": "application/json",
        "X-Request-ID": requestId,
        "X-Extension-Version": CURRENT_EXTENSION_VERSION,
        "X-Installation-ID": installationId,
        ...(options.headers ?? {}),
      };

      if (options.token) {
        headers["Authorization"] = `Bearer ${options.token}`;
      }

      // Attach Idempotency-Key to mutation requests (stable across retries)
      if (method !== "GET") {
        headers["Idempotency-Key"] = options.idempotencyKey ?? crypto.randomUUID();
        if (body !== undefined) {
          headers["Content-Type"] = "application/json";
        }
      }

      const controller = new AbortController();
      const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        // Supabase traffic (pairing / policy-deliver / seat-unpair) goes
        // through the background NetworkRouter split: local proxy native
        // messaging when admin-configured, direct Supabase otherwise /
        // on proxy failure. Non-Supabase API traffic is unchanged.
        const supabaseCheck = validateSupabaseUrl(SUPABASE_URL);
        const isSupabaseTraffic =
          supabaseCheck.valid && baseUrl === supabaseCheck.normalizedUrl;
        let response: { ok: boolean; status: number };
        let responseData: unknown = null;
        if (isSupabaseTraffic) {
          const router = await getNetworkRouter();
          const routed = await router.routeRequestWithStatus(
            cleanPath,
            {
              method,
              headers,
              body: body !== undefined ? JSON.stringify(body) : undefined,
            },
            timeoutMs,
          );
          response = { ok: routed.ok, status: routed.status };
          responseData = routed.data;
        } else {
          const fetchResponse = await fetch(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: controller.signal,
          });
          response = { ok: fetchResponse.ok, status: fetchResponse.status };
          const contentType = fetchResponse.headers.get("content-type") || "";
          if (contentType.includes("application/json")) {
            try {
              responseData = await fetchResponse.json();
            } catch (bodyError) {
              if ((bodyError as Error)?.name === "AbortError") throw bodyError;
              responseData = null;
            }
          } else {
            try {
              responseData = await fetchResponse.text();
            } catch (bodyError) {
              if ((bodyError as Error)?.name === "AbortError") throw bodyError;
              responseData = null;
            }
          }
        }

        clearTimeout(timeoutTimer);

        if (!response.ok) {
          const error = this.normalizeError(response.status, responseData, requestId);
          // Retry transient server failures and rate limits (fail-closed for 4xx client errors)
          if (response.status >= 500 || response.status === 429) {
            lastError = error;
            if (attempt < maxAttempts - 1) {
              // eslint-disable-next-line security/detect-object-injection -- numeric retry index into local array
              await sleepWithJitter(backoffMs[attempt]);
              continue;
            }
          }
          return { ok: false, error };
        }

        return {
          ok: true,
          data: responseData as T,
          status: response.status,
          requestId,
        };
      } catch (err: unknown) {
        clearTimeout(timeoutTimer);
        const isAbort = (err as Error)?.name === "AbortError";
        lastError = {
          code: isAbort ? "TIMEOUT" : "OFFLINE",
          user_message: isAbort
            ? "Request to GovernWorld timed out. Local protection remains active."
            : "Cannot reach GovernWorld. On-device local protection continues normally.",
          status_code: 0,
          request_id: requestId,
        };
        // Retry network/timeout failures
        if (attempt < maxAttempts - 1) {
          // eslint-disable-next-line security/detect-object-injection -- numeric retry index into local array
          await sleepWithJitter(backoffMs[attempt]);
          continue;
        }
        return { ok: false, error: lastError };
      }
    }

    return { ok: false, error: lastError ?? { code: "REQUEST_FAILED", user_message: "Request failed after retries.", status_code: 0 } };
  }

  public async get<T>(path: string, options?: RequestOptions) {
    return this.request<T>(path, "GET", undefined, options);
  }

  public async post<T>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>(path, "POST", body, options);
  }

  public async put<T>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>(path, "PUT", body, options);
  }

  public async delete<T>(path: string, options?: RequestOptions) {
    return this.request<T>(path, "DELETE", undefined, options);
  }
}
