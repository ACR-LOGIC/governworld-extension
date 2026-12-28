# Development, testing, and security

Build, test, and security detail for contributors. See also [CONTRIBUTING.md](../CONTRIBUTING.md) and [SECURITY.md](../SECURITY.md).

## Developer Setup & Build Commands

### Prerequisites
- Node.js 22.13+ (per `package.json` engines)
- npm 10+ (per `package.json` engines)

### Build Commands
```bash
# Clone repository
git clone https://github.com/ACR-LOGIC/governworld-extension.git
cd governworld-extension

# Install dependencies (exact lockfile install; CI uses the same command)
npm ci

# Typecheck TypeScript sources
npm run typecheck

# Run the full Vitest suite (count and current result: see the CI badge above)
npm test

# Run browser verification & Chromium E2E tests
npm run verify:browser

# Build production bundle to dist/
npm run build
```

---

## Testing & Quality Verification

The codebase includes an extensive automated test suite covering all detection algorithms, redaction output integrity, wizard behavior, manifest compliance, and audit trails:

- **Unit & Integration Tests:** the full Vitest suite via `npm test`, with the current pass count reported by the CI badge above. Counts are not hard-coded here on purpose - a stale number in a README is worse than no number.
- **Wire-Level Network Inspection:** Automated protocol-level audit asserting zero sensitive data egress, zero external requests, and zero telemetry during scans and wizard operations (`npm run test:network-inspection`).
- **Logic Wizard E2E & Video Walkthrough:** End-to-end browser test verifying rule creation, local persistence, and live webpage redaction with automated video capture (`npm run test:wizard-flow`).
- **Browser Automation Verification:** Real Chromium browser validation (`npm run verify:browser`).
- **Photo OCR & Coordinate Mapping E2E:** End-to-end verification of document OCR, coordinate mapping, and pixel flattening (`npm run test:photo-e2e`).
- **Cross-Browser Verification:** Tests verifying compatibility across Chrome, Edge, Firefox, Safari, and Brave (`tests/cross-browser-compatibility.test.ts`).

---

## Troubleshooting Common Issues

- **`npm ci` fails:** Ensure you are using Node.js 22.13+ and npm 10+. Check with `node --version` and `npm --version`. If using a version manager (nvm, fnm), run `nvm use` or `fnm use` to switch to the correct version.
- **OCR asset missing error:** The build verifies that all `BUNDLED_OCR_LANGUAGES` traineddata files exist in `vendor/tessdata/`. If a language file is missing, add it or remove the language from `src/shared/ocrLanguages.ts`, then retry.
- **TypeScript typecheck fails:** GovernWorld uses the TS6 compatibility alias (`@typescript/typescript6@6.0.2`), not the native TS7 compiler. `typescript-eslint` does not yet support TS 7. Do not point `typescript` at the native package until typescript-eslint states TS 7 support.
- **Sidepanel drift check fails:** Popup and sidepanel pages are both generated at build time from the one shared shell template `src/ui/shell.html` (CSS likewise has a single shared source, `src/ui/shared.css`, copied to both surfaces). Edit the template, never a per-surface copy; `npm run sync:sidepanel:check` validates the template renders both surfaces differing only in the known slots.
- **Version parity check fails:** `package.json` is the single source of truth for the version. Run `npm run sync:version` to synchronize `package-lock.json`, both manifests, `src/api/config.ts`, `src/popup/privacy.html`, and `README.md`, then re-run `npm run sync:version:check`.
- **Tests fail in CI:** The suite uses `maxWorkers: 2`. On CPU-starved machines, timing-sensitive tests (benchmark gates G1-G9) may fail. Run tests individually with `npx vitest run <test-file>` to isolate flaky tests.

---

## Security & Tamper Resistance

- **Signed Audit Trail:** Every scan, mask application, document export, and policy change generates an ECDSA P-256 signed audit record stored locally. On a paired (MANAGE) install the audit log cannot be deleted locally; **Send audit log to administrator** downloads the signed export for you to attach to an email (nothing is sent automatically). Unpaired installs can delete it.
- **Verifiable Compliance Certificate:** Alongside cryptographic JSONL audit logs, GovernWorld exports self-contained, printable HTML Compliance Certificates (`governworld-compliance-certificate-*.html`) attesting to verified local execution, action counts, and cryptographic public key fingerprints.
- **Integrity Invariants:** Unit tests verify that audit logs fail closed if file downloads or delivery pipelines are intercepted.
- For vulnerability reports or security inquiries, please see [SECURITY.md](SECURITY.md).

---

## Research & Architecture Briefings

- [ACR LOGIC Insights & Architecture Briefings](https://acrlogic.com/insights) — Technical benchmarks and field research on local-first browser enforcement and runtime data governance.
- [Who Governs the Governors? 26 AI Governance Vendors Audited](https://acrlogic.com/insights/who-governs-the-governors) — An audit of 26 vendors' DPAs, subprocessor lists, and data-custody boundaries.

---

---

Last verified on: December 14, 2026
# content.js size headroom budget

The content script ships to every guarded page, so its size is a hard gate:
**`dist/content.js` must stay at or under 370,000 bytes.**

- Baseline at the Dec 26 combined tree: **366,339 bytes** (3,661 bytes of
  headroom). Re-measure after every change; never quote this number from
  memory.
- Correctness first: if a fix needs the bytes, land it, report the size
  honestly even if temporarily over gate, and recover size in a separate
  pass. Never trade detection recall for size.
- Descriptive/UX copy belongs in the popup/sidepanel shell and UI modules,
  not in the content script, so wording improvements should cost
  `content.js` zero bytes. Check the delta in every patch summary.
- Known recovery levers already used: esbuild `charset: "utf8"` output
  encoding and build-time inline-CSS minification. New levers need tests
  (minifier transforms must fail closed, never silently corrupt).
- Any patch that grows `content.js` states old size, new size, and delta;
  growth over ~1,000 bytes needs an explicit justification in the patch
  summary before it is accepted.
