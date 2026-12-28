# Local-first architecture, privacy, and permissions

Architecture and data-handling detail. The authoritative permission map is [PERMISSIONS.md](../security/PERMISSIONS.md); the privacy notice is [PRIVACY.md](../security/PRIVACY.md).

## Local-First Architecture & Privacy Guarantees

GovernWorld Data Authority is built from the ground up on a **local-processing-by-default** security model:

```mermaid
flowchart TD
    subgraph Browser Context
        UserAction[User Clicks 'Scan', Pastes, or Uploads Doc] --> UI[Popup / Side Panel]
        UI --> SW[Service Worker Orchestrator]
        SW --> ContentScript[Content Script / Detect Engine]
        SW --> Offscreen[Offscreen Document OCR & PDF Flattening]
    end

    subgraph On-Device Detection
        ContentScript --> RuleEngine[Deterministic Regex & Algorithmic Validators]
        RuleEngine --> LocalStore[(chrome.storage.local)]
    end

    subgraph Security Boundary
        CloudGate[Cloud API Gateway - LOCKED / DISABLED]
    end

    SW -.->|No Egress| CloudGate
```

- **Zero Cloud Transmission:** No document contents, raw page text, or extracted sensitive values are ever sent over the network.
- **Zero Remote Code Execution:** Strict Manifest V3 Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'`). All scripts, WebAssembly binaries, and OCR models are bundled locally.
- **Zero Automatic Website Access:** Install-time `host_permissions` is pinned to the two GovernWorld API origins declared in the extension manifest (the pinned Supabase pairing origin and `https://api.governworld.acrlogic.com`), unused in LOCAL mode. The extension declares no install-time website host permissions and cannot automatically observe or access network traffic or website origins.

### Provable Local Processing: Wire-Level Network Inspection

Local processing in GovernWorld is **provable at the network wire layer**, not merely an unverified marketing claim. To facilitate rigorous security review and provide transparent privacy assurances, the codebase includes an automated wire-level network inspection test:

```bash
npm run test:network-inspection
```

#### What This Test Verifies:
1. **Zero External Egress:** Spawns an isolated local test harness and executes full page DOM scanning, custom logic wizard generation, interactive regex testing, and selection redactions against high-sensitivity synthetic canaries (never-issued SSN, test payment cards, confidential emails, medical PHI diagnoses, system passwords, and API keys).
2. **Wire-Level Traffic Auditing:** Intercepts every HTTP/HTTPS request, WebSocket connection, `fetch()`, `XMLHttpRequest`, and beacon emitted across the renderer, background service worker, and extension pages.
3. **Leak-Free Assertions:** Asserts that **0 requests** are made to external hosts or cloud endpoints, **0 analytics or telemetry calls** are dispatched, and **0 sensitive canaries** appear in any URL query string, request header, or payload body.
4. **Offline Asset Integrity:** Proves that local WebAssembly runtimes (`tesseract-core.wasm`), language models (`eng.traineddata.gz`), and PDF worker scripts are resolved exclusively from local extension storage via `chrome.runtime.getURL`.

---

## What Data Remains on Your Device

| Data Type | Storage Location | Persistence / Lifecycle |
| :--- | :--- | :--- |
| **User Settings & Active Preset** | `chrome.storage.local` | Retained locally until cleared by user. |
| **Custom Redaction Rules** | `chrome.storage.local` | Retained locally; managed via Redaction Wizard. |
| **Transient Scan Findings** | `chrome.storage.session` | Ephemeral; purged when browser closes. |
| **Document File Buffers** | Extension IndexedDB (`governworld-redaction`) | Staged originals are transient; a finished redacted copy waits on-device (waiting banner) until its download is confirmed complete or you discard it — flagged after 7 days, never auto-deleted. |
| **Audit Log Entries** | `chrome.storage.local` | No sensitive values, page text, or document contents; entries can carry timestamps, category counts, site hostname, document SHA-256 hash, policy IDs, gateway origin, and compliance reasons. On-screen summary is counts only; the signed export is the full log — review before sharing. |

---

## Cloud & API Status (Locked/Gated by Default)

The extension is **fully functional in standalone local mode**.
- **Local-first by default:** detection, OCR, and redaction run on-device. Default install declares **no install-time website host permissions** — only the two pinned GovernWorld API origins (the pinned Supabase pairing origin and `https://api.governworld.acrlogic.com`), unused in LOCAL mode unless an organization pairs the seat or the user links an account (optional `http://*/*` + `https://*/*` exists only for user-approved Always-on paste protection). Paste Shield and Send Gate (on by default; full-field scan on Enter / Send / submit, no mid-typing flags) and field-tag mismatch protection all run locally; checked field values are never transmitted.
- **Gated/disabled integrations:** cloud scanning is disabled (`CLOUD_NOT_ALLOWED`). Community rule packs were removed entirely (2026-12-12 decision): no pack retrieval, no feed origins, no community fetch. Custom patterns stay local-only unless the user expressly uses the separate Share Rule action; where a workspace gateway authorizes that submission, fields are screened locally before transmission and fail closed if sensitive content is detected, and no rule is ever retrieved back as a community pack. Local scanning and masking never transmit page/document/scan content.
- **API-ready architecture:** interfaces/hooks exist for future optional integrations, but core functionality does not depend on them.

---

## Browser Permissions & Justifications

| Permission | Purpose & Justification |
| :--- | :--- |
| `activeTab` | Grants temporary, user-gesture access to the active tab when you scan, use shortcuts, or invoke context-menu actions. Never runs automatically. |
| `scripting` | Injects the local scanning/content script and renders visual overlay masks in the active tab after explicit user action. |
| `storage` | Stores settings, custom rules, local audit records, and transient session/document state metadata in extension storage. |
| `downloads` | Saves flattened, redacted output files and user-requested exports (audit/certificate/findings) to the user's computer. |
| `offscreen` | Hosts PDF rendering and WebAssembly OCR execution without stalling the browser UI. |
| `sidePanel` | Provides a persistent side panel (`Alt+Shift+P`) for protection, document review, logic, and settings. |
| `contextMenus` | Adds right-click actions: **Scan page for sensitive data** and, when text is selected, **Redact selection to clipboard** and **Mask selected text**. |
| `alarms` | Schedules periodic lightweight status checks and policy synchronization when paired in MANAGE mode, plus a daily on-device sweep reconciling redacted copies waiting for download. The LOCAL-mode sweep makes zero network calls. |
| `notifications` *(optional, runtime)* | Requested only if you enable scan/findings notifications. |
| `http://*/*`, `https://*/*` *(optional host access, runtime)* | Requested only for **Always on** paste protection so pages can be guarded on visited sites. Default install declares no website host permissions; revoking the grant stops always-on coverage. |

---

---

Last verified on: December 28, 2026
