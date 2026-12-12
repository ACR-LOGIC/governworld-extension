// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 2: Local-only custom names, watchlists, and named custom profiles.
//
// Stored in chrome.storage.local separately from the 200k census dictionary:
// small, user-owned, exportable/deletable independently, never synced to a server,
// and loaded inside the same awaited readiness gate so custom entries run on first pass.

import type { RawMatch } from "../content/detect.js";

export const CUSTOM_NAME_PROFILES_KEY = "customNameProfiles";
export const CUSTOM_NAME_PROFILES_SEEDED_KEY = "customNameProfilesSeeded";
export const CUSTOM_NAME_PROFILES_LASTRUN_KEY = "customNameProfilesLastRun";
export const ALARM_NAME_PROFILE_SCHEDULE = "governworld-profile-schedule";

export type ProfileRunMode = "always" | "first" | "when-applicable" | "only-if-selected";

export interface ProfileSchedule {
  enabled: boolean;
  /** Days of week 0 (Sun) .. 6 (Sat). Empty/undefined means every day. */
  daysOfWeek?: number[];
  /** Inclusive start hour 0..23 (local time). */
  startHour?: number;
  /** Exclusive end hour 1..24 (local time). */
  endHour?: number;
  /** Optional periodic alarm interval in minutes (Chrome 120+ floor >= 1 min). */
  intervalMinutes?: number;
}

export interface ProfileTrigger {
  /** Substring or wildcard patterns matched against hostname/URL. */
  urlPatterns?: string[];
  /** Document/surface kinds this profile applies to. */
  documentKinds?: Array<"web" | "pdf" | "docx" | "image">;
  /** Document language codes (e.g. "en", "es"). */
  languages?: string[];
}

export interface CustomNameEntry {
  value: string;
  type: "person" | "watchlist";
  action: "mask" | "review";
}

export interface CustomNameProfile {
  id: string;
  name: string;
  mode: ProfileRunMode;
  schedule: ProfileSchedule | null;
  trigger?: ProfileTrigger;
  entries: CustomNameEntry[];
  enabled: boolean;
}

export interface ProfileEvaluationContext {
  /** 1 for the first scan of a document/session, >1 for subsequent scans. */
  scanNumber: number;
  url?: string;
  documentKind?: "web" | "pdf" | "docx" | "image";
  language?: string;
  /** Profile IDs explicitly ticked by the user in the scan-target selector. */
  selectedProfileIds?: readonly string[];
  /** Optional last-run epoch ms map keyed by profileId for intervalMinutes gating. */
  lastRunByProfile?: Record<string, number>;
  now?: Date;
}

export interface ProfileSkippedSummary {
  profileId: string;
  profileName: string;
  mode: ProfileRunMode;
  reason: string;
  summaryText: string;
}

export interface ProfileEvaluationResult {
  activeProfiles: CustomNameProfile[];
  skipped: ProfileSkippedSummary[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const VALID_MODES = new Set<ProfileRunMode>(["always", "first", "when-applicable", "only-if-selected"]);

export function parseCustomNameProfile(raw: unknown): CustomNameProfile | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0 || raw.id.length > 64) return null;
  if (typeof raw.name !== "string" || raw.name.trim().length === 0 || raw.name.length > 80) return null;
  if (typeof raw.mode !== "string" || !VALID_MODES.has(raw.mode as ProfileRunMode)) return null;
  if (!Array.isArray(raw.entries) || raw.entries.length > 500) return null;

  const entries: CustomNameEntry[] = [];
  for (const e of raw.entries) {
    if (!isRecord(e)) continue;
    const val = typeof e.value === "string" ? e.value.trim() : "";
    if (val.length < 2 || val.length > 120) continue;
    const type = e.type === "watchlist" ? "watchlist" : "person";
    const action = e.action === "review" ? "review" : "mask";
    entries.push({ value: val, type, action });
  }

  let schedule: ProfileSchedule | null = null;
  if (isRecord(raw.schedule) && typeof raw.schedule.enabled === "boolean") {
    schedule = {
      enabled: raw.schedule.enabled,
      ...(Array.isArray(raw.schedule.daysOfWeek)
        ? {
            daysOfWeek: raw.schedule.daysOfWeek.filter(
              (d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6
            ),
          }
        : {}),
      ...(typeof raw.schedule.startHour === "number" && raw.schedule.startHour >= 0 && raw.schedule.startHour <= 23
        ? { startHour: Math.floor(raw.schedule.startHour) }
        : {}),
      ...(typeof raw.schedule.endHour === "number" && raw.schedule.endHour >= 1 && raw.schedule.endHour <= 24
        ? { endHour: Math.floor(raw.schedule.endHour) }
        : {}),
      ...(typeof raw.schedule.intervalMinutes === "number" && raw.schedule.intervalMinutes >= 1
        ? { intervalMinutes: Math.max(1, Math.floor(raw.schedule.intervalMinutes)) }
        : {}),
    };
  }

  let trigger: ProfileTrigger | undefined;
  if (isRecord(raw.trigger)) {
    trigger = {
      ...(Array.isArray(raw.trigger.urlPatterns)
        ? { urlPatterns: raw.trigger.urlPatterns.filter((p): p is string => typeof p === "string" && p.trim().length > 0) }
        : {}),
      ...(Array.isArray(raw.trigger.documentKinds)
        ? {
            documentKinds: raw.trigger.documentKinds.filter(
              (k): k is "web" | "pdf" | "docx" | "image" => k === "web" || k === "pdf" || k === "docx" || k === "image"
            ),
          }
        : {}),
      ...(Array.isArray(raw.trigger.languages)
        ? { languages: raw.trigger.languages.filter((l): l is string => typeof l === "string" && l.trim().length > 0) }
        : {}),
    };
  }

  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    mode: raw.mode as ProfileRunMode,
    schedule,
    ...(trigger ? { trigger } : {}),
    entries,
    enabled: raw.enabled !== false,
  };
}

export async function loadCustomNameProfiles(): Promise<CustomNameProfile[]> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return [];
    const raw = await chrome.storage.local.get(CUSTOM_NAME_PROFILES_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const arr = raw[CUSTOM_NAME_PROFILES_KEY];
    if (!Array.isArray(arr)) return [];
    const out: CustomNameProfile[] = [];
    for (const item of arr) {
      const parsed = parseCustomNameProfile(item);
      if (parsed) out.push(parsed);
    }
    return out;
  } catch {
    return [];
  }
}

export async function saveCustomNameProfiles(profiles: CustomNameProfile[]): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [CUSTOM_NAME_PROFILES_KEY]: profiles.slice(0, 50) });
}

export async function ensureDefaultCustomNameProfile(): Promise<CustomNameProfile[]> {
  const existing = await loadCustomNameProfiles();
  if (typeof chrome === "undefined" || !chrome.storage?.local) return existing;
  try {
    const raw = await chrome.storage.local.get(CUSTOM_NAME_PROFILES_SEEDED_KEY);
    // eslint-disable-next-line security/detect-object-injection
    if (raw[CUSTOM_NAME_PROFILES_SEEDED_KEY] === true) {
      return existing;
    }
    if (existing.length > 0) {
      await chrome.storage.local.set({ [CUSTOM_NAME_PROFILES_SEEDED_KEY]: true });
      return existing;
    }
    const defaultProfile: CustomNameProfile = {
      id: "default-vip-watchlist",
      name: "Default Watchlist",
      mode: "always",
      schedule: null,
      entries: [],
      enabled: true,
    };
    const next = [defaultProfile];
    await chrome.storage.local.set({
      [CUSTOM_NAME_PROFILES_KEY]: next,
      [CUSTOM_NAME_PROFILES_SEEDED_KEY]: true,
    });
    return next;
  } catch {
    return existing;
  }
}

export async function loadProfileRunTimestamps(): Promise<Record<string, number>> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return {};
    const raw = await chrome.storage.local.get(CUSTOM_NAME_PROFILES_LASTRUN_KEY);
    // eslint-disable-next-line security/detect-object-injection
    const map = raw[CUSTOM_NAME_PROFILES_LASTRUN_KEY];
    return isRecord(map) ? (map as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export async function recordProfileRunTimestamps(profileIds: readonly string[], ts = Date.now()): Promise<void> {
  if (profileIds.length === 0 || typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    const existing = await loadProfileRunTimestamps();
    const next: Record<string, number> = { ...existing };
    for (const id of profileIds) {
      // eslint-disable-next-line security/detect-object-injection
      next[id] = ts;
    }
    await chrome.storage.local.set({ [CUSTOM_NAME_PROFILES_LASTRUN_KEY]: next });
  } catch {
    // Best effort
  }
}

export async function upsertCustomNameProfile(profile: CustomNameProfile): Promise<CustomNameProfile[]> {
  const valid = parseCustomNameProfile(profile);
  if (!valid) throw new Error("Invalid custom name profile.");
  const existing = await loadCustomNameProfiles();
  const idx = existing.findIndex((p) => p.id === valid.id);
  if (idx >= 0) {
    // eslint-disable-next-line security/detect-object-injection
    existing[idx] = valid;
  } else {
    existing.push(valid);
  }
  await saveCustomNameProfiles(existing);
  return existing;
}

export async function deleteCustomNameProfile(profileId: string): Promise<CustomNameProfile[]> {
  const next = (await loadCustomNameProfiles()).filter((p) => p.id !== profileId);
  await saveCustomNameProfiles(next);
  return next;
}

export function isScheduleActive(schedule: ProfileSchedule | null, now: Date, lastRunAtMs?: number): boolean {
  if (!schedule || !schedule.enabled) return true;
  if (schedule.daysOfWeek && schedule.daysOfWeek.length > 0 && !schedule.daysOfWeek.includes(now.getDay())) {
    return false;
  }
  const hour = now.getHours();
  if (schedule.startHour !== undefined && schedule.endHour !== undefined) {
    if (schedule.startHour <= schedule.endHour) {
      if (hour < schedule.startHour || hour >= schedule.endHour) return false;
    } else {
      // Overnight window (e.g. 22..6)
      if (hour < schedule.startHour && hour >= schedule.endHour) return false;
    }
  }
  if (
    typeof schedule.intervalMinutes === "number" &&
    schedule.intervalMinutes > 0 &&
    typeof lastRunAtMs === "number" &&
    Number.isFinite(lastRunAtMs) &&
    now.getTime() - lastRunAtMs < schedule.intervalMinutes * 60_000
  ) {
    return false;
  }
  return true;
}

function matchesTrigger(trigger: ProfileTrigger | undefined, ctx: ProfileEvaluationContext): boolean {
  if (!trigger) return false;
  let hasAnyCondition = false;
  if (trigger.urlPatterns && trigger.urlPatterns.length > 0) {
    hasAnyCondition = true;
    const urlLower = (ctx.url || "").toLowerCase();
    const matched = trigger.urlPatterns.some((pat) => {
      const p = pat.trim().toLowerCase();
      if (!p) return false;
      if (p.includes("*")) {
        const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
        // eslint-disable-next-line security/detect-non-literal-regexp
        return new RegExp(escaped, "i").test(urlLower);
      }
      return urlLower.includes(p);
    });
    if (!matched) return false;
  }
  if (trigger.documentKinds && trigger.documentKinds.length > 0) {
    hasAnyCondition = true;
    if (!ctx.documentKind || !trigger.documentKinds.includes(ctx.documentKind)) return false;
  }
  if (trigger.languages && trigger.languages.length > 0) {
    hasAnyCondition = true;
    const lang = (ctx.language || "").toLowerCase();
    if (!lang || !trigger.languages.some((l) => lang.startsWith(l.toLowerCase()))) return false;
  }
  return hasAnyCondition;
}

/**
 * Evaluate which custom profiles run for a scan, honoring explicit run-mode semantics
 * and producing transparent skipped summaries so profiles never silently widen or vanish.
 */
export function evaluateProfilesForScan(
  profiles: readonly CustomNameProfile[],
  ctx: ProfileEvaluationContext
): ProfileEvaluationResult {
  const now = ctx.now ?? new Date();
  const selected = new Set(ctx.selectedProfileIds ?? []);
  const activeProfiles: CustomNameProfile[] = [];
  const skipped: ProfileSkippedSummary[] = [];

  for (const profile of profiles) {
    if (!profile.enabled) {
      skipped.push({
        profileId: profile.id,
        profileName: profile.name,
        mode: profile.mode,
        reason: "disabled",
        summaryText: `Profile ${profile.name}: not run — disabled`,
      });
      continue;
    }
    const lastRunAt = ctx.lastRunByProfile ? new Map(Object.entries(ctx.lastRunByProfile)).get(profile.id) : undefined;
    if (!isScheduleActive(profile.schedule, now, lastRunAt)) {
      skipped.push({
        profileId: profile.id,
        profileName: profile.name,
        mode: profile.mode,
        reason: "outside-schedule",
        summaryText: `Profile ${profile.name}: not run — outside scheduled window`,
      });
      continue;
    }

    switch (profile.mode) {
      case "always":
        activeProfiles.push(profile);
        break;
      case "first":
        if (ctx.scanNumber <= 1) {
          activeProfiles.push(profile);
        } else {
          skipped.push({
            profileId: profile.id,
            profileName: profile.name,
            mode: profile.mode,
            reason: "first-scan-only",
            summaryText: `Profile ${profile.name}: not run — first scan only`,
          });
        }
        break;
      case "when-applicable":
        if (matchesTrigger(profile.trigger, ctx)) {
          activeProfiles.push(profile);
        } else {
          skipped.push({
            profileId: profile.id,
            profileName: profile.name,
            mode: profile.mode,
            reason: "not-applicable",
            summaryText: `Profile ${profile.name}: not run — condition not met`,
          });
        }
        break;
      case "only-if-selected":
        if (selected.has(profile.id)) {
          activeProfiles.push(profile);
        } else {
          skipped.push({
            profileId: profile.id,
            profileName: profile.name,
            mode: profile.mode,
            reason: "not-selected",
            summaryText: `Profile ${profile.name}: not run — not selected`,
          });
        }
        break;
    }
  }

  return { activeProfiles, skipped };
}

/**
 * Profiles a document-open prompt can offer: enabled, non-empty, and set to
 * run only when selected. Profiles in other run modes already have their own
 * rule (always / first scan / when applicable), so asking about them would
 * promise a choice the scan does not honor.
 */
export function selectableProfilesForDocumentPrompt(
  profiles: readonly CustomNameProfile[]
): CustomNameProfile[] {
  return profiles.filter(
    (p) => p.enabled && p.mode === "only-if-selected" && p.entries.length > 0
  );
}

/**
 * Resolve a document profile prompt answer to the ids the scan receives.
 * `choice === null` means the prompt was dismissed without choosing: the
 * scan proceeds with the fallback selection (the profile bar) instead of
 * blocking. An explicit empty choice means "no profile — default scan".
 * Ids that are not selectable are dropped so a stale answer cannot widen
 * the scan beyond what the prompt offered.
 */
export function resolveDocumentProfilePromptChoice(
  choice: readonly string[] | null,
  selectableIds: readonly string[],
  fallbackIds: readonly string[] = []
): string[] {
  const selectable = new Set(selectableIds);
  const source = choice ?? fallbackIds;
  return [...new Set(source.filter((id) => selectable.has(id)))];
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * First-pass detection of user-owned custom names & watchlist entries from active profiles.
 */
export function detectCustomProfileEntries(
  text: string,
  activeProfiles: readonly CustomNameProfile[]
): Array<RawMatch & { profileId: string; profileName: string; entryAction: "mask" | "review" }> {
  if (!text || activeProfiles.length === 0) return [];
  const results: Array<RawMatch & { profileId: string; profileName: string; entryAction: "mask" | "review" }> = [];
  const seenSpans = new Set<string>();

  for (const profile of activeProfiles) {
    for (const entry of profile.entries) {
      const val = entry.value.trim();
      if (val.length < 2) continue;
      // Unicode letter/digit boundaries prevent substring false positives inside larger words.
      // Whitespace inside the entry matches any whitespace run, like
      // Priority Items: a roster name split across inline elements is
      // "Maria\nGarcia" in scan text, and an exact-space match missed it.
      // Words must still match in order with only whitespace between.
      const escaped = val.split(/\s+/).map(escapeRegExpLiteral).join("\\s+");
      // eslint-disable-next-line security/detect-non-literal-regexp
      const re = new RegExp(`(?<![\\p{L}\\p{M}\\d])${escaped}(?![\\p{L}\\p{M}\\d])`, "giu");
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        const spanKey = `${start}:${end}`;
        if (!seenSpans.has(spanKey)) {
          seenSpans.add(spanKey);
          results.push({
            category: entry.type === "watchlist" ? "custom" : "possible_name",
            confidence: entry.action === "review" ? 0.65 : 0.92,
            value: m[0],
            start,
            end,
            entityType: entry.type === "watchlist" ? "custom_watchlist" : "custom_profile_name",
            profileId: profile.id,
            profileName: profile.name,
            entryAction: entry.action,
          });
        }
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }
  }

  return results;
}

/**
 * Add one finding's value to a custom profile (three-dot menu, "Add to
 * profile"). Pure: returns the updated profile list plus whether the value
 * was already there, so the UI can say so plainly instead of silently doing
 * nothing. Names become person entries; every other category becomes a
 * watchlist entry, which is how profile detection labels non-name values.
 * The profile's run mode still governs when it runs — adding a value never
 * widens a profile beyond the mode the user chose for it.
 */
export function addValueToProfile(
  profiles: readonly CustomNameProfile[],
  profileId: string,
  value: string,
  category: string
): { profiles: CustomNameProfile[]; added: boolean; profileName: string } {
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 120) {
    throw new Error("This value cannot be added to a profile (it must be 2–120 characters).");
  }
  const target = profiles.find((p) => p.id === profileId);
  if (!target) throw new Error("That profile no longer exists.");
  const already = target.entries.some(
    (e) => e.value.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase()
  );
  if (already) return { profiles: [...profiles], added: false, profileName: target.name };
  if (target.entries.length >= 500) {
    throw new Error(`Profile "${target.name}" already holds 500 entries, the local limit.`);
  }
  const entry: CustomNameEntry = {
    value: trimmed,
    type: category === "possible_name" ? "person" : "watchlist",
    action: "mask",
  };
  return {
    profiles: profiles.map((p) =>
      p.id === profileId ? { ...p, entries: [...p.entries, entry] } : p
    ),
    added: true,
    profileName: target.name,
  };
}
