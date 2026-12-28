# GovernWorld Data Authority on Edge and other Chromium browsers

**Store install:** Microsoft Edge 116+ installs the same MV3 build from the Chrome Web Store listing in Edge (Edge may ask you to allow extensions from other stores), or load unpacked. There is no separate Edge Add-ons listing, and the automated gates run on Chrome — Edge is not separately gate-verified. Brave, Opera, Vivaldi, and Arc load the same unpacked build — unverified, not covered by the automated gates, and no store listing is claimed for them. Opera note: Opera's own add-ons store does not carry GovernWorld; use Load unpacked (developer mode) as below, and expect Opera to warn about developer-mode extensions.

**Developer mode:** build from source (`npm ci && npm run build`) and load `dist/` unpacked per browser below.

### 2. Microsoft Edge
1. Open Microsoft Edge and navigate to `edge://extensions/`.
2. In the left-hand sidebar, enable the **Developer mode** toggle.
3. Click **Load unpacked** at the top of the page.
4. Select the `dist/` folder from this repository.
5. Click the extension icon in the Edge toolbar to start protecting pages!

---

### 4. Brave Browser
1. Open Brave and navigate to `brave://extensions/`.
2. Toggle ON **Developer mode** in the top-right corner.
3. Click **Load unpacked** in the top-left corner.
4. Select the `dist/` directory.
5. Pin the GovernWorld extension in the Brave toolbar.

---

### 5. Opera & Opera GX
1. Open Opera and navigate to `opera://extensions/`.
2. Toggle ON **Developer mode** in the top-right corner.
3. Click **Load unpacked extension**.
4. Select the `dist/` folder.
5. Pin the extension in your Opera toolbar.

---

### 6. Vivaldi
1. Open Vivaldi and navigate to `vivaldi://extensions/`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and choose the `dist/` directory.

---

### 7. Arc Browser
1. Open Arc and press <kbd>Cmd</kbd>+<kbd>,</kbd> (or <kbd>Ctrl</kbd>+<kbd>,</kbd> on Windows) to open **Settings**.
2. Go to **Extensions** > click **Open Extensions Page** (or navigate to `arc://extensions/`).
3. Turn ON **Developer mode**.
4. Click **Load unpacked** and select the `dist/` folder.

---

---

Last verified on: December 28, 2026
