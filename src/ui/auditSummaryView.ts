// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { AuditSummary } from "../shared/auditSummary.js";
import { t, type LanguageCode } from "../shared/i18n.js";

/**
 * Activity/admin presentation for summarizeAuditLog().
 *
 * Renders aggregates only. The summary type carries no hosts, document
 * hashes, policy IDs, gateway origins, or compliance reasons, so this view
 * cannot widen what the metadata-only audit log already exposes.
 */
function topEntries(map: Record<string, number>, limit = 3): string {
  const entries = Object.entries(map)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
  return entries.length ? entries.map(([k, n]) => `${k}: ${n}`).join(" · ") : "—";
}

function dateRange(summary: AuditSummary): string {
  if (!summary.firstEventAt || !summary.lastEventAt) return "—";
  const fmt = (iso: string) => new Date(iso).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  const first = fmt(summary.firstEventAt);
  const last = fmt(summary.lastEventAt);
  return first === last ? first : `${first} – ${last}`;
}

export function renderAuditSummary(container: HTMLElement, summary: AuditSummary, lang: LanguageCode = "en"): void {
  container.replaceChildren();
  container.hidden = summary.totalEvents === 0;
  if (summary.totalEvents === 0) return;

  const heading = document.createElement("h4");
  heading.className = "audit-summary__title";
  heading.textContent = t(lang, "audit_summary_title");
  container.appendChild(heading);

  const note = document.createElement("p");
  note.className = "footnote audit-summary__note";
  note.textContent = t(lang, "audit_summary_note");
  container.appendChild(note);

  const grid = document.createElement("div");
  grid.className = "diag-grid";
  const items: Array<[string, string]> = [
    [t(lang, "audit_label_recorded"), String(summary.totalEvents)],
    [t(lang, "audit_label_found"), String(summary.totalFindings)],
    [t(lang, "audit_label_pages"), String(summary.totalPages)],
    [t(lang, "audit_label_docs"), String(summary.distinctDocuments)],
    [t(lang, "audit_label_sites"), String(summary.distinctHosts)],
    [t(lang, "audit_label_blocked"), `${summary.byOutcome.denied} / ${summary.byOutcome.error}`],
    [
      t(lang, "audit_label_coverage"),
      summary.compliance.averageScore === null
        ? "—"
        : `${summary.compliance.averageScore} / ${summary.compliance.maxScore}`,
    ],
    [t(lang, "audit_label_when"), dateRange(summary)],
    [t(lang, "audit_label_kinds"), topEntries(summary.findingsByCategory)],
    [t(lang, "audit_label_actions"), topEntries(summary.byAction as Record<string, number>)],
  ];
  for (const [label, value] of items) {
    const item = document.createElement("div");
    item.className = "diag-item";
    const labelEl = document.createElement("span");
    labelEl.className = "diag-label";
    labelEl.textContent = label;
    const valueEl = document.createElement("span");
    valueEl.className = "diag-value audit-summary__value";
    valueEl.textContent = value;
    item.append(labelEl, valueEl);
    grid.appendChild(item);
  }
  container.appendChild(grid);

  if (summary.invalidEventsDropped > 0) {
    const dropped = document.createElement("p");
    dropped.className = "footnote audit-summary__note";
    dropped.textContent = t(lang, summary.invalidEventsDropped === 1 ? "audit_invalid_one" : "audit_invalid_many", { count: summary.invalidEventsDropped });
    container.appendChild(dropped);
  }
}
