# Audit log — Paranoid Accessibility Engineer — 2026-12-14
type | file:line or flow | description | repro | severity | role

## Scope inventory
- [ ] src/popup/index.html — popup rendered UI: header, pinned-target bar, tab nav (Protection/Logic/Document/Settings), pending-downloads banner, scan surface, findings list, document workspace, settings sections (7), about/diagnostics, ~16 dialogs
- [ ] src/popup/popup.ts — popup/sidepanel shared controller: render logic, focus management, dialogs, live regions, announcements
- [ ] src/popup/findingMenu.ts — per-finding three-dot menu (Add to profile / Never block)
- [ ] src/popup/docSandboxUi.ts / docSandboxStrings.ts — document sandbox passcode setup/unlock UI (modal)
- [ ] src/popup/uxBlockers.ts — openDialogSafely helper (focus management for modals)
- [ ] src/popup/redact.html + redact.ts — print/PDF redacted view (renderer only)
- [ ] src/popup/review.html + review.ts — full-screen document review (draw boxes, zoom, findings, compliance card)
- [ ] src/popup/legal.html — terms of service static page
- [ ] src/popup/privacy.html — privacy policy static page
- [ ] src/popup/popup.css — popup styling (focus states, high contrast, reduced motion)
- [ ] src/sidepanel/sidepanel.html + sidepanel.ts + sidepanel.css — side panel workspace (delegates to initPopup)
- [ ] src/content/overlay.ts — shadow DOM masking overlay (custom paint layer)
- [ ] src/content/manualRedaction.ts — manual page redaction cover boxes (custom widget, drag/draw)
- [ ] src/content/paste-guard/ + pasteGuard.ts — paste/submit shield floating dialog (Sanitize & Paste / Paste Unchanged / Cancel)
- [ ] src/content/toast.ts — page toast notifications (live region)
- [ ] src/shared/i18n.ts — translation + ARIA verbose mode (live region announcements)
- [ ] src/shared/settings.ts — user settings (font size, high contrast, dyslexia, reduced motion, speech)
- [ ] src/shared/scanTruth.ts — finding counts / left-visible labels
- [ ] src/shared/audit.ts — audit log recording/read (export flows)
- [ ] Flow 1: First-run onboarding — welcome card → disclosure acknowledged → Always-On optional
- [ ] Flow 2: Page scan — pin target → Scan This Page → review findings → Apply Masks → Copy/Export
- [ ] Flow 3: Paste Shield — paste sensitive text → shield dialog → Sanitize & Paste / Paste Unchanged / Cancel
- [ ] Flow 4: Document redaction — upload → count → window choice → preview → toggle boxes/draw → redact → verify → download
- [ ] Flow 5: Manual custom editing — draw covers over anything → Apply (ephemeral)
- [ ] Flow 6: Rule builder / Logic Wizard — examples → analyze → test → save draft/enable
- [ ] Flow 7: Policy Studio — create site policy (templates, URL pattern, scope, enforcement action)
- [ ] Flow 8: Office Manager pairing — consent dialog → email + 8-digit code → pair
- [ ] Flow 9: Audit export — Export signed audit log → download .jsonl/.sig.json/Compliance Certificate
- [ ] Error/empty states — no findings, incomplete coverage, locked sandbox, no scannable tabs, browser internal pages blocked
- [ ] tests/ — vitest suite (a11y-related tests)

## Findings
a11y-aria | src/popup/index.html:55 | profile-popover uses role="dialog" on a <div> (not a <dialog> element), no aria-modal="true", and focus is not moved into it on open | Open the profile avatar menu with keyboard; confirm focus enters the popover and Escape closes it | medium | Paranoid Accessibility Engineer
a11y-aria | src/popup/review.html:121 | confirm dialog uses show-modal() but lacks aria-modal="true", inconsistent with print-verify-dialog (line 130) which has it | Open the redact confirm dialog; inspect ARIA attributes | low | Paranoid Accessibility Engineer
a11y-name | src/popup/redact.html:119-120 | print-btn and pdf-btn are disabled with no aria-describedby explaining why they are disabled | Load redact.html with no pages; inspect disabled buttons | low | Paranoid Accessibility Engineer
a11y-semantics | src/popup/review.html:32 | doc-name uses <strong> instead of a heading element (h2/h3), weakening document structure | Inspect the review panel heading semantics | low | Paranoid Accessibility Engineer
a11y-contrast | src/popup/popup.css:6-13 | --bg-inset (#0b1120) card background on --bg (#070b14) is 1.04:1 and --border (#1e293b) on --bg-inset is 1.33:1; both fail WCAG 1.4.11 3:1 non-text contrast | Compute contrast from :root color variables; inspect a card boundary | medium | Paranoid Accessibility Engineer


## Resolutions
a11y-aria | src/popup/index.html:55 + src/sidepanel/sidepanel.html:55 | RESOLVED — FIXED. profile-popover now has aria-modal="true" and tabindex="-1"; setPopoverOpen moves focus to the first actionable button on open (popup.ts:4140-4149). Same markup exists in sidepanel.html which shares initPopup, so both are fixed.
a11y-aria | src/popup/review.html:121 | RESOLVED — FIXED. confirm dialog now has aria-modal="true", matching print-verify-dialog.
a11y-name | src/popup/redact.html:119-120 | RESOLVED — FIXED. print-btn/pdf-btn use aria-disabled="true" instead of disabled (so they stay focusable) with aria-describedby="print-note" explaining why they are disabled; redact.ts toggles aria-disabled; popup.css adds .btn[aria-disabled="true"] styling.
a11y-semantics | src/popup/review.html:32 | RESOLVED — FIXED. doc-name is now an <h2> element instead of <strong>, giving the review panel a proper heading.
a11y-contrast | src/popup/popup.css:11 + src/popup/review.css:8 | RESOLVED — FIXED. --border lightened from #1e293b/#1e2b40 to #64748b (slate-500, ~18% luminance), which passes WCAG 1.4.11 3:1 non-text contrast against all dark backgrounds (--bg ~1%, --bg-inset ~0.7%, --surface ~2%, --bg-elevated ~4%).

