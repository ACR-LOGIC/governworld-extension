# GovernWorld Data Authority — Store Description

Listing copy for the Chrome Web Store listing (prepared for v0.7.0; live store build v0.6.0, published December 21, 2026 — v0.7.0 publishing held pending verification):
https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan
Uses synthetic examples only. Keep this file in sync with the store listing.

## Short summary

Find and redact sensitive values (phone numbers, email addresses, payment
card numbers, API keys and secrets, and other identifiers) in the page you are
viewing and the documents you open — processed locally on your device.

## Full description

**Why is this free?**

I'm Andres Chavez Ramirez, founder of ACR LOGIC. GovernWorld is a data governance and enforcement platform — not just this extension. There are three tiers, and I want them clear:

1. This extension, free for single users. Local-first, no account, no hidden servers, no tracking. You verify it works on your own machine, with your own data.
2. Paid seats, extension only. Small teams that want visibility pay per seat. That tier does not track employees or their history.
3. The GovernWorld ecosystem. The bigger project — endpoint, proxy, APIs, connectors, agents, and tools, with this extension as one checkpoint. That is where GovernWorld is going — built with hospitals, law firms, government agencies, and large enterprises in mind.

I made the extension free for credibility and validation. It is the fastest way to get GovernWorld out there: test it, see it work, see a small part of the bigger project hold on your own machine before anyone trusts the full system.

**GovernWorld Data Authority** finds sensitive values in the visible text of the
page you are viewing and in the PDF, image, and Word files you open, then lets
you cover them up:

- **Scan on demand.** Nothing scans automatically. Open the popup and press
  **Scan this page** to analyze the visible text of the current tab.
- **Paste Shield & Send Gate.** Paste Shield guards text you paste into chats,
  forms, and message composers: **Off** (paste checks off only), **This tab**
  (tabs you explicitly authorize — the default, needs no site access), or
  **Always on** (every site you visit, only after you grant site access at
  runtime; revoking access stops it). **Send Gate** (on by default, its own
  toggle) separately scans the full field when you press Enter, Send, or
  submit — typed, pasted, dictated, pre-written, or autofilled — before it
  leaves, even with Paste Shield Off. Nothing is flagged while you type.
  In this-tab mode the guard re-arms after page reload/navigation, and
  sign-in pages say plainly that your email is allowed there while other
  sensitive data is still blocked.
- **Field tags & mismatches.** When a field's hidden label, placeholder, or
  autocomplete type declares what belongs there (for example a Name field),
  the value is protected under that declared category even if it does not
  look like one. Mismatches are flagged yellow at the top of the findings,
  selected by default, with a plain explanation — deselect to uncover. The
  full content scan still runs on top; field tags only add coverage.
- **Local only — enforced.** Scanning, detection, OCR, and redaction all run
  on your device in standalone `LOCAL` mode with zero network connections. Your
  page text and documents never leave your device, and the local pipeline has no
  network path at all. Optional organizational pairing (`MANAGE` mode via
  single-entry Office Manager Coordination with email-bound pairing token,
  mandatory pre-pairing administrator-lock consent, or OS policy) synchronizes
  Ed25519-signed policies and 15-minute closed-schema health checks while leaving
  employee accessibility settings unlocked — never transmitting scan content.
- **Review, then act.** Findings are listed with masked previews (for example,
  `phone: ***-***-1234`). Choose what to cover.
- **Temporary page masks.** Masks paint when a scan completes and are an
  on-screen overlay only. They do not change or store anything on the
  website you are viewing, anything left visible for review is labelled
  with the reason, and slow or hanging iframes end in honestly reported
  partial coverage. Optionally, masks can show the category they covered
  (e.g. `[SSN]`, `[API KEY]`).
- **Custom editing: cover anything.** Draw cover boxes over anything on the
  page — a picture, a name, a chart — then Apply. Covers follow the page
  while you view it and live only in memory for that page: nothing is
  saved or remembered, and reload or close removes them.
- **Three-dot findings menu.** Add a finding to a client profile, or mark
  Never block with a scope and justification. Exact values are stored only
  as hashes on your device, and excepted items are disclosed, never counted
  as protected.
- **Document sandbox passcode lock.** Staged documents are encrypted at rest
  (AES-256-GCM) under a passcode and two security questions you set on first
  upload; the sandbox locks after 5 minutes idle or when the browser closes.
- **Category-off disclosure.** If you turn a detection category off, coverage
  is reported as Partial with a warning naming the off category — never as a
  clean full scan — and paste/submit is intercepted rather than silently
  sending the raw value.
- **Invisible-tab pin guidance.** If GovernWorld cannot see the current tab
  yet, it says so plainly and tells you to click the toolbar icon on that tab
  or grant site access, then pin it. That does not mean the page is
  unsupported.
- **Free for single users; paid tiers for small teams.** Single-user use is
  free, local-first, and needs no account. Paid seat-based tiers (Starter 7
  seats $29/month, $20 beta; Growth 20 seats $69/month, $49 beta; Enterprise
  50 seats $249/month proposed only) add management visibility through
  Supabase — install, pairing, health, and policy status only. The paid tier
  does not track employees or their history. This extension is one
  governance checkpoint of the larger GovernWorld ecosystem. The interface is available in
  Spanish and other languages (see Settings).
- **Checkout Guard.** Save only each card's first 4 and last 4 digits —
  never the full number — encrypted on your device. At a checkout using a
  saved card, the pay step is blocked until you enter your code (minimum
  8 characters). A one-time recovery key is shown at setup; keep it safe,
  it is never stored in plaintext. Disabling never deletes saved digits,
  and an optional toggle watches for the card pattern on any site. Free
  for single users, local-only, no data collected. It needs granted site
  access to cover pages uninvited, and the panel says plainly when
  protection is not active yet. Visible-signal detection: some checkout
  layouts (for example cross-origin payment frames or one-click flows)
  may not be caught.
- **Parental Control.** Parent-discretion blocking with your own code:
  it acts only on sites that label themselves mature using standard
  rating labels. There is no age setting and no content classification
  by GovernWorld, so unlabeled sites may not be blocked — the panel says
  so plainly. Free for single users, local-only, no data collected.
- **Copy redacted text.** Get a copy of the page text with sensitive values
  replaced by solid blocks, after your explicit confirmation.
- **Preset policies.** Custom, HIPAA, PCI DSS, GDPR, PIPEDA, UK GDPR / NHS,
  India DPDP, Australia Privacy, Brazil LGPD, and Developer (API keys &amp;
  secrets) presets auto-select across 25 detection categories; unchecking any
  category reverts to Custom, and the change is recorded in the signed audit
  log.
- **Side panel.** Keep scanning, document redaction, notifications, and
  account/license controls open while you browse (`Alt+Shift+P`).
- **Accessibility-surface check (report-only).** The scan also looks in
  `aria-label`, `alt`, `placeholder`, and `title` attributes — places screen
  readers read but you may not see. Findings there are reported with a masked
  preview only; the extension never changes a page's attributes.
- **Redact documents locally.** Open a PDF, image, or Word document, choose
  which client profile applies when prompted, review the detected values on
  each page, and download a **new flattened copy** (`…-redacted.pdf`) with
  the values covered in black. The original file is never modified or
  uploaded. If a download is interrupted, the finished copy waits on your
  device behind a waiting banner until the download completes or you
  discard it.
- **Print or save to PDF.** After a redaction, open a print-ready view of the
  redacted pages and print them, or choose "Save as PDF" in Chrome's own print
  dialog. The view shows the pages exactly as they were verified on this device,
  at the original page size, and it cannot redact anything itself — a box that
  failed to be applied can never print as a clean page.
- **Signed audit log & compliance certificate.** Every scan, mask, document, and preset change is
  recorded as audit entries with no sensitive values, page text, or document
  contents. The on-screen summary shows counts only; the signed export is the
  full log and can include site hostnames, document SHA-256 hashes, policy
  IDs, gateway origin, and compliance reasons — review it before sharing.
  Exported logs are ECDSA-signed so an edit to an export is detectable. On a paired organizational install the log cannot be deleted locally and can be sent to your administrator as a signed export you attach yourself — nothing is sent automatically.
  Generates an exportable, printable HTML Compliance Certificate for compliance recordkeeping.
- **Custom rule migration.** Export and import user-authored detection patterns directly in the Logic tab as offline JSON files, with built-in schema validation and ReDoS protection.
- **Policy Studio DLP governance.** Create and enforce site-specific rules (e.g. chatgpt.com, slack.com) with allow, allow-with-rules, allow-with-strict-conditions-or-redaction, or block outcomes for sensitive data categories like PHI, PCI, or API keys before submission.
- **Explainable Compliance Score & AI Leakage Prevention.** Replaces opaque heuristics with deterministic 0-100 compliance scoring ("Blocked because: Patient Name + DOB + AI Destination = 92 Risk"). Flags risky PHI disclosures to external AI platforms before submission, so you can allow, redact, or block with the risk score in front of you.
- **Priority items & client profiles.** Keep a local watchlist of values that matter to you (names, account numbers, other personal data) in an encrypted on-device vault protected by your own password, passphrase, or passcode, and named client profiles for recurring work. While the vault is unlocked, priority matches layer on top of regular detection in the paste/submit guard, page scans, and document redaction; while it is locked, they are not checked. Your priority items and profiles never leave your device and are never visible to administrators.
- **Scan for Names / Scan for Medical Terms.** Focused second-pass scans for pages and documents when the first pass may have missed names or clinical terms, with optional always-scan-on-upload settings.
- **Long-document chunking & pre-export verification.** Long documents process in page-window cycles (20 pages by default) on a local copy, and before every download, share, print, or copy you review the result and confirm with "I understand."
- **8-Layer Evidence-Based PHI Detection Graph.** Composable clinical evidence accumulation spanning structured identifiers (MRN, DOB, Insurance, NPI), medical vocabulary density, ICD-10 diagnosis codes, CPT procedure codes, top 150+ prescribed medication dictionaries, clinical note document signatures (HPI, ROS, A&P), and healthcare EHR platform detection.

**Privacy by design.**

- No install-time website access (`http://*/*` and `https://*/*` are optional at
  runtime only for always-on paste mode). Install-time `host_permissions` is
  pinned solely to the two GovernWorld API origins declared in the extension
  manifest (the pinned Supabase pairing origin and api.governworld.acrlogic.com), inactive with zero requests in
  default standalone `LOCAL` mode. No background scanning, keystroke capture, or
  network monitoring. The extension asks only for `activeTab`, `scripting`,
  `storage`, `downloads`, `offscreen`, `sidePanel`, `contextMenus`, and `alarms` (plus
  optional, runtime-requested `notifications`, `nativeMessaging` (local GovernWorld proxy pairing only, if you enable it), and http(s) site access for the
  always-on paste mode) — each mapped to a specific, user-triggered feature.
  Always-on page access is granted only if you switch the mode on and approve
  the browser prompt, and it can be revoked at any time.
- No raw scanned text or page images are stored, logged, or transmitted.
  Document bytes are staged only in the extension's private on-device
  storage while you review them; a finished redacted copy waits there
  until its download is confirmed complete or you discard it. Temporary
  scan state is cleared when your browser restarts.
- Optional account linking (a gateway origin + API key you paste) is used only
  for profile display and extension add-on checkout — never for scan content.
- Privacy policy:
  https://governworld.acrlogic.com/chrome-extension-privacy
- ACR LOGIC: https://acrlogic.com
- GovernWorld: https://governworld.acrlogic.com
- Chrome Web Store listing: https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan
- GitHub: https://github.com/ACR-LOGIC
- LinkedIn: https://www.linkedin.com/in/andres-chavez-ramirez
- Business phone: (210) 588-0891

**A note on compliance & licensing.** This extension helps you redact sensitive
values, but using it does not by itself make you or your organization HIPAA or
otherwise compliant. You remain responsible for your compliance obligations.
Source-available under the GovernWorld Data Authority License v1.0 — free for
personal, non-commercial use as a single user; team, managed, or organization
use is commercial use and requires a separate commercial license
(not an OSI-approved open-source licence).

## Single purpose

Find and redact sensitive values in content the user explicitly chooses to
scan. The extension does not change behavior based on which website is open.

## Permissions at a glance (from the manifest)

- `activeTab` — scan only the page you are viewing, only after you press a
  button.
- `scripting` — inject the scanning/masking code into that page after your
  action.
- `storage` — remember your settings and temporary scan state.
- `downloads` — save the flattened redacted document you create.
- `offscreen` — run document OCR and rendering in a dedicated offscreen
  document.
- `sidePanel` — show the side panel for scanning, document redaction,
  notifications, and account/license management.
- `contextMenus` — add "Open GovernWorld Side Panel", "Scan page for sensitive data",
  "Redact selection to clipboard", and "Mask selected text" to the right-click
  menu, so you can open the panel or run on-demand actions directly. Page and
  selection actions run only when you click them and can be switched off in settings.
- `alarms` — schedule periodic lightweight compliance status checks and policy
  synchronization when paired in MANAGE mode, plus a daily on-device sweep
  reconciling redacted copies waiting for download (zero network calls in
  standalone LOCAL mode).
- `notifications` (optional, requested at runtime) — scan-findings notice only
  after you enable it.
- `nativeMessaging` (optional, requested at runtime) — only if you enable
  proxy pairing, connects to the locally installed GovernWorld proxy native
  host on your own device for enterprise pairing. It never connects
  before you enable it, and it attests only against an
  administrator-provisioned trust pin or after you confirm the proxy
  fingerprint in the popup. Paired receipts contain a SHA-256 hash of
  bounded metadata only (host, short first path segment, outcome, category
  names — scanned content and the full path are never hashed or sent),
  destination host and bounded first path segment only, outcome, and
  category names. Standalone mode works fully without it.
- `http://*/*`, `https://*/*` (optional host access, requested at runtime) —
  lets the always-on paste mode guard every site you visit. Requested only
  when you switch always-on on; the default this-tab mode needs no site
  access at all.

See `PERMISSIONS.md` for the full justification.

---

Last verified on: December 28, 2026