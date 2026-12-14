type | file:line or flow | description | repro | severity | role

## Scope inventory (Paranoid Frontend Engineer)
- [ ] manifest.json — manifest V3, declares action.default_popup, side_panel.default_path, background service worker
- [ ] src/popup/index.html — popup markup (app shell, tabs, protection, settings, document studio, scan surface)
- [ ] src/popup/popup.ts — popup/sidepanel shared controller (init, render, scan, masks, document studio, exports)
- [ ] src/popup/entry.ts — popup entry
- [ ] src/popup/findingMenu.ts — per-finding menu actions
- [ ] src/popup/docSandboxUi.ts / docSandboxStrings.ts — document sandbox passcode UI
- [ ] src/popup/uxBlockers.ts — UI helper constants
- [ ] src/popup/redact.html + redact.ts — print/PDF redacted view
- [ ] src/popup/review.html + review.ts — full-screen document review
- [ ] src/popup/legal.html — terms of service
- [ ] src/popup/privacy.html — privacy policy
- [ ] src/sidepanel/sidepanel.html — side panel markup
- [ ] src/sidepanel/sidepanel.ts — delegates to initPopup
- [ ] src/sidepanel/sidepanel.css — side panel styles
- [ ] src/shared/settings.ts — user settings load/save
- [ ] src/shared/enterprisePolicy.ts — managed policy resolution
- [ ] src/shared/siteAccess.js.ts — always-on site access capability
- [ ] src/shared/i18n.js.ts — translation + DOM application
- [ ] src/shared/docSandbox.ts — passcode lock state machine
- [ ] src/shared/docStore.ts / docDb.ts — indexed document store
- [ ] src/shared/scanTruth.ts — finding counts / visibility
- [ ] src/shared/audit.ts — audit log recording/read
- [ ] src/shared/nameProfiles.ts — custom name profiles
- [ ] src/shared/ruleBuilder.ts — plain-language rule builder
- [ ] src/shared/destinationClassifier.ts — AI/EHR destination classification
- [ ] src/shared/complianceScore.ts — compliance scorecard
- [ ] src/shared/billing.ts — billing visibility
- [ ] src/content/content.ts — content script scan/mask
- [ ] src/content/manualRedaction.ts — manual page redaction
- [ ] src/content/overlay.ts — shadow DOM masking overlay
- [ ] src/content/paste-guard/ + pasteGuard.ts — paste/submit guard
- [ ] src/content/toast.ts — page toast
- [ ] src/service-worker/index.ts — worker orchestration + state
- [ ] src/service-worker/documents.ts — document preview/redact
- [ ] src/service-worker/heartbeatService.ts — heartbeat lifecycle
- [ ] src/shared/validators/index.ts — card expiry / validation
- [ ] tests/ — vitest suite

## Findings
bug | manifest.json:80 | action.default_popup references "popup.html" but src/popup/popup.html does not exist (only index.html exists) | Load the unpacked extension and open the action popup; the popup fails to load/show | critical | Paranoid Frontend Engineer
types | src/popup/popup.ts:8613-8616 | Message object fields outputBytesBase64/outputMimeType read via \
as
any\ casts instead of a declared message type, weakening type safety on the document-delivery path | Read the POPUP_DOC_DONE handler; confirm outputBytesBase64 is typed as any rather than a union message shape | low | Paranoid Frontend Engineer

## Resolutions
- bug | manifest.json:80 | RESOLVED — NOT A BUG (false positive). manifest.json `default_popup: "popup.html"` correctly references the build output. build.mjs copies `src/popup/index.html` -> `dist/popup.html`, and manifest.json is copied as-is to dist, so dist/manifest.json -> popup.html -> dist/popup.html is consistent. `src/popup/index.html` is the source convention; ~30 tests read `src/popup/index.html` as source markup. Runtime `chrome.runtime.getURL("popup.html")` calls and all verify scripts target the built popup.html. No code change required; reverting the attempted rename would have broken those tests.
- types | src/popup/popup.ts:8613-8616 | RESOLVED — FIXED. Removed the unnecessary `as any` casts on `message.outputBytesBase64`/`message.outputMimeType`. src/shared/types.ts:732-733 already declares `outputBytesBase64?: string` / `outputMimeType?: string` on the `POPUP_DOC_DONE` variant, and `message` is discriminant-narrowed by `message.type === "POPUP_DOC_DONE"` at popup.ts:8587. Replaced with direct access. `npm run typecheck` passes clean.

## Scope inventory (Paranoid UX Designer)

- [ ] src/popup/index.html — popup markup: Protection tab (scan bar, results, masks), Logic tab (rule builder, policy studio, profiles), Document tab (dropzone, studio, tools), Settings (7 sections + about/diagnostics), ~16 dialogs
- [ ] src/popup/popup.ts — popup/sidepanel shared controller: init, render, scan flow, masks, document studio, exports, dialogs
- [ ] src/popup/findingMenu.ts — per-finding three-dot menu (Add to profile / Never block)
- [ ] src/popup/docSandboxUi.ts / docSandboxStrings.ts — document sandbox passcode setup/unlock UI
- [ ] src/popup/uxBlockers.ts — UX-blocker helper constants (ExportKind, openDialogSafely, paste mode)
- [ ] src/popup/redact.html + redact.ts — print/PDF redacted view (renderer only)
- [ ] src/popup/review.html + review.ts — full-screen document review (draw boxes, zoom, redaction)
- [ ] src/popup/legal.html — terms of service
- [ ] src/popup/privacy.html — privacy policy
- [ ] src/sidepanel/sidepanel.html + sidepanel.ts + sidepanel.css — side panel workspace (delegates to initPopup)
- [ ] src/content/overlay.ts — shadow DOM masking overlay (paint/clear/destroy)
- [ ] src/content/manualRedaction.ts — manual page redaction cover boxes (draw/drag/toggle)
- [ ] src/content/paste-guard/ + pasteGuard.ts — paste/submit shield dialog (Sanitize & Paste / Paste Unchanged / Cancel)
- [ ] src/content/toast.ts — page toast notifications
- [ ] src/shared/settings.ts — user settings load/save (disclosure, paste mode, session timeout, detection, OCR)
- [ ] src/shared/enterprisePolicy.ts — managed policy resolution (locked categories, feature unlocks)
- [ ] src/shared/siteAccess.ts — always-on site access capability (this-tab vs always-on)
- [ ] src/shared/i18n.js.ts — translation + DOM application (labels/copy, ARIA verbose mode)
- [ ] src/shared/docSandbox.ts — passcode lock state machine (setup, lockout, attempts, unlock)
- [ ] src/shared/scanTruth.ts — finding counts / visibility (authoritative count, left-visible)
- [ ] src/shared/audit.ts — audit log recording/read (signed export, recent activity)
- [ ] src/shared/nameProfiles.ts — custom name profiles (run mode, schedule, entries)
- [ ] src/shared/ruleBuilder.ts — plain-language rule builder (clauses, live preview, templates)
- [ ] src/shared/destinationClassifier.ts — AI/EHR destination classification (compliance scorecard)
- [ ] src/shared/complianceScore.ts — compliance scorecard (risk band, applied rules)
- [ ] src/shared/billing.ts — billing visibility (purchase/portal/console links)
- [ ] src/content/content.ts — content script scan/mask UX flow (scan pass, mask painting, popstate clear)
- [ ] src/service-worker/index.ts — worker orchestration → popup state (POPUP_STATE, doc status/done)
- [ ] Flow 1: First-run onboarding — welcome card → disclosure acknowledged → Always-On optional
- [ ] Flow 2: Page scan — pin target → Scan This Page → review findings → Apply Masks → Copy/Export
- [ ] Flow 3: Paste Shield — paste sensitive text → shield dialog → Sanitize & Paste / Paste Unchanged / Cancel
- [ ] Flow 4: Document redaction — upload → count → window choice → preview → toggle boxes/draw → redact → verify → download
- [ ] Flow 5: Manual custom editing — draw covers over anything → Apply (ephemeral, page lifetime only)
- [ ] Flow 6: Rule builder / Logic Wizard — examples → analyze → test → save draft/enable
- [ ] Flow 7: Policy Studio — create site policy (templates, URL pattern, scope, enforcement action)
- [ ] Flow 8: Office Manager pairing — consent dialog → email + 8-digit code → pair (admin-only unpair)
- [ ] Flow 9: Audit export — Export signed audit log → download .jsonl/.sig.json/Compliance Certificate
- [ ] Flow 10: Destructive actions — clear session, purge staged data, clear audit trail, reset settings
- [ ] Error/empty states — no findings, incomplete coverage, locked sandbox, no scannable tabs, browser internal pages blocked
