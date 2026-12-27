// @vitest-environment happy-dom
// Phase 1 frontend cleanup: one shared stylesheet source for popup + sidepanel.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/ui/shared.css", "utf8");

describe("shared popup/sidepanel CSS", () => {
  it("has a single source; duplicated surface stylesheets are gone", () => {
    expect(existsSync("src/ui/shared.css")).toBe(true);
    expect(existsSync("src/popup/popup.css")).toBe(false);
    expect(existsSync("src/sidepanel/sidepanel.css")).toBe(false);
  });
  it("all three builds copy the shared source to both dist names", () => {
    for (const f of ["build.mjs", "scripts/build-firefox.mjs", "scripts/build-safari.mjs"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("shared.css");
      expect(src, f).toContain('"popup.css"');
      expect(src, f).toContain('"sidepanel.css"');
      expect(src, f).not.toContain("src/popup/popup.css");
      expect(src, f).not.toContain("src/sidepanel/sidepanel.css");
    }
  });
  it("sync script generates neither CSS nor HTML (validates the shell)", () => {
    const src = readFileSync("scripts/sync-sidepanel.mjs", "utf8");
    expect(src).not.toContain('label: "src/sidepanel/sidepanel.css"');
  });
  it("renders mismatch yellow and report-only preview from the shared sheet", () => {
    document.head.innerHTML = `<style>${css}</style>`;
    document.body.innerHTML =
      `<li class="finding finding--mismatch" id="m"></li>` +
      `<li class="finding finding--report-only" id="r"><span class="finding__preview">x</span></li>`;
    const m = getComputedStyle(document.getElementById("m")!);
    expect(m.backgroundColor).toContain("250, 204, 21");
    expect(m.borderTopColor).toContain("250, 204, 21");
    const preview = getComputedStyle(document.querySelector(".finding__preview")!);
    expect(preview.color).not.toBe("");
    expect(css).not.toContain(".finding--report-only /*");
  });
});
