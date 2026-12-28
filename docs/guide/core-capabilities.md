# Core capabilities in detail

Full capability detail relocated from the README front door. Summary: [README](../../README.md).

## Core Capabilities

1. **On-Demand Page Scanning & Visual Masking:**
   - Uses an explicit **Pinned Scan Target** picker (`#pinned-target-bar` / `#pinned-tab-select` / `#pin-current-tab-btn`, Decision D2) in the popup header so all scan, rescan, finding, badge, and overlay operations remain bound to the explicitly pinned tab ID without auto-following tab focus changes. Clearly warns when no target tab is pinned, when the pinned tab navigates to a new URL, or when the pinned target tab closes (pausing scanning and disabling Scan/Apply Masks until a new target tab is chosen).
   - Scans visible page text across the entire document using **chunked (windowed) scanning** (`Settings → Advanced → Per-window character safeguard`, default `250,000` chars per window — a per-window memory bound, not a whole-page cut-off) and report-only accessibility attributes (`aria-label`, `alt`, `placeholder`, `title`) only after explicit user action.
   - Displays live window/character progress in the popup while scanning (`Scanning window X of Y`) and chunks large finding sets across runtime IPC (`<= 64 KB` per message) so all findings arrive without silent drops.
   - Highlights findings, applies non-destructive visual masks in a shadow-root overlay, and copies securely redacted text (sensitive values replaced with `[REDACTED]`).
   - Structured **possible name** findings are enriched with parsed components (prefix/first/middle/last/suffix/credentials/gender/age/DOB) for review and export; structured names are boosted before thresholding, while single-token names remain review-only (unchecked by default to avoid false positives) unless **Settings → Detection → Auto-mask single names (Possible name)** (`autoMaskSingleNames`, default OFF, Decision D1) is enabled.
   - Ends every scan with an explicit coverage statement naming all scanned windows or any incomplete/unreadable window (such as the 200-window technical ceiling, partial/truncated nodes, or no-readable-text pages), and displays a prominent popup warning banner (`#coverage-warnings-banner`) whenever unscannable regions are present — explicitly naming the cause (`incomplete_window`, `cross_origin_iframe`, `closed_shadow_root`, or `canvas_only`) alongside the count of findings in scanned regions. Never reports an incomplete scan as clean; image-only pages can be routed into the Document Studio via detected image candidates.
   - Keyboard shortcuts (rebindable at `chrome://extensions/shortcuts`): `Alt+Shift+E` opens popup, `Alt+Shift+S` scans page, `Alt+Shift+M` applies/removes masks, `Alt+Shift+P` opens side panel.
   - **Three-dot findings menu:** every finding offers **Add to profile** and **Never block** (this page only or everywhere; exact value or category; justification required — false negative, email login page, safe page, or training data). Exact values are stored only as SHA-256 hashes with a masked preview, local only; excepted items are disclosed in counts and never counted as protected; rules are viewable and removable in Settings.
   - **Category-off disclosure:** if a detection category is turned off, coverage is reported as **Partial** with a named warning naming the off category — never as a clean full scan — and the paste/typed-submit guard intercepts instead of silently sending the raw value.
   - **Invisible-tab pin guidance:** if GovernWorld cannot see the current tab yet, the popup says so plainly (this does not mean the page is unsupported) and tells you to click the GovernWorld toolbar icon while that tab is active, or grant site access, then pin it.
   - Local files opened in the browser (`file://` URLs) can be scanned when Chrome's **"Allow access to file URLs"** toggle is enabled for the extension (`chrome://extensions` → GovernWorld Data Authority → Details). When the toggle is off, scanning a local file shows an error with these steps; files can also be redacted by uploading them in Document Studio instead. File scanning stays fully local.

2. **Paste Shield & Send Gate (on-demand, policy-aware):**
   - Paste Shield intercepts `paste`, `beforeinput`, and drag-and-drop text on editable surfaces (including rich editors, open shadow roots, and same-origin iframes) in activated contexts. **Send Gate** (on by default, own toggle) scans the full field on Enter / Send / submit however the text got there — typed, pasted, dictated, pre-written, or autofilled — with no mid-typing flags; Paste Shield Off means paste checks off only.
   - **Field tags:** a field whose label/placeholder/autocomplete declares a category protects its value under that category even on mismatch (yellow, first, selected by default, deselect to uncover); content scanning always runs on top.
   - Shows a Shadow DOM review dialog with masked previews and actions to sanitize, send/paste unchanged, or cancel; interception is synchronous so blocked/sanitized data is not inserted/submitted.
   - Protection modes: **Off**, **This tab** (default, no site access required), **Always on** (requires runtime-granted optional `http://*/*` + `https://*/*` access; revoking stops coverage). Status is reported only with proof (never claims active without grant/registration).
   - Integrates with site policies, destination/compliance evaluation, and local audit recording.

3. **Interactive Document Redaction Studio (PDF / DOCX / images):**
   - Drag-and-drop/select PDF, DOCX, and image files. Long documents are disclosed before scanning and processed by user-chosen page windows (partial passes are clearly labeled and named, e.g. `*-redacted-p21-40.pdf`).
   - Uses native text layers where available (digitally-born PDFs/DOCX layout text) and bundled offline OCR only for pages with no text of their own (this build bundles English and Spanish traineddata; unbundled OCR languages fail closed).
   - **Document sandbox passcode lock:** on first upload you set a passcode and two security questions; staged documents are encrypted at rest (AES-256-GCM, key wrapped under a PBKDF2-derived key). The sandbox locks after 5 minutes idle or when the browser closes; five wrong attempts move to the security questions, then a 24-hour lockout for up to three cycles, then a reset wipes the staged copies only — your original file is untouched.
   - Interactive review: toggle detected boxes, draw custom boxes, choose **Blackout / Whiteout / Text Stamp**, full-screen review with zoom, then produce flattened, verified redacted output and print/PDF view. Staged document bytes stay local and are cleaned up by lifecycle/clear flows.

4. **Detection, Presets & Structured Intelligence:**
   - Deterministic local detectors/validators across 25 categories: `email`, `phone`, `ssn`, `dob`, `medical_record_number`, `member_id`, `npi`, `dea`, `mbi`, `address`, `payment_card`, `secrets`, `possible_name`, `custom`, `canadian_sin`, `uk_nhs`, `aadhaar`, `pan_india`, `australian_tfn`, `cpf`, `ip_address`, `username`, `bank_account`, `financial`, `government_id`.
   - Built-in compliance presets: **Custom, HIPAA, PCI DSS, GDPR, Developer, PIPEDA, UK GDPR/NHS, India DPDP, Australia Privacy, Brazil LGPD**. Confidence thresholds, category toggles, and custom patterns are locally configurable.
   - Name intelligence uses `detectNames` as the sole `possible_name` span detector plus census-backed structured parsing/enrichment (`nameParser`/`nameDictionaries`) attached as `Finding.parsedName`.

5. **Custom Logic, Policy Studio & Governance:**
   - Redaction/Logic Wizard for creating/testing custom detection rules locally; offline custom-rules JSON export/import with schema validation, ReDoS-safe checks, and duplicate-safe merge.
   - Policy Studio for site-specific DLP rules (URL scopes, templates, category scopes, block/auto-redact/warn, full-site access blocking barrier) with audited enforcement.
   - Enterprise MANAGE mode supports one-time pairing via organization pairing codes, dynamic signed policy distribution, administrative policy lockdown (locking required categories and modes while keeping accessibility tools unlocked), and periodic lightweight health checks.

6. **Auditability, Exports & Reports:**
   - ECDSA P-256 signed local audit trail for scans, masking, document operations, policy/preset changes, and audited actions. Entries never contain sensitive values, page text, or document contents; the on-screen summary is counts only, while the signed export is the full log (can include site hostnames, document SHA-256 hashes, policy IDs, gateway origin, compliance reasons) — review before sharing.
   - Exports: signed audit log, printable compliance certificate (`governworld-compliance-certificate-*.html`), and findings export as **CSV** (including structured name columns) and **JSON** (including `parsedName`).
   - Explainable compliance/risk scoring and scorecards in page scan, Document Studio, and review surfaces (with PHI/AI-leakage evaluation logic).

7. **UI, Accessibility & Localization:**
   - Popup/side panel surfaces (Protection, Logic, Review, Settings) with full-screen document review.
   - UI languages: **English, Spanish, French, German, Japanese, Portuguese, Simplified Chinese**. Spanish covers the interface including the descriptive first-run, Paste Shield/Send Gate, audit-summary, and mismatch copy.
   - Accessibility: font scaling, high contrast, dyslexia-friendly spacing, reduced motion, verbose ARIA, and screen-reader announcements (Web Speech API/ARIA live regions).

8. **Right-Click Context Menus (on-demand):**
   - **Scan page for sensitive data**; and when text is selected, **Redact selection to clipboard** and **Mask selected text**.
   - Selection actions appear only with a selection. Actions report success/failure (badge/feedback) and relevant actions are audited. Entries can be disabled in settings.

9. **Clinical/PHI Evidence & Compliance Intelligence (local):**
   - Layered clinical/PHI evidence and compliance evaluation (structured identifiers, clinical vocabulary/signatures, diagnoses/meds/procedures, domain context, and evidence aggregation) feeding explainable risk decisions and scorecards. Detection is heuristic/pattern-based and not exhaustive.

10. **Optional Integrations (explicit, non-default):**
   - Optional runtime notification permission for scan/findings notices.
   - Optional account linking / extension-license flows (user-provided gateway origin + session credential) and account/policy-sync surfaces are present in UI/architecture but gated by default in this build; community rule packs were removed entirely (2026-12-12) — no pack retrieval or feed origins exist in the extension; core detection/redaction remains fully local and offline-capable. No scan content or raw sensitive values are transmitted by local protection flows.

11. **Priority Items, Client Profiles & Guided Verification:**
   - **My Priority Items:** an optional local watchlist of values you choose (names, account numbers, other personal data), stored on-device in an encrypted vault (AES-256-GCM, PBKDF2 key derivation) protected by a password, passphrase, or passcode you set. While the vault is unlocked, priority matches run on top of regular detection — in the paste/submit guard, page scans (including the first scan), and document redaction. While it is locked, Priority Items are not checked. Vault contents never leave the device and are never visible to administrators.
   - **Custom client profiles:** named local profiles (for example one client's names and values) with run modes and schedules; only the selected profile runs, on top of the regular custom-logic baseline. Profiles are stored locally in browser extension storage and never transmitted.
   - **Scan for Names** and **Scan for Medical Terms** (both pages and documents) run a focused second pass when the first scan may have missed names or clinical terms; promoted **Add & Mask** results persist in the session and are counted. Labelled full names (for example `Patient Name: Carlos Torres`) are detected as full names. Settings can always scan documents for names and medical terms on upload, and opening a document prompts for which client profile to apply.
   - **Long documents** are processed in page-window cycles (20 pages by default; 40/60/80 configurable) on a local copy; the original file is never modified.
   - **Pre-export verification:** before every download, share, print, or copy, a verification step asks you to review the result and confirm with **"I understand"** — detection is deterministic, not AI, and the person handling the sensitive file stays accountable. Anything missed can be covered with manual boxes.
   - **Live scan masks** appear as findings are found and paint when a scan completes; deselecting a finding in the sidebar immediately removes its mask. Anything left visible for review is labelled with the reason, counts reset per page/scan, slow or hanging iframes end in honestly reported partial coverage, and returning to a page never shows a stale coverage number.
   - **Custom editing (manual live redaction):** draw cover boxes over anything on the page — a picture, a name, a chart — then Apply. Covers follow the page while you view it, are labelled as manual covers (never findings), and live only in memory for that page: nothing is saved, remembered, or audited, and reload/navigation/close removes them.

---

---

12. **Checkout Guard & Parental Control (My Logic → More Tools):**
   - Two buttons next to Export/Import Rules, each opening its own panel. Both are free for single users, local-only, and collect no data; neither records browsing or sends anything anywhere. There is no family/team sync in this build.
   - **Checkout Guard** protects payments from kids, strangers, anyone who takes over the computer, and AI agents making purchases. You save only each card's first 4 and last 4 digits — never the full number — and can add as many cards as needed. The first 4 matter because many banks share the same opening digits, so a number starting with them may be a family card even if it was never saved; the last 4 matter because saved cards usually only show their ending. Settings are encrypted at rest (AES-256-GCM, key wrapped under a PBKDF2-derived key, the same pattern as the document sandbox). First save creates a code with a confirm field; after setup, opening the panel asks for the code first, and every change + Save asks for the code again before anything is written. Turning Checkout Guard off does not delete the saved digits.
   - Enforcement reads visible checkout/payment signals (checkout, pay, tax, amount due, card fields, a saved card's last 4) and blocks the pay/process step when a card-like sequence starts with a saved first 4 or ends with a saved last 4; a one-click checkout showing no card at all also asks for the code. A visible card matching nothing saved is allowed. An optional toggle also watches for the card pattern on any site (typed or pasted), not only at checkout. The block overlay offers return to the previous page, enter the code, and — only with the correct code — "do not block this site again."
   - **Parental Control** is a second gate for family use when provider controls are bypassed. It has no age setting and does no content classification of its own: it only acts on sites that already label themselves mature (standard rating labels such as RTA). A site that does not label itself may not be recognized or blocked; parents wanting depth create their own detection logic or site policy. Enable/disable and code protection work the same way as Checkout Guard, with its own code.
   - Honest limits: both guards need the content script present on the page. That means site access must be granted (the panel asks explicitly and says when protection is not active yet), or GovernWorld must have been opened on that tab. Checkout detection is a heuristic over visible signals; a checkout showing none of them, or a pay step inside a frame GovernWorld cannot read, may not be recognized. The code protects settings from casual change at the keyboard; someone with the browser profile files could attack a short code offline, so a longer code is stronger. A forgotten code can be reset with the one-time recovery key shown at setup; losing both code and recovery key means no recovery — removing the extension or clearing its storage removes these settings.

---

Last verified on: December 28, 2026
