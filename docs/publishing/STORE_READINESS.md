# GovernWorld Data Authority — Chrome Web Store Readiness

Status of the store-submission materials for the local-first redaction
extension. The listing is live at v0.6.0 (December 21, 2026); v0.7.0 is in
final development and held pending the remaining pre-upload items at the
end of the checklist. All user-facing copy uses **synthetic examples only**; no real
PII/PHI appears in screenshots, listing copy, or disclosures.

**Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.**

## Listing materials

- **Name:** GovernWorld Data Authority
- **Summary:** Local-first PII/PHI detection and redaction for pages and documents. On-device processing keeps your data private.
- **Full description:** See `STORE_DESCRIPTION.md`.
- **Category:** Productivity
- **Primary language:** English
- **Privacy policy URL:** `https://governworld.acrlogic.com/chrome-extension-privacy`
  (packaged in the extension as `privacy.html` and in the repo as
  `docs/security/PRIVACY.md`).
- **Single purpose:** Find and redact sensitive values in content the user
  explicitly chooses to scan. The extension has one purpose and does not
  change behavior based on the site visited.
- **Permission justification:** `PERMISSIONS.md` (also mirrors the manifest).

## Required disclosures (must appear in listing + settings)

1. The extension scans only after an explicit user action (button press).
2. All processing is local by default; no content leaves the device unless
   cloud analysis is enabled (disabled by default, and no cloud feature ships
   in this version).
3. In-page masks are temporary overlays that do not change the source website.
4. Document redaction downloads a new flattened file; the original is never
   modified or uploaded.
5. The extension stores no raw scan content and requests no `*://*` host
   permissions; the only install-time host permissions are the two pinned
   GovernWorld API origins (the pinned Supabase pairing origin and
   `https://api.governworld.acrlogic.com`), unused in standalone LOCAL mode
   unless an organization pairs the seat or the user links an account, and website
   access for always-on paste protection is optional and runtime-granted.
6. Using the extension does not by itself make a user or organization HIPAA
   compliant.

## Settings screen links

The popup settings section includes:

- **Privacy policy** link → packaged `privacy.html` (alongside `legal.html`
  Terms & Conditions, opening via `chrome.runtime.getURL`), matching the
  canonical hosted URL `https://governworld.acrlogic.com/chrome-extension-privacy`.
- **Support** link → `https://github.com/ACR-LOGIC/governworld-extension/issues`
- **Export audit log** → signed, metadata-only audit export.

The links are implemented in `src/popup/index.html`; only the canonical
hosted URL remains external (see checklist).

## Screenshots (captured for store submission)

Generated at **1280×800** on a **local fixture page** (`tests/fixtures/`) with
synthetic data only via `npm run capture:store`. Never capture real customer
content.

1. `01-protection-idle.png` — Redesigned Protection surface in standalone
   local mode with live status pills, Scan trigger, and Document dropzone.
2. `02-findings-masked.png` — Page scan Compliance Risk Scorecard and findings
   list with masked previews before applying overlays.
3. `03-page-masks-applied.png` — Synthetic fixture webpage with isolated Shadow
   DOM overlay masks applied.
4. `04-findings-menu.png` — Findings list with the three-dot findings menu
   (Add to profile / Never block) on synthetic data.
5. `05-document-sandbox.png` — Document sandbox passcode-lock surface.

Requirements for each: no real PII/PHI, no addresses, no URLs with query
parameters visible, no browser chrome identifying real user data, English
text, exactly 1280x800 PNG (`npm run capture:store` validates PNG IHDR).

## Store submission checklist

- [x] Manifest is MV3 with least-privilege permissions (`activeTab`,
      `scripting`, `storage`, `downloads`, `offscreen`, `sidePanel`,
      `contextMenus`, `alarms`; no `<all_urls>`, no `tabs`). Every declared permission
      is justified in `PERMISSIONS.md` and named in `STORE_DESCRIPTION.md`.
- [x] Single-purpose description aligned with actual behavior.
- [x] Privacy policy updated (`PRIVACY.md` & `privacy.html`, versioned v2.4.0)
      alongside `legal.html` Terms & Conditions (v2.2.0) reflecting standalone
      local operation and GovernWorld Data Authority License v1.0 source-available licensing, with support
      contact and published at the canonical URL.
- [x] Permission justification drafted (`PERMISSIONS.md`).
- [x] Listing description finalized in `STORE_DESCRIPTION.md` to match the
      enforced local-only behavior and current permissions.
- [x] All fixture/test content synthetic.
- [x] Release packaging tooling: `npm run release:zip` builds from the
      reviewed commit (refuses un-reviewed HEAD) and emits
      `release/governworld-redaction-<commit>.zip` for store submission.
- [x] Manifest description within the 132-character store limit (shortened
      2026-08-21); extension icons (16/32/48/128) added to the manifest and
      packaged in `dist/icons/`.
- [x] Accessibility-surface scan shipped report-only (`source:"attr"`,
      `aria-label`/`alt`/`placeholder`/`title`, DOM never mutated, no raw
      attribute values stored) — disclosed in PRIVACY.md and listing copy.
- [x] Privacy policy published at
      `https://governworld.acrlogic.com/chrome-extension-privacy` (the
      extension's own notice — not the website policy at `/privacy`) and linked
      from the popup's settings section and the listing.
- [x] Screenshots captured from a local synthetic fixture page in
      `release/screenshots/`, via `npm run capture:store`. The store requires at
      least one **1280x800** image and accepts at most 5; the script reads each
      PNG's IHDR and fails unless every image is exactly 1280x800. The UI
      walkthrough cannot produce these (it shoots `fullPage` at a 1280x900
      viewport, so any overflowing surface captures at 1265px wide).
- [x] Small promo tile (**440x280**, required; only the 1400x560 marquee tile is
      optional) at `release/images/promo-tile-440x280.png`, via
      `npm run capture:promo`. Brand tokens are read from `src/popup/popup.css`
      so the tile cannot drift from the product's colours.
- [x] Store icon is 128x128 (`icons/icon-128.png`), already declared in the
      manifest.
- [x] Packaged artifact verified independently of `dist/`:
      `npm run verify:zip <zip>` extracts the release ZIP and loads it in
      Chromium, asserting the manifest sits at the archive root, every manifest
      reference and offline asset is present, both legal pages are packaged and
      linked, and all five pages load CSP-clean.
- [x] Final review that no real PII/PHI appears in any listing asset
      (synthetic fixtures + secret scan; see `RELEASE_EVIDENCE.md`).
- [x] Security review sign-off before submission (APPROVED by the principal, 2026-09-29,
      2026-08-22; recorded in `RELEASE_EVIDENCE.md`).
- [x] Commit approved, then generate the release zip from the exact reviewed
      commit and record artifact SHA-256 in `RELEASE_EVIDENCE.md`.
      (that commit no longer exists after the 2026-09-29 history rewrite, and the archive was never retained)
- [x] Side panel added (`sidePanel` permission, `Alt+Shift+P`) as a persistent
      scanning/document/account surface.
- [x] Notifications shipped as an **optional** permission (`notifications`),
      requested at runtime only when the user enables the toggle.
- [x] Optional-permission UX: no new permission is required at install.
- [x] Account linking (gateway origin + `gw_` API key) is fail-closed and
      reuses the existing tenant — no onboarding/tenant-provisioning in the
      extension; profile + extension add-on purchase ride the existing
      Stripe checkout/webhook/entitlement plane.
- [x] Developer preset added — API keys & secrets category (OpenAI, Anthropic,
      Google, Stripe, GitHub, Slack, SendGrid, npm, Twilio, Databricks, AWS,
      Azure, private keys, JWTs, connection strings, credential assignments)
      selectable via the Developer preset or Custom.
- [x] Preset behavior: Custom = all checkboxes; HIPAA/PCI/GDPR/Developer
      auto-select their covered categories; unchecking any box reverts the
      preset to Custom.
- [x] Preset transitions are recorded in the signed audit log
      (`preset_applied` / `preset_overridden` with the active category set) so
      reviewers can trace why a category was not redacted.
- [x] One-time "Please verify your work" accuracy notice (pattern-based
      detection is not guaranteed complete) shown after the first scan.
- [x] Instructions section in the side panel (page scanning, keyboard
      shortcuts, side panel, document redaction, accuracy).
- [x] Optional redaction labels (`maskPlaceholders`): when enabled, applied
      mask blocks show a short white label (e.g. `[SSN]`, `[DOB]`,
      `[API KEY]`) identifying what was covered. Off by default.
- [x] **Release v0.4.0 packaging & CI pipeline:** Automated via `.github/workflows/release.yml` on tag `v0.4.0` (verified locally via `npm run build:all` and `node scripts/verify-release-zip.mjs <zip> --check-only`; historical `2597aec` v0.2.0 submission record preserved in `RELEASE_EVIDENCE.md`).
- [x] **v0.6.0 screenshots refreshed 2026-12-17:** new 1280x800 set
      captured from the actual 0.6.0 build, including Checkout Guard and
      Parental Control panels (see NOTES with the capture set).
- [x] **v0.6.0 docs synced 2026-12-17:** CHANGELOG finalized for 0.6.0;
      STORE_DESCRIPTION adds Checkout Guard, Parental Control, and the
      why-free three-tier section; license v1.0 merged (PR #140).
- [ ] **v0.6.0 promo video:** file checked (1920x1080, 37.5s); YouTube
      upload + listing URL pending Andres's go and end-card tagline call
      (see `STORE_VIDEO.md`).
- [ ] **v0.6.0 pre-upload:** record the v0.5.0/v0.5.1/v0.6.0 evidence blocks
      (exact SHA, artifact checksums, sign-off) in `RELEASE_EVIDENCE.md`
      from the actual release artifacts — no checksums are recorded here in
      advance.
- [ ] **v0.6.0 pre-upload:** final legal-wording review of `privacy.html`
      (v2.5.0) and `legal.html` (v2.2.0), and confirm the hosted privacy
      notice matches the packaged pages before upload.
- [ ] **v0.6.0 pre-upload:** live-browser spot checks on the release build
      (guard re-arm after reload, waiting banner and `…-redacted.pdf`
      filename, same-document navigation rescan, manual cover over a
      picture) before the store upload.

## Deployment note (gateway adapter, spec step 8)

Step 8 (optional cloud/gateway analysis) is **not implemented** because no
gateway deployment mode exists for the extension — the spec's request
contract is a proposal and no server endpoint implements it. Shipping a live
adapter against a nonexistent backend would be speculative. Consequently the
**Cloud analysis** radio in the popup is disabled, and the service worker
rejects any `POPUP_SET_MODE`/scan attempt with `mode: "cloud"` (fail closed,
deny-by-default) until a gateway is deployed, authenticated, auditable, and
has a defined privacy/compliance posture. The store listing must not claim
cloud analysis exists.

The side-panel **account linking** surface is a distinct, opt-in feature: it
only stores a user-pasted gateway origin + API key for profile display and
Stripe checkout of the extension add-on. It never sends scan content and does
not enable cloud analysis. Because `TRUSTED_POLICY_PUBLIC_KEY_JWK.x` is
unconfigured (fail-closed default), managed mode is unavailable and this
submission targets standalone local-only operation.

---

Last verified on: December 28, 2026