// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { isRecord, type OwningBackend, type SupabasePairingState } from "./types.js";
import type {
  CoverageWarning,
  FindingCategory,
  ScanCoverageStatus,
  ScanMode,
  RedactionStyle,
  ClinicMode,
} from "./types.js";
import type { LanguageCode } from "./i18n.js";
import { normalizeOcrLanguageSelection } from "./ocrLanguages.js";
export type { FindingCategory, ScanMode, RedactionStyle, ClinicMode, LanguageCode, OwningBackend };

export type FontSizeScale = "default" | "medium" | "large" | "xlarge";
/** UI color theme. "system" follows the OS/browser prefers-color-scheme. */
export type ThemePreference = "system" | "light" | "dark";
export type SessionTimeoutOption = "never" | "5m" | "15m" | "30m";
export type NotificationPrivacyMode = "detailed" | "minimal";

export interface NotificationPreferences {
  /** When true, desktop/OS notifications are sent via chrome.notifications (optional permission). */
  systemEnabled: boolean;
  /** When true, in-page HUD toast popups appear on the active page. */
  toastEnabled: boolean;
  /** When true, the extension action icon updates with real-time finding badges and status flashes. */
  badgeEnabled: boolean;
  /** When true, audio and speech synthesis announcements accompany critical alerts. */
  soundEnabled: boolean;
  /** Trigger notification when sensitive findings are detected during page scans. */
  notifyCriticalFindings: boolean;
  /** Trigger notification when Paste Shield intercepts clipboard paste or sanitizes text. */
  notifyPasteInterception: boolean;
  /** Trigger notification on site protection mode change or enterprise policy updates. */
  notifyPolicyChanges: boolean;
  /** Trigger notification when Document Studio redaction is completed and verified. */
  notifyRedactionComplete: boolean;
  /**
   * "detailed": includes category breakdown & counts (e.g. "3 items: 2 email, 1 ssn").
   * "minimal": zero-knowledge generic alert (e.g. "3 sensitive items detected") without category disclosure.
   */
  privacyMode: NotificationPrivacyMode;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  systemEnabled: false,
  toastEnabled: true,
  badgeEnabled: true,
  soundEnabled: false,
  notifyCriticalFindings: true,
  notifyPasteInterception: true,
  notifyPolicyChanges: true,
  notifyRedactionComplete: true,
  privacyMode: "detailed",
};

export function isNotificationPrivacyMode(value: unknown): value is NotificationPrivacyMode {
  return value === "detailed" || value === "minimal";
}

export function normalizeNotificationPrefs(raw: unknown, legacySystemEnabled?: boolean): NotificationPreferences {
  const base = { ...DEFAULT_NOTIFICATION_PREFS };
  if (typeof legacySystemEnabled === "boolean") {
    base.systemEnabled = legacySystemEnabled;
  }
  if (!isRecord(raw)) return base;
  return {
    systemEnabled: typeof raw.systemEnabled === "boolean" ? raw.systemEnabled : base.systemEnabled,
    toastEnabled: typeof raw.toastEnabled === "boolean" ? raw.toastEnabled : base.toastEnabled,
    badgeEnabled: typeof raw.badgeEnabled === "boolean" ? raw.badgeEnabled : base.badgeEnabled,
    soundEnabled: typeof raw.soundEnabled === "boolean" ? raw.soundEnabled : base.soundEnabled,
    notifyCriticalFindings: typeof raw.notifyCriticalFindings === "boolean" ? raw.notifyCriticalFindings : base.notifyCriticalFindings,
    notifyPasteInterception: typeof raw.notifyPasteInterception === "boolean" ? raw.notifyPasteInterception : base.notifyPasteInterception,
    notifyPolicyChanges: typeof raw.notifyPolicyChanges === "boolean" ? raw.notifyPolicyChanges : base.notifyPolicyChanges,
    notifyRedactionComplete: typeof raw.notifyRedactionComplete === "boolean" ? raw.notifyRedactionComplete : base.notifyRedactionComplete,
    privacyMode: isNotificationPrivacyMode(raw.privacyMode) ? raw.privacyMode : base.privacyMode,
  };
}

/**
 * Paste-protection coverage mode.
 *
 * - "off": no proactive paste interception. Explicit scans/redaction still work.
 * - "this-tab": intercept pastes in tabs the user explicitly authorized
 *   (activeTab injection). This is the default and the only mode that needs no
 *   site access.
 * - "always-on": content scripts self-install on every visited http(s) page.
 *   Technically real only after the user grants optional site access; without
 *   the grant the UI must report "waiting for access", never "active".
 */
export type ProtectionMode = "off" | "this-tab" | "always-on";

export const PROTECTION_MODES: ProtectionMode[] = ["off", "this-tab", "always-on"];

export function isProtectionMode(value: unknown): value is ProtectionMode {
  return value === "off" || value === "this-tab" || value === "always-on";
}

export const ALL_CATEGORIES: FindingCategory[] = [
  "email",
  "phone",
  "ssn",
  "dob",
  "medical_record_number",
  "member_id",
  "npi",
  "dea",
  "mbi",
  "address",
  "payment_card",
  "secrets",
  "possible_name",
  "custom",
  "canadian_sin",
  "uk_nhs",
  "aadhaar",
  "pan_india",
  "australian_tfn",
  "cpf",
  "ip_address",
  "username",
  "bank_account",
  "financial",
  "government_id",
];

export type PresetId =
  | "custom"
  | "hipaa"
  | "pci"
  | "gdpr"
  | "developer"
  | "pipeda"
  | "uk_gdpr"
  | "india_dpdp"
  | "australia_privacy"
  | "brazil_lgpd";

export const PRESET_CATEGORIES: Record<Exclude<PresetId, "custom">, FindingCategory[]> = {
  hipaa: [
    "medical_record_number",
    "member_id",
    "npi",
    "dea",
    "mbi",
    "ssn",
    "dob",
    "address",
    "phone",
    "email",
    "possible_name",
    "ip_address",
    "government_id",
  ],
  pci: [
    "payment_card",
    "ssn",
    "address",
    "phone",
    "email",
  ],
  gdpr: [
    "email",
    "phone",
    "address",
    "ssn",
    "dob",
    "possible_name",
    "medical_record_number",
    "member_id",
    "ip_address",
    "username",
    "bank_account",
    "financial",
    "government_id",
  ],
  developer: [
    "secrets",
    "email",
    "phone",
    "ip_address",
    "username",
  ],
  pipeda: [
    "canadian_sin",
    "email",
    "phone",
    "address",
    "dob",
    "possible_name",
    "payment_card",
    "ip_address",
    "username",
    "bank_account",
  ],
  uk_gdpr: [
    "uk_nhs",
    "email",
    "phone",
    "address",
    "dob",
    "possible_name",
    "medical_record_number",
    "member_id",
    "payment_card",
    "ip_address",
    "username",
    "bank_account",
    "financial",
  ],
  india_dpdp: [
    "aadhaar",
    "pan_india",
    "email",
    "phone",
    "address",
    "dob",
    "possible_name",
    "payment_card",
    "ip_address",
    "username",
    "bank_account",
  ],
  australia_privacy: [
    "australian_tfn",
    "email",
    "phone",
    "address",
    "dob",
    "possible_name",
    "payment_card",
    "ip_address",
    "username",
    "bank_account",
  ],
  brazil_lgpd: [
    "cpf",
    "email",
    "phone",
    "address",
    "dob",
    "possible_name",
    "payment_card",
    "ip_address",
    "username",
    "bank_account",
  ],
};

export const PRESET_LABELS: Record<PresetId, string> = {
  custom: "Custom",
  hipaa: "HIPAA (Healthcare)",
  pci: "PCI DSS (Payments)",
  gdpr: "GDPR (EU Personal Data)",
  developer: "Developer (API keys & secrets)",
  pipeda: "PIPEDA (Canada Personal Data)",
  uk_gdpr: "UK GDPR / NHS (United Kingdom)",
  india_dpdp: "DPDP Act (India Privacy)",
  australia_privacy: "Privacy Act (Australia)",
  brazil_lgpd: "LGPD (Brazil Personal Data)",
};

export const CONSENT_VERSION = "1";

export interface Settings {
  mode: ScanMode;
  enabledCategories: FindingCategory[];
  /** Minimum confidence (0..1) a finding must meet to be surfaced, per category. 0 = show all. */
  confidenceThresholds: Record<FindingCategory, number>;
  /** Padding (px) added around applied masks to prevent edge leakage. */
  maskPadding: number;
  /** When true, applied masks show a short placeholder label (e.g. [SSN]) in white on the block. */
  maskPlaceholders: boolean;
  /** When true, inspects pasted text on input fields and alerts before sensitive data leaks. */
  pasteGuardEnabled: boolean;
  /**
   * Paste-protection coverage. The authority for whether interception runs;
   * `pasteGuardEnabled` is kept as a synced alias (false exactly when "off")
   * so stored preferences from older versions keep working.
   */
  protectionMode: ProtectionMode;
  /** Send Gate: scan full field on Enter/send/submit regardless of how text arrived. ON default, independent of Paste Shield. */
  sendGateEnabled: boolean;
  /** Max visible characters scanned per page before a graceful stop. */
  maxVisibleChars: number;
  /** Per-node character cap. */
  maxNodeChars: number;
  /** When true, registers right-click context menu options in the browser. */
  contextMenusEnabled: boolean;
  /** Allowlisted gateway origin, or null when cloud is fully disabled. */
  gatewayOrigin: string | null;
  /** True once the user has seen the local-first disclosure at least once. */
  disclosureAcknowledged: boolean;
  /** True once the user has seen the "verify your work" accuracy notice. */
  verificationNoticeAcknowledged: boolean;
  /** When true, a scan that finds sensitive data raises a Chrome notification (optional permission). */
  notificationsEnabled: boolean;
  /** Granular user preferences across alert channels, event triggers, and privacy modes. */
  notificationPrefs: NotificationPreferences;
  /** Human-readable label cached from the linked gateway account (never a secret). */
  accountLabel?: string;
  consentVersion: string;
  /** Selectable OCR recognition language code ('eng' | 'spa' | 'spa+eng'). */
  ocrLanguage: string;

  // New Global Settings:
  /** Active UI display language. */
  language: LanguageCode;
  /** Visual text scaling size for low-vision & accessibility. */
  fontSize: FontSizeScale;
  /** UI color theme: system (default), light, or dark. */
  theme: ThemePreference;
  /** High contrast display mode with strengthened borders and high visibility colors. */
  highContrast: boolean;
  /** Dyslexia-friendly text spacing (enhanced letter spacing and line height). */
  dyslexiaMode: boolean;
  /** Disables animations and sliding transitions for motion sensitivity. */
  reducedMotion: boolean;
  /** Web Speech API audio announcements for blind and screen-reader users. */
  speechAnnouncements: boolean;
  /** Extended verbose ARIA labels and accessibility descriptions. */
  ariaVerboseMode: boolean;
  /** Custom overlay color for visual masks. */
  maskColor: string;
  /** Automatically copy sanitized text after masks are applied. */
  autoCopySanitized: boolean;
  /** Inactivity session timeout for clearing sensitive in-memory state. */
  sessionTimeout: SessionTimeoutOption;
  /** Default redaction box style for Document Studio. */
  defaultRedactionStyle: RedactionStyle;
  /** Default text stamp label for Document Studio. */
  defaultStampText: string;
  /** When true, single-token possible_name findings are auto-selected for masking; default false (review-only). */
  autoMaskSingleNames: boolean;
  /** When true, lazy-loads the clinical/medical dictionary detector (A3 / D3); default false. */
  medicalDictionaryEnabled: boolean;
  /** Clinical specialty mode for medical phrase/drug demographic boosting; default "general". */
  clinicMode: ClinicMode;
  /** When true, unlocked local Priority Items participate in the first scan. */
  priorityItemsEnabled: boolean;
  /** Run the local names detector automatically on document upload. */
  alwaysScanNames: boolean;
  /** Run the local medical terminology detector automatically on document upload. */
  alwaysScanMedicalTerms: boolean;
  /**
   * Re-scan (and re-mask) on debounced back/hash/same-document navigation
   * when protection was active on the tab. ON by default: navigating away
   * and back must not silently leave sensitive content unmasked.
   */
  rescanOnNavigation: boolean;
  /**
   * True only when the user personally set rescanOnNavigation with the
   * settings toggle. Builds before the default flipped persisted the whole
   * settings blob on any save, so a stored `rescanOnNavigation: false`
   * cannot distinguish a deliberate opt-out from an untouched old default.
   * normalizeSettings therefore treats an unmarked false as untouched (and
   * migrates it on, once), while a marked false is a deliberate opt-out
   * that is always respected.
   */
  rescanOnNavigationExplicit: boolean;
  /** Long-document processing preference. */
  documentChunkMode: "full" | 20 | 40 | 60 | 80;
}

function defaultThresholds(): Record<FindingCategory, number> {
  const out = {} as Record<FindingCategory, number>;
  // eslint-disable-next-line security/detect-object-injection
  for (const c of ALL_CATEGORIES) out[c] = 0;
  return out;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: "local",
  enabledCategories: [
    "email",
    "phone",
    "ssn",
    "dob",
    "medical_record_number",
    "member_id",
    "npi",
    "dea",
    "mbi",
    "address",
    "payment_card",
    "secrets",
    "possible_name",
    "canadian_sin",
    "uk_nhs",
    "aadhaar",
    "pan_india",
    "australian_tfn",
    "cpf",
    "ip_address",
    "username",
    "bank_account",
    "financial",
    "government_id",
  ],
  confidenceThresholds: defaultThresholds(),
  maskPadding: 4,
  maskPlaceholders: false,
  pasteGuardEnabled: true,
  protectionMode: "this-tab",
  sendGateEnabled: true,
  contextMenusEnabled: true,
  maxVisibleChars: 250_000,
  maxNodeChars: 10_000,
  gatewayOrigin: null,
  disclosureAcknowledged: false,
  verificationNoticeAcknowledged: false,
  notificationsEnabled: false,
  notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS },
  consentVersion: CONSENT_VERSION,
  ocrLanguage: "eng",
  language: "en",
  fontSize: "default",
  theme: "system",
  highContrast: false,
  dyslexiaMode: false,
  reducedMotion: false,
  speechAnnouncements: false,
  ariaVerboseMode: false,
  maskColor: "#0f172a",
  autoCopySanitized: false,
  sessionTimeout: "never",
  defaultRedactionStyle: "blackout",
  defaultStampText: "[REDACTED]",
  autoMaskSingleNames: false,
  medicalDictionaryEnabled: false,
  clinicMode: "general",
  priorityItemsEnabled: false,
  alwaysScanNames: false,
  alwaysScanMedicalTerms: false,
  rescanOnNavigation: true,
  rescanOnNavigationExplicit: false,
  documentChunkMode: 20,
};

export function isCategory(value: unknown): value is FindingCategory {
  return typeof value === "string" && (ALL_CATEGORIES as string[]).includes(value);
}

const VALID_LANGUAGES = new Set<LanguageCode>(["en", "es", "fr", "de", "ja", "pt", "zh"]);
const VALID_FONT_SIZES = new Set<FontSizeScale>(["default", "medium", "large", "xlarge"]);
const VALID_THEMES = new Set<ThemePreference>(["system", "light", "dark"]);
const VALID_TIMEOUTS = new Set<SessionTimeoutOption>(["never", "5m", "15m", "30m"]);
const VALID_REDACTION_STYLES = new Set<RedactionStyle>(["blackout", "whiteout", "stamp"]);
const VALID_CLINIC_MODES = new Set<ClinicMode>(["general", "pediatrics", "obgyn", "geriatrics", "urology"]);

/** Coerce an unknown stored blob into a safe Settings value (fail closed). */
export function normalizeSettings(raw: unknown): Settings {
  const base = { ...DEFAULT_SETTINGS };
  if (!isRecord(raw)) return base;

  const mode = raw.mode === "cloud" ? "cloud" : "local";
  const enabledCategories = Array.isArray(raw.enabledCategories) && raw.enabledCategories.length > 0
    ? raw.enabledCategories.filter(isCategory)
    : base.enabledCategories;

  const confidenceThresholds = defaultThresholds();
  if (isRecord(raw.confidenceThresholds)) {
    for (const c of ALL_CATEGORIES) {
      // eslint-disable-next-line security/detect-object-injection
      const v = (raw.confidenceThresholds as Record<string, unknown>)[c];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) {
        // eslint-disable-next-line security/detect-object-injection
        confidenceThresholds[c] = v;
      }
    }
  }

  const maskPadding = typeof raw.maskPadding === "number" && Number.isFinite(raw.maskPadding) && raw.maskPadding >= 0 ? raw.maskPadding : base.maskPadding;
  const maskPlaceholders = raw.maskPlaceholders === true;
  // protectionMode is authoritative. Older installs stored only the boolean,
  // so an absent/invalid mode migrates from it: disabled -> "off", else the
  // default "this-tab". The boolean stays synced as an alias.
  const protectionMode = isProtectionMode(raw.protectionMode)
    ? raw.protectionMode
    : raw.pasteGuardEnabled === false
      ? "off"
      : base.protectionMode;
  const pasteGuardEnabled = protectionMode !== "off";
  const sendGateEnabled = raw.sendGateEnabled !== false;
  const contextMenusEnabled = typeof raw.contextMenusEnabled === "boolean" ? raw.contextMenusEnabled : base.contextMenusEnabled;
  const maxVisibleChars =
    typeof raw.maxVisibleChars === "number" && Number.isFinite(raw.maxVisibleChars) && raw.maxVisibleChars >= 100
      ? raw.maxVisibleChars
      : base.maxVisibleChars;
  const maxNodeChars =
    typeof raw.maxNodeChars === "number" && Number.isFinite(raw.maxNodeChars) && raw.maxNodeChars >= 10
      ? raw.maxNodeChars
      : base.maxNodeChars;
  const gatewayOrigin =
    typeof raw.gatewayOrigin === "string" && isAllowedGatewayOrigin(raw.gatewayOrigin) ? raw.gatewayOrigin : null;
  const consentVersion =
    typeof raw.consentVersion === "string" && raw.consentVersion.length > 0 ? raw.consentVersion : CONSENT_VERSION;
  const disclosureAcknowledged = raw.disclosureAcknowledged === true;
  const verificationNoticeAcknowledged = raw.verificationNoticeAcknowledged === true;
  const rawNotificationPrefs = isRecord(raw.notificationPrefs) ? raw.notificationPrefs : undefined;
  const legacyNotificationsEnabled = typeof raw.notificationsEnabled === "boolean" ? raw.notificationsEnabled : undefined;
  const notificationPrefs = normalizeNotificationPrefs(rawNotificationPrefs, legacyNotificationsEnabled);
  const notificationsEnabled = notificationPrefs.systemEnabled;
  const accountLabel =
    typeof raw.accountLabel === "string" && raw.accountLabel.length > 0 && raw.accountLabel.length <= 200
      ? raw.accountLabel
      : undefined;
  // Legacy bilingual "eng+spa" normalizes to Spanish-first "spa+eng".
  const ocrLanguage =
    (typeof raw.ocrLanguage === "string" ? normalizeOcrLanguageSelection(raw.ocrLanguage) : null) ??
    base.ocrLanguage;

  const language = typeof raw.language === "string" && VALID_LANGUAGES.has(raw.language as LanguageCode)
    ? (raw.language as LanguageCode)
    : base.language;

  const fontSize = typeof raw.fontSize === "string" && VALID_FONT_SIZES.has(raw.fontSize as FontSizeScale)
    ? (raw.fontSize as FontSizeScale)
    : base.fontSize;

  const theme = typeof raw.theme === "string" && VALID_THEMES.has(raw.theme as ThemePreference)
    ? (raw.theme as ThemePreference)
    : base.theme;

  const highContrast = raw.highContrast === true;
  const dyslexiaMode = raw.dyslexiaMode === true;
  const reducedMotion = raw.reducedMotion === true;
  const speechAnnouncements = raw.speechAnnouncements === true;
  const ariaVerboseMode = raw.ariaVerboseMode === true;

  const maskColor = typeof raw.maskColor === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.maskColor)
    ? raw.maskColor
    : base.maskColor;

  const autoCopySanitized = raw.autoCopySanitized === true;

  const sessionTimeout = typeof raw.sessionTimeout === "string" && VALID_TIMEOUTS.has(raw.sessionTimeout as SessionTimeoutOption)
    ? (raw.sessionTimeout as SessionTimeoutOption)
    : base.sessionTimeout;

  const defaultRedactionStyle = typeof raw.defaultRedactionStyle === "string" && VALID_REDACTION_STYLES.has(raw.defaultRedactionStyle as RedactionStyle)
    ? (raw.defaultRedactionStyle as RedactionStyle)
    : base.defaultRedactionStyle;

  const defaultStampText = typeof raw.defaultStampText === "string" && raw.defaultStampText.trim().length > 0 && raw.defaultStampText.length <= 50
    ? raw.defaultStampText.trim()
    : base.defaultStampText;
  const autoMaskSingleNames = raw.autoMaskSingleNames === true;
  const medicalDictionaryEnabled = raw.medicalDictionaryEnabled === true;
  const clinicMode: ClinicMode =
    typeof raw.clinicMode === "string" && VALID_CLINIC_MODES.has(raw.clinicMode as ClinicMode)
      ? (raw.clinicMode as ClinicMode)
      : base.clinicMode;
  const priorityItemsEnabled = raw.priorityItemsEnabled === true;
  const alwaysScanNames = raw.alwaysScanNames === true;
  const alwaysScanMedicalTerms = raw.alwaysScanMedicalTerms === true;
  // Migration (see rescanOnNavigationExplicit): only a marked, deliberate
  // opt-out stays off. A missing/garbage/unmarked value resolves to the
  // protective default (on), never to silently unmasked navigation.
  const rescanOnNavigationExplicit = raw.rescanOnNavigationExplicit === true;
  const rescanOnNavigation = !(rescanOnNavigationExplicit && raw.rescanOnNavigation === false);
  const documentChunkMode: Settings["documentChunkMode"] =
    raw.documentChunkMode === "full" || raw.documentChunkMode === 20 || raw.documentChunkMode === 40 || raw.documentChunkMode === 60 || raw.documentChunkMode === 80
      ? raw.documentChunkMode
      : base.documentChunkMode;

  return {
    mode,
    enabledCategories,
    confidenceThresholds,
    maskPadding,
    maskPlaceholders,
    pasteGuardEnabled,
    protectionMode,
    sendGateEnabled,
    contextMenusEnabled,
    maxVisibleChars,
    maxNodeChars,
    gatewayOrigin,
    consentVersion,
    disclosureAcknowledged,
    verificationNoticeAcknowledged,
    notificationsEnabled,
    notificationPrefs,
    ...(accountLabel !== undefined ? { accountLabel } : {}),
    ocrLanguage,
    language,
    fontSize,
    theme,
    highContrast,
    dyslexiaMode,
    reducedMotion,
    speechAnnouncements,
    ariaVerboseMode,
    maskColor,
    autoCopySanitized,
    sessionTimeout,
    defaultRedactionStyle,
    defaultStampText,
    autoMaskSingleNames,
    medicalDictionaryEnabled,
    clinicMode,
    priorityItemsEnabled,
    alwaysScanNames,
    alwaysScanMedicalTerms,
    rescanOnNavigation,
    rescanOnNavigationExplicit,
    documentChunkMode,
  };
}

export const SETTINGS_KEY = "settings";

export async function loadSettings(): Promise<Settings> {
  if (typeof chrome === "undefined" || !chrome?.storage?.local) {
    return { ...DEFAULT_SETTINGS };
  }
  const raw = await chrome.storage.local.get([
    SETTINGS_KEY,
    "governworld.device.pin",
  ]);
  // eslint-disable-next-line security/detect-object-injection
  const settings = normalizeSettings(raw[SETTINGS_KEY]);
  // Issue 45 / F-55: stored policy categories must never be trusted raw.
  // Re-verify through the enterprise path (managed storage, or the signed
  // envelope + enrollment + pinned key); anything present-but-unverifiable
  // fails closed to every category instead of silently narrowing coverage
  // (an empty stored array previously turned every category off).
  // Deliberate semantics, unchanged for a *verified* policy: a non-empty
  // enforced set is exact (it replaces user categories, as F-55 shipped);
  // an empty enforced set is "no mandate", never "disable everything", so
  // user categories stand. Floor/union semantics remain the deliberate
  // choice in resolveEffectiveProtection, not silently introduced here.
  // The legacy device pin has no verifier anywhere in the codebase, so its
  // mere presence is unverifiable policy state and fails closed too.
  if (raw["governworld.device.pin"] !== undefined && raw["governworld.device.pin"] !== null) {
    return { ...settings, enabledCategories: [...ALL_CATEGORIES] };
  }
  try {
    const ep = await import("./enterprisePolicy.js");
    const policy = await ep.loadEnterprisePolicy();
    if (policy.managed && !policy.valid) {
      return { ...settings, enabledCategories: [...ALL_CATEGORIES] };
    }
    if (policy.managed && policy.enforcedCategories.length > 0) {
      return { ...settings, enabledCategories: [...policy.enforcedCategories] };
    }
  } catch {
    // Verification unavailable while policy state may exist: fail closed
    // only if a stored policy envelope is actually present; a plain
    // consumer install with no policy keeps user settings.
    try {
      const probe = await chrome.storage.local.get("gw_applied_managed_policy");
      if (probe["gw_applied_managed_policy"] !== undefined && probe["gw_applied_managed_policy"] !== null) {
        return { ...settings, enabledCategories: [...ALL_CATEGORIES] };
      }
    } catch {
      return { ...settings, enabledCategories: [...ALL_CATEGORIES] };
    }
  }
  return settings;
}

/**
 * Persist settings under the active policy and return the *effective*
 * persisted value (H5). A policy-load error while managed state exists
 * refuses the save outright rather than persisting a weakening the admin
 * never approved; with no managed state, consumer settings persist as-is.
 */
export async function saveSettings(settings: Settings): Promise<Settings> {
  let enforced = settings;
  try {
    const ep = await import("./enterprisePolicy.js");
    const policy = await ep.loadEnterprisePolicy();
    if (policy?.managed) {
      const po = await import("./policyOwnership.js");
      enforced = po.applySettingsWithPolicy(settings, {}, policy).settings;
    }
  } catch {
    let managedKeys = false;
    try {
      const raw = await chrome.storage.local.get(["gw_applied_managed_policy", "gw_management_enrollment", PAIRING_STATE_KEY]);
      managedKeys = Object.values(raw).some((v) => v !== undefined && v !== null);
    } catch { managedKeys = true; }
    if (managedKeys) throw new Error("Settings were not saved: administrator policy could not be verified.");
  }
  const sanitized = { ...enforced, enabledCategories: enforced.enabledCategories.filter(isCategory) };
  if (typeof chrome !== "undefined" && chrome?.storage?.local) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: sanitized });
  }
  return sanitized;
}

export async function resetSettings(): Promise<Settings> {
  // H5: return what was actually persisted under policy, not the defaults
  // that were requested (a managed reset must not report itself unmanaged).
  return saveSettings({ ...DEFAULT_SETTINGS });
}

/**
 * Consent gate. Cloud scanning must be impossible unless the user has
 * explicitly opted in (mode === "cloud") AND a gateway origin is configured.
 * Local mode never produces a network request; callers must check this before
 * any transmission attempt.
 */
export function isCloudAllowed(settings: Settings): boolean {
  return settings.mode === "cloud" && settings.gatewayOrigin !== null;
}

/**
 * Origin must be an https origin with no path, query, or fragment. Any other
 * shape (http, javascript:, relative path, trailing path) is rejected so the
 * future cloud seam can never be pointed at a non-HTTPS or malformed target.
 */
export function isHttpsOrigin(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  if (!value.startsWith("https://")) return false;
  const rest = value.slice("https://".length);
  const authority = rest.split(/[/?#]/, 1)[0] ?? "";
  if (authority.length === 0) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.length > 0 &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

export const ALLOWED_GATEWAY_HOSTS = new Set([
  "api.governworld.acrlogic.com",
  "lkgcehdwasewwoieyoip.supabase.co",
]);

export function isAllowedGatewayOrigin(value: string): boolean {
  if (!isHttpsOrigin(value)) return false;
  try {
    const url = new URL(value);
    return url.port === "" && ALLOWED_GATEWAY_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export type PairingStatus = SupabasePairingState;

export interface PairingConflictState {
  detected: boolean;
  existing_backend: OwningBackend;
  incoming_backend: OwningBackend;
  reason?: string;
  detected_at?: string;
}

export interface PairingState {
  status: PairingStatus;
  seat_id: string | null;
  organisation_id: string | null;
  organisation_name: string | null;
  unlocked: boolean;
  session_ref: string | null;
  owning_backend: OwningBackend | null;
  conflict_state: PairingConflictState | null;
}

export const PAIRING_STATE_KEY = "gw_pairing_state";

export const DEFAULT_PAIRING_STATE: PairingState = {
  status: "local_only",
  seat_id: null,
  organisation_id: null,
  organisation_name: null,
  unlocked: false,
  session_ref: null,
  owning_backend: null,
  conflict_state: null,
};

function isPairingStatus(value: unknown): value is PairingStatus {
  return value === "local_only" || value === "redeeming" || value === "paired" || value === "paired_offline";
}

function isOwningBackend(value: unknown): value is OwningBackend {
  return value === "supabase" || value === "azure";
}

function boundedNonEmptyString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  return trimmed;
}

function normalizeConflictState(raw: unknown): PairingConflictState | null {
  if (!isRecord(raw) || raw.detected !== true) return null;
  if (!isOwningBackend(raw.existing_backend) || !isOwningBackend(raw.incoming_backend)) {
    return null;
  }
  const reason = boundedNonEmptyString(raw.reason, 500);
  const detectedAt = boundedNonEmptyString(raw.detected_at, 64);
  return {
    detected: true,
    existing_backend: raw.existing_backend,
    incoming_backend: raw.incoming_backend,
    ...(reason ? { reason } : {}),
    ...(detectedAt ? { detected_at: detectedAt } : {}),
  };
}

/**
 * Normalizes persisted pairing state (fail closed to `local_only` on invalid or
 * incomplete paired states). Never stores raw pairing codes or bearer tokens.
 */
export function normalizePairingState(raw: unknown): PairingState {
  if (!isRecord(raw) || !isPairingStatus(raw.status)) {
    return { ...DEFAULT_PAIRING_STATE };
  }

  const conflictState = normalizeConflictState(raw.conflict_state);

  if (raw.status === "local_only") {
    return {
      ...DEFAULT_PAIRING_STATE,
      conflict_state: conflictState,
    };
  }

  const seatId = boundedNonEmptyString(raw.seat_id, 128);
  const orgId = boundedNonEmptyString(raw.organisation_id, 128);
  const orgName = boundedNonEmptyString(raw.organisation_name, 200);
  const sessionRef = boundedNonEmptyString(raw.session_ref, 128);
  const owningBackend = isOwningBackend(raw.owning_backend) ? raw.owning_backend : null;
  const unlocked = raw.unlocked === true;

  if (raw.status === "paired" || raw.status === "paired_offline") {
    if (!seatId || !orgId || !owningBackend) {
      return { ...DEFAULT_PAIRING_STATE };
    }
  }

  return {
    status: raw.status,
    seat_id: seatId,
    organisation_id: orgId,
    organisation_name: orgName,
    unlocked,
    session_ref: sessionRef,
    owning_backend: owningBackend,
    conflict_state: conflictState,
  };
}

export async function loadPairingState(): Promise<PairingState> {
  if (typeof chrome === "undefined" || !chrome?.storage?.local) {
    return { ...DEFAULT_PAIRING_STATE };
  }
  try {
    const raw = await chrome.storage.local.get(PAIRING_STATE_KEY);
    // eslint-disable-next-line security/detect-object-injection
    return normalizePairingState(raw[PAIRING_STATE_KEY]);
  } catch {
    return { ...DEFAULT_PAIRING_STATE };
  }
}

export async function savePairingState(state: unknown): Promise<PairingState> {
  const normalized = normalizePairingState(state);
  if (typeof chrome !== "undefined" && chrome?.storage?.local) {
    await chrome.storage.local.set({ [PAIRING_STATE_KEY]: normalized });
  }
  return normalized;
}

export async function clearPairingState(): Promise<void> {
  if (typeof chrome !== "undefined" && chrome?.storage?.local) {
    await chrome.storage.local.remove(PAIRING_STATE_KEY);
  }
}

export function isCategoryEnabled(settings: Settings, category: FindingCategory): boolean {
  return settings.enabledCategories.includes(category);
}

/** A finding surfaces only when its confidence meets the per-category threshold. */
export function meetsThreshold(settings: Settings, category: FindingCategory, confidence: number): boolean {
  // eslint-disable-next-line security/detect-object-injection
  return confidence >= (settings.confidenceThresholds[category] ?? 0);
}

export interface CoverageReduction {
  reduced: boolean;
  /** Categories in ALL_CATEGORIES that are not enabled. */
  disabledCategories: FindingCategory[];
  /** Categories whose confidence threshold is raised above 0 (0 = show all). */
  raisedThresholds: FindingCategory[];
}

/** Minimal settings shape needed to judge whether coverage is reduced. */
export interface CoverageReductionSettings {
  enabledCategories: FindingCategory[];
  confidenceThresholds?: Record<FindingCategory, number>;
}

/**
 * Reports whether checking is reduced below the full category set, and why.
 * Coverage must never be reported as "Full" when reduced is true: a disabled
 * category or raised threshold means a whole class of data is not checked.
 */
export function coverageIsReduced(settings: CoverageReductionSettings): CoverageReduction {
  const disabledCategories: FindingCategory[] = [];
  const raisedThresholds: FindingCategory[] = [];
  for (const c of ALL_CATEGORIES) {
    // "custom" is the user's own patterns, not a built-in detector class:
    // default settings omit it, and its absence is not reduced checking.
    // Counting it would make every default scan report partial coverage.
    if (c === "custom") continue;
    if (!settings.enabledCategories.includes(c)) disabledCategories.push(c);
    // eslint-disable-next-line security/detect-object-injection
    const t = settings.confidenceThresholds?.[c] ?? 0;
    if (typeof t === "number" && Number.isFinite(t) && t > 0) raisedThresholds.push(c);
  }
  return {
    reduced: disabledCategories.length > 0 || raisedThresholds.length > 0,
    disabledCategories,
    raisedThresholds,
  };
}

/**
 * Re-judge a stored scan verdict against the CURRENT settings.
 *
 * A scan run while every category was on stores FULLY_SCANNED /
 * NO_SENSITIVE_DATA_DETECTED. If the user then disables a category or raises
 * a threshold, replaying that stored verdict verbatim claims Full coverage
 * while a whole class of data is no longer checked. Downgrade to
 * PARTIALLY_SCANNED and name the unchecked categories in a category_off
 * warning, without needing a rescan. A verdict that is already partial (or
 * worse) keeps its status; the warning is refreshed so it names the
 * categories unchecked under the current settings. When checking is not
 * reduced the stored verdict and warnings pass through unchanged — a scan
 * that ran with a category off stays Partial even after re-enabling, because
 * that scan really did not check it.
 */
export function downgradeCoverageForReducedChecking(
  coverageStatus: ScanCoverageStatus | undefined,
  coverageWarnings: CoverageWarning[] | undefined,
  settings: CoverageReductionSettings
): { coverageStatus: ScanCoverageStatus | undefined; coverageWarnings: CoverageWarning[] | undefined } {
  const reduction = coverageIsReduced(settings);
  if (!reduction.reduced || coverageStatus === undefined) {
    return { coverageStatus, coverageWarnings };
  }
  const detail = [...reduction.disabledCategories, ...reduction.raisedThresholds].join(", ");
  const others = (coverageWarnings ?? []).filter((w) => w.cause !== "category_off");
  const warnings: CoverageWarning[] = [
    ...others,
    {
      cause: "category_off",
      count: reduction.disabledCategories.length + reduction.raisedThresholds.length,
      detail: detail.slice(0, 512),
    },
  ];
  const downgraded =
    coverageStatus === "FULLY_SCANNED" || coverageStatus === "NO_SENSITIVE_DATA_DETECTED"
      ? "PARTIALLY_SCANNED"
      : coverageStatus;
  return { coverageStatus: downgraded, coverageWarnings: warnings };
}
