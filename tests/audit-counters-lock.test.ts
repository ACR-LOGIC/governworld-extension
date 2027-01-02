// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIT_COUNTER_STATE_KEY,
  AUDIT_KEY,
  acknowledgeHeartbeatAuditCounters,
  aggregateAuditCounters,
  clearAuditLog,
  isAuditClearLocked,
  isAuditEvent,
  prepareHeartbeatAuditCounters,
  type AuditEvent,
} from "../src/shared/audit.js";

const START = "2027-01-01T00:00:00.000Z";
const END = "2027-01-01T00:15:00.000Z";
const at = (min: number) => `2027-01-01T00:${String(min).padStart(2, "0")}:00.000Z`;

describe("heartbeat audit counters", () => {
  it("separates voluntary tool use from policy enforcement, strict fields only", () => {
    const events: AuditEvent[] = [
      { ts: at(1), action: "page_scan_completed", trigger: "page_scan", host: "example.com", outcome: "ok" },
      { ts: at(2), action: "selection_redacted", trigger: "custom_redaction", outcome: "ok" },
      { ts: at(3), action: "doc_redacted", trigger: "document_redaction", outcome: "ok" },
      { ts: at(4), action: "masks_applied", trigger: "manual_masking", outcome: "ok" },
      { ts: at(5), action: "selection_masked", trigger: "manual_masking", outcome: "ok" },
      { ts: at(6), action: "policy_enforced", trigger: "paste", policyAction: "block", outcome: "denied" },
      { ts: at(7), action: "policy_enforced", trigger: "send", policyAction: "compliance_block", complianceAction: "BLOCK", outcome: "denied" },
      { ts: at(8), action: "policy_enforced", trigger: "paste", policyAction: "redact", outcome: "ok" },
      // Legacy blocked event without trigger: blocked, but not paste/send.
      { ts: at(9), action: "policy_enforced", policyAction: "block_site", outcome: "denied" },
      // Policy-sync apply record: no policyAction, never enforcement.
      { ts: at(10), action: "policy_enforced", outcome: "ok" },
      // Errors and non-tool actions count for neither side.
      { ts: at(11), action: "doc_redacted", outcome: "error" },
      { ts: at(12), action: "preset_applied", outcome: "ok" },
      // Window is (start, end]: boundary events excluded/included.
      { ts: START, action: "page_scan_completed", outcome: "ok" },
      { ts: END, action: "page_scan_completed", outcome: "ok" },
      { ts: "2027-01-01T00:16:00.000Z", action: "page_scan_completed", outcome: "ok" },
    ];
    const c = aggregateAuditCounters(events, START, END, 7);
    expect(c).toEqual({
      schema_version: 1,
      sequence: 7,
      window_start: START,
      window_end: END,
      voluntary: { page_scan: 2, custom_redaction: 1, document_redaction: 1, manual_masking: 2, total: 6 },
      enforcement: { blocked: 3, masked: 1, paste_stopped: 1, send_stopped: 1, total: 4 },
    });
    expect(JSON.stringify(c)).not.toContain("example.com");
  });

  it("validates trigger as a strict enum", () => {
    expect(isAuditEvent({ ts: at(1), action: "policy_enforced", trigger: "paste", outcome: "denied" })).toBe(true);
    expect(isAuditEvent({ ts: at(1), action: "policy_enforced", trigger: "https://x.example", outcome: "denied" })).toBe(false);
  });
});

describe("counter pending/ack dedupe and audit delete lock", () => {
  let store: Record<string, unknown> = {};

  beforeEach(() => {
    store = {};
    Object.defineProperty(globalThis, "chrome", {
      value: {
        storage: {
          local: {
            get: vi.fn(async (keys: string | string[]) => {
              const arr = Array.isArray(keys) ? keys : [keys];
              return Object.fromEntries(arr.map((k) => [k, store[k]]));
            }),
            set: vi.fn(async (items: Record<string, unknown>) => Object.assign(store, items)),
            remove: vi.fn(async (keys: string | string[]) => {
              for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
            }),
          },
        },
      },
      configurable: true,
      writable: true,
    });
  });

  it("resends identical pending window until acked, then advances", async () => {
    store[AUDIT_KEY] = [
      { ts: at(5), action: "page_scan_completed", outcome: "ok" },
      { ts: at(20), action: "page_scan_completed", outcome: "ok" },
    ];
    const first = await prepareHeartbeatAuditCounters(new Date(END));
    expect(first.sequence).toBe(1);
    expect(first.window_start).toBe(START);
    expect(first.voluntary.page_scan).toBe(1);

    // Failed heartbeat: same sequence/window resent, not recounted.
    const resend = await prepareHeartbeatAuditCounters(new Date("2027-01-01T00:30:00.000Z"));
    expect(resend).toEqual(first);

    await acknowledgeHeartbeatAuditCounters(first.sequence);
    const next = await prepareHeartbeatAuditCounters(new Date("2027-01-01T00:30:00.000Z"));
    expect(next.sequence).toBe(2);
    expect(next.window_start).toBe(END);
    expect(next.voluntary.page_scan).toBe(1);
    expect(store[AUDIT_COUNTER_STATE_KEY]).toBeDefined();
  });

  it("locks delete when managed/paired, allows free/local clear", async () => {
    expect(isAuditClearLocked({})).toBe(false);
    expect(isAuditClearLocked({ enrollment: { management_mode: "LOCAL" } })).toBe(false);
    expect(isAuditClearLocked({ enrollment: { management_mode: "MANAGE" } })).toBe(true);
    expect(isAuditClearLocked({ appliedPolicy: { policy_id: "p1" } })).toBe(true);
    expect(isAuditClearLocked({ pairingStatus: "paired_offline" })).toBe(true);

    store[AUDIT_KEY] = [{ ts: at(1), action: "page_scan_completed", outcome: "ok" }];
    store["gw_management_enrollment"] = { management_mode: "MANAGE", organization_id: "o" };
    await expect(clearAuditLog()).resolves.toBe(false);
    expect(store[AUDIT_KEY]).toBeDefined();

    delete store["gw_management_enrollment"];
    await expect(clearAuditLog()).resolves.toBe(true);
    expect(store[AUDIT_KEY]).toBeUndefined();
  });
});
