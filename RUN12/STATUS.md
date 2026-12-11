# Run 12 Status

## Baseline (recorded at start)
- Repo: C:\Projects\governworld-chrome-extension
- Remote: https://github.com/ACR-LOGIC/governworld-extension.git
- Branch: main
- Start commit: fb01d20 (v0.6.0) "fix(tests): make full suite reliably clean under load (#114)"
- OS: Windows 10 Pro 2009 64-bit
- Node: v22.22.2
- npm: 10.9.7
- TypeScript: 6.0.2 (@typescript/typescript6 alias per AGENTS.md)
- Chrome/Chromium: 158.0.8127.108 (C:\Program Files\Google\Chrome\Application)
- Playwright: @playwright/test ^1.65.2 (devDep), browsers present under %LOCALAPPDATA%\ms-playwright
- node_modules: present; package-lock.json: present

## The nine items (belief-safety order)
| # | Item | Status | Branch commit | Evidence paths | Next step |
|---|------|--------|---------------|----------------|-----------|
| 1 | Category-off false reassurance | FIXED (core live-proven; warning strip code+unit verified) | run12 | src/shared/settings.ts (coverageIsReduced), src/shared/types.ts (category_off cause), src/shared/i18n.ts (7 locales), src/content/content.ts (downgrade + category_off warning), src/popup/popup.ts (strip render), tests/settings.test.ts, tests/content.test.ts Feature 26, RUN12/live-item1.mjs | RUN12/evidence/videos, screenshots/item1-*.png |
| 2 | Frame-coverage honesty | pending | - | - | Reproduce |
| 3 | Mask/finding parity | pending | - | - | Reproduce |
| 4 | Locked Priority Items disclosure | pending | - | - | Reproduce |
| 5 | Explicit choices and state sync | pending | - | - | Reproduce |
| 6 | Stale state | pending | - | - | Reproduce |
| 7 | Matching defects | pending | - | - | Reproduce |
| 8 | User-friendliness blockers | pending | - | - | Reproduce |
| 9 | Content-file size room | pending | - | - | Measure |

## Baselines (recorded at start, commit fb01d20)
- typecheck: PASS (tsc --noEmit clean)
- build: PASS (dist/ built; content.js 341.7kb; offscreen.js 1.4mb warning)
- existing suite: 189 files — 184 passed / 5 failed; 2949 tests — 2943 passed / 6 failed

Failing files (pre-existing, recorded as baseline — not Run 12 items unless proven otherwise):
- tests/priority-items-paste-guard.test.ts — "session messages validate and the worker gates them to content senders" (audit/crypto assertion errors; most relevant to item 4)
- tests/b8-medical-merge-labels.test.ts — "iframe text merge and entityType preservation are wired in content"
- tests/version-parity.test.ts (2) — AGENTS.md says 0.5.1 but package.json 0.6.0 (docs version drift)
- tests/firefox-package.test.ts — "carries the locked add-on ID and the package version" (version drift)
- tests/toolchain-install.test.ts — spawnSync npm.cmd EINVAL (Windows environment)
- tests/coverage-warnings-c3.test.ts — happy-dom "about:blank iframe disabled" (jsdom/happy-dom env)

Legend: pending | REPRODUCED | NOT REPRODUCED/TIMING-DEPENDENT | UNMEASURED | FIXED | PARTIAL | BLOCKED

Legend: pending | REPRODUCED | NOT REPRODUCED/TIMING-DEPENDENT | UNMEASURED | FIXED | PARTIAL | BLOCKED
