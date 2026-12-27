import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ts = readFileSync("src/popup/redact.ts", "utf8");
const html = readFileSync("src/popup/redact.html", "utf8");

describe("redact empty state (D2)", () => {
  it("fail() writes the message once, to status only, never overwriting the note", () => {
    const fail = ts.slice(ts.indexOf("function fail"), ts.indexOf("let manifest"));
    expect(fail).toContain("say(message)");
    expect(fail).not.toContain("noteEl");
    expect(ts).not.toContain('qs<HTMLElement>("print-note")');
    // Standing disclaimer stays in the HTML note, describedby target intact.
    expect(html).toContain('id="print-note"');
    expect(html).toContain("you remain responsible for the final check");
    expect(html.match(/aria-describedby="print-note"/g)).toHaveLength(2);
  });

  it("print buttons start natively disabled and only enable after render", () => {
    expect(html).toMatch(/id="print-btn" disabled aria-disabled="true"/);
    expect(html).toMatch(/id="pdf-btn" disabled aria-disabled="true"/);
    expect(ts).toContain("btn.disabled = !enabled");
    expect(ts).toContain("setPrintEnabled(false)");
    expect(ts).toContain("setPrintEnabled(true)");
    // Enable happens after render + Ready, not before.
    expect(ts.indexOf("setPrintEnabled(true)")).toBeGreaterThan(ts.indexOf('say("Ready to print.")'));
    expect(ts).toContain("printBtn.disabled");
    expect(ts).toContain("pdfBtn.disabled");
  });

  it("mid-pages render failure wins: no Ready, buttons stay disabled", () => {
    // render() reports success/failure; missing page bytes return false.
    expect(ts).toContain("async function render(ref: RedactedDocRef): Promise<boolean>");
    const render = ts.slice(ts.indexOf("async function render"), ts.indexOf("async function load"));
    expect(render).toContain("return false;");
    expect(render).toContain("return true;");
    // Ready + enable only inside the success branch, never unconditionally.
    expect(ts).toContain("if (await render(manifest)) {");
    expect(ts.indexOf('say("Ready to print.")')).toBeGreaterThan(ts.indexOf("if (await render(manifest)) {"));
    expect(ts).not.toContain("await render(manifest);\n    say(");
    // fail() also drops the manifest so print handlers cannot fire.
    const fail = ts.slice(ts.indexOf("function fail"), ts.indexOf("let manifest"));
    expect(fail).toContain("manifest = null;");
  });

  it("disabled print buttons get a muted, shadowless look", () => {
    expect(html).toContain(".printbar .btn:disabled");
    expect(html).toContain("cursor: not-allowed");
    expect(html).toContain("box-shadow: none");
    // Print media still hides bar+note (selector not broken by the rule).
    expect(html).toMatch(/@media print \{\s*\.printbar,\s*\.printnote \{/);
  });
});
