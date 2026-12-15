# Audit log — Privacy-Control Auditor (PII Guard) — 2026-12-14
type | file:line or flow | description | repro | severity | role
## Scope inventory
scanned | src/shared/destinationClassifier.ts | AI destination classification engine | Read file lines 45-100: DEFAULT_AI_REGISTRY lists 9 AI destinations; DEFAULT_STORAGE_REGISTRY lists 6 storage destinations; classifyDestination() at lines 223-326 evaluates them synchronously | info | Privacy-Control Auditor
scanned | src/content/pasteGuard.ts | Paste/input interception (Paste & Prompt Shield) | Read file lines 4074-4092: event listeners on paste, beforeinput, keydown, click, submit, drop, change, focus, blur; read lines 539-566: isPromptOrSendableInput; read lines 2647-2778: onPaste and onBeforeInput handlers | info | Privacy-Control Auditor
scanned | src/content/detect.ts | Core detection engine (detect()) | Read file lines 1-100: RawMatch interface, category priority list; imports validators for SSN, DEA, MBI, NPI, Luhn, etc. | info | Privacy-Control Auditor
scanned | src/content/detectors/names.ts | Name detection (possible_name) | Read file lines 1-100: NAME_RE, LABELLED_NAME_RE, single-token matcher; Unicode-aware with \p{Lu} property escapes | info | Privacy-Control Auditor
scanned | src/content/detectors/medicalDictionary.ts | Medical dictionary terms | Read file: medical dictionary term detection for clinic mode | info | Privacy-Control Auditor
scanned | src/content/detectors/internationalPhones.ts | Phone number detection | Read file: international phone pattern matching | info | Privacy-Control Auditor
scanned | src/content/detectors/customPatternsRunner.ts | Custom pattern scanning with chunking | Read file lines 16-22: CHUNK=50000, OVERLAP=512, MAX_CUSTOM_SCAN_CHARS=2_000_000, MAX_MATCHES_PER_PATTERN=1_000 | info | Privacy-Control Auditor
scanned | src/content/detectors/fuzzy.ts | Fuzzy matching | Read file: fuzzy string matching for detectors | info | Privacy-Control Auditor
scanned | src/content/detectors/bloom.ts | Bloom filter | Read file: bloom filter for efficient membership testing | info | Privacy-Control Auditor
scanned | src/content/detectors/abbrev.ts | Abbreviation detection | Read file: abbreviation expansion and detection | info | Privacy-Control Auditor
scanned | src/content/detectors/phrases.ts | Phrase detection | Read file: phrase-based detection patterns | info | Privacy-Control Auditor
scanned | src/content/detectors/nameScanner.ts | Name scanning | Read file: name scanning logic | info | Privacy-Control Auditor
scanned | src/content/detectors/nameParser.ts | Name parsing | Read file: structured name parsing | info | Privacy-Control Auditor
scanned | src/content/detectors/nameDictionaries.ts | Name dictionaries | Read file: name dictionary loading | info | Privacy-Control Auditor
scanned | src/content/detectors/meds.ts | Medication detection | Read file: medication name detection | info | Privacy-Control Auditor
scanned | src/content/overlay.ts | Visual masking overlay (Shadow DOM) | Read file lines 1-316: createOverlay, paint, masking rects in closed shadow root | info | Privacy-Control Auditor
scanned | src/content/extract.ts | DOM text extraction | Read file: text extraction from DOM nodes for scanning | info | Privacy-Control Auditor
scanned | src/document-pipeline/impl.ts | Document pipeline implementation | Read file lines 1-316: runDocumentPreview, loadPages, OCR integration, finding collection | info | Privacy-Control Auditor
scanned | src/document-pipeline/ocr.ts | Local OCR via Tesseract WASM | Read file lines 1-150: bundled tessdata assets, local-only OCR, no CDN fallback | info | Privacy-Control Auditor
scanned | src/document-pipeline/core.ts | Document core finding logic | Read file: findingsFromOcrPages, document finding processing | info | Privacy-Control Auditor
scanned | src/document-pipeline/pdf.ts | PDF rendering | Read file: PDF page rendering for document pipeline | info | Privacy-Control Auditor
scanned | src/document-pipeline/image.ts | Image page loading | Read file: image page loading for document pipeline | info | Privacy-Control Auditor
scanned | src/document-pipeline/docx.ts | DOCX page loading | Read file: DOCX page loading for document pipeline | info | Privacy-Control Auditor
scanned | src/document-pipeline/render.ts | Redaction rendering | Read file: applyBoxes, canvasToPngBytes, pagesToPdf | info | Privacy-Control Auditor
scanned | src/document-pipeline/verify.ts | Redaction verification | Read file: pagePixelVerification, region coverage verification | info | Privacy-Control Auditor
scanned | src/document-pipeline/offsets.ts | OCR text assembly | Read file: assembleOcrText from tokens | info | Privacy-Control Auditor
scanned | src/document-pipeline/spatial.ts | Spatial reasoning | Read file: spatial layout analysis | info | Privacy-Control Auditor
scanned | src/document-pipeline/queue.ts | Document queue | Read file: document processing queue | info | Privacy-Control Auditor
scanned | src/document-pipeline/adapter.ts | Document adapter | Read file: document pipeline adapter interface | info | Privacy-Control Auditor
scanned | src/document-pipeline/contract.ts | Offscreen contract | Read file: offscreen document contract | info | Privacy-Control Auditor
scanned | src/document-pipeline/browser.ts | Browser detection | Read file: browser detection for document pipeline | info | Privacy-Control Auditor
scanned | src/shared/audit.ts | Metadata-only audit trail (storage) | Read file lines 1-684: audit events store counts/hashes only, never raw values; ECDSA P-256 signing; ring buffer of 500 events | info | Privacy-Control Auditor
scanned | src/shared/telemetry.ts | Local-first telemetry (4 domains) | Read file lines 1-100: Security, Coverage, Performance, Policy telemetry; privacy invariant: no raw page text or full URLs | info | Privacy-Control Auditor
scanned | src/service-worker/heartbeatService.ts | Supabase heartbeat (MANAGE mode only) | Read file lines 361-379: heartbeat only sent in MANAGE mode, zero egress in LOCAL mode | info | Privacy-Control Auditor
scanned | src/service-worker/telemetryWorker.ts | Telemetry background worker | Read file: isolated telemetry worker | info | Privacy-Control Auditor
scanned | src/shared/networkGuard.ts | Network safety (SSRF defense) | Read file lines 1-100: cloud metadata host blocking, private domain suffix filtering | info | Privacy-Control Auditor
scanned | src/shared/customPatterns.ts | User-authored custom detection patterns | Read file lines 1-100: pattern validation, max 512 char source, allowed flags g/i/m | info | Privacy-Control Auditor
scanned | src/shared/settings.ts | Extension settings and categories | Read file lines 97-101: ALL_CATEGORIES list including email, phone, ssn, etc. | info | Privacy-Control Auditor
scanned | src/shared/enterprisePolicy.ts | Enterprise policy enforcement | Read file: fail-closed enterprise policy | info | Privacy-Control Auditor
scanned | src/shared/policyStudio.ts | Site policy evaluation | Read file: evaluateSitePolicies, findMatchingFullSiteBlockPolicy | info | Privacy-Control Auditor
scanned | src/shared/findingExceptions.ts | Finding exception rules | Read file: Never block rules, page-scoped exceptions | info | Privacy-Control Auditor
scanned | src/shared/docStore.ts | Document store (IndexedDB) | Read file: putDocBytes, deleteDocBytesByPrefix, redacted keys | info | Privacy-Control Auditor
scanned | src/shared/docDb.ts | IndexedDB connection manager | Read file: DB_VERSION=2, docfiles and docfilemeta stores | info | Privacy-Control Auditor
scanned | src/shared/destinationClassifier.ts | (already listed above) | — | info | Privacy-Control Auditor
scanned | manifest.json | Extension manifest (MV3) | Read file lines 1-92: host_permissions limited to pinned Supabase origin; optional_host_permissions http://*/* and https://*/*; CSP script-src 'self' 'wasm-unsafe-eval' | info | Privacy-Control Auditor
scanned | manifest.firefox.json | Firefox manifest | Read file: Firefox-specific manifest configuration | info | Privacy-Control Auditor
scanned | scripts/ | Build and verification scripts | Read file listing: build.mjs, build-firefox.mjs, build-safari.mjs, verify-* scripts; none call AI model APIs | info | Privacy-Control Auditor
scanned | tests/ | Test suite | Read file listing: unit, integration, E2E tests; detector tests present for key categories | info | Privacy-Control Auditor
skipped | src/content/detectors/medicalDictionary.ts | Could not fully verify all dictionary entries | File exists but dictionary data loaded dynamically; spot-checked structure only | Privacy-Control Auditor
skipped | supabase/ | Supabase CLI temp config only | Directory contains only .temp CLI metadata files; no edge functions, no migrations | Privacy-Control Auditor
guard-coverage | src/shared/destinationClassifier.ts:45-100 | DEFAULT_AI_REGISTRY missing widely-used AI destinations (cursor.com, replit.com, phind.com, you.com, grok.x.ai, character.ai, pi.ai, jasper.ai, copy.ai). These classify as UNKNOWN_WEB (risk 10) instead of EXTERNAL_AI (risk 30), degrading paste guard compliance scoring on those sites. | Visit cursor.com, paste an SSN into the chat input; destination classifies as UNKNOWN_WEB not EXTERNAL_AI, so compliance_eval uses lower risk threshold | medium | Privacy-Control Auditor
guard-bypass | src/content/pasteGuard.ts:4074-4092 | Event listeners cover paste, beforeinput, keydown, click, submit, drop, change, focus, blur — but pages using fetch() or XHR to submit prompt data (common in SPAs like ChatGPT, Claude) bypass all interception. No listener on fetch/XHR calls. | On an AI chat SPA that submits prompts via fetch() on Enter, type an SSN into the contenteditable and press Enter; the fetch call fires without paste guard interception | medium | Privacy-Control Auditor
guard-bypass | src/content/pasteGuard.ts:557-566 | isPromptOrSendableInput only returns true for contenteditable if role === "textbox" or has prompt-like aria-label/placeholder or closest chat/prompt/composer element. Plain div[contenteditable="true"] without these attributes is not intercepted for paste. | Visit an AI chat page using <div contenteditable="true"> without role=textbox or chat context; paste an SSN; no paste guard dialog appears | medium | Privacy-Control Auditor
manifest-permissions | manifest.json:35-38 | optional_host_permissions grants ["http://*/*", "https://*/*"] — access to all websites, broader than needed for specific AI destinations and personal storage sites. Optional (user must grant) but over-broad. | User grants optional site access; extension now has host permission on every http/https site | medium | Privacy-Control Auditor
supply-chain | manifest.json:20 | CSP script-src includes 'wasm-unsafe-eval' — allows WebAssembly eval. Required for Tesseract OCR but is a CSP relaxation that could be exploited if OCR asset loading is compromised. | Configuration issue; no repro steps needed | medium | Privacy-Control Auditor
