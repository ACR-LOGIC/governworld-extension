// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Test suite for Standalone LOCAL Mode, Admin Pairing, Feature Lockdown,
 * and Lightweight Post-Pairing Heartbeat Verification via Supabase.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  sendHeartbeatStatusCheck,
  scheduleHeartbeatAlarm,
  clearHeartbeatAlarm,
  ALARM_NAME_HEARTBEAT,
  HEARTBEAT_INTERVAL_MINUTES,
  getBrowserInfo,
} from "../src/service-worker/heartbeatService.js";
import {
  saveManagementEnrollment,
  clearManagementEnrollment,
  loadManagementEnrollment,
  ManagementEnrollment,
} from "../src/shared/managedPolicy.js";
import { loadEnterprisePolicy } from "../src/shared/enterprisePolicy.js";
import { CURRENT_EXTENSION_VERSION, SUPABASE_URL } from "../src/api/config.js";
import { saveSupabaseSeatSession, clearSupabaseSeatSession } from "../src/api/supabasePairing.js";

const ORG_UUID = "11111111-1111-4111-8111-111111111111";
const SEAT_UUID = "22222222-2222-4222-8222-222222222222";
const DEV_UUID = "33333333-3333-4333-8333-333333333333";

describe("Standalone LOCAL mode vs Managed Pairing & Heartbeat", () => {
  let localStorageMock: Record<string, unknown> = {};
  let alarmsMock: Record<string, { periodInMinutes?: number; delayInMinutes?: number }> = {};
  let fetchMock = vi.fn();

  beforeEach(() => {
    localStorageMock = {};
    alarmsMock = {};
    fetchMock = vi.fn();

    const chromeMock: Record<string, unknown> = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[] | null) => {
            if (keys === null) return { ...localStorageMock };
            if (typeof keys === "string") return { [keys]: localStorageMock[keys] };
            if (Array.isArray(keys)) {
              const res: Record<string, unknown> = {};
              for (const k of keys) res[k] = localStorageMock[k];
              return res;
            }
            return {};
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStorageMock, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const arr = Array.isArray(keys) ? keys : [keys];
            for (const k of arr) delete localStorageMock[k];
          }),
        },
        managed: {
          get: vi.fn(async () => ({})),
        },
      },
      alarms: {
        get: vi.fn(async (name: string) => alarmsMock[name] || null),
        create: vi.fn((name: string, info: { periodInMinutes?: number; delayInMinutes?: number }) => {
          alarmsMock[name] = info;
        }),
        clear: vi.fn(async (name: string) => {
          delete alarmsMock[name];
          return true;
        }),
      },
      runtime: {
        getManifest: () => ({ version: CURRENT_EXTENSION_VERSION }),
      },
    };

    Object.defineProperty(globalThis, "chrome", {
      value: chromeMock,
      configurable: true,
      writable: true,
    });

    Object.defineProperty(globalThis, "fetch", {
      value: fetchMock,
      configurable: true,
      writable: true,
    });
  });

  it("boots strictly in Standalone LOCAL mode: zero heartbeats, zero network calls, zero alarms", async () => {
    const enrollment = await loadManagementEnrollment();
    expect(enrollment).toBeNull();

    const policy = await loadEnterprisePolicy();
    expect(policy.managed).toBe(false);

    const result = await sendHeartbeatStatusCheck();
    expect(result.mode).toBe("LOCAL");
    expect(result.sent).toBe(false);
    expect(result.status).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();

    await scheduleHeartbeatAlarm();
    expect(alarmsMock[ALARM_NAME_HEARTBEAT]).toBeUndefined();
  });

  it("starts periodic Supabase heartbeats ONLY after successful pairing in MANAGE mode", async () => {
    const mockEnrollment: ManagementEnrollment = {
      organization_id: ORG_UUID,
      organization_name: "GovernWorld Corp",
      employee_id: SEAT_UUID,
      seat_id: SEAT_UUID,
      device_id: DEV_UUID,
      enrolled_at: new Date().toISOString(),
      management_mode: "MANAGE",
    };
    await saveManagementEnrollment(mockEnrollment);
    await saveSupabaseSeatSession({ token: "gws_seat_token_1" });

    await scheduleHeartbeatAlarm();
    expect(alarmsMock[ALARM_NAME_HEARTBEAT]).toBeDefined();
    expect(alarmsMock[ALARM_NAME_HEARTBEAT].periodInMinutes).toBe(HEARTBEAT_INTERVAL_MINUTES);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, unlocked: false, policy_version: 1, audit_counters_ack: { sequence: 1, stored: true } }),
    });

    const result = await sendHeartbeatStatusCheck();
    expect(result.mode).toBe("MANAGE");
    expect(result.sent).toBe(true);
    expect(result.status).toBe("sent");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(`${SUPABASE_URL}/functions/v1/heartbeat-ingest`);
    expect(calledInit.method).toBe("POST");

    const payload = JSON.parse(calledInit.body);
    expect(payload.installation_id).toBe(DEV_UUID);
    expect(payload.organisation_id).toBe(ORG_UUID);
    expect(payload.seat_id).toBe(SEAT_UUID);
    expect(payload.extension_version).toBe(CURRENT_EXTENSION_VERSION);
    expect(payload.policy_version).toBeGreaterThanOrEqual(1);
    expect(payload.health_status).toBeDefined();
    // Strict 15-min aggregate counters: counts/window/sequence only.
    expect(payload.audit_counters.schema_version).toBe(1);
    expect(payload.audit_counters.sequence).toBe(1);
    expect(payload.audit_counters.voluntary).toEqual({
      page_scan: 0, custom_redaction: 0, document_redaction: 0, manual_masking: 0, total: 0,
    });
    expect(payload.audit_counters.enforcement).toEqual({
      blocked: 0, masked: 0, paste_stopped: 0, send_stopped: 0, total: 0,
    });
    expect(Object.keys(payload.audit_counters).sort()).toEqual(
      ["enforcement", "schema_version", "sequence", "voluntary", "window_end", "window_start"],
    );

    // Strict privacy assertion: NO browsing history, visited URLs, page text, or secrets
    expect(payload.url).toBeUndefined();
    expect(payload.history).toBeUndefined();
    expect(payload.searchQuery).toBeUndefined();
    expect(payload.pageText).toBeUndefined();
    expect(payload.dom).toBeUndefined();
    expect(payload.credentials).toBeUndefined();
    expect(payload.documents).toBeUndefined();
  });

  it("cancels heartbeat alarm and returns to LOCAL mode when unpaired", async () => {
    const mockEnrollment: ManagementEnrollment = {
      organization_id: ORG_UUID,
      organization_name: "GovernWorld Corp",
      employee_id: SEAT_UUID,
      seat_id: SEAT_UUID,
      device_id: DEV_UUID,
      enrolled_at: new Date().toISOString(),
      management_mode: "MANAGE",
    };
    await saveManagementEnrollment(mockEnrollment);
    await scheduleHeartbeatAlarm();
    expect(alarmsMock[ALARM_NAME_HEARTBEAT]).toBeDefined();

    await clearManagementEnrollment();
    await clearSupabaseSeatSession();
    await clearHeartbeatAlarm();
    expect(alarmsMock[ALARM_NAME_HEARTBEAT]).toBeUndefined();

    const result = await sendHeartbeatStatusCheck();
    expect(result.mode).toBe("LOCAL");
    expect(result.sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gathers sanitized browser information without sensitive device metadata", () => {
    const info = getBrowserInfo();
    expect(info).toBeDefined();
    expect(typeof info.name).toBe("string");
    expect(typeof info.version).toBe("string");
    expect(typeof info.platform).toBe("string");
  });

  it("fails closed without calling fetch when Supabase seat session is missing", async () => {
    await saveManagementEnrollment({
      organization_id: ORG_UUID,
      organization_name: "GovernWorld Corp",
      employee_id: SEAT_UUID,
      seat_id: SEAT_UUID,
      device_id: DEV_UUID,
      enrolled_at: new Date().toISOString(),
      management_mode: "MANAGE",
    });

    const res = await sendHeartbeatStatusCheck();
    expect(res.mode).toBe("MANAGE");
    expect(res.sent).toBe(false);
    expect(res.status).toBe("idle");
    expect(res.error).toContain("Supabase seat session not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
