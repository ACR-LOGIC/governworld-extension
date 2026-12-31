# Install GovernWorld Data Authority

**Most people:** install from the [Chrome Web Store](chrome.md), pin it, then follow the [5-step quickstart](../quickstart.md) ([español](../quickstart-es.md)). The rest of this page is for other browsers and developers.

Per-browser install and developer-mode instructions. Chrome is the shipped, verified target and the only store listing; other browsers are stated at their real maturity below — no store support is claimed where none exists.

- [Google Chrome](chrome.md) — Chrome Web Store listing (live v0.6.0, published December 21, 2026; v0.7.0 in final development, publishing held), shipped and verified.
- [Microsoft Edge and other Chromium browsers](chromium.md) — Edge installs the same MV3 build from the Chrome Web Store listing (no separate Edge Add-ons listing); Brave/Opera/Vivaldi/Arc load the same unpacked build, unverified.
- [Mozilla Firefox](firefox.md) — packaged build (`npm run build:firefox`), no Firefox Add-ons listing; temporary add-on / signed package only.
- [Apple Safari (macOS / Xcode)](safari.md) — payload only; packaging requires Apple tooling. No distributable Safari artifact is claimed, and there is no App Store listing.

See also the [developer-mode install guide](../DEV-MODE-INSTALL.md).

## Browser compatibility

GovernWorld targets the **W3C WebExtensions Manifest V3** model. Chrome is the shipped, gate-verified target; other browsers are at the real maturity in the table — support is not claimed where a build is packaged-only or unverified.

| Browser | Status | Notes |
|---|---|---|
| Chrome 116+ | **Shipped and verified** | Manifest V3. The build target; every automated gate runs against it. |
| Edge 116+ | **Same MV3 build via Chrome Web Store** | Chromium-based; no separate Edge Add-ons listing. Automated gates run on Chrome, not Edge. |
| Brave, Opera, Vivaldi, Arc | Supported, unverified | Chromium-based and load the same unpacked build. Not covered by the automated gates, so treat as untested rather than confirmed. |
| Firefox 115+ | **Packaged (`npm run build:firefox`)** | Own MV3 manifest (`manifest.firefox.json`), locked add-on id, sidebar panel. Page protection, paste guard, and scanning ship; Document Studio needs an offscreen-capable runtime, so document jobs report an explicit error where it is absent. Browser-run QA pending. |
| Safari | **Payload only, not distributable from here** | `npm run build:safari` produces the web-extension file set; packaging it into a signed app requires a Mac with Xcode (`xcrun safari-web-extension-packager`) or App Store Connect (Apple Developer Program). No distributable Safari artifact is claimed. |

---

Last verified on: December 28, 2026
