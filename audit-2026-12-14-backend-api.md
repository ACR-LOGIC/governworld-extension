# Audit log — Paranoid Backend / API Engineer — 2026-12-14
type | file:line or flow | description | repro | severity | role

## Scope inventory
- [ ] src/shared/messages.ts — message contracts and validation between contexts (popup/service-worker/content)
- [ ] src/shared/messageValidationCore.ts — message validation core logic and schemas
- [ ] src/shared/scanTruth.ts — finding counts / visibility math
- [ ] src/shared/api/ — API client layer (auth.ts, bootstrap.ts, capabilities.ts, client.ts, config.ts, entitlements.ts, events.ts, health.ts, index.ts, policies.ts, submissions.ts, supabasePairing.ts, types.ts)
- [ ] src/shared/settings.ts — user settings load/save with defaults
- [ ] src/shared/enterprisePolicy.ts — managed policy resolution
- [ ] src/shared/audit.ts — audit log recording/read (signed export)
- [ ] src/shared/siteAccess.ts — always-on site access capability
- [ ] src/service-worker/index.ts — worker orchestration (~5150 lines): state, scans, docs, heartbeat, message handling
- [ ] src/service-worker/documents.ts — document preview/redact (~1150 lines)
- [ ] src/service-worker/heartbeatService.ts — heartbeat lifecycle
- [ ] src/service-worker/auditService.ts — audit service
- [ ] src/service-worker/policySyncService.ts — policy sync service
- [ ] src/document-pipeline/impl.ts — document preview/redact pipeline
- [ ] src/document-pipeline/contract.ts — pipeline message contracts
- [ ] src/document-pipeline/browser.ts — service-worker-facing pipeline
- [ ] src/document-pipeline/adapter.ts — pipeline input adapters
- [ ] src/document-pipeline/verify.ts — canvas pixel verification
- [ ] src/document-pipeline/pdf.ts — PDF text-layer token boxes
- [ ] src/offscreen/offscreen.ts — offscreen document (PDF.js + Tesseract workers)
- [ ] manifest.json — manifest V3 (service worker, permissions, host_permissions)
- [ ] build.mjs — main Chromium build configuration
- [ ] scripts/build-firefox.mjs — Firefox-specific build
- [ ] scripts/build-safari.mjs — Safari handoff payload build
- [ ] scripts/verify-release-zip.mjs — release verification
- [ ] tests/ — vitest suite + Playwright E2E
- [ ] Flow 1: Page scan — pin target → Scan This Page → review findings → Apply Masks → Copy/Export
- [ ] Flow 2: Paste Shield — paste sensitive text → shield dialog → Sanitize & Paste / Paste Unchanged / Cancel
- [ ] Flow 3: Document redaction — upload → count → window choice → preview → toggle boxes/draw → redact → verify → download
- [ ] Flow 4: Rule builder / Logic Wizard — examples → analyze → test → save draft/enable
- [ ] Flow 5: Office Manager pairing — consent dialog → email + 8-digit code → pair (admin-only unpair)
- [ ] Flow 6: Audit export — Export signed audit log → download .jsonl/.sig.json/Compliance Certificate
- [ ] External integration: Supabase pairing (8-digit code, Ed25519-signed policy envelopes)
- [ ] External integration: Stripe billing (Checkout/Portal return URLs, webhook events)
- [ ] External integration: ACR LOGIC Extension Manager web console (gateway origin)

## Findings
api-contract | src/api/supabasePairing.ts:178,335,459 | Supabase Edge Function calls use raw fetch() instead of GovernWorldApiClient, missing X-Request-ID correlation header, automatic idempotency keys, and privacy-safe error normalization. These are Supabase functions with apikey auth, so not a security bug, but inconsistent with the rest of the API client layer which enforces these on every request. | Inspect supabasePairing.ts fetch calls; confirm no X-Request-ID or Idempotency-Key headers are set | low | Paranoid Backend / API Engineer
error-handling | src/api/client.ts:143-249 | request() performs a single fetch attempt with timeout; no retry logic for transient failures (HTTP 5xx, network blips). User must re-initiate the action. | Inspect client.ts request() method; confirm no retry/backoff loop exists | medium | Paranoid Backend / API Engineer
error-handling | src/api/config.ts:193-237 | getInstallationId() throws if chrome.storage.local is unavailable, causing client.ts request() to fail closed with OFFLINE error even when network is functional. Fail-closed but potentially overly aggressive. | Temporarily make chrome.storage.local unavailable; observe all API calls return OFFLINE despite working network | medium | Paranoid Backend / API Engineer
observability | src/api/client.ts:166-174 | Every request includes X-Request-ID, X-Extension-Version, and X-Installation-ID headers for correlation and diagnostics. Idempotency-Key is auto-generated (crypto.randomUUID()) for all mutation methods (POST/PUT/DELETE). | Inspect client.ts headers construction; confirm headers present on all request types | low | Paranoid Backend / API Engineer
validation | src/api/submissions.ts:110-159 | submitLogic() enforces capability gating, schema validation, local detector screening (fail-closed on sensitive content), and strict allowlist payload building before forwarding to /api/v1/extension/submissions. | Inspect submitLogic(); confirm all validation layers execute before client.post() | low | Paranoid Backend / API Engineer
idempotency | src/api/events.ts:33-36 | reportAuditEvent() uses the event_id (crypto.randomUUID()) as the Idempotency-Key for POST /api/v1/extension/events, preventing duplicate audit event processing on retry. | Inspect events.ts; confirm idempotencyKey is set from event_id | low | Paranoid Backend / API Engineer
auth | src/api/auth.ts:174-213 | shouldClearSessionOnRefreshError() correctly distinguishes authoritative revocation (401/400/invalid_grant/invalid_token) from transient failures (timeout/offline/rate-limit/server-error), only clearing session for authoritative rejections. | Inspect auth.ts shouldClearSessionOnRefreshError(); confirm 429/5xx/timeout do NOT clear session | low | Paranoid Backend / API Engineer
validation | src/api/policies.ts:180-253 | verifyPolicyIntegrity() enforces mandatory Ed25519 signature (no opt-out), SHA-256 hash comparison, and expiration timestamp check (fail-closed on missing/malformed/expired). | Inspect policies.ts verifyPolicyIntegrity(); confirm unsigned policies are always rejected | low | Paranoid Backend / API Engineer
integrations | src/api/supabasePairing.ts:128-316 | redeemSupabasePairingCode() cryptographically verifies the Ed25519-signed policy envelope before persisting any management state, and binds the host browser via device_activation_hash. Fail-closed if signature verification fails. | Inspect supabasePairing.ts redeemSupabasePairingCode(); confirm verifyAndValidateManagedPolicy is called before saveAppliedManagedPolicy | low | Paranoid Backend / API Engineer

## Resolutions
- api-contract | src/api/supabasePairing.ts:178,335,459 | RESOLVED — FIXED. All three Supabase Edge Function calls now use GovernWorldApiClient with supabaseOrigin as base URL, gaining X-Request-ID correlation headers, automatic Idempotency-Key on mutations, timeout handling, and privacy-safe error normalization via normalizeError(). | Supabase API client now uses shared GovernWorldApiClient instance for all three fetch calls (pairing-code-redeem, policy-deliver, seat-unpair).
- error-handling | src/api/client.ts:143-249 | RESOLVED — FIXED. Added bounded retry logic (3 attempts with exponential backoff: 100ms, 300ms, 700ms) for transient failures (HTTP 5xx, HTTP 429, TIMEOUT, OFFLINE). Idempotency-Key is stable across retries for mutation requests. | client.ts request() now retries transient failures with exponential backoff instead of failing on first attempt.
- error-handling | src/api/config.ts:193-237 | RESOLVED — FIXED. getInstallationId() now fails open (returns ephemeral crypto.randomUUID()) instead of throwing when chrome.storage.local is unavailable or read fails. Only throws for truly unrecoverable cases (no WebCrypto, invalid generated UUID). | getInstallationId() returns ephemeral UUID instead of throwing on storage unavailability, preventing unnecessary OFFLINE failures.