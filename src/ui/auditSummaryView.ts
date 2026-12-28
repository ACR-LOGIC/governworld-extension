// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import type { AuditSummary } from "../shared/auditSummary.js";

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

export function renderAuditSummary(container: HTMLElement, summary: AuditSummary): void {
  container.replaceChildren();
  container.hidden = summary.totalEvents === 0;
  if (summary.totalEvents === 0) return;

  const heading = document.createElement("h4");
  heading.className = "audit-summary__title";
  heading.textContent = "Audit summary — what happened, in plain terms";
  container.appendChild(heading);

  const note = document.createElement("p");
  note.className = "footnote audit-summary__note";
  note.textContent = "Counts only in this summary — no sensitive values, page content, site names, or document identifiers. The signed export is the full log: it can include site hostnames, document SHA-256 hashes, policy IDs, gateway origin, and compliance reasons, but never the sensitive values themselves, page text, or document contents.";
  container.appendChild(note);

  const grid = document.createElement("div");
  grid.className = "diag-grid";
  const items: Array<[string, string]> = [
    ["Things recorded", String(summary.totalEvents)],
    ["Sensitive items found", String(summary.totalFindings)],
    ["Pages scanned", String(summary.totalPages)],
    ["Documents checked", String(summary.distinctDocuments)],
    ["Different sites", String(summary.distinctHosts)],
    ["Blocked / problems", `${summary.byOutcome.denied} / ${summary.byOutcome.error}`],
    [
      "Coverage score (average / highest)",
      summary.compliance.averageScore === null
        ? "—"
        : `${summary.compliance.averageScore} / ${summary.compliance.maxScore}`,
    ],
    ["When", dateRange(summary)],
    ["Most common kinds", topEntries(summary.findingsByCategory)],
    ["Most common actions", topEntries(summary.byAction as Record<string, number>)],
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
    dropped.textContent = `${summary.invalidEventsDropped} invalid audit record${summary.invalidEventsDropped === 1 ? "" : "s"} ignored.`;
    container.appendChild(dropped);
  }
}
