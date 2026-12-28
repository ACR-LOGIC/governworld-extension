// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

/**
 * MAIN-world closed-shadow recorder. Runs in the page's own JS world
 * (registered/injected with world:"MAIN", document_start where possible)
 * because the isolated-world content script cannot observe page scripts
 * calling attachShadow({ mode: "closed" }) — its Element.prototype is a
 * different realm's. Marking the host lets the isolated-world Send Gate
 * fail closed on a generic-named closed composer it cannot read
 * (non-Chromium, where chrome.dom cannot pierce closed roots).
 *
 * Limits, stated plainly: roots created before this script runs are not
 * marked; the page can remove or spoof the mark. In Chromium the gate
 * does not rely on the mark — chrome.dom makes closed roots readable and
 * the gate scans inside them. This recorder is the non-Chromium net for
 * roots created after it loads, not a guarantee.
 */
(() => {
  const w = window as unknown as { __gwClosedShadowRecorder?: boolean };
  if (w.__gwClosedShadowRecorder) return;
  w.__gwClosedShadowRecorder = true;
  const orig = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
    const root = orig.call(this, init);
    if (init && init.mode === "closed") {
      try {
        this.setAttribute("data-gw-closed-shadow", "1");
      } catch {
        // Host cannot carry attributes; the gate's other evidence applies.
      }
    }
    return root;
  };
})();

export {};
