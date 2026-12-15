// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
/**
 * Two silent-coverage defects:
 *
 * 1. `domScanTruncated` was set by the inventory walk when it hit the node
 *    cap and consumed nowhere, so a page too large to catalogue could still
 *    report full coverage. It must feed coverage status, the truncated
 *    warning, and canonical coverage (not stats.truncated, which means
 *    text/window truncation).
 * 2. The mutation-rescan circuit breaker stopped rescanning after 5
 *    consecutive failures with no signal at all: new page content silently
 *    stopped being checked. Tripping it must toast once, downgrade coverage
 *    to PARTIALLY_SCANNED with the reason named, and re-emit the result.
 *    A session reset must re-arm it (the original comment promised this;
 *    the code never reset the counter).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  discoverPageInventory,
  DOM_SCAN_NODE_CAP,
} from "../src/content/normalization/pageInventory.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT = readFileSync(join(extRoot, "src/content/content.ts"), "utf8");

describe("domScanTruncated is consumed, not just set", () => {
  it("inventory walk reports truncation past the node cap", () => {
    document.body.innerHTML = "<div></div>".repeat(DOM_SCAN_NODE_CAP + 50);
    expect(discoverPageInventory(document).domScanTruncated).toBe(true);
    document.body.innerHTML = "<p>small page</p>";
    expect(discoverPageInventory(document).domScanTruncated).toBe(false);
  });

  it("feeds coverage status, warning, and canonical coverage in the scan", () => {
    // Not stats.truncated: that flag means text/window truncation, and a
    // 10,000-node page can scan every text window while the 5,000-node
    // inventory cap still leaves media/frames/shadow uncatalogued.
    expect(CONTENT).toContain(
      "truncated: effectiveTruncated || inventory.domScanTruncated === true"
    );
    expect(CONTENT).toContain(
      "canonical.truncated || inventory?.domScanTruncated === true"
    );
    expect(CONTENT).toContain("Page inventory stopped at the DOM node cap");
  });
});

describe("rescan circuit breaker does not stop silently", () => {
  it("toasts once, downgrades coverage with the reason, and re-emits", () => {
    const catchBlock = CONTENT.match(
      /rescanConsecutiveFailures \+= 1;[\s\S]*?void emitScanResult\(`rescan_breaker_/
    )?.[0];
    expect(catchBlock, "breaker trip block not found").toBeTruthy();
    expect(catchBlock).toContain("!rescanBreakerNotified");
    expect(catchBlock).toContain('lastCoverageStatus = "PARTIALLY_SCANNED"');
    expect(catchBlock).toContain("Mutation rescan stopped after");
    expect(catchBlock).toContain("showToast({");
  });

  it("session reset and successful rescan re-arm the breaker", () => {
    // clear/reset site + both success sites reset counter and notified flag.
    expect(CONTENT.match(/rescanConsecutiveFailures = 0;\s*\n\s*rescanBreakerNotified = false;/g)?.length).toBe(3);
  });
});
