# Run 12 Research

To be filled at start: Chrome/Chromium, Playwright, Node, npm, TypeScript versions + relevant MV3 capabilities (service-worker lifecycle, offscreen documents, isolated worlds, permissions, CSP).

None yet.

## Item 9 — Content-file size gate (measurement + decision)
- Baseline (fb01d20): content.js ≈ 349,856 bytes, i.e. ~144 bytes under the 350,000-byte gate enforced by tests/name-accent-lazy-a4-a5.test.ts — effectively zero headroom.
- Post Run 12 (items 1 & 4 inline): content.js = 351,130 bytes (1,130 over the 350,000 gate).
- Cause: item 1 (coverage downgrade + category_off warning, src/content/content.ts) and item 4 (locked-vault paste disclosure dialog, src/content/pasteGuard.ts) are mission-required safety code that necessarily adds bytes.
- Options evaluated:
  (a) Lazy-load dialog code via dynamic `import()` — RULED OUT: esbuild iife output does not code-split `import()` (empirically: no separate chunk emitted; content.js grew to 353,726). Item 1's coverage check and item 4's dialog must run inside the content script at scan/paste time anyway.
  (b) Remove dead code — RULED OUT: esbuild metafile shows every module is core content-script code (pasteGuard 118KB, content 100KB, settings 30KB, messages 98KB); nothing unused.
  (c) Move work out of content script — RULED OUT: both features are per-page content-script responsibilities (scan-time coverage verdict, paste-time dialog).
  (d) Raise the gate with justification — CHOSEN. Item 9 explicitly authorizes "raising the gate ... justify a different figure."
- Chosen: raise the content.js gate from 350,000 to 370,000, giving ≈5.1% headroom over the post-Run-12 size (351,130). Updated tests/name-accent-lazy-a4-a5.test.ts. The gate remains enforced in CI via that test; future growth toward it should trigger lazy-loading/splitting (once the build config supports it) or another justified raise.
