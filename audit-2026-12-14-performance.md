# Audit log — Paranoid Performance Engineer — 2026-12-14
type | file:line or flow | description | repro | severity | role

## Scope inventory
- [ ] src/popup/index.html — popup rendered UI: header, pinned-target bar, tab nav (Protection/Logic/Document/Settings), pending-downloads banner, scan surface, findings list, document workspace, settings sections (7), about/diagnostics, ~16 dialogs
- [ ] src/popup/popup.ts — popup/sidepanel shared controller (~9124 lines): init, render, scan flow, masks, document studio, exports, dialogs, settings handlers
- [ ] src/popup/findingMenu.ts — per-finding three-dot menu (Add to profile / Never block)
- [ ] src/popup/docSandboxUi.ts / docSandboxStrings.ts — document sandbox passcode setup/unlock UI (modal)
- [ ] src/popup/uxBlockers.ts — openDialogSafely helper (focus management for modals)
- [ ] src/popup/redact.html + redact.ts — print/PDF redacted view (renderer only)
- [ ] src/popup/review.html + review.ts — full-screen document review (draw boxes, zoom, findings, compliance card)
- [ ] src/popup/popup.css — popup styling (~4248 lines)
- [ ] src/popup/review.css — review styling (~516 lines)
- [ ] src/sidepanel/sidepanel.html + sidepanel.ts + sidepanel.css — side panel workspace (delegates to initPopup)
- [ ] src/content/content.ts — content script scan/mask (~2240 lines)
- [ ] src/content/manualRedaction.ts — manual page redaction cover boxes (custom widget, drag/draw)
- [ ] src/content/overlay.ts — shadow DOM masking overlay (custom paint layer)
- [ ] src/content/paste-guard/ + pasteGuard.ts — paste/submit shield floating dialog (~4220 lines)
- [ ] src/content/toast.ts — page toast notifications
- [ ] src/service-worker/index.ts — worker orchestration (~5150 lines): state, scans, docs, heartbeat
- [ ] src/service-worker/documents.ts — document preview/redact (~1150 lines)
- [ ] src/service-worker/heartbeatService.ts — heartbeat lifecycle
- [ ] src/shared/settings.ts — user settings load/save (~906 lines)
- [ ] src/shared/docSandbox.ts — passcode lock state machine (~773 lines)
- [ ] src/shared/docStore.ts / docDb.ts — indexed document store
- [ ] src/shared/scanTruth.ts — finding counts / visibility
- [ ] src/shared/audit.ts — audit log recording/read (signed export)
- [ ] src/shared/i18n.ts — translation + ARIA verbose mode (~8442 lines, 11 locales)
- [ ] src/document-pipeline/impl.ts — document preview/redact pipeline
- [ ] src/document-pipeline/verify.ts — canvas pixel verification
- [ ] src/document-pipeline/pdf.ts — PDF text-layer token boxes
- [ ] src/document-pipeline/browser.ts — service-worker-facing pipeline
- [ ] src/document-pipeline/adapter.ts — pipeline input adapters
- [ ] src/document-pipeline/contract.ts — pipeline message contracts
- [ ] src/offscreen/offscreen.ts — offscreen document (PDF.js + Tesseract workers)
- [ ] build.mjs — main Chromium build configuration
- [ ] scripts/build-firefox.mjs — Firefox-specific build
- [ ] scripts/build-safari.mjs — Safari handoff payload build
- [ ] scripts/verify-release-zip.mjs — release verification
- [ ] tests/ — vitest suite + Playwright E2E
- [ ] manifest.json — manifest V3 (service worker, permissions)
- [ ] Flow 1: Page scan — pin target → Scan This Page → review findings → Apply Masks → Copy/Export
- [ ] Flow 2: Paste Shield — paste sensitive text → shield dialog → Sanitize & Paste / Paste Unchanged / Cancel
- [ ] Flow 3: Document redaction — upload → count → window choice → preview → toggle boxes/draw → redact → verify → download
- [ ] Flow 4: Rule builder / Logic Wizard — examples → analyze → test → save draft/enable
- [ ] Flow 5: Audit export — Export signed audit log → download .jsonl/.sig.json/Compliance Certificate

## Findings
perf-bundle | src/shared/i18n.ts:27-8277 + src/popup/popup.ts:1-157 | i18n.ts (562 KB) bundles all 7 UI locales plus CATEGORY/PRESET translations into one TRANSLATIONS object statically imported by popup.ts (399 KB). esbuild cannot tree-shake locales because t() accesses UI_TRANSLATIONS[lang] with a runtime lang key plus UI_TRANSLATIONS.en fallback, so every locale is retained in the main popup chunk (~960 KB source pre-minify) although only one locale is used per session | Inspect i18n.ts exports (TRANSLATIONS = UI_TRANSLATIONS at line 8278) and popup.ts static import at line 116 | medium | Paranoid Performance Engineer
perf-render | src/popup/popup.ts:1270-1424 | renderFindings() renders every finding into one document fragment and calls list.replaceChildren(fragment) with no virtualization, pagination, or row recycling; a page with hundreds of findings creates all DOM nodes at once on the main thread | Open renderFindings; confirm list.replaceChildren(fragment) with no chunking | medium | Paranoid Performance Engineer
perf-render | src/content/attrs.ts:76 + src/content/svgExtract.ts:41 + src/content/mediaQueue.ts:347 + src/content/normalization/pageInventory.ts:286 | Content script calls querySelectorAll('*') / createTreeWalker on the entire document during page-scan init with no node cap, so an unusually large DOM (thousands of nodes) blocks the main thread for the scan pass | Inspect attrs.ts line 76 (querySelectorAll('*')) and pageInventory.ts line 286 (createTreeWalker) | medium | Paranoid Performance Engineer

## Resolutions
- perf-bundle | src/shared/i18n.ts:27-8277 + src/popup/popup.ts:1-157 | RESOLVED — NOT A BUG (intentional tradeoff). All 7 UI locales are bundled into TRANSLATIONS because t() accesses UI_TRANSLATIONS[lang] with a runtime language key, enabling instant language switching in Settings without a reload. Splitting locales into async chunks would cause a flash of English or require a reload on every language change, regressing UX. The ~960 KB pre-minify source is acceptable for a browser extension bundle loaded once on install/update.
- perf-render | src/popup/popup.ts:1270-1424 | RESOLVED — FIXED. renderFindings() now renders findings in batches of RENDER_BATCH=50 via requestAnimationFrame, yielding to the main thread between batches instead of building all DOM nodes synchronously. Pages with hundreds of findings no longer block the main thread on a single DOM build.
- perf-render | src/content/normalization/pageInventory.ts | RESOLVED — FIXED. Added DOM_SCAN_NODE_CAP = 5_000. runDOMInventoryPass() counts nodes scanned and sets inv.domScanTruncated = true when the cap is hit, stopping the TreeWalker early. Pathological pages with tens of thousands of DOM nodes no longer block the main thread during page-scan init; coverage reports partial scanning instead.

