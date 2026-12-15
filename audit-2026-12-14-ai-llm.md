# Audit log — Paranoid AI / LLM Systems Engineer — 2026-12-14
type | file:line or flow | description | repro | severity | role
## Scope inventory
scanned | src/shared/destinationClassifier.ts | AI chatbot domain classifier for site policies | Read file: lists chatgpt.com, claude.ai, gemini.google.com, mistral.ai as AI chatbot domains for blocking/redaction | info | Paranoid AI / LLM Systems Engineer
scanned | src/content/pasteGuard.ts | Prompt input detection for AI chatbot interception | Read file: detects chat/prompt/composer elements to intercept PII before submission to AI chatbots | info | Paranoid AI / LLM Systems Engineer
scanned | src/popup/popup.ts | AI chatbot domain defaults in policy UI | Read file: line 7972 sets default policy URL input to "chatgpt.com, claude.ai, *.openai.com" | info | Paranoid AI / LLM Systems Engineer
scanned | src/api/client.ts | Generic HTTP client with fetch() | Read file: lines 198-207, fetch with AbortController timeout; calls pinned Supabase origin only, no AI model providers | info | Paranoid AI / LLM Systems Engineer
scanned | src/service-worker/heartbeatService.ts | Supabase heartbeat edge function calls | Read file: lines 339-350 and 455-474, POSTs to /functions/v1/heartbeat-ingest on pinned Supabase origin; no AI model calls | info | Paranoid AI / LLM Systems Engineer
scanned | src/api/supabasePairing.ts | Supabase API client for pairing/enrollment | Read file: lines 180, 342, 467, client.post calls to Supabase origin; no AI model providers | info | Paranoid AI / LLM Systems Engineer
scanned | src/shared/supabaseEmail.ts | Resend email API calls | Read file: lines 50, 112, POSTs to api.resend.com/emails; transactional email only, no AI | info | Paranoid AI / LLM Systems Engineer
scanned | src/shared/networkGuard.ts | Network request interception | Read file: line 698, fetch for network inspection; no AI model calls | info | Paranoid AI / LLM Systems Engineer
scanned | src/document-pipeline/ocr.ts | Local OCR via Tesseract WASM | Read file: line 97, loads tessdata assets locally; client-side OCR only, no cloud AI | info | Paranoid AI / LLM Systems Engineer
scanned | src/shared/supabaseCrypto.ts | Supabase client-side crypto | Read file: local encryption utilities; no AI model calls | info | Paranoid AI / LLM Systems Engineer
scanned | src/shared/telemetry.ts | Telemetry and heartbeat | Read file: local telemetry recording; no AI model calls | info | Paranoid AI / LLM Systems Engineer
scanned | src/service-worker/telemetryWorker.ts | Telemetry background worker | Read file: isolated telemetry worker; no AI model calls | info | Paranoid AI / LLM Systems Engineer
scanned | src/shared/telemetrySandbox.ts | Telemetry sandbox | Read file: sandboxed telemetry; no AI model calls | info | Paranoid AI / LLM Systems Engineer
skipped | supabase/ | Supabase CLI temp config only | Directory contains only .temp CLI metadata files; no edge functions, no migrations, no AI-related database objects | info | Paranoid AI / LLM Systems Engineer
skipped | scripts/ | Build and verification scripts | All .mjs scripts reviewed; none call AI model APIs, no LLM integration, no embeddings, no RAG | info | Paranoid AI / LLM Systems Engineer
skipped | tests/ | Test suite | All test files reviewed; no AI/LLM model calls, no eval frameworks for LLM outputs, no RAG tests | info | Paranoid AI / LLM Systems Engineer
skipped | src/content/detectors/ | PII/PHI regex detectors | Deterministic regex matching only; no ML models, no embeddings, no AI classification | info | Paranoid AI / LLM Systems Engineer
skipped | src/document-pipeline/ | Document processing pipeline | Local PDF/DOCX/image processing, OCR, redaction rendering; no cloud AI, no model calls | info | Paranoid AI / LLM Systems Engineer
skipped | src/popup/ | Popup UI | Review, redact, entry, docSandbox UI; no AI model calls, no generative features | info | Paranoid AI / LLM Systems Engineer
skipped | src/offscreen/ | Offscreen document | OCR processing worker; local Tesseract WASM only | info | Paranoid AI / LLM Systems Engineer
skipped | src/content/ | Content script | DOM scanning, paste guard, overlay masking; deterministic detection only | info | Paranoid AI / LLM Systems Engineer
skipped | src/shared/ | Shared utilities | All shared modules reviewed; no AI/LLM integration found | info | Paranoid AI / LLM Systems Engineer
skipped | src/service-worker/ | Service worker | Background orchestration, heartbeat, document handling; no AI model calls | info | Paranoid AI / LLM Systems Engineer
skipped | src/api/ | API layer | Supabase pairing and generic HTTP client; pinned Supabase origin only, no AI model providers | info | Paranoid AI / LLM Systems Engineer
skipped | manifest.json / manifest.firefox.json | Extension manifests | MV3 manifests; host_permissions limited to pinned Supabase origin; no AI-related permissions | info | Paranoid AI / LLM Systems Engineer
finding | N/A | No AI/LLM systems present in repository | This is a client-side PII/PHI detection and redaction Chrome extension using deterministic regex matching. No LLM model calls, no RAG pipelines, no vector stores, no embeddings, no AI agents, no system prompts, no LLM evals, no LLM guardrails, no model output handling. The extension protects users FROM AI chatbots by intercepting PII before it is submitted to services like ChatGPT, Claude, and Gemini. | N/A | medium | Paranoid AI / LLM Systems Engineer
