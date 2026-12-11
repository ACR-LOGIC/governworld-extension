# Security Policy — GovernWorld Data Authority

## Security Architecture & Guarantees

GovernWorld Data Authority is designed with a **strict local-first, zero-telemetry security model**:

1. **On-Device Processing:** All detection, regular expression evaluation, identifier validation (SSN, Luhn, DEA, MBI, NPI, ISO 7064 Mod-97 IBAN, ICAO Doc 9303 MRZ, Passports), OCR extraction, and document flattening occur entirely on the user's local device.
2. **Zero Network Transmission for Content:** The extension transmits zero scanned page content, zero raw sensitive findings, and zero document bytes over any network interface. In standalone `LOCAL` mode (default on install), it makes zero network requests and sends zero background heartbeats. Optional organizational pairing (`MANAGE` mode via single-entry Office Manager Coordination, pre-pairing consent warning, and non-reversible admin lock) isolates telemetry formatting inside `telemetry-worker.js` / `telemetrySandbox.ts` and emits strictly closed-schema health metadata (status enums, UTC timestamps, browser family enum, policy version/integrity hashes) while never transmitting browsing history, visited URLs, search queries, page text, credentials, chats, or personal files.
3. **Zero Install-Time Website Access:** Install-time `host_permissions` is pinned strictly to the optional enterprise coordinator origin (`https://lkgcehdwasewwoieyoip.supabase.co/*`), completely unused in default `LOCAL` mode. Website access (`http://*/*` and `https://*/*`) is optional at runtime only for Always-On Paste Shield and revocable anytime; on-demand scans act only on explicit user gesture via `activeTab` and `scripting`.
4. **Transient Storage Lifecycle & Staged-Data Audit (`P4` / `C2`):** Document bytes and derived keys (`::page::`, `::preview::`, `::redacted::`, `::redacted-manifest`) are held in private local IndexedDB storage solely during active editing/redaction. Pressing **Start Over** or **Cancel** immediately aborts in-flight rendering/OCR via `AbortSignal` and deletes every key under that document's prefix; completed redaction, clear-data, browser startup, and extension install/update remove staged bytes, and orphaned staged keys without a live session are automatically purged on service-worker startup (`purgeOrphanedStagedKeys`, while active in-session reviews survive routine MV3 service-worker suspend/wake). In addition, **Document Studio** displays a real-time **Staged data** counter (`#doc-staged-summary`, reporting exact stored key counts, byte size, and live-session vs. orphaned breakdown) alongside a **"Purge staged data"** button (`#doc-purge-staged-btn`) with inline confirmation (`#doc-purge-confirm-bar`) that deletes staged data on demand and confirms deletion to the user (`#doc-staged-confirm-msg`).
5. **Cryptographic Audit Trail & Compliance Attestation:** Audit logging records metadata-only, ECDSA P-256 signed event chains. Standalone, printable Verifiable Compliance Certificates (`governworld-compliance-certificate-*.html`) attest to zero-egress local processing and key authenticity without exposing raw sensitive values.
6. **No Remote Code Execution:** The extension strictly enforces Manifest V3 Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'`). No remote scripts, `eval()`, or dynamic code injection from untrusted sources are permitted.
7. **Rule Import & ReDoS Defense:** Imported user logic rules undergo rigorous client-side schema parsing and ReDoS execution safety analysis (`isSafeRegex`) to eliminate denial-of-service risks prior to local storage.
8. **Authenticated Management Endpoints & Heartbeat Nonce:** Admin and billing edge functions require a verified JWT; seat-session endpoints validate the seat token, and heartbeat requests must carry a fresh UUID nonce, so captured heartbeats cannot be replayed. Older paired extension versions that do not send a nonce receive HTTP 400 on heartbeat until they update. The backend source is not part of this public repository; the extension pairs through the deployed backend over HTTPS and never reads backend code at runtime.
9. **Site-Specific DLP Policy Studio:** User-configured URL governance policies enforce fail-closed controls (allow, allow with rules, allow with strict conditions or redaction, or block) on target hosts, backed by signed audit records.
10. **Guard Persistence & Honest Coverage:** In this-tab mode the paste/submit guard re-arms after page reload/navigation on tabs the user activated (origin only in session storage); if it cannot be restored the tab is disarmed and the badge warns instead of protection dropping silently. Iframe scans are bounded by timeouts and report partial coverage rather than stalling or claiming a clean result, masks paint on scan completion, and anything left visible for review is labelled with the reason.
11. **Waiting Redacted Copies & Paired Audit:** A finished redacted copy waits in private on-device storage until its download is confirmed complete or the user discards it (flagged after 7 days, never auto-deleted). Manual custom-editing covers are page-memory only and are never stored or audited. On a paired install the signed audit log cannot be deleted locally; sending it to an administrator downloads the signed export for the user to attach — nothing is sent automatically.

## Reporting a Vulnerability

If you discover a security vulnerability or privacy violation within this project, please report it responsibly:

- **Email:** security@acrlogic.com
- **Response SLA:** We acknowledge all security reports within 24 hours and aim to release validated patches within 72 hours.
- Please do not disclose vulnerabilities publicly until a fix has been published.

---

Last verified on: December 11, 2026
