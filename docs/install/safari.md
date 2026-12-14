# GovernWorld Data Authority on Apple Safari (macOS / Xcode)

**Store install:** there is **no App Store listing**. Safari support is a payload only (`npm run build:safari` produces the web-extension file set); packaging it into a signed app requires a Mac with Xcode (`xcrun safari-web-extension-packager`) or App Store Connect (Apple Developer Program). No distributable Safari artifact is claimed.

**Developer mode:** package with Xcode or load as a temporary unsigned extension in Safari's Develop menu — see the [developer-mode install guide](../DEV-MODE-INSTALL.md). A Safari web extension governs supported activity inside Safari only — not iMessage, native apps, or iOS.

### 8. Apple Safari (macOS) — packaging requires Apple tooling
Safari cannot load a Chrome extension directly. `npm run build:safari`
produces the web-extension file set in `dist-safari/`; turning it into an
installable Safari extension requires packaging it as an app — either with
Xcode on a Mac or through App Store Connect (Apple Developer Program) — which
is unavailable on this build machine. No distributable Safari artifact is
claimed; packaging requires Apple tooling as described below.

With Xcode installed, the packaging step is:

1. Ensure Xcode is installed with Command Line Tools:
   ```bash
   xcode-select --install
   ```
2. Package the built payload (note: the current tool is
   `safari-web-extension-packager`, the renamed `safari-web-extension-converter`):
   ```bash
   xcrun safari-web-extension-packager /path/to/governworld-extension/dist-safari --project-location /path/to/output --app-name "GovernWorld"
   ```
3. Open the generated Xcode project and click **Run** to build the macOS container app.
4. In Safari, go to **Settings** > **Advanced** > check **"Show features for web developers"**.
5. Go to **Develop** menu > check **"Allow Unsigned Extensions"**.
6. In **Safari Settings** > **Extensions**, enable **GovernWorld**.

A Safari web extension governs supported activity inside Safari only — not
iMessage, native apps, or the OS.

---

---

Last verified on: December 14, 2026
