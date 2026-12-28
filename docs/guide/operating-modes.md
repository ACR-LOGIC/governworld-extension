# Operating modes: LOCAL vs. MANAGE

How standalone (free, local-first) and administrator-managed operation differ. See also [free single-user](../users/free-single-user.md) and [managed users](../users/managed-users.md).

## Operating Modes: LOCAL vs. MANAGE

GovernWorld Data Authority v0.7.0 supports two user-facing operating modes:

```text
+-----------------------------------------------------------------------------------+
|                                  OPERATING MODES                                  |
+-----------------------------------------------------------------------------------+
|  1. LOCAL (Default on Install)                    2. MANAGE (Enterprise Paired)   |
|  - Standalone, on-device processing                 - Paired via 8-digit code/GPO |
|  - Zero network calls, zero heartbeats              - Signed policy pull & lock   |
|  - No network alarms or coordination                - Accessibility stays unlocked|
|  - User controls rules, presets, and thresholds     - 15-min lightweight heartbeat|
|  - Local ECDSA P-256 signed audit trails            - Offline continuity enforced |
|  - Offline OCR & local document flattening          - Zero browsing surveillance  |
+-----------------------------------------------------------------------------------+
```

### 1. LOCAL Mode (Standalone Operation — Default on Install)

In **LOCAL mode**, the extension starts and runs as an autonomous, self-contained on-device privacy tool:
- **Zero Connections on Install:** Makes zero network attempts and emits zero heartbeats. The only standing alarm in LOCAL mode is a daily on-device sweep that reconciles redacted copies waiting for download; it makes no network requests.
- **No Mandatory Account or Subscription:** Core PII/PHI detection, page masking, and document redaction work immediately without registration or sign-in.
- **User Autonomy:** You control detection categories, presets, confidence thresholds, custom regex rules, and visual/accessibility preferences.
- **Local Cryptographic Audit:** Security events are stored locally in `chrome.storage.local` with detached ECDSA P-256 signatures and SHA-256 hash chaining.

### 2. MANAGE Mode (Administrator-Managed Operation — Opt-In / Paired)

**MANAGE mode** activates only when an organization deploys OS-level managed policy (`chrome.storage.managed`) or an employee explicitly pairs the browser via the single-entry **Office Manager Coordination** section under **Settings → Profile & Account**:
- **Single-Entry Email-Bound Pairing & Multi-Browser Licensing:** Admins issue single-use pairing tokens bound to a user's email hash. One user counts as **1 seat across distinct browser families** (at most 1 active instance per browser family, with explicit conflict confirmation if re-pairing the same browser family).
- **Pre-Pairing Consent & Non-Reversible Admin Lock:** Before finalizing pairing, an alert dialog informs the user that pairing grants organization administrators control over extension configuration and policies and that **once paired, the user cannot unpair the extension themselves**. Once paired, user-facing unpair/disconnect controls are hidden and local unenroll requests are refused by the service worker; only administrator revocation or confirmed duplicate-browser replacement resets the seat.
- **Administrative Feature Lockdown vs. Employee Accommodations:**
  - **Locked by Administrator:** Automatically locks all policy-governed protection modes, mandated detection categories, confidence thresholds, network destination rules, site policies, redaction styles, and custom rules on pairing, with an explicit per-feature administrator **"Unlock for User"** delegation control.
  - **Unlocked for Employees:** Accessibility and personal usability settings (font scaling, high contrast, dyslexia mode, reduced motion, speech announcements, verbose ARIA, mask highlight colors, UI language, and local notification preferences) remain adjustable.
- **Isolated Telemetry & Dual-State Lifecycle Detection:** Strictly post-pairing (never in standalone `LOCAL` mode), `telemetry-worker.js` and `chrome.alarms` emit closed-schema health metadata every 15 minutes (status enum, UTC timestamp, `browser_family` enum, policy version/integrity hashes), distinguishing **Online**, **Offline (Clean Shutdown)** (`runtime.onSuspend` / `windows.onRemoved`), and **Uninstalled / Terminated** (`runtime.setUninstallURL` feedback endpoint).
- **Zero Surveillance Boundary & Offline Continuity:** Browsing history, visited URLs, search queries, page text, form inputs, keystrokes, credentials, emails, chats, uploaded documents, OCR text, and detected findings **never leave the device**. If the coordinator is unreachable or an organization's subscription lapses (`HTTP 402`), cloud heartbeats/sync pause while previously pushed policies remain enforced and locked locally.

---

> **Managed network routing (admin-configured, off by default):** an administrator can set `useLocalProxy` / `localProxyExtensionId` in OS-managed storage so MANAGE-mode Supabase management traffic (pairing, policy delivery, heartbeat; metadata only, never page content) routes first through a local proxy extension the administrator names. If the proxy is unreachable or errors, the router falls back to a direct Supabase request — deliberate and disclosed, not silent. No user-writable setting can configure it, the proxy extension is not shipped with this extension, and LOCAL mode is unaffected (zero network egress).
>
> **Supabase pairing:** MANAGE mode pairs through a pinned Supabase backend (the pinned Supabase pairing origin declared in the extension manifest; fail-closed Ed25519 signature verification, closed-schema telemetry isolation, single-seat multi-browser binding). LOCAL mode is unchanged: zero network egress.

## Extension Policy Updates vs. Extension Software Updates

It is critical to distinguish between dynamic policy synchronization and browser extension software updates:

| Attribute | Extension Policy Updates | Extension Software Updates |
| :--- | :--- | :--- |
| **Source** | GovernWorld Office Manager / policy coordinator via signed envelopes | Browser Web Stores (Chrome Web Store, Firefox AMO, Edge Add-ons) |
| **Delivery Mechanism** | Extension-initiated retrieval (HTTPS / localhost coordinator; MANAGE mode only) | Browser native auto-update mechanism (`update_url`) |
| **Payload** | JSON policy payload with Ed25519 signature & targeting | Bundled extension ZIP/CRX/XPI binary (JS, HTML, CSS, WASM) |
| **Frequency** | Dynamic, post-pairing (startup, enrollment, 15-min alarm intervals) | Version releases (e.g. v0.3.0 -> v0.4.0) |
| **User Disruption** | Zero: hot-applied in memory and session state | Extension restarts / reload upon browser update |
| **Integrity Check** | Ed25519 signature verified against pinned public key | Cryptographic store signing and browser manifest verification |
| **Rollback Defense** | Monotonic `policy_version` check (rejects older versions) | Browser store rollback policies |

---

## Seat session credential, unlock authority, and revocation signals

- **Unlock authority is signed.** Whether a paired seat is unlocked for local
  overrides (`seatUnlocked`) and which features are delegated
  (`unlockedFeatures`) come only from the Ed25519-signed policy envelope.
  Unsigned fields in pairing responses or local storage never unlock a seat,
  and a later signed envelope with `seatUnlocked: false` re-locks it.
- **Seat token storage.** The seat session token is a short-lived device
  credential stored in extension-private `chrome.storage.local` (never
  synced). It is not encrypted beyond the browser profile's own storage
  protections, so it is bound server-side to this installation, expires, and
  is rotated automatically before expiry on the heartbeat and policy-sync
  paths (single-flight; the new token is persisted and readback-verified
  before any caller uses it, and a partial write rolls back to the prior
  record). Expiry is mandatory and bounded (7-day ceiling): a record with
  missing, unparseable, past, or far-future expiry is never used for
  heartbeat/policy traffic — an unbounded legacy record is presented once
  to the rotation endpoint only and replaced, otherwise the administrator
  re-pairs. Pairing persistence is likewise all-or-nothing across the seat
  session, signed policy, enrollment, and pairing state, restoring the
  exact prior state on any partial failure. An expired token is never sent
  for heartbeat/policy use and never unlinks the seat.
- **Local proxy trust.** If an administrator configures the optional local
  proxy extension (`useLocalProxy` / `localProxyExtensionId` in managed
  storage), routed requests carry the same `x-seat-session` header the
  direct request would. The proxy is a trusted component for that
  credential; only configure a proxy the organization controls.
- **Unsigned revocation signals fail closed.** HTTP 401/410 responses and
  unsigned body status claims (for example "admin unpaired") never unlink a
  seat or drop the last signed policy: there is no signed revocation
  tombstone mechanism yet, so the extension keeps enforcing the last signed
  policy and surfaces the signal for the administrator. Unlinking happens
  only through administrator action that produces a signed policy change or
  an explicit local administrator unlink of an unmanaged install.

---

Last verified on: December 28, 2026
