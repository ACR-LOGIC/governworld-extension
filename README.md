# GovernWorld Data Authority

[![CI](https://github.com/ACR-LOGIC/governworld-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/ACR-LOGIC/governworld-extension/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/Version-0.7.0-blue.svg)](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan)
[![License](https://img.shields.io/badge/License-GovernWorld%20v1.0%20Source--Available-orange.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Extension-Manifest%20V3-green.svg)](manifest.json)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First-brightgreen.svg)](docs/guide/privacy-architecture.md)
[![Browser Support](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge-blue.svg)](docs/install/README.md)
[![Support on Buy Me A Coffee](https://img.shields.io/badge/Support-Buy%20Me%20A%20Coffee-ff813f?logo=buy-me-a-coffee&logoColor=white)](https://buymeacoffee.com/governworld)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?logo=github)](https://github.com/sponsors/ACR-LOGIC)

**GovernWorld Data Authority** (`v0.7.0`) is a local-first data-governance browser extension that runs GovernWorld's deterministic detection and redaction engine directly in your web browser. It detects, masks, and redacts sensitive PII, PHI, financial data, credentials, and custom patterns on web pages you choose to scan and in uploaded documents (PDF, DOCX, images). The page text and document content you scan **never leave your device** — the local detection and document pipelines have no network path at all. Optional organizational pairing (`MANAGE` mode) and optional account-linking flows are inactive by default and transmit non-content metadata only when explicitly enabled. The live [Chrome Web Store](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan) build is v0.6.0 (published December 21, 2026); v0.7.0 is in final development, publishing held pending verification.

By **Andres Chavez Ramirez (ACR LOGIC)**. GovernWorld is data governance: runtime governance for data, actions, and destinations. Outcomes are allow, allow with rules, allow with strict conditions or redaction, or block — blocking is one user- or policy-chosen option, not the default posture. This extension is one governance checkpoint of the larger GovernWorld ecosystem (endpoint, proxy, MCPs/tools), not the whole project.

**Links:** [ACR LOGIC](https://acrlogic.com) · [GovernWorld](https://governworld.acrlogic.com) · [Chrome Web Store listing](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan) · [Extension privacy notice](https://governworld.acrlogic.com/chrome-extension-privacy) · [GitHub org](https://github.com/ACR-LOGIC) · [LinkedIn](https://www.linkedin.com/in/andres-chavez-ramirez) · Business phone: (210) 588-0891

## Start here (5 steps)

1. Add GovernWorld from the [Chrome Web Store](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan).
2. Pin it: puzzle-piece icon in the toolbar, then pin.
3. Open a page you want to check.
4. Click GovernWorld, press **Scan This Page**.
5. Review, choose what to cover, press **Apply Masks**.

Full plain-language guide: [quickstart](docs/quickstart.md) · [guía rápida en español](docs/quickstart-es.md) · In the extension, click **Help guide**.

## What it does, in plain words

- Finds private values on pages and in documents, lets you cover them. Nothing scans on its own.
- Paste Shield asks before private text is pasted. Send Gate checks the whole message on Enter/Send.
- Free version sends nothing. Paid team version: admin sees install/pairing/health/policy only, health check every 15 minutes while paired — never history, pages, or files.

## Key features (detail)


- **On-demand page scanning & visual masking** — pinned scan target, chunked scanning, honest coverage statements (Partial is never reported as clean), three-dot findings menu (**Add to profile** / **Never block** with hashed local rules), category-off Partial disclosure, invisible-tab pin guidance. Detail: [core capabilities](docs/guide/core-capabilities.md).
- **Paste Shield & Send Gate** — Paste Shield intercepts paste of sensitive values with sanitize / keep-unchanged / cancel; turning Paste Shield off turns paste interception off only. Send Gate (on by default, own toggle) scans the full field on Enter / Send / submit however the text got there — typed, pasted, dictated, pre-written, or autofilled — with no mid-typing flags. A composer inside a closed shadow-DOM component is scanned inside the component where the browser exposes it (Chromium), including nested closed components and pastes into them; where the browser will not expose it (Firefox/Safari), Send Gate fails closed with an explicit proceed-anyway choice when the component carries composer intent or the user has typed/pasted into it or focus sits inside it, and Paste Shield scans the clipboard text itself before it lands. Ordinary closed custom-element widgets (date pickers, video players) with no composer evidence pass untouched. Firefox generic residual: a generic-named closed composer that is pre-filled, with no composer intent and no observed typing, paste, or focus, cannot be told apart from such a widget on a browser that will not expose it, so its Send click passes; Enter from the focused composer, form submit, and sensitive paste still gate. **This tab** mode is the default and needs no site access; **Always on** requires you to grant site access at runtime, and that grant can be revoked at any time. Detail: [detection and redaction](docs/guide/detection-and-redaction.md).
- **Document Redaction Studio** — PDF/DOCX/images, offline English/Spanish OCR (bundled `eng`/`spa`, Spanish-first bilingual), sandbox passcode lock with AES-256-GCM encryption at rest, flattened verified output, pre-export "I understand" verification.
- **Priority Items & client profiles** — encrypted local vault (AES-256-GCM, PBKDF2), Scan for Names / Scan for Medical Terms, custom rules and Policy Studio. Detail: [core capabilities](docs/guide/core-capabilities.md).
- **Checkout Guard & Parental Control** — free, local-only, in My Logic → More Tools. Checkout Guard blocks a pay step that uses one of your cards (only first 4 + last 4 digits are saved, encrypted, never the full number) until your code is entered; Parental Control blocks sites that label themselves mature until the code is entered. Unlabeled sites may not be blocked, and checkout detection reads visible page signals — limits are stated in each panel. Detail: [core capabilities](docs/guide/core-capabilities.md).
- **25 detection categories**, compliance presets (HIPAA, PCI DSS, GDPR, and more), signed local audit log (no sensitive values/page text/document contents; export is the full log — review before sharing), CSV/JSON findings export. Detail: [detection and redaction](docs/guide/detection-and-redaction.md).
- **Interface translation** in English, Spanish, French, German, Japanese, Portuguese, and Simplified Chinese, plus accessibility features (font scaling, high contrast, dyslexia-friendly spacing, reduced motion, screen-reader announcements).

## Install

| Browser | Status | Guide |
|---|---|---|
| Chrome 116+ | **Shipped and verified** — [Chrome Web Store](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan) (live v0.6.0) | [docs/install/chrome.md](docs/install/chrome.md) |
| Edge 116+ | Same MV3 build via Chrome Web Store; no Edge Add-ons listing, gates run on Chrome | [docs/install/chromium.md](docs/install/chromium.md) |
| Brave, Opera, Vivaldi, Arc | Supported, unverified — same unpacked build | [docs/install/chromium.md](docs/install/chromium.md) |
| Firefox 115+ | Packaged (`npm run build:firefox`); no Firefox Add-ons listing | [docs/install/firefox.md](docs/install/firefox.md) |
| Safari (macOS) | Payload only (`npm run build:safari`); packaging requires Apple tooling (Xcode). No distributable Safari artifact is claimed; no App Store listing | [docs/install/safari.md](docs/install/safari.md) |

Full compatibility and developer-mode loading: [docs/install/README.md](docs/install/README.md) · [docs/DEV-MODE-INSTALL.md](docs/DEV-MODE-INSTALL.md)

## Pricing

- **Free for single users** — local-first, no account needed. Free because of the local-first promise: no hidden servers, no tracking of your scans. See [free single-user use](docs/users/free-single-user.md).
- **Paid seat-based tiers** (extension only, small teams / management visibility): Starter 7 seats $29/month ($20 beta) · Growth 20 seats $69/month ($49 beta) · Enterprise 50 seats $249/month (proposed only). The paid tier uses Supabase for management and visibility — install, pairing, health, and policy status only. It does **not** track employees or their history and is not monitoring or surveillance. See [managed users](docs/users/managed-users.md).
- **Managed network routing (admin-configured, off by default)** — an administrator can set `useLocalProxy` / `localProxyExtensionId` in managed storage so Supabase management traffic (pairing, policy delivery, heartbeat; metadata only, never page content) routes through a local proxy extension instead of directly to Supabase. If the local proxy is unreachable, the router falls back to a direct Supabase request — that fallback is deliberate and disclosed here, not silent. With no managed routing configured, traffic goes direct exactly as before. The local proxy extension itself is not shipped with this extension.

## Privacy in one paragraph

Standalone `LOCAL` mode (default on install) makes zero network requests. There are no install-time website host permissions; the only install-time host permissions are the two pinned GovernWorld API origins (the pinned optional pairing origin and the billing/API origin), unused unless an organization pairs the seat or the user links an account. An administrator never sees browser history, visited URLs, search terms, page content, credentials, emails, chats, or files. Detail: [privacy architecture](docs/guide/privacy-architecture.md) · [permissions](docs/security/PERMISSIONS.md) · [privacy notice](docs/security/PRIVACY.md) · [operating modes](docs/guide/operating-modes.md).

## Documentation

- [Core capabilities in detail](docs/guide/core-capabilities.md)
- [Detection, presets, and redaction surfaces](docs/guide/detection-and-redaction.md)
- [Operating modes: LOCAL vs. MANAGE](docs/guide/operating-modes.md)
- [Free single-user use](docs/users/free-single-user.md) · [Managed users](docs/users/managed-users.md)
- [Local-first architecture, privacy, and permissions](docs/guide/privacy-architecture.md)
- [Limitations, troubleshooting, and diagnostics](docs/guide/limitations-and-troubleshooting.md)
- [Install guides per browser](docs/install/README.md)
- [Development, testing, and security](docs/development.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
- [Community support & sponsorship](docs/support.md)

## Develop

Requires Node.js 22.13+ and npm 10+:

```bash
git clone https://github.com/ACR-LOGIC/governworld-extension.git
cd governworld-extension
npm ci
npm run typecheck
npm test
npm run build
```

Run CI hard gates (`npm run gates:ci`, G1–G9) and browser verification (`npm run verify:browser`) before submitting changes.

Builds: `npm run build` (Chromium `dist/`), `npm run build:firefox`, `npm run build:safari`. Full commands, testing, and security detail: [docs/development.md](docs/development.md).

## License

Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

GovernWorld Data Authority is **source-available** under the **GovernWorld Data Authority License v1.0** ([LICENSE](LICENSE)), from v0.6.0 onward: free for personal, non-commercial use as a single user. Commercial use — including team, managed, or organization use, redistribution of modified versions, resale, hosting, SaaS offerings, or competing products — requires a separate commercial license from Andres Chavez Ramirez (`founder@acrlogic.com`). This license does not convert to any other license at any date, and it is not an open-source (OSI-approved) license. Versions up to v0.5.x were released under Business Source License 1.1; that historical text is preserved in [LICENSE-BSL-1.1-v0.5.txt](LICENSE-BSL-1.1-v0.5.txt) and still governs copies of those versions.

---

Last verified on: December 28, 2026
