// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mismatchNoteText } from "../src/ui/findings.js";
import { renderAuditSummary } from "../src/ui/auditSummaryView.js";
import { summarizeAuditLog } from "../src/shared/auditSummary.js";
import { renderPopupHtml, renderSidepanelHtml } from "./helpers/shell-html.js";
import { t, applyI18nToDom } from "../src/shared/i18n.js";

describe("brainstorm5 descriptive UX (presentation only)", () => {
  it("first-run explainer: scans, masking does/doesn't, pinned tab, honest claims", () => {
    for (const html of [renderPopupHtml(), renderSidepanelHtml()]) {
      expect(html).toContain("What it scans:");
      expect(html).toContain("What masking does not do:");
      expect(html).toContain("does not delete or change the website");
      expect(html).toContain("Pinned tab:");
      expect(html).toContain("does not follow you to other tabs");
      expect(html.toLowerCase()).not.toContain("hospital-grade");
      expect(html.toLowerCase()).not.toContain("keeps everything private");
    }
  });

  it("Paste Shield scope wording: Off=paste-only, Send Gate on Enter/submit", () => {
    const html = renderPopupHtml();
    expect(html).toContain("paste-scope-note");
    expect(html).toContain("turns paste checks off only");
    expect(html).toContain("typed, pasted, dictated, pre-written, or autofilled");
    expect(html).toContain("Send Gate");
    expect(html).toContain("Nothing is flagged while you type");
    expect(html).not.toContain("still being decided");
    expect(html).toContain("on by default");
  });

  it("audit plain-English labels + honest export preview (full log, not counts only)", () => {
    const docHash = "a".repeat(64);
    const el = document.createElement("div");
    renderAuditSummary(el, summarizeAuditLog([
      {
        ts: "2026-12-27T01:00:00.000Z", action: "page_scan_completed", outcome: "ok",
        host: "clinic.example", counts: { ssn: 1 }, docHash,
        policyId: "policy-123", gatewayOrigin: "https://gateway.example",
        complianceReason: "Blocked because: SSN + AI Destination",
      },
    ]));
    for (const label of ["Things recorded", "Sensitive items found", "Pages scanned", "Most common kinds"]) {
      expect(el.textContent).toContain(label);
    }
    // The on-screen summary itself stays counts-only: no raw identifiers leak.
    for (const raw of ["clinic.example", docHash, "policy-123", "gateway.example", "Blocked because"]) {
      expect(el.textContent).not.toContain(raw);
    }
    // But the wording must not claim the signed export is counts/metadata only:
    // exportSignedAuditLog serializes the raw events (host, docHash,
    // gatewayOrigin, complianceReason, policyId, ...), so both surfaces
    // must say so while keeping the never-values/page-text/contents promise.
    for (const text of [el.textContent ?? "", renderPopupHtml(), renderSidepanelHtml()]) {
      expect(text).toContain("site hostname");
      expect(text).toContain("document SHA-256 hash");
      expect(text).toContain("gateway origin");
      expect(text).toContain("compliance");
      expect(text).toContain("policy ID");
      expect(text).toContain("never the sensitive values themselves");
      expect(text).toContain("page text");
      expect(text).toContain("document contents");
      expect(text).not.toContain("counts and metadata only");
      expect(text).not.toContain("shares these counts and action types");
    }
    expect(renderPopupHtml()).toContain("Export preview:");
    expect(renderPopupHtml()).toContain("full audit log, not just this summary");
  });

  it("mismatch yellow explanation with review action", () => {
    const text = mismatchNoteText("Personal Name", "SSN");
    expect(text).toContain("Yellow means review this first");
    expect(text).toContain("selected by default");
    expect(text).toContain("Press and hold the eye");
    expect(text).toContain("deselect it to uncover");
  });

  it("Spanish: new descriptive copy is translated, popup-side only", () => {
    expect(t("es", "paste_scope_note")).toContain("Send Gate (activado por defecto)");
    expect(t("es", "paste_scope_note")).toContain("Nada se marca mientras escribes");
    expect(t("es", "send_gate_toggle")).toContain("escanear al presionar Enter");
    expect(t("es", "welcome_not_label")).toBe("Qué no hace el enmascarado:");
    expect(t("es", "audit_summary_note")).toContain("nombres de host de sitios");
    expect(mismatchNoteText("Nombre", "SSN", "es")).toContain("El amarillo significa revisa esto primero");
    const el = document.createElement("div");
    renderAuditSummary(el, summarizeAuditLog([
      { ts: "2026-12-27T01:00:00.000Z", action: "page_scan_completed", outcome: "ok", counts: { ssn: 1 } },
    ]), "es");
    expect(el.textContent).toContain("Resumen de auditoría");
    expect(el.textContent).toContain("Cosas registradas");
    const host = document.createElement("div");
    host.innerHTML = renderPopupHtml();
    applyI18nToDom(host, "es");
    expect(host.textContent).toContain("Qué escanea:");
    expect(host.textContent).toContain("Pestaña fijada:");
  });

  it("headroom budget note states gate, baseline, correctness-first", () => {
    const doc = readFileSync("docs/development.md", "utf8");
    expect(doc).toContain("370,000 bytes");
    expect(doc).toContain("366,339");
    expect(doc).toContain("Never trade detection recall for size");
  });
});
