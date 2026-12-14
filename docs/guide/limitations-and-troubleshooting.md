# Limitations, troubleshooting, and diagnostics

Honest limits of deterministic detection, and how to diagnose problems.

## Detection & Redaction Limitations Disclosure

GovernWorld Extension is engineered for high-assurance data privacy, but users must understand its explicit boundaries:

1. **Pattern-Based Heuristic Limitations:**
   - Pattern-based detection (regular expressions, dictionary lookups, and algorithmic checksums) is not guaranteed to detect 100% of sensitive entities in unstructured human text.
   - Ambiguous names, atypical handwriting, non-standard address formats, or novel credential patterns may not be flagged automatically.
   - **User Verification Required:** Users must review highlighted entities and masked previews before disseminating redacted documents or submitting data to external destinations.

2. **Visual Masking vs. Flattened Content Redaction:**
   - **Web Page Masking:** Overlays temporary visual privacy masks in an isolated Shadow DOM. The underlying web page DOM text is not modified unless the user uses the *Sanitize & Paste* or *Redact Selection to Clipboard* actions.
   - **Document Studio Redaction:** Flattens redactions directly into the vector stream and raster canvas of PDF, DOCX, and image files. Bounding box regions are completely overwritten with solid pixels or blackout vectors. Supposedly removed text is stripped from the document's internal text layer and metadata.

3. **Unsupported Content & Surfaces:**
   - **Canvas/WebGL Elements:** If a web application renders text purely onto an HTML5 `<canvas>` or WebGL surface without an underlying DOM text layer or accessibility tree, on-demand DOM scanning cannot read that text. Users should capture an image and process it via the Document Redaction Studio.
   - **Protected / Encrypted Media:** DRM-protected media, encrypted streaming video, and native browser UI (address bar, browser settings) cannot be inspected.
   - **Native Applications:** The extension operates solely inside the web browser environment and does not inspect external desktop applications, terminal windows, or native OS clipboards outside browser boundaries.

---

## Troubleshooting & Diagnostics

- **Operating Mode Badge Displays "LOCAL":** The extension is in standalone mode with zero coordinator connections. To enroll in enterprise management, enter your organization's 8-digit pairing code or enrollment credentials in **Settings → Profile & Account**.
- **Operating Mode Badge Displays "MANAGE":** The extension is actively paired or OS-managed. Administrator-mandated modes, categories, thresholds, and rule wizards are locked while accessibility settings stay editable.
- **Document Studio Reports "No Text Layer Found":** Scanned PDFs or photos without embedded text automatically invoke the bundled offline Tesseract OCR engine. Ensure the document is right-side up and legible.
- **Diagnostic Export:** Download the signed audit ledger via **Profile menu → Settings → Advanced** (**Export signed audit log**).
- **"Redacted copy waiting" banner:** a finished redacted file is saved on this device and waiting for you to download it (real `…-redacted.pdf` filename). Download, resume/retry, or discard it from the banner; it is kept until the download is confirmed complete or you discard it, and is only flagged — never auto-deleted — after 7 days.

---

---

Last verified on: December 14, 2026
