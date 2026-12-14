# Install GovernWorld Data Authority

Per-browser install and developer-mode instructions. Chrome is the shipped, verified target and the only store listing; other browsers are stated at their real maturity below — no store support is claimed where none exists.

- [Google Chrome](chrome.md) — Chrome Web Store listing (live v0.5.1; v0.6.0 in release preparation), shipped and verified.
- [Microsoft Edge and other Chromium browsers](chromium.md) — Edge shipped and verified with the same MV3 build; Brave/Opera/Vivaldi/Arc supported, unverified.
- [Mozilla Firefox](firefox.md) — packaged build (`npm run build:firefox`), no Firefox Add-ons listing; temporary add-on / signed package only.
- [Apple Safari (macOS / Xcode)](safari.md) — payload only; packaging requires Apple tooling. No distributable Safari artifact is claimed, and there is no App Store listing.

See also the [developer-mode install guide](../DEV-MODE-INSTALL.md).

## Browser compatibility

GovernWorld is engineered to conform to the **W3C WebExtensions Manifest V3 specification** and runs seamlessly across all modern desktop web browsers.

```
| Browser | Status | Notes |
|---|---|---|
| Chrome 116+ | **Shipped and verified** | Manifest V3. The build target; every automated gate runs against it. |
| Edge 116+ | **Shipped and verified** | Chromium-based; same MV3 build as Chrome. |
| Brave, Opera, Vivaldi, Arc | Supported, unverified | Chromium-based and load the same unpacked build. Not covered by the automated gates, so treat as untested rather than confirmed. |
| Firefox 115+ | **Packaged (`npm run build:firefox`)** | Own MV3 manifest (`manifest.firefox.json`), locked add-on id, sidebar panel. Page protection, paste guard, and scanning ship; Document Studio needs an offscreen-capable runtime, so document jobs report an explicit error where it is absent. Browser-run QA pending. |
| Safari | **Payload only, not distributable from here** | `npm run build:safari` produces the web-extension file set; packaging it into a signed app requires a Mac with Xcode (`xcrun safari-web-extension-packager`) or App Store Connect (Apple Developer Program). No distributable Safari artifact is claimed. |
```

---

Last verified on: December 14, 2026
