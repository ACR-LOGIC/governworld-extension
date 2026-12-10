## Side-Load Warning

> **Important:** This extension is side-loaded and is **not** distributed through the Chrome Web Store. It has **not** been reviewed or approved by Google yet.
>
> **Local-First Promise:** You get 100 percent of the code as promised. All scanning, masking, and redaction runs locally on your device — nothing leaves your device unless you explicitly link it with an organization pairing code.

## Install Files — GovernWorld Extension <VERSION> (<TAG>)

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

**Full Changelog:** <link to the tag comparison>
