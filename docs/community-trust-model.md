# Community rule trust model — decided and removed

**Status: decided December 12, 2026 — community rule packs were removed.**
This file is kept because tests and reviewer tooling read the rule-acceptance
thresholds in section 10.4 below (`tests/rule-gate.test.ts`,
`scripts/rule-gate.mjs`); it is a record of the decision and of the separate
Share Rule submission path, not a description of a shipped pack feature.

What was deleted: pack retrieval and feed origins, the signed-pack verifier
(`src/shared/communityPack.ts`), the pack sync service
(`communityPackService.ts`) and its alarm, the community UI surface, the
`POPUP_COMMUNITY_*` service-worker handlers, community account/token storage,
and `isValidCommunityRule()`. The extension does not retrieve, receive, or
apply community rules, does not contact any community feed origin, and has no
community update function, opt-in, or feed. `tests/claims-accuracy.test.ts`
guards that absence. Detection logic changes only through extension updates
or rules the user creates locally.

## What remains

- **Custom patterns are local-only.** A custom pattern created in the Logic
  Wizard is stored on the device (`src/shared/customPatterns.ts`,
  `source: "local"`; pattern source capped at 512 characters, flags limited
  to `g`/`i`/`m` by `ALLOWED_FLAGS = /^[gim]*$/`, and every pattern must pass
  `isSafeRegex()` in `src/shared/wizardAnalyzer.ts`). It is not automatically
  saved to an account, submitted, shared, or synced to another device.
- **Share Rule is separate from community packs.** The popup's Share Rule
  action is an express, per-rule submission to GovernWorld for review, not a
  community contribution and not a pack. It requires user consent in the
  dialog, a connected workspace token, and the `logic_submission` gateway
  capability; without those, the service worker refuses
  (`POPUP_API_SUBMIT_LOGIC` in `src/service-worker/index.ts`). Before any
  outbound POST, `submitLogic` in `src/api/submissions.ts` runs the
  fail-closed local detector screen `screenSubmissionPayload()` across
  `rule_name`, `pattern`, `cues`, and `description`, and sends only an
  allowlisted rule specification — never raw examples, document contents,
  page text, or OCR text. A submitted rule does not become a distributed
  rule and is never pushed back into the extension as a community pack.

## Why packs were removed

A community rule is not data — it is **detection policy**. Whoever supplies a
pack changes what every subsequent scan reports: silent under-detection (a
rule that never matches removes a protection with no visible symptom),
over-redaction of the user's own content, denial of service from a
catastrophic-backtracking pattern (`isSafeRegex()` is a syntactic gate, not
a proof of bounded execution), category mislabelling, and targeted
laundering tuned to one organisation's data.

Earlier drafts of this document designed a signed-pack pipeline (ECDSA
P-256 publisher key pinned in source, signature over the exact received
bytes, short expiry, monotonic anti-rollback sequence, all-or-nothing rule
validation, signed revocation) and then a user-reviewed-suggestions variant.
Neither ships. The signing design also failed on custody: this project has
one maintainer, two-person key control cannot be satisfied by one person,
and there is no publisher signing key. Rather than keep inert code and a
pending decision in the tree, the December 12, 2026 decision removed the
pack code entirely. Reintroducing any form of externally supplied detection
rules would be a new product decision, with this threat model — provenance,
custody, revocation that cannot bind an offline local-first client, and
per-rule user review — addressed first, not after.

## 10.4 Rule-acceptance bar — retained for submitted-rule review

Thresholds are set here as hard numbers, and `scripts/rule-gate.mjs` enforces
them for any rule submitted for review. A rule that fails any gate is not
acceptable for future use. (Section numbering is retained from the earlier
draft because the gate and its test cite "section 10.4".)

| Gate | Threshold | Rationale |
|---|---|---|
| Precision on labelled examples | **≥ 98%** | Below this the rule corrupts documents often enough that users stop trusting output. Precision matters more than recall here: a missed value is one value on a document the user still reviews, while a false positive mangles their file and drives them to uninstall. |
| Benign-corpus false-positive rate | **< 1 in 20,000** | Measured across all benign documents, not just the ones matched. This is what catches the long tail of formats nobody anticipated. |
| `secrets` benign-corpus rate | **< 1 in 100,000** | Stricter, because a `secrets` false positive corrupts a user's own config files, which is the fastest route to the extension being removed. |
| Minimum distinct real examples | **≥ 25** | A rule matching fewer is tuned to one sample, not a detector. |
| ReDoS budget | **< 250 ms** on 200k hostile chars | `isSafeRegex()` is a syntactic gate, not a proof of bounded execution, so this is measured rather than assumed. |
| Lookbehind / backreference / nested quantifier | **prohibited** | Where correctness and ReDoS risk concentrate. No threshold; these are refused outright. |
| Minimum supported client version | **≥ 0.1.0** | Stops a pack from requiring a client older than the rules assume. |

**Human review** is required for anything in the `secrets` category, and for any
rule a user has reported as a false positive. With one maintainer that review is
self-review, and this document says so plainly rather than implying a second pair
of eyes. The compensating control is that accepting a rule is a deliberate,
recorded act rather than something that happens on request. Rules are immutable
once accepted; a change is a new rule id.

## 12. Share Rule screener notes (historical contribution screener removed)

`screenContributionPayload()` and `fetchCommunityRules()` were removed on November 28, 2026, and the remaining community-pack code was deleted under the December 12, 2026 decision. The separate Share Rule gateway submission (`POPUP_API_SUBMIT_LOGIC`) uses `screenSubmissionPayload()` in `src/api/submissions.ts`. Historical notes below document the identifier normalisation lessons that carried forward:

- Dot- and slash-separated identifiers (`219.09.9999`, `219/09/9999`).
- Non-breaking, thin, en, and em spaces and dashes as separators. `\s` already
  covers the Unicode spaces but not the en/em dashes that appear in text
  produced by word processors and pasted from typeset documents.
- Fullwidth digits and fullwidth card numbers, via NFKC folding.
- Email addresses with a non-ASCII local part, such as `josé@realco.com`.

One trap worth recording: the first version of the normaliser folded `.` and `/`
to hyphens as well, which silently broke the email check — `a.b@realco.com`
became `a-b@realco-com` and stopped matching at all. A normalisation that
destroys the structure the next check depends on is worse than no normalisation.
Dots and slashes are now handled in the identifier pattern instead, and tests
assert the ordinary forms still pass.

**Deliberately not folded: Arabic-Indic, Devanagari, and similar digits.** Every
identifier these checksums cover is defined over ASCII digits, so a string
written in another script is not a malformed instance of any of them — it is not
one of them, and there is no checksum for it to satisfy. Folding them would need
a per-script zero-offset table. `Number()` is not a shortcut either: it parses
only ASCII, so it returns `NaN` for U+0669, and the first attempt at this
rewrite replaced such digits with the literal string `"NaN"`.

The normaliser runs only on the screening copy. The submitted rule is the user's
own text, byte for byte, because normalising it would rewrite someone's pattern
into a different rule from the one they tested.

---

Last verified on: December 13, 2026, against `main` at `423407c`
(community packs removed; Share Rule gateway path and local-only custom
patterns confirmed in code).
