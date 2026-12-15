## Distribution

> **Chrome Web Store:** GovernWorld Data Authority is live on the Chrome Web Store: https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan
> The packages below are the same release built for manual installation and verification (other Chromium browsers, Firefox, Safari handoff).
>
> **Local-First Promise:** You get 100 percent of the code as promised. All scanning, masking, and redaction runs locally on your device — page text and documents never leave your device; optional organization pairing transmits health/policy metadata only.

## Install Files — GovernWorld Data Authority <VERSION> (<TAG>)

| File | For | SHA-256 |
| --- | --- | --- |
| `governworld-chrome-<TAG>.zip` | Chrome, Edge, Brave (load unpacked, or install the CRX below) | `<SHA256>` |
| `governworld-firefox-<TAG>.zip` | Firefox (load as a temporary add-on, or install from Firefox AMO when listed) | `<SHA256>` |
| `governworld-safari-handoff-<TAG>.zip` | Safari on Mac — packaging input only, NOT installable. Run `xcrun safari-web-extension-packager` (Xcode) or the App Store Connect web packager; see INSTALL.txt inside the zip. | `<SHA256>` |
| `governworld-<TAG>.crx` | Direct install in Chrome / Edge (side-load) | `<SHA256>` |

Verify the downloaded file before installing:

- **Windows (PowerShell):** `Get-FileHash <file> -Algorithm SHA256`
- **Mac (Terminal):** `shasum -a 256 <file>`

Compare the result to the hash in the table — or to `SHA256SUMS.txt` attached to this release, which lists every file above.

## What's in <VERSION>

- <one line per merged PR since the last tag — real titles only, no invented entries>

**Example:**
- `fix(paste-guard): intercept programmatic fetch submissions on AI chat SPAs`
- `feat(ocr): add spa+eng bilingual recognition for scanned documents`

**Full Changelog:** <link to the tag comparison>
