# Chrome Web Store Listing — GovernWorld Data Authority

> **Last Updated:** 2026-12-12  
> **Extension Name:** GovernWorld Data Authority  
> **Extension Version:** 0.6.0 (release in preparation; live store build v0.5.1)  
> **Target Manifest Version:** Manifest V3  
> **Status:** Live on the Chrome Web Store (v0.5.1); v0.6.0 prepared on `main`, GitHub release and store upload on hold pending final release checks — https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan

---

## 1. Store Listing Details

### Product Details
- **Name:** GovernWorld Data Authority
- **Summary (up to 132 chars):** Local-first PII/PHI detection and redaction for pages and documents. On-device processing keeps your data private.
- **Category:** Productivity / Privacy & Security
- **Language:** English (United States)

### Detailed Description
**GovernWorld Data Authority** finds sensitive values in the visible text of the page you are viewing and in the PDF, image, and Word files you open, then lets you redact or mask them directly on your device:

- **Scan on demand.** Nothing scans automatically. Open the popup or side panel and press **Scan this page** to analyze the visible text of the current tab.
- **Local only — enforced.** Scanning, detection, OCR, and redaction all run on your device in standalone local mode with zero network requests for page or document inspection. Your page text and documents never leave your device, and the local pipeline has no network path at all. Optional workspace billing linking contacts GovernWorld for subscription metadata only.
- **Review, then act.** Findings are listed with masked previews (for example, `phone: ***-***-1234`). Masks paint when a scan completes, anything left visible for review is labelled with the reason, and slow or hanging iframes end in honestly reported partial coverage.
- **Priority items, client profiles, focused scans.** An encrypted on-device vault holds values you choose to watch for, named client profiles apply on top of regular detection (opening a document prompts for which profile to use), and **Scan for Names** / **Scan for Medical Terms** run focused second passes on pages and documents.
- **Custom editing: cover anything.** Draw cover boxes over anything on the page — a picture, a name, a chart — then Apply. Covers live only in memory for that page; nothing is saved or remembered, and reload or close removes them.
- **Guard that survives reload.** In this-tab mode the paste/submit guard re-arms after page reload/navigation, and sign-in pages say plainly that your email is allowed there while other sensitive data is still blocked.
- **Temporary page masks.** Masks are an on-screen overlay only. They do not change or store anything on the website you are viewing.
- **Preset policies.** 10 compliance presets — Custom, HIPAA, PCI DSS, GDPR, PIPEDA, UK GDPR / NHS, India DPDP, Australia Privacy, Brazil LGPD, and Developer (API keys & secrets) — auto-select the categories they cover across 24 detection categories.
- **Plain-Language Rule Builder.** One-screen clause-row rule builder with live plain-language sentence echo, live will-catch / will-not-catch preview examples, one-step exact-value templates, draft-before-activation discipline, and an optional read-only Advanced pattern disclosure.
- **Document Processing & Offline OCR.** Open a PDF, image, or Word document, run offline English (`eng`), Spanish (`spa`), or bilingual Spanish-first (`spa+eng`) OCR from bundled traineddata (lazy-loaded locally with zero CDN fetches), review detected values, and download a flattened, pixel-verified redacted copy (`…-redacted.pdf`) backed by durable IndexedDB recovery: a waiting banner shows copies saved on-device until download completion is confirmed or you discard them (flagged after 7 days, never auto-deleted).
- **Dedicated Instructions & Deep Links.** Comprehensive documentation with contextual in-app guidance jumping straight to relevant instruction cards.
- **Three-dot findings menu.** Every finding has a menu: **Add to profile** puts the value in a client profile you choose, and **Never block** creates a local exception (this page or everywhere, exact value or category) with a required justification. Exact values are stored only as SHA-256 hashes with a masked preview, rules stay on your device, and excepted items are disclosed in counts, never counted as protected.
- **Document sandbox passcode lock.** Documents you stage for redaction are encrypted at rest (AES-256-GCM) under a passcode you set on first upload, with two security questions. The sandbox locks after 5 minutes idle or when the browser closes.
- **Honest coverage states.** If a detection category is off, coverage reports Partial with the reason named, and pasting or submitting a value in a disabled category asks first instead of passing silently. If the extension cannot see the current tab, the popup says so and tells you exactly what to click.
- **Signed audit export.** Every scan, mask, document, and preset change is recorded as a metadata-only audit entry, and exported logs are ECDSA-signed so an edit to an export is detectable. The signature proves the export was produced by this extension and has not been altered since; it does not prove the log is a complete history.

---

## 2. Permissions Justification

Every permission declared in `manifest.json` is strictly required for core local functionality:

| Permission | Category / Justification |
| :--- | :--- |
| `activeTab` | Required to access and scan the active tab's visible text solely upon direct user action (clicking "Scan this page"). |
| `scripting` | Required to inject the local scanning script and display non-destructive masking overlays in the active tab upon user request. |
| `storage` | Required to store user configuration, custom redaction rules, preset selections, and local signed audit records on the device. |
| `downloads` | Required to save locally flattened and redacted document files (PDFs/images) directly to the user's download directory. |
| `offscreen` | Required to execute CPU-intensive local OCR extraction (Tesseract.js) and PDF canvas rendering in an isolated offscreen context without stalling UI responsiveness. |
| `sidePanel` | Required to provide a persistent side panel interface (`Alt+Shift+P`) for document scanning, live wizard rule creation, and in-depth instruction viewing. |
| `contextMenus` | Required to add context menu entries — "Open GovernWorld Side Panel", "Scan page for sensitive data", "Redact selection to clipboard", and "Mask selected text" — so users can open the workspace or trigger user-initiated actions directly from a right-click. The selection/page scan entries are created only while the setting is enabled and are removed when it is disabled, and each runs the existing click-to-scan path with on-screen confirmation. |
| `alarms` | Periodic lightweight status checks and policy synchronization when paired in MANAGE mode, plus a daily on-device sweep reconciling redacted copies waiting for download. The standalone LOCAL-mode sweep makes zero network requests. |
| `notifications` *(optional)* | Requested only if the user explicitly opts into a desktop notification when a scan finds sensitive data. |
| `http://*/*`, `https://*/*` *(optional host access)* | Requested only if the user explicitly switches Always-On Paste Shield on The default this-tab mode needs no site access, and revoking the grant stops those optional flows cleanly. |

### Host Permissions Justification
- **Pinned Supabase pairing origin:** Declared in `host_permissions` as the pinned 8-digit Supabase pairing origin (replacing the removed coordinator endpoint); completely inactive with zero network requests in this standalone local-only submission while the policy-signing key remains unconfigured (fail-closed default), and zero broad or wildcard install-time site access is declared.
- **Runtime site access (`http://*/*`, `https://*/*` via `optional_host_permissions`):** Granted only if the user explicitly enables Always-On Paste Shield across websites.

---

## 3. Privacy & Data Use Disclosures (Three-Way Alignment)

- **Single Purpose:** Provide local-first detection and redaction of sensitive data in web pages and local files.
- **Remote Code:** The extension does NOT execute remote code or download scripts dynamically. All scripts and WebAssembly modules are bundled locally within the extension.
- **Data Collection:** This local-only build makes zero background network requests and collects **NO user data, NO page content, and NO document bytes**. Your page text and documents never leave your device.

### Data Use Disclosure Table

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
| :--- | :--- | :--- | :--- | :--- |
| Website content / page text | No | Never (page text and documents never leave this device) | Local detection & redaction only | No |
| Personally identifiable info / Health info / Financial info (scanned content) | No | Never | Local on-device detection & redaction | No |
| Web history / browsing activity | No | Never | N/A | No |
| Optional billing / gateway account link | When explicitly linked | Gateway auth / license tier metadata | Account status verification, Stripe Checkout (`https://checkout.stripe.com`), and Stripe Customer Portal (`https://billing.stripe.com`) opened in a browser tab | User-configured gateway and Stripe (no page content or document bytes) |

**Data Use Certification:**
- Data is NOT sold to third parties.
- Data is NOT used or transferred for purposes unrelated to the extension's single purpose.
- Data is NOT used for creditworthiness or lending purposes.

In accordance with Chrome Web Store Developer Program Policies (Limited Use and Data Minimization requirements):

1. **Manifest Alignment:** Install-time `host_permissions` contains only the pinned Supabase pairing origin declared in the extension manifest (inactive with zero traffic in this local-only build) and zero install-time site access to web pages. `activeTab` grants ephemeral page access solely upon explicit user interaction, and `http://*/*` + `https://*/*` remain optional runtime grants for always-on paste coverage. All code and WebAssembly binaries (pdf.js, Tesseract.js) are strictly bundled locally within the extension.
2. **Developer Dashboard Privacy Practices:** 
   - **Local Page & Document Processing:** Not collected, not transmitted. Executed locally on-device without cloud transmission.
   - **Optional Account / Billing Integration:** Disabled by default. When explicitly linked by an organization administrator, the API key is held solely in session storage (`chrome.storage.session`) to query plan metadata (`starter` 7 seats, `growth` 20 seats, `enterprise` 50 seats), start Stripe Checkout (`https://checkout.stripe.com`) with validated HTTPS return URLs targeting the ACR LOGIC Extension Manager web console (`https://acrlogic.com/browser-extension-manager/dashboard/billing/...`), or open the Stripe Customer Portal (`https://billing.stripe.com`) in a normal browser tab. No scanned text, PII/PHI, or document bytes are ever included. In `MANAGE` mode, if an organization's subscription lapses (`HTTP 402`), background cloud sync pauses while previously enforced policies stay locked locally until the user explicitly triggers a subscription recovery check (`checkSubscriptionRecovery`).
   - **Community rule packs:** Removed from the extension (2026-12-12 decision). No pack retrieval, no feed origins, no community fetch of any kind; custom patterns stay local-only unless the user expressly uses the separate, workspace-authorized Share Rule submission (screened locally, fail-closed); no rule is retrieved back as a pack.
   - **Audit Logs:** Stored locally in browser storage with ECDSA digital signature and SHA-256 hash chaining; exported only when the user explicitly clicks "Export Audit Log". On a paired install the log cannot be deleted locally; "Send audit log to administrator" downloads the signed export for the user to attach to an email — nothing is sent automatically.
3. **Hosted Privacy Policy Alignment:** Matches `PRIVACY.md` and the hosted notice at `https://governworld.acrlogic.com/chrome-extension-privacy`. Packaged as `privacy.html` in the extension.

---

## 4. Version History

- **0.6.0 (in preparation on `main`, not yet published):** priority-items vault and client profiles, Scan for Names / Scan for Medical Terms (pages and documents), long-document page windows with pre-export "I understand" verification, input guard re-arming after reload/navigation, sensitive-autofill quarantine (raw fill removed from the field until sanitize/keep-unchanged/cancel, not warn-only), persistent Add & Mask name promotions and labelled full-name detection, priority/medical detection inside documents with truthful chunk-window output, redacted-download waiting banner with until-confirmed-download retention and Resume/Delete/Export on return, bounded iframe scan barrier with honest partial coverage, masks painting on scan completion with left-visible reasons and per-scan counts, manual live redaction (custom editing, page-lifetime only), document profile prompt, plain sign-in indicator, visible Logic Wizard entry, instruction flow diagrams, medical finding labels/merging, paired audit delete-lock with send-to-admin export, plain-language managed-mode messages, three-dot findings menu (Add to profile / Never block with hashed local rules), document sandbox passcode lock with AES-256-GCM encryption at rest, category-off Partial disclosure with paste/submit intercept, invisible-tab pin guidance, Spanish compound surnames as one finding, frame-coverage and mask/finding parity honesty, JWT-verified admin/billing endpoints and heartbeat nonce, and documentation/privacy/legal currency. GitHub release and store upload are on hold pending final release checks; the live store build remains v0.5.1.

- **0.5.1 (2026-11-30 / 2026-12-06):** Chrome Web Store MV3 remote-code hardening (`Blue Argon` fix), Stripe Billing integration, and 9-item Platform, Detection & UX Upgrade:
  - **Item 1 (Durable Redacted Downloads):** Write-then-download architecture storing a separate durable redacted copy in IndexedDB and metadata in `chrome.storage.local`, top-level `chrome.downloads.onChanged` completion cleanup with `saveAs` grace reconciliation and fallback download confirmation (preserving `#doc-workspace` and the staged original for in-app undo and re-redaction until explicit "Start Over"), offscreen Blob URL bridge for >2 MB files, startup reconciliation, and a waiting/retry/cancel/discard UI banner.
  - **Item 2 (Name Detection, Scan for Names & Custom Profiles):** Awaited name-dictionary readiness gate (`CONTENT_GET_NAME_DICTIONARIES` with non-blocking MV3 popup/sidepanel listeners) and loud failure indicator, blocklisted Tier-1/2/3 bare-name detection, DOM table-cell label association (same row & cell below) surfaced and promotable in "Scan for Names" (`Add & Mask`), Document Studio parity for custom profiles, columnar text tables, and "Scan for Names", and local-only custom name/watchlist profiles with a seeded default watchlist profile, per-profile enable toggles, explicit run modes (`always`, `first`, `when-applicable`, `only-if-selected`), and day/hour/interval schedule controls.
  - **Items 3 & 7 (Login-Aware & Autofill-Aware Input Guard):** Scored multi-signal login form classifier (visible password anchor, excluding `new-password`/signup forms), narrow lone-email allowance with visible in-page indicator + badge + origin/count-only local audit, and three-layer autofill detection (invisible `:autofill` `animationstart`, delegated `input`/`change` keystroke value-diffing, and capture-phase `focus`/`blur`/`submit` zero-escape gate).
  - **Item 4 (Decluttered Protection Tab):** Compact single-line status/coverage summary bar on the Protection tab with secondary sections (`#quick-tools`, `#tab-scan-status`, and `#protection-howto-card`) moved cleanly out of `#tab-protection` into dedicated Settings views synced across popup and side panel.
  - **Item 5 (Plain-Language Rule Builder):** Replaced the 4-step regex wizard UI with a one-screen clause-row builder (explicit 8-clause cap), live sentence echo, non-echoing static preview corpus + `±120`-character `AND` cue window matching the runner, live will-catch/won't-catch preview with highlighted spans, one-step exact-value templates, draft-by-default rules, and a collapsed read-only Advanced pattern view.
  - **Item 6 (Cross-Origin Iframe Scanning & Honest Coverage):** Multi-frame `allFrames: true` injection with `matchOriginAsFallback: true`, session-persisted `frameId`/`documentId` map, non-deadlocking async `frameId`-addressed subframe dispatch with completion barrier (`SUBFRAME_SCAN_TIMEOUT_MS`), coverage reconciliation from `BLOCKED_BY_BROWSER_SECURITY` / `PARTIALLY_SCANNED` to `FULLY_SCANNED` once all frames report, 1×1 tracking-frame guard, and per-frame skip classification (`cross-origin-no-permission`, `sandboxed-no-same-origin`, `about-blank-or-srcdoc`).
  - **Item 8 (Signed Community Rule Packs Pipeline — historical, removed in 0.6.0; see "Community rule packs" above):** Synchronous user-gesture `chrome.permissions.request` for feed HTTPS origins plus pre-fetch `chrome.permissions.contains` enforcement, verify-before-parse signed manifest verification, wire-level size-capped HTTPS fetch (256 KiB manifest / 512 KiB pack), SHA-256 hash binding, monotonic version/seq anti-rollback, signed revocation list, root-authenticated key rotation, offline expiry stop condition, and daily `chrome.alarms` sync for opt-in pinned feeds (fail-closed by default when unconfigured).
  - **Item 9 (Bundled Spanish OCR Traineddata):** Vendored standard Tesseract 4.0.0 `spa.traineddata.gz` alongside `eng.traineddata.gz`, lazy-loaded on selection with single-pass bilingual Spanish-first `spa+eng`, single source of truth in `src/shared/ocrLanguages.ts` and validated in `src/shared/settings.ts` (unsupported codes stripped), and fail-closed rejection (never silent English fallback).
  - Hardened admin-initiated Stripe billing in `src/shared/billing.ts`, `src/service-worker/index.ts`, and `src/service-worker/policySyncService.ts`: added Starter (7 seats), Growth (20 seats), and Enterprise (50 seats) tier selection, validated Stripe Billing Portal deep-linking (`https://billing.stripe.com`), linked Stripe Checkout/Portal return URLs and console links to the ACR LOGIC Extension Manager web app (`https://acrlogic.com/browser-extension-manager/dashboard/billing/...`), and added explicit user-triggered `checkSubscriptionRecovery()` recovery from `HTTP 402` lapsed continuity while keeping automatic background sync zero-egress in standalone `LOCAL` and lapsed `MANAGE` states.
  - Stripped bundled `tesseract.js` CDN fallback URLs (`cdn.jsdelivr.net`), `Blob`/`importScripts` wrapper (`spawnWorker.js`), and Webpack `new Function("return this")()` shim at build time (`scripts/lib/esbuild-plugins.mjs`, `build.mjs`, `scripts/build-firefox.mjs`, `scripts/build-safari.mjs`), enforcing extension-origin asset URLs only.
  - Extended built-artifact and release-zip verification (`tests/ocr-offline-assets.test.ts`, `scripts/verify-release-zip.mjs`) to fail on any CDN host string, remote `<script>`, or unguarded dynamic worker loader.
- **0.5.0 (2026-11-28):** UI consolidation, telemetry isolation architecture, 8-digit Supabase pairing client scaffolding, and MV3 reliability release (submitted as standalone local-only).
  - Consolidated account & settings navigation and added a non-bypassable consent gate (`#pairing-consent-dialog`).
  - Replaced the removed coordinator flow with the 8-digit Supabase pairing client targeting the pinned Supabase pairing origin declared in the extension manifest and added isolated telemetry schema validation (`telemetry-worker.js`), keeping signed policy enforcement fail-closed and inactive while no production signing key is configured.
  - Hardened Manifest V3 service-worker user-gesture preservation for optional notification permission requests, single-flight offscreen document creation locking, batched overlay rendering, and context-menu feedback + side panel triggers.
- **0.4.0 (2026-11-19):** UI/UX redesign and structured name enrichment release.
  - Shipped popup and sidepanel UI/UX redesign with circular Profile Avatar Popover, honest live protection status strips, first-run onboarding card, and full 7-language parity.
  - Added census-backed structured name parsing and enrichment (`Finding.parsedName`) across detection and exports.
  - Resolved CodeQL alerts and updated dependencies cleanly.
- **0.3.0 (2026-11-09):** Local fail-closed enterprise policy schema & Ed25519 verification scaffolding, 3-tier setting ownership, and local audit protections.
- **0.2.0 (2026-11-08):** Explainable compliance scoring, AI leakage prevention, and clinical SOAP intelligence release.
  - Implemented the GovernWorld Explainable Compliance Scorecard (0–100 Risk Formula v1) with deterministic factors: Base Sensitivity, Destination Risk, Action Risk, Volume Risk, and Confidence Modifier.
  - Added HIPAA Combination Rules (e.g. `Patient Name + DOB`, `Patient Name + MRN`, `MRN + DOB + Diagnosis`, and `Complete Patient Profile`).
  - Added Secret Weapon AI Leakage Rule: automatically escalates to CRITICAL (100) and blocks PHI clipboard paste/prompt disclosure to external AI services (`chatgpt.com`, `claude.ai`, `gemini.google.com`, `perplexity.ai`, `deepseek.com`, etc.).
  - Implemented 8-Layer PHI Evidence Graph covering structured clinical identifiers (MRN with brackets/parentheticals, encounter dates, service dates, admission dates), medical vocabulary density, ICD-10 codes, labeled diagnoses (PMH, allergies), top 150+ prescription medications & dosages (`Lisinopril 10 mg daily`, `Metformin 500 mg BID`), physician credentials (`MD`, `DO`, `NP`, `PA`, `RN`, `PhD`), and healthcare portal domains.
  - Added Policy Studio for granular URL governance: full website access blocking, quick policy templates, custom category scopes, and shadow DOM barrier screens.
  - Enhanced target tab resolution and isolated internal extension URLs from DOM text extraction.
  - Interactive compliance scorecards in Page Scan results, Document Studio, and Full-Screen Review.
- **0.1.1 (2026-10-30):** Hardened privacy and compliance release.
  - Implemented cryptographic SHA-256 hash chaining for the audit log, with independent CLI verification tool (`scripts/verify-audit.mjs`).
  - Added fail-closed audit enforcement for protected document redaction and clipboard release.
  - Enforced strict session storage isolation (`chrome.storage.session` accessible only to trusted contexts).
  - Sanitized shadow-root injection in Paste Shield (100% innerHTML-free).
  - Added drag-and-drop file inspection to Paste Shield.
  - Added Firefox AMO `data_collection_permissions` declaration (`"required": ["none"]`).
  - Updated dependencies to `pdfjs-dist@6.4.299`.
- **0.1.0 (2026-09-27):** Initial release featuring local-first detection engine,
  document scanning & redaction, interactive Redaction Wizard, 10-part instruction
  suite with deep linking, zero host permissions, and locked API-ready cloud
  integration boundary.

  GovernWorld is released under **Business Source License 1.1 (BSL 1.1)**
  (transitions to Apache License 2.0 on November 13, 2030). It is
  source-available and is *not* an OSI-approved open-source licence, so this
  listing describes it as free for non-commercial use rather than as open
  source. The third-party libraries it builds on (pdf.js, Tesseract,
  tesseract.js, pdf-lib, and mammoth) are separately licensed under
  Apache-2.0, MIT, and BSD-2-Clause and are credited in the extension's About
  page.

---

Last verified on: December 12, 2026
