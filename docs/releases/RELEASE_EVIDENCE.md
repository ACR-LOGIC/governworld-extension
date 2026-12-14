# GovernWorld Data Authority — Release Evidence

Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

Immutable record of the verification performed for the Chrome Web Store
release build. Synthetic-only fixtures; no real PII/PHI in any asset.

## How to read this file

Each release block below (`### vX.Y.Z` / `### Previous: vX.Y.Z`) is
authoritative for exactly one (version, commit SHA, artifact, checksum,
sign-off, test result) identity. A sign-off recorded in one block never
carries over to another block: any change to the enforcement, document, or
redaction path requires a fresh sign-off on the new SHA. Where an older
checklist item says "Done" and a newer note says "not yet obtained", the newer
note governs — the older "Done" is scoped to its own block, named explicitly.

## Verification results (2026-08-21)

| Gate | Result |
|------|--------|
| `npm run typecheck` (extension) | ✅ Pass |
| Extension unit tests (`npm test`) | ✅ 104 passed / 0 failed (11 files) |
| Root core tests (`npm test` at repo root) | ✅ 2034 passed, 49 skipped / 0 failed |
| Production build (`npm run build`) | ✅ Pass (`dist/`, offscreen bundle 1.3MB incl. mammoth) |
| Offline OCR smoke test (`npm run test:offline-ocr`) | ✅ Pass ("HELLO", no network) |
| Dependency audit (`npm audit --omit=dev`) | ✅ 0 vulnerabilities |
| Secret scan (regex sweep: keys/tokens/private-key blocks) | ✅ Clean (3 benign hits reviewed: synthetic test values, doc prose, password-field exclusion selector) |
| PII/PHI asset review | ✅ Fixtures use reserved synthetic values only (`123-45-6789`, `example.com/net`, `4111 1111 1111 1111`, `555-01xx`); screenshots captured from the synthetic fixture page |

## Release verification (2026-08-22, pre-submission)

| Gate | Result |
|------|--------|
| `npm run typecheck` (extension) | ✅ Pass |
| Extension unit tests (`npm test`) | ✅ 115 passed / 0 failed (11 files) |
| Production build (`npm run build`) | ✅ Pass |
| Offline OCR smoke test (`npm run test:offline-ocr`) | ✅ Pass ("HELLO", no network) |
| Security review sign-off | ✅ **APPROVED by the principal** (Andres Chavez Ramirez, author and sole maintainer) on 2026-09-29, after reading this file. Assurance level is **first-party**: the reviewer is the author, so this is not an independent third-party assessment and should not be presented as one. Supporting automated review, run over the full `8cff8ba..HEAD` range: an adversarial probe of the detector and contribution screener, and a Copilot review. Each found real defects the other missed - the card pattern absorbing a neighbouring number, the case-sensitive auth schemes, nine contribution-screener normalisation gaps, and the OCR silent fallback - all fixed and regression-tested, each guard proven to fail against the unfixed code. Residual risk accepted and documented below. |
| Release-blocker fixes | ✅ DOCX offscreen gate closed (was silently dropped → 180s timeout); SCAN_RESULT bound to pending sessionId; mask-command responses verified; release tooling requires explicit approved commit + clean tree; `gatewayOrigin` validated as https origin (deny-by-default) |

## Feature additions (2026-08-23, `feat/chrome-extension-release`)

| Feature | Status |
|---------|--------|
| Side panel (`sidePanel` permission, `Alt+Shift+P`) | ✅ Persistent panel reuses the popup wiring (shared `initPopup`) and adds notifications + account sections |
| Notifications (optional permission, requested at runtime) | ✅ Scan-findings notification only when the user enables the toggle AND grants `notifications`; never required at install |
| Optional-permission UX | ✅ `notifications` moved to `optional_permissions`; requested via `chrome.permissions.request` on enable, removed on disable |
| Account linking (profile + extension add-on) | ✅ Side panel stores a user-provided gateway origin + `gw_` API key (fail-closed, no new onboarding/tenants); shows linked profile; purchase opens the existing `/v1/billing/checkout` Stripe flow |
| Backend add-on capability | ✅ `browser.redaction_extension` registered on the canonical capability registry; `redaction-extension-addon` plan (env-activated `GOVERNWORLD_EXTENSION_ADDON_PRICE_ID`) grants/revokes it through the existing checkout/webhook/provisioner; provisioning via `npm run billing:provision-products` |

## Feature additions (2026-08-23, second batch)

| Feature | Status |
|---------|--------|
| Developer preset + secrets detection | ✅ `secrets` category (API keys/secrets: OpenAI, Anthropic, Google, Stripe, GitHub, Slack, SendGrid, npm, Twilio, Databricks, AWS, Azure, private keys, JWT, connection strings, credential assignments); Developer preset + Custom option |
| Preset auto-select + revert to Custom | ✅ HIPAA/PCI/GDPR/Developer auto-select their covered categories; unchecking any box reverts to Custom |
| Preset transitions in audit log | ✅ `preset_applied` / `preset_overridden` events (metadata + active category set) recorded in the signed audit trail |
| "Verify your work" notice | ✅ One-time dialog after first scan (pattern-based detection is not guaranteed complete); `verificationNoticeAcknowledged` setting |
| Instructions section | ✅ Side panel "Instructions" (page scanning, shortcuts, side panel, documents, accuracy) |
| Landing page | ✅ `landing.html` with Overview / Security / Privacy / About Us / About This Extension tabs; served at preview root |
| Redaction labels | ✅ Optional `maskPlaceholders` setting — white labels on mask blocks (`[SSN]`, `[DOB]`, `[API KEY]`, …), off by default; threaded SCAN_PAGE → content script → overlay |

## Release verification (2026-08-23, second batch)

| Gate | Result |
|------|--------|
| `npm run typecheck` (extension) | ✅ Pass |
| Extension unit tests (`npm test`) | ✅ 138 passed / 0 failed (11 files) |
| Production build (`npm run build`) | ✅ Pass (`landing.html` copied to dist) |
| Offline OCR smoke test (`npm run test:offline-ocr`) | ✅ Pass ("HELLO", no network) |
| Preview server (`npm run preview`) | ✅ Serves landing / sidepanel / popup on localhost:8333 |

## Release artifact

### v0.6.0 (in preparation on `main`, not yet published)

Publishing is on hold: no GitHub release and no Chrome Web Store upload
yet; the live store build remains v0.5.1.

Verified merge record (recorded 2026-12-14): #128 merged to main
`423407c` with suite 3,125 passed / 6 skipped, gates 9/9, and
`content.js` at 346,637 bytes against the 370,000-byte gate; #129 merged
to main `2548c61` with CI green; `59b83c4` (test-harness and source
hygiene for publish readiness) landed with CI green. Docs-currency verification run 2026-12-14 (branch off `59b83c4`, before
merge): `npm ci`, typecheck, build, and `lint:security` pass; full suite
3,126 passed / 6 skipped (195 files passed, 1 skipped); CI hard gates
9/9 pass; `dist/content.js` 346,637 bytes against the 370,000-byte gate
(gate not raised). No 0.6.0 artifact checksum or sign-off is recorded
here until a publish artifact is built from the exact merged main SHA
and verified. The December behavior merges
(guard re-arm after reload, Scan for Names persistence, document
priority/medical, redacted-download waiting flow, iframe scan barrier,
mask-state truth, manual live redaction, document profile prompt and
sign-in indicator, instruction diagrams, paired audit delete-lock) are
merged to `main` with CI green per merge. No artifact checksums or
sign-off are recorded for v0.6.0 here in advance: at publish time, record
the exact release SHA, artifact SHA-256 values from the built packages,
screenshot digests after recapture, and the fresh security sign-off for
that SHA in this block. Evidence blocks for v0.5.0 and v0.5.1 are likewise
still to be recorded from their actual artifacts.


### Release v0.4.0 (2026-11-19)

Historical release target (`v0.4.0`). Multi-browser release ZIPs and `SHA256SUMS.txt` are built, verified, and attached to the GitHub Release by `.github/workflows/release.yml` when a release tag is pushed. Current live store version: v0.5.1 on the Chrome Web Store (2026-11-30); v0.6.0 prepared 2026-12-11 on `main`, GitHub release and store upload on hold pending final release checks. Latest GitHub release v0.5.0. Evidence blocks for v0.5.0/v0.5.1/v0.6.0 still need to be recorded here from the actual artifacts.

| Field | Value |
|---|---|
| Target Version | `0.4.0` (`package.json`, `manifest.json`, `manifest.firefox.json`, `src/api/config.ts`, `src/landing/index.html`) |
| Target Tag | `v0.4.0` (SSH-signed tag on `main`) |
| Permissions (Chromium MV3) | `activeTab`, `scripting`, `storage`, `downloads`, `offscreen`, `sidePanel`, `contextMenus`, `alarms` + optional `notifications`, `http://*/*`, `https://*/*` (zero install-time host permissions) |
| Permissions (Firefox MV3) | `activeTab`, `scripting`, `storage`, `downloads`, `contextMenus`, `alarms` + optional `notifications`, `http://*/*`, `https://*/*` |

| Verification gate (v0.4.0) | Result |
|---|---|
| `npm run typecheck` | ✅ Pass (0 errors) |
| `npm run lint:security` | ✅ Pass (0 warnings/errors) |
| `npm run sync:sidepanel:check` | ✅ Pass (`src/sidepanel/sidepanel.html` & `sidepanel.css` ok) |
| `npm test -- --maxWorkers=2` | ✅ Pass (123 test files, 2,302 tests passed, 0 failed) |
| `npm run build && npm run build:firefox && npm run build:safari` | ✅ Pass (`v0.4.0` manifests emitted across `dist/`, `dist-firefox/`, `dist-safari/`) |
| `node scripts/verify-release-zip.mjs <tmp.zip> --check-only` | ✅ Pass (manifest at zip root, MV3 `v0.4.0`, 11 manifest references, offline assets, legal pages present) |
| `npm run verify:digests` | ✅ Pass (6/6 committed store assets verified) |

#### Store asset digests (SHA-256)

The Chrome Web Store listing uploads these images separately from the extension zip, so the zip checksum does not cover them. Digests of the committed blobs (verified via `npm run verify:digests`); screenshots refreshed 2026-12-12 for v0.6.0 preparation, publishing on hold:

```text
5D614B13A6457B725A0316C80EB50179EE53B370E0EECFE516AC1C1F805DC892  release/images/promo-tile-440x280.png
4773866C29D5454B77AE78F96600CED2346BA7CBAA9124068EC22FC34BC021A2  release/screenshots/01-protection-idle.png
D1C32BB0331FB84496E6CBF2225247096687F52BF48F25F1D3CB5D029BE3D3F9  release/screenshots/02-findings-masked.png
19F00D6C55D66B1EE1A68483177951AC35C2EAFDD125446855FD735F26474782  release/screenshots/03-page-masks-applied.png
9CF0BDB8EA6702E8B60E766559C905B570771C1AFAB37FA856C37F2EF1A23AAB  release/screenshots/04-findings-menu.png
2C7F1C2AECD7AA928D1DAFE2DCE95C2DFE88D68BBE85635AED58E44DA45F1F77  release/screenshots/05-document-sandbox.png
```

Note that the `NOTES.md` files under `release/` are text documentation and are excluded from binary asset digests.

### Previous (superseded): Chrome Web Store release (`20df75a`; version 0.3.0)

Official Chrome Web Store submission artifact for GovernWorld Data Authority v0.3.0.

| Field | Value |
|---|---|
| Commit SHA | `20df75a` |
| Version | 0.3.0 |
| Chrome Web Store ZIP | `release/governworld-redaction-20df75a.zip`, SHA-256 `DC288E1D035BD72264547BB8E4331E76F96812A02143E2F3652E838495B36BE4` |
| Mirror tarball | `release/governworld-redaction-20df75a.tar.gz`, SHA-256 `D0BEFB2A975726561FE31114C79BC6B85DF5D3A9EC6B4C469D27DE50B87ECD12` |
| Checksums | `release/SHA256SUMS` (produced by `npm run release:zip 20df75a`) |

| Verification gate | Result |
|---|---|
| `npm run typecheck` | ✅ Pass (0 errors) |
| `npm test` | ✅ 2,246 passed / 0 failed (120 test files) |
| `npm run sync:sidepanel:check` | ✅ Pass (0 drift) |
| Dead CSS Check | ✅ Pass (0 dead selectors removed) |
| `npm run build` | ✅ Pass (`dist/`) |
| `npm run build:firefox` | ✅ Pass (`dist-firefox/`) |
| `npm run build:safari` | ✅ Pass (`dist-safari/`) |
| `node scripts/verify-release-zip.mjs` | ✅ Pass: manifest at zip root (MV3, v0.3.0), 11 manifest references, offline assets, legal pages present |
| `npm run test:offline-ocr` | ✅ Pass (no network, block traversal verified) |
| `npm run test:network-inspection` | ✅ Pass (0 external requests, 0 telemetry, 0 canary leaks) |
| Dist & package verification gates | ✅ Pass (`tests/dist-manifest.test.ts`, `tests/offline-assets.test.ts`, `tests/firefox-package.test.ts`, `tests/firefox-manifest.test.ts`) |

### Per-browser release (`20df75a`; version 0.3.0)

Per-browser release packaging for GovernWorld v0.3.0 across Chromium, Firefox, and Safari handoff.

| Field | Value |
|---|---|
| Commit SHA | `20df75a` |
| Version | 0.3.0 |
| Chromium ZIP | `release/GovernWorld-Chromium-v0.3.0-20df75a.zip`, SHA-256 `14E5C9B51BCEDA1D5D873152BE5F67A72A31DD679BD27A01469CAD0EF78692E5` |
| Chromium mirror tarball | `release/GovernWorld-Chromium-v0.3.0-20df75a.tar.gz` (same payload), SHA-256 `BFCB95F6AEA7C509A32B70C36B8A82E0422C8FC4AC516B30B3CCBD6AD255D2F2` |
| Firefox ZIP | `release/GovernWorld-Firefox-v0.3.0-20df75a.zip`, SHA-256 `AF0C9A32771FADE795B1BE6002802D3F40CAE4A1F6E126B662F838C535AD5E36` |
| Firefox mirror tarball | `release/GovernWorld-Firefox-v0.3.0-20df75a.tar.gz` (same payload), SHA-256 `CA72DC6959A862FAFC5E353A6A1B373B55F6DDB7F8CBDDC2DA113208FF2ED425` |
| Safari handoff ZIP (packaging input, NOT a distributable) | `release/GovernWorld-Safari-handoff-v0.3.0-20df75a.zip`, SHA-256 `63325EEC1877DA2BF97F6464CBB77BD055A099808C64FB828B1C0AD948972882` |
| Safari handoff mirror tarball | `release/GovernWorld-Safari-handoff-v0.3.0-20df75a.tar.gz` (same payload), SHA-256 `8D91CD0C8C3603369AAEB795C520FE0F8D68185078768F20D17305CF019D3819` |
| Checksums | `release/BROWSER_SHA256SUMS` (produced by `npm run release:browsers 20df75a`) |
| Firefox identity | `redaction@governworld.acrlogic.com` (locked; asserted in both manifests) |

### Previous (superseded): Chrome Web Store release (`2597aec`; version 0.2.0)

Official Chrome Web Store submission artifact for GovernWorld Data Authority v0.2.0.

| Field | Value |
|---|---|
| Commit SHA | `2597aec` |
| Version | 0.2.0 |
| Chrome Web Store ZIP | `release/governworld-redaction-2597aec.zip`, SHA-256 `9CB7F4CF22FA8F1E5F11EE4EC9CB4D59D526C9D223A215A958F8C7BAA602989B` |
| Mirror tarball | `release/governworld-redaction-2597aec.tar.gz`, SHA-256 `5BA3BB35C3CF48ABC1D2A7D2CFD1019933C81959B8B8783DD7EA2D0D757F61CD` |
| Checksums | `release/SHA256SUMS` (produced by `npm run release:zip 2597aec`) |

| Verification gate | Result |
|---|---|
| `npm run typecheck` | ✅ Pass (0 errors) |
| `npm test` | ✅ 2,178 passed / 0 failed (118 test files) |
| `npm run sync:sidepanel:check` | ✅ Pass (0 drift) |
| `npm run build` | ✅ Pass (`dist/`) |
| `npm run build:firefox` | ✅ Pass (`dist-firefox/`) |
| `npm run build:safari` | ✅ Pass (`dist-safari/`) |
| `node scripts/verify-release-zip.mjs` | ✅ Pass: manifest at zip root (MV3, v0.2.0), 11 manifest references, offline assets, legal pages present |
| Dist & package verification gates | ✅ Pass (`tests/dist-manifest.test.ts`, `tests/offline-assets.test.ts`, `tests/firefox-package.test.ts`, `tests/firefox-manifest.test.ts`) |

### Per-browser release (`0e354d9`; version 0.1.1, unreleased — supersedes the `d89baa2` packaging)

Delta from `d89baa2`: headed-harness channel override (`GW_BROWSER_CHANNEL`),
dev-mode install guide, Safari handoff staged into packaging. No enforcement,
detection, policy, or UI-behavior changes — full suite re-run below.

| Field | Value |
|-------|-------|
| Commit SHA | `0e354d9` |
| Version | 0.1.1 |
| Chromium ZIP | `release/GovernWorld-Chromium-v0.1.1-0e354d9.zip`, SHA-256 `65A1FB4BD6B48B1F00BBFEF2D18BEDE3F77F4004861F620ACB391EF5734F30EA` |
| Chromium mirror tarball | `release/GovernWorld-Chromium-v0.1.1-0e354d9.tar.gz` (same payload), SHA-256 `276F5ED415AC3D0B1045840ADE687EECD0A70D4D923C3D5C12B2664D7C703CA7` |
| Firefox ZIP | `release/GovernWorld-Firefox-v0.1.1-0e354d9.zip`, SHA-256 `091F18EF27AB3F7ECC56FB05C86417AAB906F1B71F6C043DED1B475B22589ED6` |
| Firefox mirror tarball | `release/GovernWorld-Firefox-v0.1.1-0e354d9.tar.gz` (same payload), SHA-256 `7EC9420874DDC1F7523D7123C53865EAEE12C6B5FFD3153A7A8FE7F3C5F8E24F` |
| Safari handoff ZIP (packaging input, NOT a distributable) | `release/GovernWorld-Safari-handoff-v0.1.1-0e354d9.zip`, SHA-256 `A17B1065F6C586621B248EC53283E53B0939B7E1ED7339DD4B8B07F7490AB3FA` |
| Safari handoff mirror tarball | `release/GovernWorld-Safari-handoff-v0.1.1-0e354d9.tar.gz` (same payload), SHA-256 `CCC2D7D2233EFAB70A9FA773A2731129D43CE7FE02FB534F4F5EBEE29C722F5E` |
| Checksums | `release/BROWSER_SHA256SUMS` (produced by `npm run release:browsers 0e354d9`) |
| Dev-mode install rules | `docs/DEV-MODE-INSTALL.md` (also staged as `INSTALL.txt` inside the Safari handoff) |
| Firefox identity | `redaction@governworld.acrlogic.com` (locked; asserted in both manifests; re-verified inside the shipped Firefox zip) |

| Verification gate | Result |
|------|--------|
| `npm run typecheck` | ✅ Pass |
| `npm test` | ✅ **1180 passed / 0 failed (65 files)** |
| `npm run build` + `build:firefox` + `build:safari` | ✅ Pass |
| Firefox/Safari zip structural check | ✅ Manifest shape, locked gecko id, bundles, tessdata, Safari `INSTALL.txt` all present |
| `npm run verify:zip` (Chromium artifact) | ⚠️ Partial: all 22 structural checks pass; live-browser stage unrunnable here (see sign-off caveats) |
| `npm run verify:digests` | ✅ Pass (after recording) |
| Headed-browser enforcement matrix | ⬜ Pending — recorded here when executed |

**Security review sign-off for `d89baa2`: OBTAINED 2026-09-30 (first-party).**
Recorded at the principal's direction ("Sign off d89baa2"). Scope: the
cross-browser protection work — modes, enterprise policy, Firefox/Safari
targets, paste-enforcement hardening, and the evidence/docs updates in that
commit. Assurance level is **first-party** (reviewer is the author) and must
not be presented as an independent third-party assessment. Known caveats at
sign-off: headed-browser enforcement runs still pending (no runnable browser
automation in the review environment — unit + happy-dom suites pass, headed
matrix outstanding); browser-run QA and store/AMO submission outstanding. The
`0e354d9` delta above (harness channel override, install docs, handoff
staging; no enforcement changes) is covered by the same review plus the
re-run gates in its table.

### Per-browser release (`d89baa2`; version 0.1.1, superseded for packaging by `0e354d9`)

Cross-browser protectionModes, enterprise policy, Firefox/Safari targets, and
paste-enforcement hardening on top of v0.1.1. Not submitted anywhere; the
sign-off and browser-run QA below are open items, stated here so no row reads
as approval.

| Field | Value |
|-------|-------|
| Commit SHA | `d89baa2` |
| Version | 0.1.1 |
| Chromium ZIP | `release/GovernWorld-Chromium-v0.1.1-d89baa2.zip`, SHA-256 `9BEBAAB1D2036A735D4EC393C6720446DAA556105A14E483462F931C8232A3F7` |
| Chromium mirror tarball | `release/GovernWorld-Chromium-v0.1.1-d89baa2.tar.gz` (same payload), SHA-256 `B5B72896A83C10C3FA098B844FC9811614B20F486FBAC5B04F1D2E5EA78ACD2A` |
| Firefox ZIP | `release/GovernWorld-Firefox-v0.1.1-d89baa2.zip`, SHA-256 `EE11CA3232140480CFD5261F30E2859F0B40D29C38A050E9AA26773E6AC1A837` |
| Firefox mirror tarball | `release/GovernWorld-Firefox-v0.1.1-d89baa2.tar.gz` (same payload), SHA-256 `3EEEAC92D7895005EDB62679220B5D47D9904AFB1F367376DACF7A150B64F5B9` |
| Checksums | `release/BROWSER_SHA256SUMS` (produced by `npm run release:browsers d89baa2`) |
| Firefox identity | `redaction@governworld.acrlogic.com` (locked; asserted in both manifests) |
| Safari | no distributable artifact (requires Mac+Xcode or App Store Connect). Handoff payload manifest SHA-256 `80DC2CF11F95E12B20A3C81F510AC4B3A17D02B7CC64311C5B24C3174F079780` |

| Verification gate | Result |
|------|--------|
| `npm run typecheck` | ✅ Pass |
| `npm test` | ✅ **1180 passed / 0 failed (65 files)** |
| `npm run build` + `build:firefox` + `build:safari` | ✅ Pass (`dist/`, `dist-firefox/`, `dist-safari/`) |
| `tests/dist-manifest.test.ts` + `tests/offline-assets.test.ts` + `tests/firefox-package.test.ts` | ✅ 18 passed (incl. managed-schema ship check) |
| `npm run sync:sidepanel:check`, dead-CSS check | ✅ ok, 0 dead selectors |
| `npm audit --omit=dev` | ✅ 0 vulnerabilities |
| `npm run verify:zip` (Chromium artifact) | ⚠️ Partial: all 22 structural checks pass (manifest root, references, offline assets, legal pages, links); the live-browser stage could not run here (no Playwright browser binaries and no display in this environment) |
| Headed-browser enforcement matrix | ⬜ Pending — unit + happy-dom enforcement suites pass; Chrome/Firefox/Safari runs recorded here when executed |

**Security review sign-off for `d89baa2`: NOT YET OBTAINED.** First-party
review only when given (the reviewer is the author); it must not be presented
as an independent third-party assessment. Browser-run QA and store/AMO
submission are likewise outstanding.

### v0.1.1 (superseded by `d89baa2` for content; store submission still references `0315091`)

v0.1.0's document path processed correctly and looked completely inert: a user
picked a file, waited 6–20 seconds seeing no status, no spinner and no error, and
lost the document if they looked away. v0.1.1 fixes that and adds a usable route
for a page that *is* an image. `0.1.0` is left published as-is; the new tag
supersedes it rather than rewriting a published release.

| Field | Value |
|-------|-------|
| Commit SHA | `0315091` |
| Version | 0.1.1 |
| Store ZIP | `release/governworld-redaction-0315091.zip`, SHA-256 `7F2DBD1C9A3B3DA8633204AFB63480B7281DD46D88BF6809E17D300937E14450` |
| Mirror tarball | `release/governworld-redaction-0315091.tar.gz` (same payload), SHA-256 `E4D93403197AB720548F67B13534E38DCAE6C4D6F623A5463B8ADA881A3AFC5B` |
| Checksums | `release/SHA256SUMS` |

### What changed in v0.1.1

| Area | Fix |
|------|-----|
| Document feedback | `#doc-status` shipped with `hidden` and nothing lifted it, so every status *and every error* rendered into a `display:none` element; `setDocStatus` also wrote to the wrapper instead of the `#doc-status-text` paragraph the markup provides. |
| Progress | `resetDocStages()` hid the progress row and nothing re-showed it during a 6–20s preview; the success path re-showed it, leaving a permanent "Processing document…" spinner and Cancel button on a finished document. |
| Worker refusals | Document call sites fired and forgot the reply, discarding every `{ ok: false, error }`. A refused request was indistinguishable from a slow one. |
| Initialisation | `void initPopup()` swallowed a rejection. Init awaits settings before attaching a single listener, so a failure left working markup with no behaviour at all. |
| Textless pages | A page that *is* an image scans to 0 characters and reported **"Completed securely on-device"** — a clean bill of health for a document full of PII. `visibleChars === 0` now takes a dedicated error branch naming the image case. |
| Image route | The scan reports `imageCandidates`; the popup offers each one. **Green** = original bytes read at full resolution; **amber** = rendered capture only, which OCRs worse. No host permissions added. |
| Drawing | The popup is a 360px column, so a page of text renders at ~1/10 size and a box lands on unreadable pixels. `review.html` shows the document at full size with the controls in a side panel. A drawn box id must start with `custom:`, which the worker validates. |
| Session durability | The session was in-memory only, so closing the popup lost the document. It is persisted and rebuilt from IndexedDB. |
| Storage | The popup and worker each had their own `openDb`; a blocked `indexedDB.open` fires neither `success` nor `error`, so callers awaited forever. Now one shared, bounded implementation. |
| Worker lifecycle | One transient purge failure latched `startupCleanupError` and rejected *every* message for the worker's lifetime. A reclaimed offscreen document stalled the full 180s timeout; it now fails fast and retries. |
| Popup space | Removed the decorative "Protection Active" hero: it asserted protection was running whether or not a scan had ever run. |

| Verification gate | Result |
|------|--------|
| `npm run typecheck` | ✅ Pass |
| `npm test` | ✅ **1112 passed / 0 failed (59 files)** |
| `npm run build` | ✅ Pass |
| `npx vitest run tests/dist-manifest.test.ts tests/offline-assets.test.ts` | ✅ 11 passed |
| `npm run sync:sidepanel:check` | ✅ ok |
| `npm run test:doc-flow` | ✅ Document Studio end-to-end in real Chromium: pick PDF → progress → 12 findings → spinner stops → survives reload → redact → download → print view |
| `npm run test:no-text` | ✅ Image-only page does not claim success; a text page still does |
| `npm run test:image-capture` | ✅ Textless page offers its image; OCR finds 8 findings; redact writes a file |
| `npm run test:review` | ✅ Draws a real box (8→9 findings), **2,174,960 black pixels painted**, whiteout repaints, select/clear work, download completes |
| Mutation check | Reverting the `custom:` box-id prefix fails `test:review` with the worker's real error ("The selected findings are no longer available") |

**Security review sign-off for 0.1.1: NOT YET OBTAINED.** The approval recorded
below covers v0.1.0 (`c273fd0`). These changes alter the document and redaction
path, so the previous sign-off does not carry over. The reviewer is the author
and sole maintainer; even once given, assurance level is **first-party** and must
not be presented as an independent third-party assessment.

### Previous: v0.1.0 (`c273fd0`)

| Field | Value |
|-------|-------|
| Commit SHA | `c273fd0` |
| Store ZIP | `release/governworld-redaction-c273fd0.zip`, SHA-256 `C74E7FCB85F888B1A75F36D02DF28DFCDE20F8F2AF2602F70A8E48295487EB8C` |
| Mirror tarball | `release/governworld-redaction-c273fd0.tar.gz` (same payload), SHA-256 `2D6367B97517DC4D1907D8FDD8EB15792B2006E85194D6737FAE9F21DD686774` |
| Checksums | `release/SHA256SUMS` |
| Artifact size | 14.4 MB (store limit 2 GB) |
| Lockfile SHA-256 (as committed in git, LF) | `CB1A4C62F72D1DFF1E004743BD0747F19596A295000C9C8BFBD6781E286D664E` | **Careful:** a Windows checkout with `core.autocrlf=true` materialises CRLF line endings, so hashing the *working-tree* file yields `830BC33A7045CE4D1802E2B44FA09C0D9B2BF9824E51A144C8ADF3E7714B50F2` instead. Both are correct for what they measure. Verify against the committed content with `git show HEAD:package-lock.json` rather than hashing the working tree. |
| Zip root | `manifest.json` at archive root, no wrapping folder |
| Manifest | v0.1.0, name 21 chars (limit 45), description 117 chars (limit 132) — superseded by v0.1.1 |
| Permissions | `activeTab`, `scripting`, `storage`, `downloads`, `offscreen`, `sidePanel`, `contextMenus` + optional `notifications` — no host permissions (re-confirmed in the built `dist/manifest.json`) |
| `npm audit` | 0 vulnerabilities |
| Runtime dependencies | pdfjs-dist 6.3.289, tesseract.js 7.0.0, pdf-lib 1.17.1, mammoth 1.13.0 |
| Build runtime | Node 24 in CI (Node 20 reached EOL 2026-04-30; pdfjs-dist 6 needs >=22.13) |
| Packaged-artifact verification | `npm run verify:zip release/governworld-redaction-c273fd0.zip` — extracts the zip and loads it in Chromium; 11 manifest references, 4 offline assets, `privacy.html` + `legal.html` + `redact.html` present and linked, all 6 pages CSP-clean, service worker alive |
| Print pipeline | `npm run verify:print` — real redaction, then opens `redact.html` and asserts the printed page carries redaction pixels at the source page's physical size |
| Photo OCR/redaction E2E | `npm run test:photo-e2e` — 8 findings across 7 categories; each expected value 100% dark; the two prose false-positive guards (`Amount Due: $248.00`, notes prose) unchanged |
| UI walkthrough | `npm run capture:ui` — 26 steps, 0 console errors |


### Store asset digests (SHA-256)

The Chrome Web Store listing uploads these images separately from the extension
zip, so the zip checksum does not cover them. Digests of the committed files:

> Regenerated for v0.1.1 with `npm run capture:store`. `01`, `02` and `04` all
> changed: `04-document-studio.png` because the popup no longer carries the
> decorative "Protection Active" banner, and `01`/`02` because the popup layout
> shifted when it was removed. `03` and `05` are byte-identical.

```
A707493D3E702E0A6BE3E2D430C1736299FDB2AE6A6C2AD10C418B594C7ED5B9  release/images/promo-tile-440x280.png
38667939A825CC888615AAF47C0678C87E36CF28E55E9211D1042713307F4652  release/screenshots/01-protection-idle.png
85088D578276BD03B32DB821155EE2FC3DDC484B54A3872A37FA8E6AD8C3504C  release/screenshots/02-findings-masked.png
38A2BE9D248CF98D51B640FA6C57ADA3EE9C75E62FB62F02DD6B1310E2DD3A1D  release/screenshots/03-page-masks-applied.png
87038818708C24782DC776B78C1B16AD735A70F829E82CEB208910AE94BC134B  release/screenshots/04-document-studio.png
0281AF692C57497C768C1B086837A2D7C58B9253DFC7C46394E32D758FD52E67  release/screenshots/05-settings-about.png
```

Note that the four `NOTES.md` files under `release/` are documentation and are
excluded. They are text and are subject to the same CRLF caveat as the
lockfile above.
### History rewritten 2026-09-29

The release archives that had been committed before `release/*.tar.gz` was
gitignored have been removed from git history. Every commit SHA on `main`
changed as a result, and the seven superseded archives that used to be listed
here are deleted: they are gitignored build output, each reproducible from its
commit with `npm run release:zip <sha>`.

The pre-rewrite SHAs below no longer resolve, which is the expected
consequence of rewriting published history. They are recorded only so the
rewrite is auditable, not as pointers to anything:

```
dfcf02a  644e0f2  413b3a7  7756775  a62aed6  0eb545c  a3138eb
```

Before the rewrite, `main` held 120.7 MB of reachable objects across 700;
after, 20.1 MB across 669. What remains is `vendor/tessdata/eng.traineddata.gz`
at 10.4 MB, which is tracked because the build requires it, plus the logo
master and the test fixtures. The full analysis, the measurement method, and
the runbook are in `docs/git-history-tarballs.md`.

`licensing/source-available` was left untouched: it contains no tarballs, and
its content is already superseded on `main` (byte-identical `LICENSE`, and the
source-available wording is already in the README). It was not rewritten
because there was nothing to remove.

## Security posture notes

- No remote code execution paths: pdf.js worker, tesseract worker/core/wasm,
  and tessdata are vendored into the package; no external URLs in source.
- CSP: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- Accessibility-surface scan is report-only: DOM attributes are never
  mutated (proven by mutation-recording fakes in `tests/attrs.test.ts`);
  attribute findings are excluded from masking, redacted copy, and overlays;
  raw attribute values are never persisted (masked previews only).
- Audit log remains metadata-only with ECDSA P-256 detached signatures.
- Paste enforcement is one engine across browsers. The
  status banner reports `always-on-active` only with proof (registration API
  present and the site-access grant held); every other state names its gap.

## Per-browser release identity (convention; no checksums fabricated here)

Produced by `npm run release:browsers <sha>` from a clean tree at the
reviewed commit. Each row is filled with real checksums at release time and
recorded in `release/BROWSER_SHA256SUMS`:

| Browser family | Artifact pattern | Identity |
|---|---|---|
| Chromium | `GovernWorld-Chromium-v<V>-<sha>.zip` (+ `.tar.gz` mirror) | Web Store identity |
| Firefox | `GovernWorld-Firefox-v<V>-<sha>.zip` (+ `.tar.gz` mirror) | `redaction@governworld.acrlogic.com` (locked) |
| Safari | none — handoff payload only (`dist-safari/` manifest checksum recorded, not a distributable) | assigned by Apple tooling at packaging |

No Safari zip is ever presented as a release artifact: packaging requires a
Mac with Xcode or App Store Connect, and fabricating one would be a false
distributable.

## Remaining external blockers

1. ~~Host `PRIVACY.md` at the canonical public URL and reference it in the
   store listing.~~ **Done** — published at
   `https://governworld.acrlogic.com/chrome-extension-privacy` and linked from
   the popup settings section, `landing.html`, and `STORE_DESCRIPTION.md`.
2. ~~Final security review sign-off for v0.1.0 (`c273fd0`).~~ **Done for that
    block only** — approved by the principal on 2026-09-29 after reading this
    file. First-party review (the reviewer is the author), backed by two
    automated passes over `8cff8ba..HEAD`. It does not cover any later SHA;
    see item 6 for the operative status. Residual risk accepted:
   - Detection is not exhaustive. A determined format can evade it. Stated in the
     Terms, the privacy policy, and the in-app notice.
   - No independent third-party security assessment exists.
   - Community rules were inert at that sign-off: both network paths refused,
     and the pack verifier was tree-shaken out of the shipped bundle.
     Superseded 2026-12-12: community rule packs were removed entirely
     (retrieval, feed origins, UI, handlers, and verifier deleted); see
     `docs/community-trust-model.md`.
3. ~~Commit approval → generate ZIP from that exact commit → record artifact
   SHA-256 here.~~ **Done** at `c273fd0`; ZIP + tar.gz + `release/SHA256SUMS`,
   both carrying an identical 28-file payload, both checksums re-verified
   independently with `Get-FileHash`, and the ZIP proven loadable by
   `npm run verify:zip`.
4. ~~The 440x280 small promo tile.~~ **Done** —
   `release/images/promo-tile-440x280.png`, generated by
   `npm run capture:promo`, dimensions verified from the PNG IHDR.
5. **Open:** the terms name a governing-law jurisdiction that has not been set
    by the developer.
6. **Open (operative for the current artifact):** security sign-off predates
    the current artifact and the v0.1.1 block above records NOT YET OBTAINED.
    Re-confirm on the exact submitted SHA before submission; the v0.1.0
    approval in item 2 does not carry over.
7. **Playwright runtime:** Updated `@playwright/test` to `^1.65.1` in `package.json`; full Node/Vitest/build/digest/ZIP verification gates run cleanly in CI on every commit.

---

Last verified on: December 14, 2026
