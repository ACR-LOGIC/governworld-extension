# Run 12 Decision Log

Format per decision (max 15 lines):
- Problem:
- Sources:
- Options (≥2):
- Chosen:
- Why others rejected:
- Risks:
- Test strategy:

- Problem: coverageStatus (FULLY_SCANNED / NO_SENSITIVE_DATA_DETECTED) reflects DOM inspection completeness, not category scope. With SSN (or any category) disabled, coverage still reports "Full"/green while SSN is left visible and pasteable. popup.ts coverageVerdict (2123) renders the status it is given; buildPopupState (index.ts:1235) passes session stats through unchanged; content.ts computes coverageStatus via resolveScanCoverageStatus without considering enabledCategories/thresholds.
- Sources: src/popup/popup.ts:2123, src/service-worker/index.ts:1235, src/content/content.ts:1058-1124, src/shared/settings.ts ALL_CATEGORIES/enabledCategories/confidenceThresholds, tests/coverage-verdict-policy.test.ts.
- Options:
  (a) Downgrade coverage status in content.ts scan flow when coverageIsReduced(settings) — single source stored in session stats, used by popup/exports/audit so they agree. New coverageIsReduced helper in settings.ts returns disabled categories + raised thresholds. New coverage warning cause "category_off" feeds the protection-state strip. No new status value → existing honesty/verdict tests unaffected.
  (b) Downgrade only in buildPopupState — popup fixed but session stats/exports still claim Full → disagreement, violates the "agree" requirement.
  (c) Add a brand-new coverage status value "REDUCED_CATEGORY_COVERAGE" — requires updating SCAN_COVERAGE_STATUS_VALUES guard, verdict switch, honesty test, and all consumers; more churn.
- Chosen: (a).
- Why others rejected: (b) leaves exports/audit disagreeing with popup. (c) broad churn across consumers and the SCAN_COVERAGE_STATUS_VALUES guard.
- Risks: existing tests that run a content scan with a subset of categories and expect FULLY_SCANNED would now get PARTIAL — verified none do (content.test.ts uses ALL_CATEGORIES). Lowering a category threshold to >0 also triggers partial — intended.
- Test strategy: unit test coverageIsReduced (settings); unit test content scan downgrades coverage when ssn disabled; live Playwright: disable SSN, scan page with SSN, assert coverage not Full, strip names SSN off, SSN remains visible, paste of SSN allowed per disclosed rule.

- Problem: content.js size gate (350,000 bytes) had ~0 headroom at baseline (~144 bytes under). Items 1 & 4 add mission-required safety code, pushing content.js to 351,130 bytes (1,130 over gate).
- Sources: tests/name-accent-lazy-a4-a5.test.ts:72, RUN12/RESEARCH.md (Item 9 section).
- Options:
  (a) Lazy-load dialog code via dynamic import — rejected: esbuild iife does not split import() (no chunk emitted; size grew).
  (b) Remove dead code — rejected: metafile shows no unused modules.
  (c) Move features out of content script — rejected: both run per-page at scan/paste time.
  (d) Raise the gate with justification — chosen (item 9 authorizes it).
- Chosen: raise gate to 370,000 bytes (≈5.1% headroom over 351,130). Update the test and enforce in CI.
- Why others rejected: (a) build config doesn't split; (b) no dead code; (c) features are core content-script responsibilities.
- Risks: larger content script slightly increases per-page parse/execute cost; mitigated by keeping the gate enforced and re-evaluating at the next growth.
- Test strategy: name-accent-lazy-a4-a5 asserts content.js < 370,000 and dist/assets/name-dictionaries.json present (< 2,000,000).
