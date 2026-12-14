# Audit log — Paranoid Database Engineer — 2026-12-14
type | file:line or flow | description | repro | severity | role

## Scope inventory
- [ ] src/shared/docDb.ts — IndexedDB connection manager (single shared DB handle)
- [ ] src/shared/docStore.ts — Document bytes store (IndexedDB)
- [ ] src/shared/docKeys.ts — Document key derivation
- [ ] src/shared/docSandbox.ts — Document sandbox (passcode-encrypted IndexedDB store)
- [ ] src/shared/audit.ts — Audit trail (IndexedDB storage, ECDSA signing)
- [ ] src/shared/privateVault.ts — Priority items vault (IndexedDB)
- [ ] src/shared/settings.ts — User settings (chrome.storage)
- [ ] src/shared/messages.ts — Message validation including size limits
- [ ] src/shared/messageValidationCore.ts — Message validation core
- [ ] src/api/config.ts — Supabase URL and API configuration
- [ ] src/api/supabasePairing.ts — Supabase pairing client
- [ ] src/service-worker/documents.ts — Document pipeline worker interface
- [ ] src/service-worker/redactedDownloads.ts — Redacted download pipeline (IndexedDB)
- [ ] src/service-worker/index.ts — Service worker orchestration
- [ ] src/offscreen/offscreen.ts — Offscreen document processing (IndexedDB)
- [ ] schema/policy.json — Enterprise policy JSON schema
- [ ] supabase/ directory — Supabase backend (migrations, Edge Functions)
- [ ] Flow: Document ingest → IndexedDB staging → preview → redact → download
- [ ] Flow: Audit event → IndexedDB ring buffer → signed export
- [ ] Flow: Sandbox passcode → IndexedDB encrypted storage → unlock
- [ ] Tests: tests/ directory (database-related tests)

## Findings
