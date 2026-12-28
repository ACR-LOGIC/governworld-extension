// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { summarizeAuditLog } from "../src/shared/auditSummary.js";
import { renderAuditSummary } from "../src/ui/auditSummaryView.js";
import type { AuditEvent } from "../src/shared/audit.js";
import { renderPopupHtml, renderSidepanelHtml } from "./helpers/shell-html.js";

const events: AuditEvent[] = [
  { ts: "2026-12-26T01:00:00.000Z", action: "page_scan_completed", outcome: "ok", host: "clinic.example", counts: { ssn: 2, email: 1 } },
  { ts: "2026-12-26T02:00:00.000Z", action: "doc_redacted", outcome: "error", docHash: "a".repeat(64), pages: 3, counts: { ssn: 1 }, complianceScore: 80, complianceReason: "secret reason text" },
];

describe("audit summary Activity view", () => {
  it("renders aggregates only, never per-event strings", () => {
    const el = document.createElement("div");
    renderAuditSummary(el, summarizeAuditLog([...events, { nope: true }]));
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain("Audit summary");
    expect(el.textContent).toContain("Counts only");
    expect(el.textContent).toContain("ssn: 3");
    expect(el.textContent).toContain("80 / 80");
    expect(el.textContent).toContain("1 invalid audit record ignored.");
    for (const raw of ["clinic.example", "a".repeat(64), "secret reason"]) {
      expect(el.textContent).not.toContain(raw);
    }
  });

  it("hides itself when there are no valid events", () => {
    const el = document.createElement("div");
    renderAuditSummary(el, summarizeAuditLog([]));
    expect(el.hidden).toBe(true);
    expect(el.children.length).toBe(0);
  });

  it("is wired into popup and sidepanel Activity with a production caller", () => {
    const popupHtml = renderPopupHtml();
    const sideHtml = renderSidepanelHtml();
    const popupTs = readFileSync("src/popup/popup.ts", "utf8");
    for (const html of [popupHtml, sideHtml]) {
      expect(html).toContain('id="audit-summary"');
      expect(html.indexOf('id="audit-summary"')).toBeGreaterThan(html.indexOf('id="audit-admin-status"'));
      expect(html.indexOf('id="audit-summary"')).toBeLessThan(html.indexOf('id="activity-list"'));
    }
    expect(popupTs).toContain("renderAuditSummary(auditSummaryEl, summarizeAuditLog(rawAuditEvents), currentLang)");
  });
});
