# GovernWorld Data Authority on Google Chrome

**Store install:** GovernWorld Data Authority is listed on the [Chrome Web Store](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan) (live build v0.6.0, published December 21, 2026; v0.7.0 in final development, publishing held). Chrome 116+ is the shipped and verified target; every automated gate runs against it.

**Developer mode:** build from source (`npm ci && npm run build`), then load `dist/` unpacked as below. Unload the store build first if installed — see the [developer-mode install guide](../DEV-MODE-INSTALL.md).

### Install from the Chrome Web Store (recommended)
GovernWorld Data Authority is live on the Chrome Web Store (v0.6.0 today; v0.7.0 in final development, publishing held):

1. Open the [Chrome Web Store listing](https://chromewebstore.google.com/detail/jecmnmobkklaenljchbepeddmjjnffan) in Chrome or Edge.
2. Click **Add to Chrome** (or **Get** in Edge) and confirm.
3. Click the puzzle icon in the toolbar and pin **GovernWorld Data Authority** for quick access.

### Install a release package manually (only if one is published)
No signed `.crx` release package is published today — the store listing above
is the supported install, and building from source (below) is the manual path.
If a release package is published in future, verify it before installing:

1. Open the [latest release](https://github.com/ACR-LOGIC/governworld-extension/releases/latest) and download `governworld-<version>.crx` (plus `SHA256SUMS.txt` to verify it).
2. Open Chrome or Edge and navigate to `chrome://extensions/` (or `edge://extensions/`).
3. Turn ON the **Developer mode** toggle in the top-right corner.
4. Drag the downloaded `.crx` file onto the extensions page to install it.
5. Click the puzzle icon in the toolbar and pin **GovernWorld** for quick access.

Verify the download before installing (Windows PowerShell: `Get-FileHash governworld-<version>.crx -Algorithm SHA256`; Mac Terminal: `shasum -a 256 governworld-<version>.crx`) and compare it with the matching line in `SHA256SUMS.txt`.

### Build the Package First
Before loading into any browser, build the production bundle. Requires **Node.js 22.13+** and npm 10+:
```bash
git clone https://github.com/ACR-LOGIC/governworld-extension.git
cd governworld-extension
npm ci
npm run build
```
This outputs the packaged extension into the `dist/` directory.

---

### 1. Google Chrome
1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Turn ON the **Developer mode** toggle in the top-right corner.
3. Click the **Load unpacked** button in the top-left corner.
4. Select the `dist/` folder inside the cloned repository.
5. Click the puzzle icon in the Chrome toolbar and pin **GovernWorld** for quick access.

---

---

Last verified on: December 28, 2026
