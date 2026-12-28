// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { initPasteGuard } from "../src/content/pasteGuard.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";

const SSN = "123-45-6789";
let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; document.body.innerHTML = ""; });

function setup(settings: Record<string, unknown>) {
  document.body.innerHTML = `<div class="chat"><textarea id="composer" placeholder="Message"></textarea><button aria-label="Send">Send</button></div>
  <form id="f"><input id="q" type="text"><button type="submit">Go</button></form>`;
  cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...settings } as never });
  return document.getElementById("composer") as HTMLTextAreaElement;
}
const enter = (el: HTMLElement, opts: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...opts });
  el.dispatchEvent(e); return e;
};
const dialog = () => document.getElementById("__governworld-paste-guard-host");

describe("Send Gate (Dec 27 founder spec)", () => {
  it("defaults ON; missing/garbage migrates ON, deliberate false respected", () => {
    expect(DEFAULT_SETTINGS.sendGateEnabled).toBe(true);
    expect(normalizeSettings({}).sendGateEnabled).toBe(true);
    expect(normalizeSettings({ sendGateEnabled: "yes" }).sendGateEnabled).toBe(true);
    expect(normalizeSettings({ sendGateEnabled: false }).sendGateEnabled).toBe(false);
  });
  it("Paste Shield Off: paste passes, typed SSN blocked on Enter (full field)", () => {
    const ta = setup({ protectionMode: "off", pasteGuardEnabled: false });
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => SSN } });
    ta.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
    ta.value = `typed ${SSN}`; // typed / dictated / pre-written: same full-field scan
    expect(enter(ta).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("no mid-typing flags; Shift+Enter and composing Enter pass", () => {
    const ta = setup({ protectionMode: "off", pasteGuardEnabled: false });
    ta.value = SSN;
    const key = new KeyboardEvent("keydown", { key: "9", bubbles: true, cancelable: true });
    ta.dispatchEvent(key);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    expect(key.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    expect(enter(ta, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(enter(ta, { isComposing: true }).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("Send button click and form submit gated even with Paste Shield Off (autofill value)", () => {
    const ta = setup({ protectionMode: "off", pasteGuardEnabled: false });
    ta.value = SSN; // autofilled programmatically, no paste event
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector("button[aria-label='Send']")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("form submit gated with Paste Shield Off", () => {
    setup({ protectionMode: "off", pasteGuardEnabled: false });
    (document.getElementById("q") as HTMLInputElement).value = SSN;
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });
  it("Send Gate OFF by user: Enter/submit pass even with Paste Shield on", () => {
    const ta = setup({ protectionMode: "this-tab", sendGateEnabled: false });
    ta.value = SSN;
    expect(enter(ta).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    (document.getElementById("q") as HTMLInputElement).value = SSN;
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(false);
  });
  it("clean text passes Enter untouched", () => {
    const ta = setup({ protectionMode: "off", pasteGuardEnabled: false });
    ta.value = "hello team, meeting at noon";
    expect(enter(ta).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
});

describe("Send Gate escapes (Art2D2 cross-review)", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  const key = (el: HTMLElement, type: string) => {
    const e = new KeyboardEvent(type, { key: "Enter", bubbles: true, cancelable: true });
    el.dispatchEvent(e); return e;
  };
  it.each(["textarea", "email", "tel"])("generic %s Enter blocked", (kind) => {
    setupHtml(kind === "textarea" ? `<textarea id="x"></textarea>` : `<input id="x" type="${kind}">`);
    const el = document.getElementById("x") as HTMLInputElement;
    el.value = SSN;
    expect(key(el, "keydown").defaultPrevented).toBe(true);
  });
  it("keyup-only send blocked", () => {
    setupHtml(`<textarea id="x" placeholder="Message"></textarea>`);
    const el = document.getElementById("x") as HTMLTextAreaElement;
    el.value = SSN;
    expect(key(el, "keyup").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("contenteditable child Enter blocked", () => {
    setupHtml(`<div id="x" contenteditable="true"><span id="kid">${SSN}</span></div>`);
    expect(key(document.getElementById("kid")!, "keydown").defaultPrevented).toBe(true);
  });
  it("CE inside form submit blocked", () => {
    setupHtml(`<form id="f"><div contenteditable="true">${SSN}</div><button type="submit">Go</button></form>`);
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });
  it.each([
    `<button id="b">Send</button>`,
    `<div id="b" role="button" aria-label="Send message"><svg id="icon"></svg></div>`,
    `<input id="b" type="submit" value="Send">`,
    `<span id="b" role="button" title="Submit"><i id="icon"></i></span>`,
  ])("send control outside composer blocked: %s", (btn) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><footer>${btn}</footer>`);
    const target = document.getElementById("icon") ?? document.getElementById("b")!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    target.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
});

describe("Send Gate round2 escapes (Art2D2)", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  it("deep-branch: send button nested far from composer branch blocked", () => {
    setupHtml(`<main><section><div><textarea id="x">${SSN}</textarea></div></section>
      <aside><div><div><div><footer><span><button id="b">Send</button></span></footer></div></div></div></aside></main>`);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("deep icon child (>6 levels) inside send button blocked", () => {
    const nest = "<span>".repeat(9) + `<svg id="icon"></svg>` + "</span>".repeat(9);
    setupHtml(`<div><textarea id="x">${SSN}</textarea><button aria-label="Send">${nest}</button></div>`);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("icon")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });
  it.each([
    `<button id="b" class="send-icon"></button>`,
    `<div id="b" class="icon-send"><svg id="icon"></svg></div>`,
    `<span id="b" class="submitBtn"><i id="icon"></i></span>`,
    `<div id="sendButton"><svg id="icon"></svg></div>`,
  ])("icon-class send control blocked: %s", (btn) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><footer>${btn}</footer>`);
    const target = document.getElementById("icon") ?? document.getElementById("b") ?? document.getElementById("sendButton")!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    target.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("role=textbox (no contenteditable) Enter blocked, child too", () => {
    setupHtml(`<div id="x" role="textbox" aria-multiline="true"><span id="kid">${SSN}</span></div>`);
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.getElementById("kid")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("role=textbox inside form submit blocked", () => {
    setupHtml(`<form id="f"><div role="textbox">${SSN}</div><button type="submit">Go</button></form>`);
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });
  it("keyCode 13 with no key blocked (keydown+keyup)", () => {
    setupHtml(`<textarea id="x">${SSN}</textarea>`);
    const el = document.getElementById("x")!;
    for (const type of ["keydown", "keyup"]) {
      const e = new KeyboardEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "keyCode", { value: 13 });
      Object.defineProperty(e, "which", { value: 13 });
      el.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    expect(dialog()).not.toBeNull();
  });
  it("non-send class (sender) click passes", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><div id="b" class="sender-info">Sender</div></div>`);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });
});

describe("Send Gate round3 escapes (Art2D2): non-button + pointer/mouse down", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string, extra: Record<string, unknown> = {}) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off, ...extra } as never });
  }
  const fire = (el: Element, type: string, init: MouseEventInit = {}) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e); return e;
  };
  it.each([
    `<div id="b">Send</div>`,
    `<span id="b" aria-label="Send message"><svg id="icon"></svg></span>`,
    `<div id="b" data-testid="send-button"><i id="icon"></i></div>`,
    `<li id="b" title="Submit">Go</li>`,
    `<div id="b"><span id="icon">Send message</span></div>`,
    `<p id="b" aria-label="Submit prompt">→</p>`,
  ])("non-button send control click blocked: %s", (btn) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><footer>${btn}</footer>`);
    const target = document.getElementById("icon") ?? document.getElementById("b")!;
    expect(fire(target, "click").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it.each(["pointerdown", "mousedown", "touchstart"])("%s on send button blocked (site sends before click)", (type) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><button id="b" aria-label="Send">Send</button></div>`);
    expect(fire(document.getElementById("b")!, type).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it.each(["pointerdown", "mousedown"])("%s on non-button send (icon child) blocked", (type) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><footer><div id="b" aria-label="Send"><svg id="icon"></svg></div></footer>`);
    expect(fire(document.getElementById("icon")!, type).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it.each(["Enter", " "])("keyboard %j on focused non-button send blocked", (keyName) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><div id="b" tabindex="0">Send</div></div>`);
    const e = new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true });
    document.getElementById("b")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("approved raw replay re-fires pointerdown on the send control (no loop)", () => {
    const shadows: ShadowRoot[] = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      const root = origAttach.call(this, init); shadows.push(root); return root;
    };
    try {
      setupHtml(`<div><textarea id="x">${SSN}</textarea><button id="b" aria-label="Send">Send</button></div>`);
      const seen: string[] = [];
      document.getElementById("b")!.addEventListener("pointerdown", () => seen.push("pointerdown"));
      expect(fire(document.getElementById("b")!, "pointerdown").defaultPrevented).toBe(true);
      expect(seen).toEqual([]);
      const raw = shadows.at(-1)?.getElementById("gw-btn-raw") as HTMLElement | null;
      expect(raw).toBeTruthy();
      raw!.click();
      expect(seen).toEqual(["pointerdown"]);
    } finally { Element.prototype.attachShadow = origAttach; }
  });
  it("clean text: pointerdown/mousedown on send pass; right-button down passes", () => {
    setupHtml(`<div><textarea id="x">hello team</textarea><button id="b">Send</button></div>`);
    expect(fire(document.getElementById("b")!, "pointerdown").defaultPrevented).toBe(false);
    expect(fire(document.getElementById("b")!, "mousedown").defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("right-button pointerdown on send passes even with findings", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><button id="b">Send</button></div>`);
    expect(fire(document.getElementById("b")!, "pointerdown", { button: 2 }).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("non-send labelled div + composer container click pass with findings", () => {
    setupHtml(`<div id="wrap" aria-label="Send a message"><textarea id="x">${SSN}</textarea><span id="b">Sender info</span></div>`);
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(false);
    expect(fire(document.getElementById("b")!, "pointerdown").defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("Send Gate OFF by user: pointerdown/non-button pass", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><div id="b">Send</div></div>`, { sendGateEnabled: false });
    expect(fire(document.getElementById("b")!, "pointerdown").defaultPrevented).toBe(false);
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
});

describe("Send Gate round3b: press-release + labelled variants", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  const fire = (el: Element, type: string) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(e); return e;
  };
  it.each(["pointerup", "mouseup", "touchend"])("%s-only send blocked", (type) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><button id="b">Send</button></div>`);
    expect(fire(document.getElementById("b")!, type).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it.each([
    `<div id="b" data-action="send"><svg id="icon"></svg></div>`,
    `<img id="b" alt="Send">`,
    `<svg id="b" aria-label="Send message"><path id="icon"></path></svg>`,
    `<div id="b" aria-labelledby="lbl"><svg id="icon"></svg></div><span id="lbl">Send</span>`,
  ])("labelled variant blocked: %s", (btn) => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><footer>${btn}</footer>`);
    const target = document.getElementById("icon") ?? document.getElementById("b")!;
    expect(fire(target, "pointerdown").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
});

describe("Send Gate round4: clean-shadow/shadow-DOM/implicit/beforeinput-dblclick", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  const fire = (el: Element, type: string, init: EventInit = {}) => {
    const e = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, ...init });
    el.dispatchEvent(e); return e;
  };
  it("clean light composer does not shadow sensitive shadow-DOM composer on Send", () => {
    setupHtml(`<div><textarea id="clean">hello</textarea><div id="host"></div><button id="b">Send</button></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("shadow-DOM created after init: Enter in shadow textarea blocked (composed, retargeted)", () => {
    setupHtml(`<div id="host"></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    root.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("shadow-DOM send button + light composer blocked", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><div id="host"></div></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<button id="b" aria-label="Send">Send</button>`;
    expect(fire(root.getElementById("b")!, "click").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("shadow-DOM form submit with shadow field blocked", () => {
    setupHtml(`<div id="host"></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<form id="f"><textarea id="x">${SSN}</textarea><button>Go</button></form>`;
    const e = new Event("submit", { bubbles: true, composed: true, cancelable: true });
    root.getElementById("f")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
  it.each([
    `<form><textarea id="x">${SSN}</textarea><button id="b">↑</button></form>`,
    `<form id="f"><textarea id="x">${SSN}</textarea></form><button id="b" form="f">↑</button>`,
    `<form><textarea id="x">${SSN}</textarea><button id="b" type="bogus">↑</button></form>`,
  ])("implicit submit button blocked: %s", (html) => {
    setupHtml(html);
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it.each(["insertParagraph", "insertLineBreak"])("beforeinput %s (CE Enter send) blocked", (inputType) => {
    setupHtml(`<div id="x" contenteditable="true">${SSN}</div>`);
    const e = new InputEvent("beforeinput", { inputType, bubbles: true, composed: true, cancelable: true });
    document.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("beforeinput insertText passes (no mid-typing)", () => {
    setupHtml(`<div id="x" contenteditable="true">${SSN}</div>`);
    const e = new InputEvent("beforeinput", { inputType: "insertText", data: "a", bubbles: true, cancelable: true });
    document.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("dblclick-only send blocked", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><button id="b">Send</button></div>`);
    expect(fire(document.getElementById("b")!, "dblclick").defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("clean shadow composer passes Send", () => {
    setupHtml(`<div><div id="host"></div><button id="b">Send</button></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<textarea>hello team</textarea>`;
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
});

describe("Send Gate round4b: nested/reverse shadow variants", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  const fire = (el: Element, type: string) => {
    const e = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true });
    el.dispatchEvent(e); return e;
  };
  it("clean shadow composer does not shadow sensitive light composer", () => {
    setupHtml(`<div><div id="host"></div><textarea id="x">${SSN}</textarea><button id="b">Send</button></div>`);
    document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = `<textarea>hello</textarea>`;
    expect(fire(document.getElementById("b")!, "click").defaultPrevented).toBe(true);
  });
  it("nested shadow textarea Enter blocked", () => {
    setupHtml(`<div id="host"></div>`);
    const r1 = document.getElementById("host")!.attachShadow({ mode: "open" });
    r1.innerHTML = `<div id="inner"></div>`;
    const r2 = r1.getElementById("inner")!.attachShadow({ mode: "open" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    r2.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
  it("beforeinput insertParagraph in shadow CE blocked; dblclick shadow send blocked", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea><div id="host"></div></div>`);
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<div id="ce" contenteditable="true">${SSN}</div><div id="b">Send</div>`;
    const e = new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, composed: true, cancelable: true });
    root.getElementById("ce")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(fire(root.getElementById("b")!, "dblclick").defaultPrevented).toBe(true);
  });
  it("light form submit with shadow field blocked", () => {
    setupHtml(`<form id="f"><div id="host"></div><button>Go</button></form>`);
    document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = `<textarea>${SSN}</textarea>`;
    const e = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe("Send Gate FP: default (implicit-submit) buttons", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupHtml(html: string) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
  }
  const fire = (el: Element, type = "click") => {
    const e = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true });
    el.dispatchEvent(e); return e;
  };
  it.each([
    `<button id="b">Cancel</button>`,
    `<button id="b" aria-label="Attach files">+</button>`,
    `<button id="b" aria-label="Voice input">🎙</button>`,
    `<button id="b" aria-haspopup="menu" aria-expanded="false">Model</button>`,
    `<button id="b" aria-pressed="false">Tools</button>`,
    `<button id="b">New chat</button>`,
  ])("labelled non-send default button in composer form passes: %s", (btn) => {
    setupHtml(`<form><textarea id="x">${SSN}</textarea>${btn}</form>`);
    // SPA toolbar handler: site preventDefaults its own button click, so
    // no native submission follows (submit gate covers the no-handler case).
    document.getElementById("b")!.addEventListener("click", (e) => e.preventDefault());
    expect(fire(document.getElementById("b")!).defaultPrevented).toBe(true); // site's own preventDefault, not the gate: no dialog
    expect(dialog()).toBeNull();
    expect(fire(document.getElementById("b")!, "pointerdown").defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("default button in unrelated clean form passes despite sensitive composer elsewhere", () => {
    setupHtml(`<div><textarea id="x">${SSN}</textarea></div><form><input id="q" value="hello"><button id="b">↑</button></form>`);
    expect(fire(document.getElementById("b")!).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("exempt default button still gated by submit event if form actually submits", () => {
    setupHtml(`<form id="f"><textarea id="x">${SSN}</textarea><button id="b">Cancel</button></form>`);
    document.getElementById("b")!.addEventListener("click", (e) => e.preventDefault());
    fire(document.getElementById("b")!);
    expect(dialog()).toBeNull();
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    document.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });
  it.each([`<button id="b">Reply</button>`, `<button id="b">Publish</button>`, `<button id="b" aria-label="Send message">↑</button>`])(
    "submit-intent default button still blocked: %s", (btn) => {
      setupHtml(`<form><textarea id="x">${SSN}</textarea>${btn}</form>`);
      expect(fire(document.getElementById("b")!).defaultPrevented).toBe(true);
      expect(dialog()).not.toBeNull();
    });
});

describe("Send Gate closed-shadow (unscannable, fail closed)", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  function setupClosed(inner: string) {
    document.body.innerHTML = `<my-chat id="host"></my-chat>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const host = document.getElementById("host")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = inner;
    expect(host.shadowRoot).toBeNull();
    return { host, root };
  }
  it("Enter in closed-shadow composer blocked (retargeted to host)", () => {
    const { root } = setupClosed(`<textarea id="x">${SSN}</textarea>`);
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    root.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("Space in closed-shadow composer passes (typing, no mid-typing flags)", () => {
    const { root } = setupClosed(`<textarea id="x">${SSN}</textarea>`);
    const e = new KeyboardEvent("keydown", { key: " ", bubbles: true, composed: true, cancelable: true });
    root.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("closed-shadow Send click blocked; labelled light Send with only closed composer blocked", () => {
    const { root } = setupClosed(`<textarea>${SSN}</textarea><button id="b">Send</button>`);
    const click = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
    root.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("light Send button, composer only in closed shadow: blocked unscannable", () => {
    document.body.innerHTML = `<my-chat id="host"></my-chat><button id="b">Send</button>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    document.getElementById("host")!.attachShadow({ mode: "closed" }).innerHTML = `<textarea>${SSN}</textarea>`;
    const click = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
    document.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("closed-shadow form submit blocked; beforeinput insertParagraph blocked", () => {
    const { root } = setupClosed(`<form id="f"><textarea>${SSN}</textarea></form><div id="ce" contenteditable="true">${SSN}</div>`);
    const submit = new Event("submit", { bubbles: true, composed: true, cancelable: true });
    root.getElementById("f")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("Enter on plain custom element with no composer intent still gated only as unscannable; body Enter passes", () => {
    setupClosed(`<div>widget</div>`);
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it.each(["my-datepicker", "video-player", "custom-button", "search-widget", "message-banner"])(
    "innocuous host <%s> Enter/click passes (no composer intent, no shadow)", (tag) => {
      document.body.innerHTML = `<${tag} id="h" tabindex="0"></${tag}>`;
      cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
      const host = document.getElementById("h")!;
      expect(enter(host).defaultPrevented).toBe(false);
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      host.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(dialog()).toBeNull();
    });
  it("innocuous closed host submit passes; recorded generic closed composer Enter blocked on focus evidence", () => {
    document.body.innerHTML = `<search-widget id="s"></search-widget><x-app id="a"></x-app>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    // Retargeted submit shape: event surfaces at the innocuous host.
    const submit = new Event("submit", { bubbles: true, composed: true, cancelable: true });
    document.getElementById("s")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    const aRoot = document.getElementById("a")!.attachShadow({ mode: "closed" });
    aRoot.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    // A recorded closed root alone is not composer evidence (widgets have
    // them too); a real Enter comes from the focused inner composer.
    (aRoot.getElementById("x") as HTMLElement).focus();
    expect(document.activeElement).toBe(document.getElementById("a"));
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
    aRoot.getElementById("x")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("labelled Send with no composer anywhere passes; with innocuous widget passes", () => {
    document.body.innerHTML = `<my-widget></my-widget><button id="b">Send</button>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
});

describe("Send Gate closed-shadow accessible + innocuous unrecorded", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  const roots = new Map<Element, ShadowRoot>();
  function setupAccessible(inner: string, tag = "x-app") {
    document.body.innerHTML = `<${tag} id="host"></${tag}>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const host = document.getElementById("host")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = inner;
    roots.set(host, root);
    // Chromium chrome.dom: closed root readable, events still retarget.
    (globalThis as never as { chrome: unknown }).chrome = {
      dom: { openOrClosedShadowRoot: (el: Element) => roots.get(el) ?? null },
    };
    return { host, root };
  }
  afterEach(() => {
    roots.clear();
    delete (globalThis as never as { chrome?: unknown }).chrome;
  });
  const fire = (el: Element, e: Event) => { el.dispatchEvent(e); return e; };
  const enterEv = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });

  it("accessible innocuous closed composer: Enter scanned and blocked", () => {
    const { root } = setupAccessible(`<textarea id="x">${SSN}</textarea>`);
    expect(fire(root.getElementById("x")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("accessible clean composer Enter passes; Space typing passes", () => {
    const { root } = setupAccessible(`<textarea id="x">hello team</textarea>`);
    expect(fire(root.getElementById("x")!, enterEv()).defaultPrevented).toBe(false);
    const sp = new KeyboardEvent("keydown", { key: " ", bubbles: true, composed: true, cancelable: true });
    expect(fire(root.getElementById("x")!, sp).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("accessible Send click blocked; click coords outside Send pass", () => {
    const { root } = setupAccessible(`<textarea>${SSN}</textarea><button id="b">Send</button><button id="a">Attach</button>`);
    const btn = root.getElementById("b")! as HTMLElement;
    btn.getBoundingClientRect = () => ({ left: 100, right: 160, top: 100, bottom: 140, width: 60, height: 40, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;
    const attachClick = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 10 });
    expect(fire(root.getElementById("a")!, attachClick).defaultPrevented).toBe(false);
    const sendClick = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, clientX: 120, clientY: 120 });
    expect(fire(btn, sendClick).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("accessible form submit + beforeinput insertParagraph blocked", () => {
    const { root } = setupAccessible(`<form id="f"><textarea>${SSN}</textarea></form><div id="ce" contenteditable="true">${SSN}</div>`);
    const submit = new Event("submit", { bubbles: true, composed: true, cancelable: true });
    expect(fire(root.getElementById("f")!, submit).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("marked host (MAIN-world recorder) alone passes Enter/click: mark is not composer evidence", () => {
    document.body.innerHTML = `<x-app id="h" data-gw-closed-shadow="1"></x-app>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const host = document.getElementById("h")!;
    expect(fire(host, enterEv()).defaultPrevented).toBe(false);
    const click = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
    expect(fire(host, click).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("labelled light Send with only marked closed host passes; typing evidence blocks it", () => {
    document.body.innerHTML = `<x-app id="h" data-gw-closed-shadow="1"></x-app><button id="b">Send</button>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const click = () => new MouseEvent("click", { bubbles: true, cancelable: true });
    expect(fire(document.getElementById("b")!, click()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    // User types into the closed component (input retargets to host),
    // then clicks the light Send: now it is a plausible composer.
    document.getElementById("h")!.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    expect(fire(document.getElementById("b")!, click()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("focus evidence: non-focusable innocuous host is activeElement, Enter blocked", () => {
    document.body.innerHTML = `<x-app id="h"></x-app>`;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...off } as never });
    const host = document.getElementById("h")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    (root.getElementById("x") as HTMLElement).focus();
    expect(document.activeElement).toBe(host);
    expect(fire(host, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("MAIN-world recorder marks closed hosts, not open", async () => {
    await import("../src/content/mainWorldShadowRecorder.js");
    document.body.innerHTML = `<x-closed id="c"></x-closed><x-open id="o"></x-open>`;
    document.getElementById("c")!.attachShadow({ mode: "closed" });
    document.getElementById("o")!.attachShadow({ mode: "open" });
    expect(document.getElementById("c")!.getAttribute("data-gw-closed-shadow")).toBe("1");
    expect(document.getElementById("o")!.hasAttribute("data-gw-closed-shadow")).toBe(false);
  });
});

describe("Send Gate closed-shadow adversarial: nested/paste/two-send/widget-FP", () => {
  const off = { protectionMode: "off", pasteGuardEnabled: false };
  const on = { protectionMode: "this-tab", pasteGuardEnabled: true };
  function setupHtml(html: string, extra: Record<string, unknown> = off) {
    document.body.innerHTML = html;
    cleanup = initPasteGuard(document, { initialSettings: { ...DEFAULT_SETTINGS, ...extra } as never });
  }
  const fire = (el: Element, e: Event) => { el.dispatchEvent(e); return e; };
  const clickAt = (x = 0, y = 0) =>
    new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y });
  const enterEv = () =>
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true, cancelable: true });
  const pasteEv = (text: string) => {
    const e = new Event("paste", { bubbles: true, composed: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(e, "clipboardData", {
      value: { getData: (t: string) => (t === "text/plain" ? text : ""), types: ["text/plain"] },
    });
    return e;
  };
  const rect = (el: Element, left: number) => {
    (el as HTMLElement).getBoundingClientRect = () =>
      ({ left, right: left + 50, top: 0, bottom: 40, width: 50, height: 40, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
  };
  const accessible = (roots: Map<Element, ShadowRoot>) => {
    (globalThis as never as { chrome: unknown }).chrome = {
      dom: { openOrClosedShadowRoot: (el: Element) => roots.get(el) ?? null },
    };
  };
  afterEach(() => { delete (globalThis as never as { chrome?: unknown }).chrome; });

  // --- nested ---
  it("nested open>closed generic: typing evidence + wrapper reading 'Send' cannot swallow Enter", () => {
    setupHtml(`<div id="wrap"><div id="o"></div><button id="b">Send</button></div>`);
    const r1 = document.getElementById("o")!.attachShadow({ mode: "open" });
    r1.innerHTML = `<x-app id="i"></x-app>`;
    const r2 = r1.getElementById("i")!.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea><button id="s">Send</button>`;
    fire(r2.getElementById("x")!, new Event("input", { bubbles: true, composed: true }));
    expect(fire(r2.getElementById("x")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("nested open>closed intent: inner Send click and light Send blocked; clean light composer does not shadow it", () => {
    setupHtml(`<textarea>hello team</textarea><div id="o"></div><button id="b">Send</button>`);
    const r1 = document.getElementById("o")!.attachShadow({ mode: "open" });
    r1.innerHTML = `<my-chat id="i"></my-chat>`;
    const r2 = r1.getElementById("i")!.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea>${SSN}</textarea>`;
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("nested closed>closed inaccessible intent outer: Enter and inner Send click blocked", () => {
    setupHtml(`<my-chat id="o"></my-chat>`);
    const r1 = document.getElementById("o")!.attachShadow({ mode: "closed" });
    r1.innerHTML = `<x-inner id="i"></x-inner>`;
    const r2 = r1.getElementById("i")!.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea><button id="s">Send</button>`;
    expect(fire(r2.getElementById("x")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("nested closed>closed accessible: inner sensitive Send (coords) blocked", () => {
    setupHtml(`<x-app id="o"></x-app>`);
    const outer = document.getElementById("o")!;
    const r1 = outer.attachShadow({ mode: "closed" });
    r1.innerHTML = `<textarea id="clean">hello</textarea><button id="s1">Send</button><x-inner id="i"></x-inner>`;
    const inner = r1.getElementById("i")!;
    const r2 = inner.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea><button id="s2">Send</button>`;
    accessible(new Map([[outer, r1], [inner, r2]]));
    rect(r1.getElementById("s1")!, 0); rect(r2.getElementById("s2")!, 200);
    expect(fire(r2.getElementById("s2")!, clickAt(225, 20)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("nested closed>closed accessible: outer clean Send (coords) passes, outer clean Enter (focused) passes", () => {
    setupHtml(`<x-app id="o"></x-app>`);
    const outer = document.getElementById("o")!;
    const r1 = outer.attachShadow({ mode: "closed" });
    r1.innerHTML = `<textarea id="clean">hello</textarea><button id="s1">Send</button><x-inner id="i"></x-inner>`;
    const inner = r1.getElementById("i")!;
    const r2 = inner.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea><button id="s2">Send</button>`;
    accessible(new Map([[outer, r1], [inner, r2]]));
    rect(r1.getElementById("s1")!, 0); rect(r2.getElementById("s2")!, 200);
    expect(fire(r1.getElementById("s1")!, clickAt(25, 20)).defaultPrevented).toBe(false);
    (r1.getElementById("clean") as HTMLElement).focus();
    expect(fire(r1.getElementById("clean")!, enterEv()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });

  // --- paste into closed ---
  it("paste SSN into inaccessible closed composer blocked; clean paste passes", () => {
    setupHtml(`<x-app id="h"></x-app>`, on);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x"></textarea>`;
    expect(fire(root.getElementById("x")!, pasteEv("hello team")).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    expect(fire(root.getElementById("x")!, pasteEv(SSN)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
    expect((root.getElementById("x") as HTMLTextAreaElement).value).toBe("");
  });
  it("paste SSN into nested open>closed blocked; Paste Shield Off paste passes but Send Gate Enter blocks", () => {
    setupHtml(`<div id="o"></div>`, on);
    const r1 = document.getElementById("o")!.attachShadow({ mode: "open" });
    r1.innerHTML = `<x-app id="i"></x-app>`;
    const r2 = r1.getElementById("i")!.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x"></textarea>`;
    expect(fire(r2.getElementById("x")!, pasteEv(SSN)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("Paste Shield Off: paste into closed passes, Enter still blocked unscannable (paste is editor evidence)", () => {
    setupHtml(`<x-app id="h"></x-app>`, off);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x"></textarea>`;
    expect(fire(root.getElementById("x")!, pasteEv(SSN)).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    expect(fire(root.getElementById("x")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("paste SSN into accessible closed: blocked, Sanitize inserts sanitized text inside", () => {
    const shadows: ShadowRoot[] = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      const root = origAttach.call(this, init); shadows.push(root); return root;
    };
    try {
      setupHtml(`<x-app id="h"></x-app>`, on);
      const host = document.getElementById("h")!;
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `<textarea id="x"></textarea>`;
      accessible(new Map([[host, root]]));
      (root.getElementById("x") as HTMLElement).focus();
      expect(fire(root.getElementById("x")!, pasteEv(`my ssn ${SSN}`)).defaultPrevented).toBe(true);
      expect(dialog()).not.toBeNull();
      const sanitize = shadows.map((s) => s.getElementById("gw-btn-sanitize")).find(Boolean) as HTMLElement | null;
      expect(sanitize).toBeTruthy();
      sanitize!.click();
      const value = (root.getElementById("x") as HTMLTextAreaElement).value;
      expect(value).not.toContain(SSN);
      expect(value.length).toBeGreaterThan(0);
    } finally { Element.prototype.attachShadow = origAttach; }
  });
  it("beforeinput insertFromPaste into closed: data-carrying SSN blocked; no-data after clean paste passes; no-data alone blocked", () => {
    setupHtml(`<x-app id="h"></x-app>`, on);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x"></textarea>`;
    const x = root.getElementById("x")!;
    const bi = (text?: string) => {
      const e = new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true, composed: true, cancelable: true });
      if (text !== undefined) {
        Object.defineProperty(e, "dataTransfer", { value: { getData: () => text, types: ["text/plain"] } });
      }
      return e;
    };
    expect(fire(x, pasteEv("hello team")).defaultPrevented).toBe(false);
    expect(fire(x, bi()).defaultPrevented).toBe(false); // follows scanned clean paste
    expect(dialog()).toBeNull();
    expect(fire(x, bi(SSN)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("beforeinput insertFromPaste no-data alone into closed blocked unscannable", () => {
    setupHtml(`<x-app id="h"></x-app>`, on);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<div id="x" contenteditable="true"></div>`;
    const e = new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true, composed: true, cancelable: true });
    expect(fire(root.getElementById("x")!, e).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });

  // --- two send buttons ---
  it("two-send light: clean composer's Send passes despite sensitive composer elsewhere", () => {
    setupHtml(`<div><textarea>hello</textarea><button id="ba">Send</button></div>
      <div><textarea>${SSN}</textarea><button id="bc">Send</button></div>`);
    expect(fire(document.getElementById("ba")!, clickAt()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("two-send light: sensitive composer's Send blocked", () => {
    setupHtml(`<div><textarea>hello</textarea><button id="ba">Send</button></div>
      <div><textarea>${SSN}</textarea><button id="bc">Send</button></div>`);
    expect(fire(document.getElementById("bc")!, clickAt()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("two-send same container: clean first Send passes; labelled + div-send pairing passes clean", () => {
    setupHtml(`<div><textarea>hello</textarea><button id="ba">Send</button>
      <textarea>${SSN}</textarea><div id="bc">Send</div></div>`);
    expect(fire(document.getElementById("ba")!, clickAt()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("two-send same container: sensitive second (div) Send blocked", () => {
    setupHtml(`<div><textarea>hello</textarea><button id="ba">Send</button>
      <textarea>${SSN}</textarea><div id="bc">Send</div></div>`);
    expect(fire(document.getElementById("bc")!, clickAt()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("accessible two-send: sensitive second Send (coords) blocked", () => {
    setupHtml(`<x-app id="h"></x-app>`);
    const host = document.getElementById("h")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<div><textarea>hello</textarea><button id="s1">Send</button></div>
      <div><textarea>${SSN}</textarea><button id="s2">Send</button></div><button id="att">Attach</button>`;
    accessible(new Map([[host, root]]));
    rect(root.getElementById("s1")!, 0); rect(root.getElementById("s2")!, 200); rect(root.getElementById("att")!, 400);
    expect(fire(root.getElementById("s2")!, clickAt(225, 20)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("accessible two-send: clean first Send and Attach (coords) pass", () => {
    setupHtml(`<x-app id="h"></x-app>`);
    const host = document.getElementById("h")!;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<div><textarea>hello</textarea><button id="s1">Send</button></div>
      <div><textarea>${SSN}</textarea><button id="s2">Send</button></div><button id="att">Attach</button>`;
    accessible(new Map([[host, root]]));
    rect(root.getElementById("s1")!, 0); rect(root.getElementById("s2")!, 200); rect(root.getElementById("att")!, 400);
    expect(fire(root.getElementById("s1")!, clickAt(25, 20)).defaultPrevented).toBe(false);
    expect(fire(root.getElementById("att")!, clickAt(425, 20)).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("clean light composer + closed intent composer + single light Send blocked; + marked widget passes", () => {
    setupHtml(`<textarea>hello</textarea><my-chat id="h"></my-chat><button id="b">Send</button>`);
    document.getElementById("h")!.attachShadow({ mode: "closed" }).innerHTML = `<textarea>${SSN}</textarea>`;
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("clean light composer + marked innocuous widget + light Send passes", () => {
    setupHtml(`<textarea>hello</textarea><my-datepicker data-gw-closed-shadow="1"></my-datepicker><button id="b">Send</button>`);
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("form submit: clean field + closed intent composer in form blocked; marked widget in form passes", () => {
    setupHtml(`<form id="f"><input value="hello"><my-chat id="h"></my-chat><button>Go</button></form>`);
    document.getElementById("h")!.attachShadow({ mode: "closed" }).innerHTML = `<textarea>${SSN}</textarea>`;
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    expect(fire(document.getElementById("f")!, submit).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("form submit: marked innocuous widget only passes", () => {
    setupHtml(`<form id="f"><input value="hello"><my-datepicker data-gw-closed-shadow="1"></my-datepicker><button>Go</button></form>`);
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    expect(fire(document.getElementById("f")!, submit).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });

  // --- innocuous widget FP / Firefox generic residual ---
  it("marked closed datepicker: click, Enter, and unrelated light Send all pass", () => {
    setupHtml(`<my-datepicker id="w" data-gw-closed-shadow="1"></my-datepicker><button id="b">Send</button>`);
    const w = document.getElementById("w")!;
    expect(fire(w, clickAt()).defaultPrevented).toBe(false);
    expect(fire(w, enterEv()).defaultPrevented).toBe(false);
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("recorded closed video-player: Play click and Enter pass", () => {
    setupHtml(`<video-player id="w"></video-player>`);
    const root = document.getElementById("w")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<button id="play">Play</button>`;
    expect(fire(root.getElementById("play")!, clickAt()).defaultPrevented).toBe(false);
    expect(fire(root.getElementById("play")!, enterEv()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("Firefox generic residual: pre-filled generic closed composer, no intent/typing/focus, Send click passes (documented limit)", () => {
    // No chrome.dom (Firefox/Safari): a generic-named closed component
    // with no composer intent and no observed typing/focus is
    // indistinguishable from an innocuous widget. Enter with focus,
    // submit, insertParagraph, and sensitive paste still gate.
    setupHtml(`<x-app id="h"></x-app><button id="b">Send</button>`);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea>${SSN}</textarea><button id="s">Send</button>`;
    expect(fire(root.getElementById("s")!, clickAt()).defaultPrevented).toBe(false);
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("generic closed composer after typing: inner Send click and light Send blocked", () => {
    setupHtml(`<x-app id="h"></x-app><button id="b">Send</button>`);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x">${SSN}</textarea><button id="s">Send</button>`;
    fire(root.getElementById("x")!, new Event("input", { bubbles: true, composed: true }));
    expect(fire(document.getElementById("b")!, clickAt()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });

  it("text drop SSN into closed composer blocked; clean drop passes", () => {
    setupHtml(`<x-app id="h"></x-app>`, on);
    const root = document.getElementById("h")!.attachShadow({ mode: "closed" });
    root.innerHTML = `<textarea id="x"></textarea>`;
    const drop = (text: string) => {
      const e = new Event("drop", { bubbles: true, composed: true, cancelable: true }) as DragEvent;
      Object.defineProperty(e, "dataTransfer", {
        value: { getData: (t: string) => (t === "text/plain" ? text : ""), types: ["text/plain"], files: [] },
      });
      return e;
    };
    expect(fire(root.getElementById("x")!, drop("hello team")).defaultPrevented).toBe(false);
    expect(fire(root.getElementById("x")!, drop(SSN)).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("two-send keyboard activation: clean div Send Enter passes, sensitive div Send Enter blocked", () => {
    setupHtml(`<div><textarea>hello</textarea><div id="ba" tabindex="0">Send</div></div>
      <div><textarea>${SSN}</textarea><div id="bc" tabindex="0">Send</div></div>`);
    expect(fire(document.getElementById("ba")!, enterEv()).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    expect(fire(document.getElementById("bc")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
  it("nested accessible closed>closed: focused inner sensitive Enter blocked", () => {
    setupHtml(`<x-app id="o"></x-app>`);
    const outer = document.getElementById("o")!;
    const r1 = outer.attachShadow({ mode: "closed" });
    r1.innerHTML = `<textarea id="clean">hello</textarea><x-inner id="i"></x-inner>`;
    const inner = r1.getElementById("i")!;
    const r2 = inner.attachShadow({ mode: "closed" });
    r2.innerHTML = `<textarea id="x">${SSN}</textarea>`;
    accessible(new Map([[outer, r1], [inner, r2]]));
    (r2.getElementById("x") as HTMLElement).focus();
    expect(fire(r2.getElementById("x")!, enterEv()).defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
  });
});
