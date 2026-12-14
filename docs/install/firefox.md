# GovernWorld Data Authority on Mozilla Firefox

**Store install:** there is **no Firefox Add-ons (AMO) listing**. Firefox 115+ is a packaged build (`npm run build:firefox`) with its own MV3 manifest (`manifest.firefox.json`), locked add-on id, and sidebar panel. Page protection, paste guard, and scanning ship; Document Studio needs an offscreen-capable runtime and reports an explicit error where it is absent. Browser-run QA is pending.

**Developer mode:** load `dist-firefox/` as a temporary add-on (vanishes on restart) — see the [developer-mode install guide](../DEV-MODE-INSTALL.md). Persistent install needs a signed `.xpi`.

### 3. Mozilla Firefox
`manifest.firefox.json` is the Firefox MV3 manifest (own locked add-on id,
event-page background, `sidebar_action` panel) packaged by
`npm run build:firefox` into `dist-firefox/`. Page scanning, paste protection,
and masks ship; the Document Studio reports an explicit error on runtimes
without the offscreen API instead of failing silently.

#### Temporary / Developer Installation:
1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
2. Click the **Load Temporary Add-on...** button.
3. Navigate to the `dist-firefox/` directory and select `manifest.json`.
4. The GovernWorld shield icon will appear in your Firefox toolbar.

#### Persistent Unbranded / Developer Edition Installation:
- Pack `dist-firefox/` into a `.zip` file, rename to `.xpi`, and install via `about:addons` > **Install Add-on From File...**.

---

---

Last verified on: December 14, 2026
