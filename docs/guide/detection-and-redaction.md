# Detection, presets, and redaction surfaces

Detection categories, compliance presets, accessibility, interface translation, and the redaction surfaces in detail.

## Detection Categories & Global Compliance Presets

Deterministic, local detectors/validators cover 25 categories (configurable with per-category confidence thresholds):

| Group | Categories |
|---|---|
| PII / contact | `email`, `phone`, `address`, `dob`, `possible_name` (structured parsing/enrichment), `ip_address`, `username` |
| Government / health IDs | `ssn`, `government_id` (driver's licence / government ID), `medical_record_number`, `member_id`, `npi`, `dea`, `mbi`, `canadian_sin`, `uk_nhs`, `aadhaar`, `pan_india`, `australian_tfn`, `cpf` |
| Financial | `payment_card`, `bank_account`, `financial` |
| Secrets / custom | `secrets`, `custom` |

Notes: validators/checksum logic includes SSN/ITIN, Luhn payment cards, NPI/DEA/MBI, Canadian SIN, UK NHS, Aadhaar, PAN, Australian TFN, Brazilian CPF, and related international/credential patterns as implemented in `src/validators` and `src/content/detect.ts`. `possible_name` uses `detectNames` for spans plus census-backed structured parsing (`nameParser`/`nameDictionaries`) attached as `Finding.parsedName`.

### Built-in Compliance Presets
**Custom, HIPAA, PCI DSS, GDPR, Developer, PIPEDA, UK GDPR/NHS, India DPDP, Australia Privacy, Brazil LGPD.** Presets auto-select relevant categories; edits revert to Custom as applicable. Category selection and thresholds are enforced locally (and can be constrained in MANAGE mode).

---

## Accessibility & Disability Assistive Features

GovernWorld is designed to be accessible to all users, including those who are blind, low-vision, or have dyslexia:

- **Font Size & Visual Scaler:** Choose from `Default (100%)`, `Medium (115%)`, `Large (130%)`, or `Extra Large (150%)`.
- **High Contrast Mode:** Pure black backgrounds, cyan accents, and bold borders.
- **Dyslexia-Friendly Mode:** Expanded letter spacing, line height, and high-readability text formatting.
- **Reduced Motion:** Disables animations and sliding transitions for users sensitive to motion.
- **Screen Reader Voice Announcements:** Uses the standard Web Speech API (`speechSynthesis`) and ARIA live regions (`role="status"`, `aria-live="polite"`) to announce scan findings, counts, and download actions.
- **Verbose ARIA Mode:** Extends accessible descriptions for full keyboard navigation and NVDA/JAWS/VoiceOver compatibility.

---

## Multi-Language Internationalization (i18n)

The extension provides interface translation across 7 languages with instant switching and local persistence:
- 🇺🇸 **English** (`en`)
- 🇪🇸 **Español** (`es` - Spanish)
- 🇫🇷 **Français** (`fr` - French)
- 🇩🇪 **Deutsch** (`de` - German)
- 🇯🇵 **日本語** (`ja` - Japanese)
- 🇵🇹 **Português** (`pt` - Portuguese)
- 🇨🇳 **简体中文** (`zh` - Simplified Chinese)

---

## Interactive Redaction Studio & Custom Styles

- **Supported inputs:** PDF, DOCX, and images (`.png`, `.jpg`, `.webp`). Digitally-born PDFs/DOCX use native text where available; OCR is used only for pages with no text of their own (English and Spanish bundled; unbundled languages fail closed).
- **Page windows:** documents longer than one pass are disclosed and scanned by user-chosen windows (e.g. pages 21–40 of 45), with persistent partial-scan warnings and windowed artifact naming.
- **Interactive review:** toggle detected boxes, draw custom redaction boxes, choose **Blackout / Whiteout / Text Stamp**, and use full-screen review/zoom before producing output.
- **Flattening & verification:** redactions are applied to output artifacts (not at print time), with verified/confirmed coverage stages surfaced in the workflow; print/PDF view renders the verified redacted pages.
- **Local staging:** document bytes/previews are staged in extension-private storage and cleaned up by clear/completion/lifecycle flows (see storage section).

---

## Paste Shield & Send Gate (chat, prompt & input guard)

Guards against pasting credentials, PHI, or PII into any browser input —
AI chats, web forms, SaaS apps, rich-text editors — not a list of AI
companies. Provider names may appear in the UI to orient you, but enforcement
keys off editable surfaces, so an unknown AI clone on an unlisted hostname is
covered exactly like a known one:
- Intercepts `paste`, `beforeinput`, and drag-and-drop text on `input`,
  `textarea`, and `[contenteditable]` elements, including editors inside open
  shadow roots and same-origin iframes.
- **Send Gate** (on by default, its own toggle): scans the full field on
  Enter, Send, or form submit — typed, pasted, dictated, pre-written, or
  autofilled — before it leaves, even with Paste Shield Off. Nothing is
  flagged while you type. Turning Paste Shield Off turns paste checks off
  only; turn Send Gate off separately to stop the send-time check.
- **Field tags:** where a field's label, placeholder, autocomplete type, or
  similar hidden attribute declares a category, the value is protected under
  that declared category even on mismatch; mismatches are flagged yellow,
  first in the findings, selected by default, and deselecting uncovers.
  Content scanning always runs on top — scan more, never less.
- Displays a floating Shadow DOM review modal near the input.
- Actions: **Sanitize & Send / Sanitize & Paste** (replaces secrets with `[REDACTED]`), **Send Unchanged / Paste Unchanged**, or **Cancel** (<kbd>Esc</kbd>).
- Interception happens synchronously before insertion or submission: a blocked or sanitized
  submission never reaches the destination. A dialog fault transmits nothing.
- In this-tab mode the guard **re-arms after page reload/navigation** on tabs
  you activated (remembered by origin only in session storage); if it cannot
  be restored, the badge warns persistently rather than protection dropping
  silently.
- On sign-in pages the badge, popup banner, and page pill say plainly:
  "Sign-in page — your email is allowed here. Other sensitive data is still
  blocked." 

### Protection modes — what is active, and when

| Mode | Meaning |
|---|---|
| Off | No paste interception (paste checks off only). Send Gate still scans on Enter / Send / submit unless you turn it off too. Explicit scans and redaction still work. |
| This tab (default) | Pastes are guarded in tabs you explicitly authorize by opening GovernWorld there. Needs no site access. |
| Always on | Guarded on every site you visit — only after you grant site access in the browser prompt. Revoking the grant stops coverage. |

The practical consequence, stated plainly:

| Situation | Guard active? |
|---|---|
| This-tab mode, you opened GovernWorld on the chat site, then paste | Yes |
| This-tab mode, you invoked a GovernWorld shortcut or context-menu action on the tab, then paste | Yes |
| This-tab mode, you open a chat site in a new tab and paste without touching GovernWorld first | **No** |
| Always-on mode with site access granted, any site, new tabs and restarts included | Yes |
| Always-on selected but site access denied or revoked | **No** — the UI says it is waiting for access, never that it is active |
| You reload or navigate a tab where you activated the guard (this-tab mode) | Yes — the guard re-arms on the reloaded page; if it cannot be restored, the badge warns instead of dropping silently |

This-tab is the default because the extension installs with no install-time
website host permissions (only the two pinned GovernWorld API origins — the
pinned Supabase pairing origin and `https://api.governworld.acrlogic.com`,
unused in LOCAL mode unless an organization pairs the seat or the user links
an account): it has no
presence in a tab until the user acts on it. The
content script is injected on demand (via an `activeTab` grant from the
toolbar action, the context menu, or the keyboard shortcut). Always-on is the
explicit opt-in for standing access — requested at runtime as optional
`http://*/*` + `https://*/*` origins (never the `<all_urls>` blanket), and
revocable at any time. See [PERMISSIONS.md]](../security/PERMISSIONS.md) for what is
requested and why.

---

## Right-Click Context Menus

GovernWorld integrates directly into the browser right-click context menu:
- **Scan page for sensitive data:** Triggers an on-demand page scan.
- **Redact selection to clipboard:** Copies highlighted text with sensitive data masked (available when text is selected).
- **Mask selected text:** Immediately overlays visual privacy masks on the selected text (available when text is selected).

Selection actions appear only when there is a selection to act on. The tab icon
shows a tick when an action completed and `!` when it did not, so a right-click
is never indistinguishable from a no-op. Actions that transform/release page
content are recorded in the local audit trail.

---

## Interactive Redaction Wizard

The **Logic Wizard** has a visible entry point in the Logic tab, with help text matching the real buttons, and the in-extension instruction accordions include flow diagrams with arrows. The **Redaction Wizard** enables users to construct custom detection logic locally:
1. **Examples:** Provide positive match examples and negative exclusion examples.
2. **Analysis:** Generates candidate regex patterns locally using sample text.
3. **Sandbox Test:** Test candidate patterns against interactive sample text in real time.
4. **Save Locally:** Save rules directly into `chrome.storage.local` for immediate use in scans and document redactions.

### Offline Custom Rules Backup & Migration (Export & Import)

To migrate custom detection logic between browsers or maintain local backups:
- **Export Rules:** Generates an offline, formatted JSON file (`governworld-custom-rules-YYYY-MM-DD.json`) containing your defined regex patterns, flags, categories, and confidence ratings.
- **Import Rules:** Ingests a JSON rules export locally. All imported patterns undergo strict schema validation (`parseCustomPattern`), ReDoS denial-of-service protection checks (`isSafeRegex`), and duplicate-safe merging by rule UUID. Any categories associated with imported rules are automatically activated in active settings.
- **Zero Remote Egress:** The export and import mechanisms operate exclusively client-side via standard HTML5 File and Blob APIs with zero network egress.

### Rule Persistence & Video Walkthrough

Rules created via the Logic Wizard are saved directly into `chrome.storage.local` under the `customPatterns` key and are instantly activated for subsequent page scans, document redactions, and selection masks whenever the user wants them:
- **Automatic Category Activation:** Saving a custom rule automatically ensures its category is enabled in active settings.
- **Immediate Detection:** Subsequent scans and mutation-observer delta passes immediately load the saved custom rules to highlight and mask target entities.
- **Automated Verification & Video Recording:** Run `npm run test:wizard-flow` to execute the full automated browser journey (example input -> regex analysis -> sandbox test -> rule persistence -> live webpage scan) and record a clean demonstration video saved to `recordings/logic-wizard-demo.webm`.

---

## Document Processing & Redaction Workflow

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as Popup / Sidepanel
    participant SW as Service Worker
    participant Offscreen as Offscreen OCR / Engine
    participant Disk as Local Downloads

    User->>UI: Drop PDF / DOCX / Image
    UI->>SW: Stage document bytes (IndexedDB)
    SW->>Offscreen: Initialize local extraction pipeline
    Offscreen-->>SW: Extract text & bounding boxes (PDF.js / Tesseract WASM)
    SW->>UI: Display detected entities & confidence
    User->>UI: Select style & click "Redact & Download"
    UI->>SW: Request flattened redaction
    SW->>Offscreen: Burn overlays into canvas/PDF vectors
    Offscreen-->>SW: Render flattened file stream
    SW->>Disk: Trigger chrome.downloads save
    SW->>SW: Purge transient IndexedDB file buffers
    SW->>UI: Confirm completion & log signed audit record
```

---

---

Last verified on: December 28, 2026
