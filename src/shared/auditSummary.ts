// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isAuditEvent, type AuditAction, type AuditEvent } from "./audit.js";

/**
 * Admin-facing aggregate over the metadata-only audit log.
 *
 * Deliberately lossy: counts and ranges only. It never copies hosts,
 * document hashes, policy IDs, gateway origins, compliance reasons, or any
 * other per-event string into the summary, so a summary can be shown or
 * exported without widening what the audit log already exposes.
 */
export interface AuditSummary {
  totalEvents: number;
  invalidEventsDropped: number;
  firstEventAt: string | null;
  lastEventAt: string | null;
  byAction: Partial<Record<AuditAction, number>>;
  byOutcome: Record<AuditEvent["outcome"], number>;
  /** Sum of every event's per-category finding counts. */
  findingsByCategory: Record<string, number>;
  totalFindings: number;
  totalPages: number;
  /** Distinct document hashes seen — the count only, never the hashes. */
  distinctDocuments: number;
  /** Distinct hosts seen — the count only, never the hostnames. */
  distinctHosts: number;
  compliance: {
    scoredEvents: number;
    averageScore: number | null;
    maxScore: number | null;
    byBand: Record<string, number>;
    byAction: Record<string, number>;
    byDestinationCategory: Record<string, number>;
  };
}

function bump(map: Record<string, number>, key: string, by = 1): void {
  // eslint-disable-next-line security/detect-object-injection
  map[key] = (map[key] ?? 0) + by;
}

function sorted(map: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}

export function summarizeAuditLog(events: readonly unknown[]): AuditSummary {
  const valid: AuditEvent[] = [];
  let invalid = 0;
  for (const event of events) {
    if (isAuditEvent(event)) valid.push(event);
    else invalid += 1;
  }

  const byAction: Record<string, number> = {};
  const byOutcome: AuditSummary["byOutcome"] = { ok: 0, denied: 0, error: 0 };
  const findingsByCategory: Record<string, number> = {};
  const byBand: Record<string, number> = {};
  const byComplianceAction: Record<string, number> = {};
  const byDestination: Record<string, number> = {};
  const docHashes = new Set<string>();
  const hosts = new Set<string>();
  let totalFindings = 0;
  let totalPages = 0;
  let scoreSum = 0;
  let scored = 0;
  let maxScore: number | null = null;
  let first: string | null = null;
  let last: string | null = null;

  for (const event of valid) {
    bump(byAction, event.action);
    byOutcome[event.outcome] += 1;
    if (first === null || event.ts < first) first = event.ts;
    if (last === null || event.ts > last) last = event.ts;
    if (event.host) hosts.add(event.host);
    if (event.docHash) docHashes.add(event.docHash);
    if (event.pages) totalPages += event.pages;
    for (const [category, count] of Object.entries(event.counts ?? {})) {
      bump(findingsByCategory, category, count);
      totalFindings += count;
    }
    if (event.complianceScore !== undefined) {
      scored += 1;
      scoreSum += event.complianceScore;
      maxScore = maxScore === null ? event.complianceScore : Math.max(maxScore, event.complianceScore);
    }
    if (event.complianceBand) bump(byBand, event.complianceBand);
    if (event.complianceAction) bump(byComplianceAction, event.complianceAction);
    if (event.destinationCategory) bump(byDestination, event.destinationCategory);
  }

  return {
    totalEvents: valid.length,
    invalidEventsDropped: invalid,
    firstEventAt: first,
    lastEventAt: last,
    byAction: sorted(byAction) as AuditSummary["byAction"],
    byOutcome,
    findingsByCategory: sorted(findingsByCategory),
    totalFindings,
    totalPages,
    distinctDocuments: docHashes.size,
    distinctHosts: hosts.size,
    compliance: {
      scoredEvents: scored,
      averageScore: scored ? Math.round((scoreSum / scored) * 10) / 10 : null,
      maxScore,
      byBand: sorted(byBand),
      byAction: sorted(byComplianceAction),
      byDestinationCategory: sorted(byDestination),
    },
  };
}
