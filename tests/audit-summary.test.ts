// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, expect, it } from "vitest";
import { summarizeAuditLog } from "../src/shared/auditSummary.js";
import type { AuditEvent } from "../src/shared/audit.js";

const events: AuditEvent[] = [
  { ts: "2026-12-26T01:00:00.000Z", action: "page_scan_completed", outcome: "ok", host: "clinic.example", counts: { ssn: 2, email: 1 } },
  { ts: "2026-12-26T02:00:00.000Z", action: "doc_redacted", outcome: "ok", docHash: "a".repeat(64), pages: 3, counts: { ssn: 1 }, complianceScore: 80, complianceBand: "HIGH", complianceAction: "MASK", destinationCategory: "EXTERNAL_AI", complianceReason: "secret reason text" },
  { ts: "2026-12-25T02:00:00.000Z", action: "doc_redacted", outcome: "error", docHash: "a".repeat(64), pages: 2, complianceScore: 40, complianceBand: "LOW", complianceAction: "WARN" },
  { ts: "2026-12-26T03:00:00.000Z", action: "policy_enforced", outcome: "denied", host: "clinic.example", policyId: "pol-1", gatewayOrigin: "https://gw.example" },
];

describe("audit summary", () => {
  it("aggregates counts, ranges, pages and compliance", () => {
    const s = summarizeAuditLog(events);
    expect(s.totalEvents).toBe(4);
    expect(s.invalidEventsDropped).toBe(0);
    expect(s.firstEventAt).toBe("2026-12-25T02:00:00.000Z");
    expect(s.lastEventAt).toBe("2026-12-26T03:00:00.000Z");
    expect(s.byAction).toEqual({ doc_redacted: 2, page_scan_completed: 1, policy_enforced: 1 });
    expect(s.byOutcome).toEqual({ ok: 2, denied: 1, error: 1 });
    expect(s.findingsByCategory).toEqual({ email: 1, ssn: 3 });
    expect(s.totalFindings).toBe(4);
    expect(s.totalPages).toBe(5);
    expect(s.distinctDocuments).toBe(1);
    expect(s.distinctHosts).toBe(1);
    expect(s.compliance).toEqual({
      scoredEvents: 2, averageScore: 60, maxScore: 80,
      byBand: { HIGH: 1, LOW: 1 }, byAction: { MASK: 1, WARN: 1 },
      byDestinationCategory: { EXTERNAL_AI: 1 },
    });
  });

  it("never copies per-event strings into the summary", () => {
    const text = JSON.stringify(summarizeAuditLog(events));
    for (const raw of ["clinic.example", "a".repeat(64), "pol-1", "gw.example", "secret reason"]) {
      expect(text).not.toContain(raw);
    }
  });

  it("drops invalid events and handles empty input", () => {
    expect(summarizeAuditLog([])).toMatchObject({ totalEvents: 0, firstEventAt: null, compliance: { averageScore: null, maxScore: null } });
    const s = summarizeAuditLog([events[0], { nope: true }, null, "x"]);
    expect(s.totalEvents).toBe(1);
    expect(s.invalidEventsDropped).toBe(3);
  });
});
