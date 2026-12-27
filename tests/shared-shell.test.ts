// Phase 4 frontend cleanup: one shared HTML shell template for popup +
// sidepanel, rendered at build time. Behaviour/rendering unchanged: the
// surfaces differ only in stylesheet name, script name, and the
// category-list block.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPopupHtml, renderSidepanelHtml } from "./helpers/shell-html.js";
import { renderShell } from "../scripts/lib/render-shell.mjs";

const template = readFileSync("src/ui/shell.html", "utf8");

describe("shared popup/sidepanel HTML shell", () => {
  it("has a single template source; duplicated surface pages are gone", () => {
    expect(existsSync("src/ui/shell.html")).toBe(true);
    expect(existsSync("src/popup/index.html")).toBe(false);
    expect(existsSync("src/sidepanel/sidepanel.html")).toBe(false);
  });

  it("template carries exactly the three surface slots", () => {
    expect(template.match(/\{\{surface\}\}/g)).toHaveLength(2);
    expect(template.match(/\{\{category_list\}\}/g)).toHaveLength(1);
    expect(template).toContain('href="{{surface}}.css"');
    expect(template).toContain('src="{{surface}}.js"');
  });

  it("renders each surface with its own css/js and category block", () => {
    const popup = renderPopupHtml();
    const side = renderSidepanelHtml();
    expect(popup).toContain('href="popup.css"');
    expect(popup).toContain('src="popup.js"');
    expect(popup).toContain('<fieldset id="category-list" class="category-list"');
    expect(popup).not.toContain("category-fieldset");
    expect(side).toContain('href="sidepanel.css"');
    expect(side).toContain('src="sidepanel.js"');
    expect(side).toContain('<fieldset id="category-list" class="category-fieldset">');
    expect(side).toContain('<legend data-i18n="categories_label">');
    expect(popup).not.toContain("{{");
    expect(side).not.toContain("{{");
  });

  it("surfaces are identical outside the three slots", () => {
    const normalise = (html: string, surface: string) =>
      html
        .replaceAll(`${surface}.css`, "{{surface}}.css")
        .replaceAll(`${surface}.js`, "{{surface}}.js")
        .replace(
          /<p class="footnote" data-i18n="categories_label">[\s\S]*?<\/fieldset>|<fieldset id="category-list" class="category-fieldset">[\s\S]*?<\/fieldset>/,
          "{{category_list}}",
        );
    expect(normalise(renderPopupHtml(), "popup")).toBe(
      normalise(renderSidepanelHtml(), "sidepanel"),
    );
  });

  it("all three builds render both pages from the template", () => {
    for (const f of ["build.mjs", "scripts/build-firefox.mjs", "scripts/build-safari.mjs"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("render-shell.mjs");
      expect(src, f).toContain('renderSurfaceHtml(root, "popup")');
      expect(src, f).toContain('renderSurfaceHtml(root, "sidepanel")');
      expect(src, f).not.toContain("src/popup/index.html");
      expect(src, f).not.toContain("src/sidepanel/sidepanel.html");
    }
  });

  it("both surfaces carry the identical element-id set (Little J combined6)", () => {
    const ids = (html: string) =>
      [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]).sort();
    expect(ids(renderSidepanelHtml())).toEqual(ids(renderPopupHtml()));
    expect(ids(renderPopupHtml()).length).toBeGreaterThan(100);
  });

  it("renderer fails closed on unknown surface or missing slot", () => {
    expect(() => renderShell(template, "options")).toThrow(/unknown shell surface/);
    expect(() => renderShell("<html></html>", "popup")).toThrow(/missing slot/);
    expect(() => renderShell(template + "{{oops}}", "popup")).toThrow(/unsubstituted/);
  });
});
