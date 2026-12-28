// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build helper, no types
import { minifyInlineCss } from "../scripts/lib/esbuild-plugins.mjs";

// Inline shadow-DOM CSS ships inside content.js, which has a 370,000-byte
// gate. Minifying it at build time recovers headroom with no behavior
// change: same selectors/declarations, whitespace and comments only.
describe("inline css minify", () => {
  it("minifies _STYLES and styleEl.textContent templates, leaves other code alone", () => {
    const src = [
      "const X_STYLES = `\n  .a { color: #ffffff; margin: 0px; }\n`;",
      "styleEl.textContent = `\n  .b { padding: 0px; }\n`;",
      "const msg = `hello   world`;",
    ].join("\n");
    const { contents, count } = minifyInlineCss(src, "fixture.ts");
    expect(count).toBe(2);
    expect(contents).toContain(".a{color:#fff;margin:0}");
    expect(contents).toContain(".b{padding:0}");
    expect(contents).toContain("`hello   world`");
  });

  it("preserves interpolations verbatim while minifying around them", () => {
    const src = "const X_STYLES = `\n .a { color: ${c}; margin: 0px; }\n`;";
    const { contents, count } = minifyInlineCss(src, "fixture.ts");
    expect(count).toBe(1);
    expect(contents).toContain(".a{color:${c};margin:0}");
  });


  it("preserves calc/content and nested-brace interpolations", () => {
    const src = "const X_STYLES = `.a { width: calc(100% - ${gap}px); content: \"x y\"; color: ${pick({ dark: true })}; }`;";
    const { contents, count } = minifyInlineCss(src, "fixture.ts");
    expect(count).toBe(1);
    expect(contents).toContain("width:calc(100% - ${gap}px)");
    expect(contents).toContain('content:"x y"');
    expect(contents).toContain("color:${pick({ dark: true })}");
  });

  it("refuses reserved placeholder already present in source", () => {
    const src = "const X_STYLES = `.a { color: __GW_INTERP_0__; }`;";
    expect(() => minifyInlineCss(src, "fixture.ts")).toThrow(/reserved placeholder/);
  });

  it("refuses regex-literal brace in interpolation instead of corrupting", () => {
    const src = "const X_STYLES = `.a { color: ${/}/.test(s) ? c : d}; }`;";
    expect(() => minifyInlineCss(src, "fixture.ts")).toThrow(/'\/' in interpolation/);
  });

  it("minifies style.textContent and <style> blocks too", () => {
    const src = [
      "style.textContent = `\n  .c { color: #ffffff; }\n`;",
      "host.innerHTML = `<style>\n  .d { margin: 0px; }\n</style><div></div>`;",
    ].join("\n");
    const { contents, count } = minifyInlineCss(src, "fixture.ts");
    expect(count).toBe(2);
    expect(contents).toContain(".c{color:#fff}");
    expect(contents).toContain("<style>.d{margin:0}</style>");
  });

  it.each(["build.mjs", "scripts/build-firefox.mjs", "scripts/build-safari.mjs"])(
    "%s wires the plugin",
    (file) => {
      expect(readFileSync(file, "utf8")).toContain("minifyInlineCssPlugin()");
    },
  );
});
