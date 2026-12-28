# Changelog

All notable changes to GovernWorld Data Authority are documented in this file.

## [Unreleased]

## [0.7.0] - 2026-12-27

Internal merged build (not yet published to any store).

- **Send Gate:** scans the full field on Enter, Send, or form submit —
  typed, pasted, dictated, pre-written, or autofilled — before it leaves.
  On by default, its own toggle. Paste Shield Off now means paste checks
  off only. Nothing is flagged while typing.
- Button/navigation stand-out polish (dark + light, reduced-motion safe).
- Descriptive UX: first-run explainer, Paste Shield/Send Gate scope note,
  audit export preview, mismatch explanation.
- Run14 fixes: encrypted staged-document handling under concurrency
  (fail-closed), Undo-all coalescing, popup tile counts, scanning banner.

## [0.6.0] - 2026-12-17

Release prepared December 17, 2026 for Chrome Web Store submission
(store listing still v0.5.1 until review completes; no GitHub release or
tag for v0.6.0 yet). Changes since v0.5.1:

- **License change (Dec 17, 2026):** from v0.6.0 onward, GovernWorld Data
  Authority is source-available under the GovernWorld Data Authority
  License v1.0 (see `LICENSE`): free for personal, non-commercial use as a
  single user; commercial use — including team, managed, or organization
  use — requires a separate commercial license, and the license does not
  convert to any other license at any date. Versions up to v0.5.x remain
  under Business Source License 1.1; that historical text is preserved in
  `LICENSE-BSL-1.1-v0.5.txt`.

- **Checkout Guard + Parental Control (Dec 15, 2026):** two buttons in
  My Logic → Create Personal Logic → More Tools, next to Export/Import
  Rules, each opening its own panel. Checkout Guard saves only each card's
  first 4 + last 4 digits (never the full number; the panel explains why
  both halves matter), encrypted at rest with the document-sandbox crypto
  pattern, and blocks the pay/process step at checkouts using a saved card
  until a code is entered — first save creates + confirms the code, opening
  the panel asks for it, and every change + Save asks again. Disabling
  never deletes saved digits; an optional toggle watches for the card
  pattern on any site. Parental Control blocks only sites that label
  themselves mature (standard rating labels) — no age setting, no content
  classification of its own, and the panel states plainly that unlabeled
  sites may not be blocked. Both are free, local-only, collect no data, and
  need granted site access to cover pages uninvited (the panel says when
  protection is not active yet). Block overlays offer return, code entry,
  and code-confirmed "do not block this site again." Spanish UI complete
  for both panels. No family/team sync in this build.
- **Recovery key, change-code, stronger minimum code (Dec 15-16, 2026):**
  Checkout Guard / Parental Control setup now shows a one-time recovery
  key with an education step (the key is never stored in plaintext), a
  forgot-code reset path using that key, and a change-code flow. Minimum
  code length raised from 4 to 8. Vaults created before this change have
  no recovery key until the code is changed.
- **`.env.example` (Dec 16, 2026):** placeholder-only template documenting
  required environment variables for local development; no values.
- **Spanish OCR reads and redacts Spanish documents:** the bilingual OCR
  option is now Spanish-first (`spa+eng`, was `eng+spa`) — measured on a
  Spanish intake page, the old order dropped diacritics and Spanish-only
  mangled "@", while Spanish-first read Spanish and English pages both
  exactly; a stored `eng+spa` selection is converted automatically. Narrow
  pages (150dpi renders, phone photos/screenshots) are upscaled 2x before
  recognition, which fixed mangled emails/SSN digits on small images.
  Spanish field labels in documents — Nombre del paciente, Fecha de
  nacimiento, Número de miembro, Número de expediente, Diagnóstico,
  Medicamentos, Dirección — now produce findings like their English
  counterparts (previously only email/phone/SSN were caught on a Spanish
  page). Real printed-sheet scan proof is still outstanding.

- **Sensitive autofill is blocked/redacted, not warn-only:** when browser
  or password-manager autofill puts sensitive data (for example an SSN, a
  payment card, or a Priority Item) into a field, the raw value is removed
  from the field immediately and held only in memory while you choose
  **Sanitize Field**, **Keep Unchanged** (the only way the raw value comes
  back), or **Cancel** — the same choices as paste. A second sensitive fill
  landing while a dialog is open is cleared at once and queued for its own
  choice, framework-controlled fields are written so page state syncs to
  the cleared/redacted value, and a sensitive value caught at form submit
  is cleared the same way before **Sanitize & Submit** / **Submit
  Unchanged** / **Cancel**. Ordinary autofill (name, address, and a lone
  email on a sign-in form) is untouched. Covered by simulated
  password-manager fills; a real password-manager binary has not been
  measured yet.
- **Back/hash navigation stays protected by default:** rescan-on-navigation
  is now on by default, so returning to a protected page (back/forward,
  hash change, or in-page pushState/replaceState navigation) re-detects
  and re-masks automatically instead of leaving sensitive content readable
  until a manual rescan. Stale counts/coverage are hidden behind a
  scanning state until the fresh result lands. Turning the setting off is
  remembered as a deliberate choice; because earlier versions could not
  tell a deliberate choice from the old untouched default, an untouched
  off value is switched on one time — check the setting once if you had
  turned it off before.

- **Store-readiness and docs truth (#128, #129, `59b83c4`):** #128 (main `423407c`) cleaned stale community-pack language, bumped the privacy notice to v2.5.0, and refreshed store screenshots; #129 (main `2548c61`) recorded the community packs decided-and-removed truth in the trust model; `59b83c4` fixed the test harness and source hygiene for publish readiness. 
- **Docs restructure + safety generalization (Dec 14, 2026):** README is now a lean front door (what it is, key features, install, pricing, links); all prior detail relocated verbatim into `docs/guide/`, `docs/install/` (per-browser Chrome/Chromium/Firefox/Safari pages at their real maturity), `docs/users/` (free single-user vs. managed users), `docs/development.md`, and `docs/support.md` — nothing deleted. Public docs no longer print the Supabase project URL; they refer generically to the pinned pairing origin declared in the manifest (runtime code/manifest unchanged, pairing unaffected). LICENSE and in-app legal/popup contact email corrected to `founder@acrlogic.com` (factual fix only; license terms unchanged).
- **Three-dot findings menu (#116):** every finding offers **Add to profile** and **Never block** (page-only or general scope, exact value or category, justification required). Exact values are stored only as SHA-256 hashes with a masked preview, local only; excepted counts are disclosed and never counted as protected; rules are viewable/removable in Settings.
- **Document sandbox passcode lock (#117):** first-upload setup with passcode and two security questions; staged documents encrypted at rest (AES-256-GCM); locks after 5 minutes idle or browser close; five wrong attempts move to security questions, then a 24-hour lockout for up to three cycles, then reset wipes staged copies only (original untouched).
- **Audit-fix run (#118-#126):** real content-script split (no size-gate raise); category-off Partial disclosure with named warning and paste/typed-submit intercept (no silent raw value, no URL escape); hanging-frame coverage honesty; mask/finding parity (one finding = one mask unit) with working undo; locked-vault Proceed inserts exactly once; navigation opt-out and popup state sync; stale medical second-pass state cleared; Spanish compound surnames as one finding, invented/rare cued names review-only, Spanish page labels; invisible-tab pin guidance, verify-modal and dead-control fixes, Spanish UI complete; load-robust benchmark gates without weakened caps.
- **Community rule packs removed:** pack retrieval, feed origins, and community UI deleted; custom patterns stay local-only; the separate Share Rule gateway submission remains, with no pack retrieval back into the extension. Sandbox dialog transparency fixed (#127).
- **Priority scanning:** encrypted local priority-item vault (AES-256-GCM, PBKDF2) protected by a user-set password/passphrase/passcode, boundary-safe priority matching on top of regular detection, custom client profiles with run modes and schedules, Scan for Names and Scan for Medical Terms (pages and documents), always-scan-on-upload settings, configurable document chunk sizes (20/40/60/80 pages), pre-export "I understand" verification, live scan masks, and stale-coverage hiding on navigation.
- **Security hardening:** JWT verification enforced on admin/billing edge functions; heartbeat requests now require a fresh nonce (older paired versions receive HTTP 400 on heartbeat until they update); admin invite email calls capped with a 10-second timeout so a hung send cannot leave a grant stuck.
- **Repository hygiene:** the `supabase/` backend and internal architecture documents were removed from this public repository (and from its history); the extension runtime is unchanged and still pairs through the deployed backend. Shared pure modules moved into `src/shared/`.
- **Accessibility:** focus-visible outlines, reduced-motion support, and larger touch targets ported into the popup/side panel, plus a null guard in the content script.
- **Docs:** deep links to ACR LOGIC insights and the vendor audit; documentation currency passes syncing README, privacy (v2.5.0), legal (v2.2.0), and store copy to current behavior.
- **Dependencies/tooling:** cross-spawn, minimatch, eslint, upload-artifact, and dev-dependency group updates; CI test harness no longer uses `new Function`.
- **Input guard re-arms after reload/navigation:** a tab where you activated
  the paste/submit guard stays guarded after the page reloads or navigates.
  Armed tabs are remembered by origin only in session storage; if protection
  cannot be restored (for example site access was revoked), the tab is
  disarmed and the badge warns instead of protection dropping silently.
- **Scan for Names results persist:** names you promote with **Add & Mask**
  stay in the session, are counted, and survive popup reopen and rescan,
  including names split across table-cell elements. Labelled full names
  (for example `Patient Name: Carlos Torres`) and bare names in documents
  are detected, and single-name auto-mask now applies in documents too.
- **Priority Items and medical terms work in documents:** document scans
  honor your priority items, the priority toggle, and medical terms;
  **Scan for Medical Terms** is now also available for pages. The page
  window you preview (20/40/60/80 pages) is the window that is redacted
  and named in the output file, and a configured vault passcode can unlock
  the vault after a lock or fresh open.
- **Priority Items guard pastes and submissions, and redact in full:**
  while the vault is unlocked, the paste/submit guard checks Priority Items
  like other sensitive findings (sanitize, paste unchanged, or cancel), and
  locking or disabling them clears the guard's in-memory copy and says
  plainly that they are not checked. In documents, a labelled Priority Item
  value is covered in full even when a regular detector matches only part
  of it, and account-style values match across space/dash/dot grouping.
- **Redacted download flow tells the truth:** downloads use a real
  `…-redacted.pdf` filename, a waiting banner shows copies saved on this
  device until you download them, and a copy is kept until its download is
  confirmed complete or you discard it — after 7 days it is flagged for
  your attention, never auto-deleted. Returning to a staged document asks
  Resume / Delete / Export first, with the workspace locked until Resume.
- **Iframe scans finish honestly:** slow or hanging subframes are bounded
  by timeouts, so a scan completes with the findings already collected and
  reports partial coverage instead of stalling or claiming a clean result.
- **Mask state you can trust:** masks paint when a scan completes, anything
  left visible for review is labelled with the reason, finding counts reset
  per page/scan so stale numbers never sit beside a clean result, and
  same-document (hash/back) navigation rescans land instead of showing
  zero masks until a manual rescan.
- **Manual live redaction (custom editing):** a named "Custom editing: cover anything" control in the popup and side panel opens an in-page editor — drag to draw cover boxes over anything (a picture, a name, a chart), cover the current text selection, remove individual covers, then Apply or Cancel (Escape cancels). Applied covers follow the page through scroll, resize, and layout shifts, coexist with scan masks labelled as manual covers (never findings), and live only in memory for the current page: nothing is saved, remembered, audited, or shown to an administrator, and reload/navigation/close removes them.
- **Document profile prompt, sign-in indicator, Logic Wizard entry:**
  opening a document asks which client profile to apply; sign-in pages say
  plainly "Sign-in page — your email is allowed here. Other sensitive data
  is still blocked." in the badge title, popup banner, and page pill; and
  the Logic Wizard has a visible entry point whose help matches the real
  buttons.
- **Instructions with flow diagrams:** the in-extension how-to accordions
  include inline diagrams with arrows. Medical findings are labelled by
  entity type and merged without duplicates on pages and in frames, and
  password-manager-style autofill timing is covered by simulated tests
  (a real password-manager binary has not been measured yet).
- **Paired audit log protection:** on a paired (MANAGE) install the signed
  audit log cannot be deleted locally; **Send audit log to administrator**
  downloads the signed export for you to attach to an email — nothing is
  sent automatically. Unpaired installs can delete the log, and
  send-to-admin stays greyed out. Managed-mode status and error messages
  are now plain language with a next step; managed mode itself remains
  fail-closed until a signing key is configured.
- **Tests and CI:** behavior tests now cover the always-scan-on-upload
  settings and the pre-export "I understand" verification gate on every
  output path, and CI installs with plain `npm ci` so lockfile drift fails
  loudly instead of being masked by a fallback install.

## [0.5.1] — Chrome Web Store listing updated 2026-12-01 (no GitHub release) — MV3 Remote-Code Hardening (`tesseract.js` Offline-Only Build)

- **Removed `tesseract.js` CDN defaults & Blob `importScripts` loader (Chrome Web Store "Blue Argon" fix)**:
  - Added build-time `tesseractOfflineOnlyPlugin()` in `scripts/lib/esbuild-plugins.mjs` (enabled in `build.mjs`, `scripts/build-firefox.mjs`, and `scripts/build-safari.mjs`) to strip the default `https://cdn.jsdelivr.net/npm/tesseract.js@.../dist/worker.min.js` `workerPath` from `tesseract.js/src/worker/browser/defaultOptions.js` and replace `tesseract.js/src/worker/browser/spawnWorker.js` (`new Blob(["importScripts(...)"])`) with an extension-origin-guarded `new Worker(workerPath)`.
  - Added `copyPatchedTesseractWorker()` in `build.mjs` and `scripts/build-firefox.mjs` to strip `https://cdn.jsdelivr.net/npm/@tesseract.js-data/...` and `https://cdn.jsdelivr.net/npm/tesseract.js-core@...` fallbacks, remove Webpack's `new Function("return this")()` shim, and guard `importScripts(l)` so only `chrome-extension://`, `moz-extension://`, or `safari-web-extension://` URLs are permitted in `assets/tesseract.worker.min.js`.
  - Preserved `src/document-pipeline/ocr.ts` (`buildOcrWorkerOptions()`) and full offline OCR execution unchanged.
- **Extended built-package & release-zip remote-code regression checks**:
  - Extended `tests/ocr-offline-assets.test.ts` and `scripts/verify-release-zip.mjs` to scan built `dist/` files and extracted release `.zip` archives for CDN hosts (`cdn.jsdelivr.net`, `unpkg.com`, `cdn.skypack.dev`, `ajax.googleapis.com`, `gstatic.com`), unguarded `offscreen.js` `importScripts(`, `tesseract.worker.min.js` `http(s)://` / `new Function(`, and remote HTML `<script src>`.

## [0.5.0] - 2026-11-28 — Single-Entry Admin-Locked Pairing, Telemetry Isolation, Multi-Browser Licensing & MV3 Hardening

- **Unified Office Manager Pairing & Non-Reversible Admin Lock**: Consolidated pairing exclusively into **Office Manager Coordination** inside **Settings → Profile & Account** (removed duplicate triggers `#profile-pair-btn`, `#settings-nav-pair-btn`, `#settings-pair-now-btn`, and redundant collapsibles `Enterprise Device Enrollment & Signed Policy Sync` and `Workspace OAuth & Gateway API Connection`). Added an accessible pre-pairing `alertdialog` warning (`#pairing-consent-dialog`) disclosing administrator control and non-reversible unpairing, removed user-facing unpair controls post-pairing, and enforced fail-closed refusal of local `POPUP_MANAGEMENT_UNENROLL` attempts while in `MANAGE` mode (`src/service-worker/index.ts`, `src/popup/index.html`, `src/popup/popup.ts`).
- **Isolated Telemetry Worker & Dual-State Lifecycle Detection**: Isolated health-check schema validation into `src/shared/telemetrySandbox.ts` and dedicated `telemetry-worker.js` (`src/service-worker/telemetryWorker.ts`) with zero DOM/storage/payload access. Distinguishes **Online**, **Offline (Clean Shutdown)** (`chrome.runtime.onSuspend` / `windows.onRemoved`), and **Uninstalled / Terminated** (`chrome.runtime.setUninstallURL` -> `uninstall-signal`).
- **Multi-Browser Single-Seat Licensing & Lapsed Continuity**: Enforced **1 user = 1 seat** across distinct browser families (`src/shared/browserFamily.ts`, `src/shared/multiBrowserLicensing.ts`, Supabase migration `20261128000100`) with email-bound pairing tokens, `#pairing-conflict-dialog` replacement confirmation (`HTTP 409`/`410`), per-feature administrator **"Unlock for User"** delegation, and fail-closed local policy continuity on lapsed subscriptions (`HTTP 402`).
- **MV3 & Chrome Web Store Hardening**: Preserved user gesture synchronously before `chrome.permissions.request({ permissions: ["notifications"] })`, added single-flight offscreen document locking (`pendingPortPromise`), added `"Open GovernWorld Side Panel"` context menu + confirmation toasts, and batched `OverlayController` rendering with `DocumentFragment`.
- **Documentation Audit & Cleanup**: Audited all active capabilities against docs, permanently deleted 21 obsolete sprint/draft markdown files, and stamped all active repository documentation.

### Earlier 0.5.0 Work (2026-11-27)

- **Self-contained `/download` release page**: Added single-file `download/index.html` with embedded GovernWorld PNG logo, top transparency notice before the download CTA, SHA-256 and GitHub release verification manifest, OS hash verification steps (Windows PowerShell, Mac Terminal, Android), install steps for Windows/Mac/Android only, and local preview route `/download` in `scripts/preview-server.mjs` (`tests/download-page.test.ts`).

- **DOCX browser preview fix (P1) & diagnostic logging**: Fixed `extractDocxText()` in `src/document-pipeline/docx.ts` to pass `{ arrayBuffer: copy, buffer: new Uint8Array(copy) }` without an `as unknown as` cast so `mammoth` succeeds in both the bundled Chromium offscreen document (`browser/unzip.js`) and Node Vitest (`lib/unzip.js`). Added sanitized error logging (`sanitizeErrorForLog`) in `toControlledDocxError`, `src/offscreen/offscreen.ts`, and `src/service-worker/index.ts`, added synthetic `tests/fixtures/sample.docx` generation in `scripts/make-fixture.mjs`, and extended `tests/document-pipeline.test.ts` and `scripts/verify-document-flow.mjs` with live-browser `.docx` regression coverage. Also adjusted `.pinned-target__select` right padding in `src/popup/popup.css` / `src/sidepanel/sidepanel.css`.

- **Frontend redesign (3-tab navigation)**: Reworked the popup/side panel around exactly three primary tabs — **Protection** (Scan This Page, Tab Scan Status with real per-tab scan state and scan-from-entry, inline Scan Findings replacing the Review tab, Protection Quick Tools with Paste Shield mode selector This Tab / Always On / Off), **Logic** (Create Personal Logic + 4-step wizard, Import/Export Rules overflow; Community Account and Community Rules removed), and **Document** (the only home for document upload/redaction, grouped redaction controls, primary "Redact Document" action). Settings moved behind the profile menu (Profile & Account, Settings, Pair Extension, Help & Guides, About & Diagnostics, Sign Out) as a dedicated view with a back button; the 21 help guides moved to Help & Guides, audit export moved to Settings → Advanced, and Pair Extension now shows its code form only after clicking. Visual system restrained to the existing deep-navy/slate theme with blue primary actions (no cyan-green gradient, no large green ACTIVE indicator). **Share Rule** now sends through the live gateway path (`POPUP_API_SUBMIT_LOGIC`, capability-gated, pre-send screened) instead of the stubbed community path, and its tooltip no longer promises anonymization. "Block for Me" was omitted from Document: no existing protection/policy mechanism maps a document to a block action. See `~/workspace/governworld-benchmarks/frontend-redesign/02-redesign-notes.md`. Tests: `tests/ux-redesign-flows.test.ts` (19), `tests/popup-dom-contract.test.ts`, `tests/instructions-and-guidance.test.ts`.
- **Mockup layout iteration (same 3 tabs, no new surfaces)**: Protection gained a restrained hero (small shield, "Scan This Page" heading, existing scan button), a Scan Complete banner rendered only for a real scan (clean variant "No sensitive data found on this page.", findings variant with the count; View Details scrolls to findings or Coverage), three tool tiles (Paste Shield anchors the mode selector, Page Masking is a jump tile to the masking controls in Scan Findings — no duplicate masking buttons — More Tools opens the overflow menu), and a "Your data stays on your device. No data is uploaded. Learn more →" footer linking to the in-extension privacy page. Document gained a dashed upload area with cloud icon, "Upload a Document", real formats line (PDF, DOCX, PNG, JPG, JPEG, WEBP — up to 20 MB, 20 pages per pass), an explicit Choose File button, and a Document Tools card (Redact Document, Open Full-Screen Review, Print / Save as PDF after a verified redaction); "Apply Masks" and "Block Sensitive Data" rows were omitted (no document equivalent / no document mechanism — see plan §1i/§3) and "Download Redacted" stays the outcome of Redact Document. Settings reorganized from 8 pages to 7 cards (Detection folded into Protection Settings under "Detection categories & thresholds"; every control kept, no setting dropped), with a subtitle, per-card descriptions, a Pair Extension button on the Account & Pairing card, and a bottom Pair Extension card with Pair Now (both trigger the existing pairing form). Profile menu reordered (Profile & Account, Pair Extension, Settings, Help & Guides, About, Sign Out) with a chevron on the avatar button; tab glyphs are now inline SVGs. F1 fixed: a popup reload with an active document session now lands on the Document tab (fresh restore only). F2 fixed: the About → Guides Contributions card no longer claims rule sharing is disabled. See `~/workspace/governworld-benchmarks/frontend-redesign/05-mockup-layout-notes.md`.
- **Supabase pairing (MANAGE mode)**: Added the Supabase backend under `supabase/` (migrations `20261122000100`–`20261128000100`: legacy-prototype reconcile, core schema + internal tables, RLS + internal RPCs, multi-browser single-seat + uninstall/health-state extensions; Edge Functions `pairing-code-generate`, `pairing-code-redeem`, `policy-deliver`, `heartbeat-ingest`, `session-rotate`, `seat-unpair`, `uninstall-signal`, `admin-grant-manage`, `admin-ops`, with shared auth/crypto/policy-signer helpers) and the extension side (pinned Supabase host in `src/api/config.ts`, `manifest.json` / `manifest.firefox.json`, `src/shared/settings.ts`, `managedPolicy.ts`, `policies.ts`, `policyOwnership.ts`, `telemetrySandbox.ts`, `multiBrowserLicensing.ts`). Runtime is fail-closed: policy signatures are verified before enforcement, invalid/expired/used codes return a generic error, and `local_only` keeps zero network egress. Session credentials rotate on the 15-minute heartbeat cadence. Tests: `tests/pairing-and-heartbeat.test.ts`, `tests/m3-fail-closed-hardening.test.ts`, `tests/telemetry-isolation-and-licensing.test.ts`, `tests/e2e-supabase/`.
## [0.4.1] — Directive GW-DEV-DIRECTIVE-2026-001

- **A3 (D3)**: Added `medicalDictionaryEnabled` setting (default `false`) and `#medical-dictionary-toggle` / `#medical-dictionary-desc` in **Settings → Detection** across all 7 locales + synced `sidepanel.html`. Curated offline clinical/medical term list (`vendor/medical-dictionary.json` -> `dist/assets/medical-dictionary.json`) is lazy-loaded via `CONTENT_GET_MEDICAL_DICTIONARY` only when enabled (`tests/medical-dictionary-a3.test.ts`).
- **A4 / P10 & A5**: Added NFD + `Ł`/`ł` accent folding and leading/trailing Unicode letter preservation in `src/content/detectors/nameParser.ts` (`Dr. Hernández` parses as surname, `José Hernández` parses cleanly), extracted the ~2 MB census dictionaries to `vendor/name-dictionaries.json` -> `assets/name-dictionaries.json` with lazy SW loading via `CONTENT_GET_NAME_DICTIONARIES` (shrinking `dist/content.js` from `2,252,700` bytes to `250.0 kb`), and verified boost-only behavior (`tests/name-accent-lazy-a4-a5.test.ts`).
- **M1–M5**: Measured and recorded realistic-scan OCR (`342.53 ms`, conf `86`, `4/5` recall), live Enter/Submit interception (`228.73 ms`, `submittedAfterEnter=false`), DOCX extraction (`1p 15.17 ms`, `5p 2.85 ms`, `20p 3.65 ms`), SPA + same/cross-origin iframe scan, and separate native OS RSS vs JS heap metrics in `docs/benchmarks/results-m1-m5.json` and `docs/benchmarks/GW-BENCH-2026-001-RECORD.md`.
- **C4, C5, C6, C7, C8, C11**:
  - `C4`: Measured label-free parenthetical name recall and documented bare-prose FP trade-off (`tests/name-recall-c4.test.ts`).
  - `C5`: Verified exported PDFs from `pagesToPdf()` strip `Title`, `Author`, `Subject`, `Keywords`, and `/Metadata` (`tests/export-metadata-c5.test.ts`).
  - `C6`: Verified DPI scaling, 4-edge padding clamp, and contiguous rect unioning (`tests/box-alignment-matrix-c6.test.ts`).
  - `C7`: Added `lowOcrConfidence` tracking (`< 60` mean token confidence or 0 tokens) in `src/document-pipeline/impl.ts`, `DocPageMeta`, and `src/popup/popup.ts` so low-confidence OCR pages report `"Scan uncertain"` and never claim clean (`tests/ocr-confidence-c7.test.ts`).
  - `C8`: Verified 0 escapes across `input`, `textarea`, `contenteditable="true"`, `contenteditable="plaintext-only"`, and open `shadowRoot` (`tests/guard-matrix-c8.test.ts`).
  - `C11`: Verified review-flow and settings ARIA/switch accessibility (`tests/review-a11y-c11.test.ts`).

- **A2 (D2)**: Replaced implicit active-tab fallback with an explicit **Pinned Scan Target** (`pinnedTabId` / `PinnedTargetInfo` / `POPUP_PIN_TAB`) across `src/service-worker/index.ts`, `src/shared/types.ts`, `src/shared/messages.ts`, `src/content/overlay.ts`, and `src/popup/popup.ts` (`#pinned-target-bar`, `#pinned-target-title`, `#pinned-target-domain`, `#pinned-tab-select`, `#pin-current-tab-btn`, `#pinned-target-warning` across all 7 locales + synced `sidepanel.html`). All scans, findings, masks, and popup status bind strictly to the pinned tab ID across tab focus switches (no auto-follow), warn clearly on pinned-tab navigation (`status: "navigated"`), and clear the pin with a closed-target warning (`status: "closed"`, disabling Scan & Apply Masks and falling back to no scan until a new target is chosen) when the pinned tab closes. Verified in unit tests (`tests/pinned-tab-picker-a2.test.ts` 2/2) and live Chrome 159 across 5 open tabs (`results-a2.json`).

- **A1 (D1)**: Added `autoMaskSingleNames` setting (default `false`) across `src/shared/settings.ts`, `src/shared/policyOwnership.ts`, `src/shared/types.ts`, `src/shared/messages.ts`, `src/service-worker/index.ts`, `src/content/content.ts`, `src/content/detectors/names.ts`, and **Settings → Detection** (`#auto-mask-single-names-toggle`, `#auto-mask-single-names-desc` across all 7 locales + synced `sidepanel.html`). Verified in unit tests (`tests/auto-mask-single-names-a1.test.ts` 2/2) and live Chrome 159 (`results-a1.json`: OFF auto-masks only `"Maria Gonzalez"` with `"Maria"` unchecked in Review; ON auto-masks both).

- **C3**: Added structured `coverageWarnings` (`incomplete_window`, `truncated`, `cross_origin_iframe`, `closed_shadow_root`, `canvas_only`) across `src/content/normalization/shadow.ts` (closed shadow host hook + `isRecordedClosedShadowHost`), `src/content/normalization/pageInventory.ts` (`closedShadowRootsBlocked`, excluding GovernWorld's own injected overlay/toast hosts), `src/content/content.ts`, `src/shared/types.ts`, `src/shared/messages.ts`, `src/service-worker/index.ts`, and `src/popup/popup.ts` (`#coverage-warnings-banner`, `#coverage-warnings-findings-count`, `#coverage-warnings-list` across all 7 locales + synced `sidepanel.html`), verified in unit tests (`tests/coverage-warnings-c3.test.ts` 2/2) and live Chrome 159 across all 5 page types (`results-c3.json`).

- **C2**: Verified automatic service-worker startup orphan purge (`purgeOrphanedStagedKeys` deletes orphaned staged keys while keeping active live-session keys intact) and added `getStagedStorageAudit()` / `purgeStagedData()` (`POPUP_GET_STAGED_STATS`, `POPUP_PURGE_STAGED_DATA`, `POPUP_STAGED_STATS_STATE`) plus the Document Studio **Staged data** audit bar (`#doc-staged-audit`, `#doc-staged-summary`, `#doc-purge-staged-btn`, inline `#doc-purge-confirm-bar`, `#doc-staged-confirm-msg`) across all 7 locales and synced `sidepanel.html`.

- **C1 (D5)**: Implemented all Section 4 measured gates (`G1`–`G9`) as blocking hard failures (`exit 1`, zero warnings or skips) via `scripts/run-ci-gates.mjs` (`npm run gates:ci`), recorded official performance budgets (`1.20x` ceiling over `125.6 ms`, `42.0 ms`, `50.0 ms`) in `docs/benchmarks/ci-baselines.json`, added `tests/redaction-golden-gate.test.ts` (`G4`) and `tests/export-secret-recovery-gate.test.ts` (`G5` 3-way finished-PDF re-decode via `pdf-lib`, `pdfjs-dist`, and XObject RGB pixel verification), wired blocking `xvfb-run --auto-servernum npm run gates:ci` steps into `.github/workflows/ci.yml` and `.github/workflows/release.yml`, and proved every single gate `G1`–`G9` fails (`exit 1`) when deliberately broken and passes (`9/9`) when restored.

- **P12**: Audited test files and replaced vacuous constant checks, no-op branches, inline pre-fix bug simulations, and overlap-only recall assertions (`tests/e2e-audit-tier2-boundaries.test.ts` B5.1–B5.5 & B6.1, `tests/e2e-audit-tier1-features.test.ts` F7.1–F7.2, `tests/e2e-audit-tier4-scenarios.test.ts` Scenario 1 step 3, `tests/content.test.ts` Feature 7, `tests/adversarial-m2-rescan.test.ts` Challenges 1/2/5, `tests/detection-benchmark.test.ts` Unicode email + exact-span matching, and `tests/offline-assets.test.ts`), documented the Anti-Vacuity Policy in `CONTRIBUTING.md`, and verified fail-on-revert behavior.

- **P11**: Established `package.json` (`"version": "0.4.1"`) as the single source of truth via `scripts/sync-version.mjs` (`npm run sync:version` / `npm run sync:version:check`), synchronized `package-lock.json`, `manifest.json`, `manifest.firefox.json`, `src/api/config.ts`, `src/landing/index.html`, `src/popup/privacy.html`, and `README.md`, added `#diag-version-value` (`diag_version` in all 7 locales) in **Settings → About & Diagnostics** driven from `chrome.runtime.getManifest().version || CURRENT_EXTENSION_VERSION`, wired `npm run sync:version:check` as a hard CI failure in `.github/workflows/ci.yml` and `release.yml`, and proved both CLI and `tests/version-parity.test.ts` exit `1` on deliberate version drift.
- **P7**: Implemented adaptive mutation debounce (option (a)) across `src/content/normalization/mutation.ts` (`SMALL_BATCH_NODE_THRESHOLD = 10`, `FAST_DEBOUNCE_MS = 16`, `BURST_DEBOUNCE_MS = 150`) and `src/content/content.ts` (`SMALL_BATCH_RESCAN_DELAY_MS = 20`, retaining `BURST_RESCAN_DELAY_MS = 500` for bursts `> 10` nodes; also filtering internal `[data-gw-scan-overlay]` / toast nodes from triggering redundant rescans). Live Chrome 159 latency dropped from `~679 ms` to **`54.4–61.7 ms` (`p50 57.1 ms`)** across `5/5` `characterData` edits and `61.3–62.8 ms` (`p50 61.7 ms`) across `3/3` added-node controls (all well under `< 250 ms`), while preserving `500 ms` burst coalescing.
- **P6 (D4)**: Replaced the 250,000-character whole-page truncation cut-off with chunked windowed scanning (`extractVisibleTextWindows` / `buildCanonicalDocumentWindows` + `chunkFindingsByByteBudget`): scans full pages across consecutive windows (keeping `maxVisibleChars` as a per-window memory safeguard only, default 200-window technical ceiling explicitly disclosed), emits live `SCAN_PROGRESS` -> `POPUP_SCAN_PROGRESS` progress updates, chunks findings past 48 KB across both Chrome IPC hops (`SCAN_RESULT_CHUNK` + `POPUP_STATE_CHUNK`) within `MAX_MESSAGE_BYTES` (64 KB), and renders explicit window coverage / incomplete-window statements in popup/sidepanel UI across all 7 locales (`10,000`-node page now returns **`300/300`** findings across `4` windows in both Run 1 and live Chrome 159).
- **P5**: Updated `EMAIL_RE`, `detectEmails`, and `maskValue("email")` in `src/content/detect.ts` and `isMaskedPreview("email")` in `src/shared/messages.ts` to support Unicode letters/numbers without stripping accents (option (a)), raising Run 1 strict exact-span recall from `21/22 (95.5%)` to **`22/22 (100%)`** (`misses: []`; `josé.maría@example.test` matched cleanly at exact offsets; `1 MB detect p50 = 112.104 ms`; live Chrome `2/2` accented email masks).
- **P3**: Incremental DOM rescans in `src/content/content.ts` now emit updated `SCAN_RESULT` messages via `emitScanResult()` with current session stats, and `handleContentScanResult()` in `src/service-worker/index.ts` accepts matching active-session incremental results when no `pendingScans` entry is open, pushing `POPUP_STATE` and calling `updateBadgeForTab()` (`5/5` live Chrome trials synchronized: `session=1`, `badge="1"`, `popup=1`).
- **P4**: Implemented full staged-document prefix deletion (`docDeleteByPrefix` / `deleteDocBytesByPrefix`), cooperative `AbortController`/`AbortSignal` + offscreen `"cancel"` cancellation through `pdf.ts`/`ocr.ts`/`impl.ts`/`browser.ts`, orphan-only startup purge (`purgeOrphanedStagedKeys`), and truthful popup cancelled state (`Start Over` leaves `0` keys across 1/5/20p; mid-job `Cancel` stops OCR/key growth within 1 s and leaves `0` keys).
- **P2**: Eliminated the `rescan_seg_0` segment/finding ID collision in `src/content/content.ts` by introducing session-scoped monotonic `nextRescanSegId` (`rescan_seg_<N>`) and `nextRescanFindingSeq` (`rescan_<cat>_<N>`) counters reset on `clearSession()` (`3/3` live Chrome batch-removal trials left `0` ghost masks and kept surviving Email/SSN masks aligned).
- **P1**: Fixed the `characterData` mutation blind spot in `src/content/content.ts` (`rescanAffectedRegions`) and `src/content/extract.ts`: in-place text-node edits now re-extract, re-detect (with `enrichAndBoostNames`), rebase surviving findings' combined offsets after segment splices, merge coalesced mutation batches, clear pending batches in `clearSession()`, and update/clear overlay masks cleanly (`5/5` live Chrome trials masked in `669.2–694.1 ms`, `p50 679.2 ms`).
- **Phase 0**: Confirmed baseline at commit `da2024e6aae8f1906c9f9743ce3c8821751cafa1`, added reproducible Run 1 (`tests/benchmark-measured.test.ts`) and Run 2 (`scripts/run2-driver.mjs`) benchmark harnesses, and created root `CHANGELOG.md`.

## [0.4.0] - 2026-11-19

- Baseline release prior to `v0.4.1` tag discrepancy (`GW-BENCH-2026-001`).

---

Last verified on: December 14, 2026
