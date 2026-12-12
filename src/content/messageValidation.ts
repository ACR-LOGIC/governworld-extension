// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isRecord } from "../shared/types.js";
import type { WorkerMessage } from "../shared/types.js";
import {
  isManualRedactLabels,
  isMode,
  isRequestId,
  isScanSettings,
  isStringArray,
  normalizeFindingArray,
  withinSizeLimit,
} from "../shared/messageValidationCore.js";

/**
 * Content-script message validator: the subset of the full validator
 * (shared/messages.ts) covering EXACTLY the message types the content
 * script's onMessage switch can receive. The service worker and popup keep
 * using the full validator unchanged.
 *
 * Why: bundling all 121 message types into dist/content.js left 88 bytes of
 * headroom under the 370,000-byte gate. The content script handles only the
 * 11 types below through validation (7 more types are intercepted before
 * validation in content.ts and never reach a validator). Everything else
 * fails closed here with the same "Unknown message type" error the full
 * validator returns for unrecognized types.
 *
 * Semantics: the case bodies below are verbatim from validateMessage, and
 * every helper they call lives in shared/messageValidationCore.ts, shared
 * with the full validator, so the two cannot drift. Equivalence is proven
 * by tests/content-message-validation.test.ts (valid + malformed variants
 * of every type below compared against validateMessage, unknown and
 * non-content types rejected).
 */

export type ContentMessage = Extract<
  WorkerMessage,
  {
    type:
      | "SCAN_PAGE"
      | "NAVIGATION_RESCAN"
      | "NAVIGATION_CLEAR"
      | "APPLY_MASKS"
      | "COPY_REDACTED_TEXT"
      | "REMOVE_MASKS"
      | "CONTEXT_REDACT_SELECTION"
      | "CONTEXT_MASK_SELECTION"
      | "MANUAL_REDACT_START"
      | "CONTENT_SHOW_TOAST"
      | "SCAN_PAGE_VISUAL_RESULT";
  }
>;

export type ContentValidationResult =
  | { ok: true; message: ContentMessage }
  | { ok: false; error: string };

const CONTENT_MESSAGE_TYPES = new Set<string>([
  "SCAN_PAGE",
  "NAVIGATION_RESCAN",
  "NAVIGATION_CLEAR",
  "APPLY_MASKS",
  "COPY_REDACTED_TEXT",
  "REMOVE_MASKS",
  "CONTEXT_REDACT_SELECTION",
  "CONTEXT_MASK_SELECTION",
  "MANUAL_REDACT_START",
  "CONTENT_SHOW_TOAST",
  "SCAN_PAGE_VISUAL_RESULT",
]);

export function validateContentMessage(raw: unknown): ContentValidationResult {
  if (!isRecord(raw)) return { ok: false, error: "Message must be an object" };
  if (!withinSizeLimit(raw)) return { ok: false, error: "Message exceeds size limit" };

  const type = raw.type;
  if (typeof type !== "string" || !CONTENT_MESSAGE_TYPES.has(type)) {
    return { ok: false, error: `Unknown message type: ${String(type)}` };
  }

  if (!isRequestId(raw.requestId)) {
    return { ok: false, error: "Invalid or missing requestId" };
  }

  const requestId = raw.requestId;

  switch (type) {
    case "SCAN_PAGE": {
      if (!isMode(raw.mode)) return { ok: false, error: "Invalid mode" };
      if (typeof raw.sessionId !== "string" || !raw.sessionId) return { ok: false, error: "Invalid sessionId" };
      if (!isScanSettings(raw.settings)) return { ok: false, error: "Invalid settings" };
      if (raw.selectedProfileIds !== undefined && !isStringArray(raw.selectedProfileIds)) return { ok: false, error: "Invalid selectedProfileIds" };
      return {
        ok: true,
        message: {
          type,
          requestId,
          mode: raw.mode,
          sessionId: raw.sessionId,
          settings: raw.settings,
          ...(Array.isArray(raw.selectedProfileIds) ? { selectedProfileIds: raw.selectedProfileIds.slice(0, 50) } : {}),
        },
      };
    }
    case "NAVIGATION_RESCAN": {
      if (!isMode(raw.mode)) return { ok: false, error: "Invalid mode" };
      if (typeof raw.url !== "string" || raw.url.length === 0 || raw.url.length > 2048) return { ok: false, error: "Invalid url" };
      if (!isScanSettings(raw.settings)) return { ok: false, error: "Invalid settings" };
      if (raw.selectedProfileIds !== undefined && !isStringArray(raw.selectedProfileIds)) return { ok: false, error: "Invalid selectedProfileIds" };
      return {
        ok: true,
        message: {
          type,
          requestId,
          mode: raw.mode,
          url: raw.url,
          settings: raw.settings,
          ...(Array.isArray(raw.selectedProfileIds) ? { selectedProfileIds: raw.selectedProfileIds.slice(0, 50) } : {}),
        },
      };
    }
    case "NAVIGATION_CLEAR": {
      if (typeof raw.url !== "string" || raw.url.length === 0 || raw.url.length > 2048) return { ok: false, error: "Invalid url" };
      return { ok: true, message: { type, requestId, url: raw.url } };
    }
    case "APPLY_MASKS":
    case "COPY_REDACTED_TEXT": {
      if (typeof raw.sessionId !== "string" || !raw.sessionId) return { ok: false, error: "Invalid sessionId" };
      if (!isStringArray(raw.findingIds)) return { ok: false, error: "Invalid findingIds" };
      return { ok: true, message: { type, requestId, sessionId: raw.sessionId, findingIds: raw.findingIds } };
    }
    case "REMOVE_MASKS": {
      if (typeof raw.sessionId !== "string" || !raw.sessionId) return { ok: false, error: "Invalid sessionId" };
      return { ok: true, message: { type, requestId, sessionId: raw.sessionId } };
    }
    case "CONTEXT_REDACT_SELECTION":
    case "CONTEXT_MASK_SELECTION": {
      if (raw.selectionText !== undefined && typeof raw.selectionText !== "string") {
        return { ok: false, error: "Invalid selectionText" };
      }
      if (raw.settings !== undefined && !isScanSettings(raw.settings)) {
        return { ok: false, error: "Invalid settings" };
      }
      return {
        ok: true,
        message: {
          type,
          requestId,
          ...(raw.selectionText !== undefined ? { selectionText: raw.selectionText as string } : {}),
          ...(raw.settings !== undefined ? { settings: raw.settings } : {}),
        },
      };
    }
    case "MANUAL_REDACT_START": {
      if (!isManualRedactLabels(raw.labels)) return { ok: false, error: "Invalid labels" };
      return { ok: true, message: { type, requestId, labels: raw.labels } };
    }
    case "CONTENT_SHOW_TOAST": {
      if (typeof raw.title !== "string" || !raw.title || raw.title.length > 200) {
        return { ok: false, error: "Invalid title" };
      }
      if (typeof raw.message !== "string" || !raw.message || raw.message.length > 500) {
        return { ok: false, error: "Invalid message" };
      }
      const level = raw.level;
      if (level !== undefined && level !== "info" && level !== "success" && level !== "warning" && level !== "danger") {
        return { ok: false, error: "Invalid level" };
      }
      const durationMs = raw.durationMs;
      if (durationMs !== undefined && (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 500 || durationMs > 30000)) {
        return { ok: false, error: "Invalid durationMs" };
      }
      const actionLabel = raw.actionLabel;
      if (actionLabel !== undefined && (typeof actionLabel !== "string" || actionLabel.length === 0 || actionLabel.length > 50)) {
        return { ok: false, error: "Invalid actionLabel" };
      }
      return {
        ok: true,
        message: {
          type,
          requestId,
          title: raw.title,
          message: raw.message,
          ...(level ? { level } : {}),
          ...(durationMs ? { durationMs } : {}),
          ...(actionLabel ? { actionLabel } : {}),
        },
      };
    }
    case "SCAN_PAGE_VISUAL_RESULT": {
      if (typeof raw.sessionId !== "string" || !raw.sessionId) return { ok: false, error: "Invalid sessionId" };
      if (typeof raw.sourceId !== "string" || !raw.sourceId) return { ok: false, error: "Invalid sourceId" };
      const visualFindings = normalizeFindingArray(raw.findings);
      if (!visualFindings) return { ok: false, error: "Invalid findings" };
      return { ok: true, message: { type, requestId, sessionId: raw.sessionId as string, sourceId: raw.sourceId as string, findings: visualFindings } };
    }
    default:
      return { ok: false, error: `Unknown message type: ${String(type)}` };
  }
}
