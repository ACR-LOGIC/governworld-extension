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
