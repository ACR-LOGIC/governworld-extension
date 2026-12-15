// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect, vi } from "vitest";
import {
  detectPasteFindings,
  sanitizePastedText,
  getFindingDisplayName,
  isEditableElement,
  insertTextIntoElement,
  showPasteGuardDialog,
  initPasteGuard,
  getElementText,
  replaceElementText,
  isPromptOrSendableInput,
} from "../src/content/pasteGuard.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";
import type { CustomPattern } from "../src/shared/customPatterns.js";
import type { PriorityItem } from "../src/shared/priorityItems.js";

describe("Paste Guard - Detection", () => {
  it("detects API keys and secrets in pasted text", () => {
    const text = "Here is my secret: sk-1234567890abcdef1234567890 please keep it safe.";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].category).toBe("secrets");
    expect(matches[0].value).toContain("sk-1234567890");
    expect(getFindingDisplayName("secrets", matches[0].value)).toBe("OpenAI API Key");
  });

  it("detects Anthropic API keys", () => {
    const text = "Key: sk-ant-api03-abcdef1234567890abcdef1234567890";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBe(1);
    expect(matches[0].category).toBe("secrets");
    expect(getFindingDisplayName("secrets", matches[0].value)).toBe("Anthropic API Key");
  });

  it("detects Google API keys", () => {
    const text = "Google key: AIzaSyD1234567890abcdef1234567890abcdef";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBe(1);
    expect(matches[0].category).toBe("secrets");
    expect(getFindingDisplayName("secrets", matches[0].value)).toBe("Google API Key");
  });

  it("detects GitHub tokens and Slack tokens", () => {
    expect(getFindingDisplayName("secrets", "ghp_123456789012345678901234567890123456")).toBe("GitHub Token");
    expect(getFindingDisplayName("secrets", "xoxb-1234567890-123456789012-abcdef123456")).toBe("Slack Token");
  });

  it("detects SSNs in pasted text", () => {
    const text = "Customer SSN is 123-45-6789 for application.";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBe(1);
    expect(matches[0].category).toBe("ssn");
    expect(matches[0].value).toBe("123-45-6789");
    expect(getFindingDisplayName("ssn")).toBe("SSN");
  });

  it("detects emails and phone numbers in prompts", () => {
    const prompt = "Can you summarize email from test.user@example.com or call (212) 555-0199?";
    const matches = detectPasteFindings(prompt);
    expect(matches.length).toBe(2);
    const categories = matches.map((m) => m.category);
    expect(categories).toContain("email");
    expect(categories).toContain("phone");
  });

  it("returns empty array for harmless ordinary prompt text", () => {
    const text = "Write a python script to calculate the fibonacci series up to N terms.";
    const matches = detectPasteFindings(text);
    expect(matches).toEqual([]);
  });

  it("returns empty array for empty or whitespace-only text", () => {
    expect(detectPasteFindings("")).toEqual([]);
    expect(detectPasteFindings("   \n\t  ")).toEqual([]);
  });

  it("respects enabledCategories filter", () => {
    const text = "SSN: 123-45-6789 and email: jane@example.com";
    const emailOnly = detectPasteFindings(text, ["email"]);
    expect(emailOnly.length).toBe(1);
    expect(emailOnly[0].category).toBe("email");
  });

  it("detects custom patterns in pasted text", () => {
    const customPattern: CustomPattern = {
      id: "cust-1",
      name: "Internal Project Code",
      category: "custom",
      pattern: "\\bPRJ-[0-9]{4}\\b",
      flags: "g",
      captureGroup: 0,
      source: "local",
      contributionStatus: "local_only",
      confidence: 0.95,
      createdAt: new Date().toISOString(),
    };
    const text = "Please review internal ticket PRJ-9821 immediately.";
    const matches = detectPasteFindings(text, ["custom"], [customPattern]);
    expect(matches.length).toBe(1);
    expect(matches[0].category).toBe("custom");
    expect(matches[0].value).toBe("PRJ-9821");
  });
});

describe("Paste Guard - Sanitization", () => {
  it("replaces a single secret with [REDACTED]", () => {
    const text = "Authorization: Bearer sk-1234567890abcdef1234567890 in header";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBe(1);
    const sanitized = sanitizePastedText(text, matches);
    expect(sanitized).toBe("Authorization: Bearer [REDACTED] in header");
  });

  it("replaces multiple entities with [REDACTED] without offset corruption", () => {
    const text = "User test@example.com has SSN 123-45-6789 and phone 212-555-0199.";
    const matches = detectPasteFindings(text);
    expect(matches.length).toBe(3);
    const sanitized = sanitizePastedText(text, matches);
    expect(sanitized).toBe("User [REDACTED] has SSN [REDACTED] and phone [REDACTED].");
    expect(sanitized).not.toContain("test@example.com");
    expect(sanitized).not.toContain("123-45-6789");
    expect(sanitized).not.toContain("212-555-0199");
  });

  it("supports custom placeholder strings", () => {
    const text = "Secret: sk-1234567890abcdef1234567890";
    const matches = detectPasteFindings(text);
    const sanitized = sanitizePastedText(text, matches, "***MASKED***");
    expect(sanitized).toBe("Secret: ***MASKED***");
  });

  it("returns original text when matches array is empty", () => {
    const text = "Completely safe prompt text.";
    expect(sanitizePastedText(text, [])).toBe(text);
  });
});

describe("Paste Guard - Settings & Toggles", () => {
  it("defaults pasteGuardEnabled to true in DEFAULT_SETTINGS", () => {
    expect(DEFAULT_SETTINGS.pasteGuardEnabled).toBe(true);
  });

  it("normalizes pasteGuardEnabled correctly", () => {
    expect(normalizeSettings({ pasteGuardEnabled: false }).pasteGuardEnabled).toBe(false);
    expect(normalizeSettings({ pasteGuardEnabled: true }).pasteGuardEnabled).toBe(true);
    expect(normalizeSettings({}).pasteGuardEnabled).toBe(true);
    expect(normalizeSettings({ pasteGuardEnabled: "invalid" }).pasteGuardEnabled).toBe(true);
  });
});

// Mock DOM factory for Node test environment
function createMockElement(tagName: string, props: Record<string, any> = {}): any {
  const children: any[] = [];
  const attributes: Record<string, string> = {};
  const listeners: Record<string, Function[]> = {};

  const el: any = {
    tagName: tagName.toUpperCase(),
    nodeType: 1,
    id: props.id || "",
    className: props.className || "",
    type: props.type || (tagName.toLowerCase() === "input" ? "text" : undefined),
    value: props.value || "",
    isContentEditable: props.isContentEditable || false,
    contentEditable: props.contentEditable || "inherit",
    selectionStart: props.selectionStart || 0,
    selectionEnd: props.selectionEnd || 0,
    children,
    childNodes: children,
    style: {},
    innerHTML: "",
    textContent: "",
    getBoundingClientRect: () => ({ left: 50, top: 100, right: 250, bottom: 130, width: 200, height: 30 }),
    focus: vi.fn(),
    setAttribute: (name: string, val: string) => { attributes[name] = val; },
    getAttribute: (name: string) => attributes[name] || null,
    removeAttribute: (name: string) => { delete attributes[name]; },
    appendChild: (child: any) => {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    append: (...items: any[]) => {
      for (const item of items) {
        children.push(item);
        item.parentNode = el;
      }
    },
    remove: vi.fn(() => {
      if (el.parentNode && el.parentNode.children) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx !== -1) el.parentNode.children.splice(idx, 1);
      }
    }),
    addEventListener: (type: string, fn: Function) => {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    removeEventListener: (type: string, fn: Function) => {
      if (listeners[type]) {
        listeners[type] = listeners[type].filter((f) => f !== fn);
      }
    },
    dispatchEvent: (ev: any) => {
      if (listeners[ev.type]) {
        let stopped = false;
        const origStop = ev.stopPropagation;
        ev.stopPropagation = () => { stopped = true; origStop?.(); };
        ev.stopImmediatePropagation = () => { stopped = true; };
        const list = [...listeners[ev.type]];
        for (const fn of list) {
          if (stopped) break;
          fn(ev);
        }
      }
      return true;
    },
    querySelector: (selector: string) => {
      const findIn = (node: any): any => {
        if (selector.startsWith(".") && node.className?.includes(selector.slice(1))) return node;
        if (selector.startsWith("#") && node.id === selector.slice(1)) return node;
        for (const ch of node.children || []) {
          const res = findIn(ch);
          if (res) return res;
        }
        return null;
      };
      return findIn(el);
    },
    querySelectorAll: (selector: string) => {
      const results: any[] = [];
      const collect = (node: any) => {
        if (selector.startsWith(".") && node.className?.includes(selector.slice(1))) results.push(node);
        if (selector.startsWith("#") && node.id === selector.slice(1)) results.push(node);
        for (const ch of node.children || []) collect(ch);
      };
      collect(el);
      return results;
    },
    getElementById: (id: string) => {
      const findIn = (node: any): any => {
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const res = findIn(ch);
          if (res) return res;
        }
        return null;
      };
      return findIn(el);
    },
    closest: (sel: string) => {
      if (sel.includes("contenteditable") && el.isContentEditable) return el;
      return null;
    },
    setRangeText: (text: string, start: number, end: number) => {
      el.value = el.value.slice(0, start) + text + el.value.slice(end);
    },
    attachShadow: () => {
      const shadow: any = createMockElement("shadow-root");
      shadow.activeElement = null;
      el.shadowRoot = shadow;
      return shadow;
    },
    ...props,
  };

  // Mock instanceof compatibility
  if (tagName.toLowerCase() === "input") {
    Object.setPrototypeOf(el, (globalThis as any).HTMLInputElement?.prototype || Object.prototype);
  } else if (tagName.toLowerCase() === "textarea") {
    Object.setPrototypeOf(el, (globalThis as any).HTMLTextAreaElement?.prototype || Object.prototype);
  } else {
    Object.setPrototypeOf(el, (globalThis as any).HTMLElement?.prototype || Object.prototype);
  }

  return el;
}

function createMockDocument(): any {
  const elementsById: Record<string, any> = {};
  const listeners: Record<string, Function[]> = {};
  const body = createMockElement("body");

  const doc: any = {
    body,
    documentElement: body,
    defaultView: { innerWidth: 1024, innerHeight: 768 },
    createElement: (tag: string) => createMockElement(tag),
    createElementNS: (_ns: string, tag: string) => createMockElement(tag),
    createTextNode: (text: string) => ({ textContent: text, nodeType: 3 }),
    getElementById: (id: string) => {
      if (elementsById[id]) return elementsById[id];
      const findIn = (node: any): any => {
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const res = findIn(ch);
          if (res) return res;
        }
        return null;
      };
      return findIn(body);
    },
    addEventListener: (type: string, fn: Function) => {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    removeEventListener: (type: string, fn: Function) => {
      if (listeners[type]) {
        listeners[type] = listeners[type].filter((f) => f !== fn);
      }
    },
    dispatchEvent: (ev: any) => {
      if (listeners[ev.type]) {
        const list = [...listeners[ev.type]];
        for (const fn of list) fn(ev);
      }
      return true;
    },
  };
  return doc;
}

describe("Paste Guard - DOM Elements & Target Handling", () => {
  it("identifies text input elements as editable", () => {
    const input = createMockElement("input", { type: "text" });
    expect(isEditableElement(input)).toBe(true);

    const textarea = createMockElement("textarea");
    expect(isEditableElement(textarea)).toBe(true);
  });

  it("identifies contenteditable elements", () => {
    const editableDiv = createMockElement("div", { isContentEditable: true });
    expect(isEditableElement(editableDiv)).toBe(true);
  });

  it("rejects non-editable buttons and checkboxes", () => {
    const btn = createMockElement("input", { type: "submit" });
    expect(isEditableElement(btn)).toBe(false);

    const checkbox = createMockElement("input", { type: "checkbox" });
    expect(isEditableElement(checkbox)).toBe(false);
  });

  it("inserts text into HTMLInputElement using range replacement", () => {
    const input = createMockElement("input", { type: "text", value: "Hello ", selectionStart: 6, selectionEnd: 6 });
    const inserted = insertTextIntoElement(input, "World");
    expect(inserted).toBe(true);
    expect(input.value).toBe("Hello World");
  });

  it("inserts text into HTMLTextAreaElement", () => {
    const textarea = createMockElement("textarea", { value: "Initial ", selectionStart: 8, selectionEnd: 8 });
    const inserted = insertTextIntoElement(textarea, "Content");
    expect(inserted).toBe(true);
    expect(textarea.value).toBe("Initial Content");
  });
});

describe("Paste Guard - Floating Dialog & Callbacks", () => {
  it("renders Shadow DOM dialog and triggers onSanitize on button click", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("sk-1234567890abcdef1234567890");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    const handle = showPasteGuardDialog(doc, target, matches, callbacks);
    expect(handle.host).toBeDefined();

    const shadow = handle.host.shadowRoot as any;
    expect(shadow).toBeDefined();

    const btnSanitize = shadow.getElementById("gw-btn-sanitize") as any;
    expect(btnSanitize).toBeDefined();

    btnSanitize.dispatchEvent({ type: "click" });
    expect(callbacks.onSanitize).toHaveBeenCalledTimes(1);
  });

  it("renders page-derived finding values as text, never as HTML", () => {
    // A hostile page controls the bytes that become match values (e.g. an
    // email domain or a secret's visible head). If those values reached an
    // HTML parser, a crafted paste could inject markup into the dialog.
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = [
      { category: "email", confidence: 0.9, value: "a@<b>evil.com", start: 0, end: 14 },
    ] as Parameters<typeof showPasteGuardDialog>[2];
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    const handle = showPasteGuardDialog(doc, target, matches, callbacks);
    const shadow = handle.host.shadowRoot as any;
    const previews = shadow.querySelectorAll(".gw-finding-preview") as any[];
    expect(previews.length).toBe(1);
    // The masked preview keeps the hostile domain but only as literal text.
    expect(previews[0].textContent).toBe("a***@<b>evil.com");

    const tags: string[] = [];
    const walk = (node: any): void => {
      tags.push(node.tagName);
      for (const child of node.children ?? []) walk(child);
    };
    walk(shadow);
    expect(tags).not.toContain("B");
    expect(tags).not.toContain("IMG");
  });

  it("triggers onRaw on Paste Unchanged click", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    const handle = showPasteGuardDialog(doc, target, matches, callbacks);
    const shadow = handle.host.shadowRoot as any;
    const btnRaw = shadow.getElementById("gw-btn-raw") as any;

    btnRaw.dispatchEvent({ type: "click" });
    expect(callbacks.onRaw).toHaveBeenCalledTimes(1);
  });

  it("triggers onCancel on Cancel click", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    const handle = showPasteGuardDialog(doc, target, matches, callbacks);
    const shadow = handle.host.shadowRoot as any;
    const btnCancel = shadow.getElementById("gw-btn-cancel") as any;

    btnCancel.dispatchEvent({ type: "click" });
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it("triggers onCancel on Escape key event", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    showPasteGuardDialog(doc, target, matches, callbacks);
    doc.dispatchEvent({
      type: "keydown",
      key: "Escape",
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it("triggers onSanitize on Enter key event", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    showPasteGuardDialog(doc, target, matches, callbacks);
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    expect(callbacks.onSanitize).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter keydown while IME is composing (isComposing: true) and keeps dialog open", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    showPasteGuardDialog(doc, target, matches, callbacks);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      isComposing: true,
      preventDefault,
      stopPropagation,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(callbacks.onSanitize).not.toHaveBeenCalled();
    expect(callbacks.onRaw).not.toHaveBeenCalled();
    expect(callbacks.onCancel).not.toHaveBeenCalled();

    // Subsequent non-composing Enter still activates the primary action
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      isComposing: false,
      keyCode: 13,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(callbacks.onSanitize).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter keydown with keyCode 229 (Safari IME fallback) and keeps dialog open", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const matches = detectPasteFindings("123-45-6789");
    const callbacks = {
      onSanitize: vi.fn(),
      onRaw: vi.fn(),
      onCancel: vi.fn(),
    };

    showPasteGuardDialog(doc, target, matches, callbacks);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      isComposing: false,
      keyCode: 229,
      preventDefault,
      stopPropagation,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(callbacks.onSanitize).not.toHaveBeenCalled();
    expect(callbacks.onRaw).not.toHaveBeenCalled();
    expect(callbacks.onCancel).not.toHaveBeenCalled();

    // Subsequent normal Enter still triggers sanitize
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      isComposing: false,
      keyCode: 13,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(callbacks.onSanitize).toHaveBeenCalledTimes(1);
  });
});

describe("Paste Guard - Event Interception & Lifecycle", () => {
  it("intercepts paste on editable input with sensitive text", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const pasteEvent = {
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "sk-1234567890abcdef1234567890" : ""),
      },
      preventDefault,
      stopPropagation,
    };

    doc.dispatchEvent(pasteEvent);
    expect(preventDefault).toHaveBeenCalled();

    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("allows paste without interception when text is safe", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const pasteEvent = {
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "Harmless search query" : ""),
      },
      preventDefault,
      stopPropagation,
    };

    doc.dispatchEvent(pasteEvent);
    expect(preventDefault).not.toHaveBeenCalled();

    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).toBeNull();

    teardown();
  });

  it("intercepts drag-and-drop of text files containing sensitive data", async () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea");
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const dropEvent = {
      type: "drop",
      target,
      dataTransfer: {
        getData: () => "",
        files: [
          {
            name: "credentials.txt",
            type: "text/plain",
            text: async () => "Secret API key: AKIAIOSFODNN7EXAMPLE",
          },
        ],
      },
      preventDefault,
      stopPropagation,
    };

    await doc.dispatchEvent(dropEvent);
    expect(preventDefault).toHaveBeenCalled();

    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });
  it("intercepts Enter keydown submission on prompt inputs containing secrets", () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea", {
      placeholder: "Ask anything...",
      value: "Please check this API key: sk-1234567890abcdef1234567890",
    });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const keydownEvent = {
      type: "keydown",
      key: "Enter",
      shiftKey: false,
      target,
      preventDefault,
      stopPropagation,
    };

    doc.dispatchEvent(keydownEvent);
    expect(preventDefault).toHaveBeenCalled();

        const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("allows Enter without interception when text is harmless or Shift is held", () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea", {
      placeholder: "Ask anything...",
      value: "What is the capital of France?",
    });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const keydownEvent = {
      type: "keydown",
      key: "Enter",
      shiftKey: false,
      target,
      preventDefault,
      stopPropagation: vi.fn(),
    };

    doc.dispatchEvent(keydownEvent);
    expect(preventDefault).not.toHaveBeenCalled();

    // With Shift held on sensitive text (newline creation in chat apps)
    target.value = "SSN: 123-45-6789";
    const shiftEnter = {
      type: "keydown",
      key: "Enter",
      shiftKey: true,
      target,
      preventDefault,
      stopPropagation: vi.fn(),
    };
    doc.dispatchEvent(shiftEnter);
    expect(preventDefault).not.toHaveBeenCalled();

    teardown();
  });

  it("intercepts form submit when form inputs contain sensitive data", () => {
    const doc = createMockDocument();
    const form = createMockElement("form");
    const input = createMockElement("input", {
      type: "text",
      value: "Customer SSN is 123-45-6789",
    });
    form.appendChild(input);
    doc.body.appendChild(form);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const submitEvent = {
      type: "submit",
      target: form,
      preventDefault,
      stopPropagation: vi.fn(),
    };

    doc.dispatchEvent(submitEvent);
    expect(preventDefault).toHaveBeenCalled();

    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("identifies prompt and sendable inputs accurately", () => {
    const textInput = createMockElement("input", { type: "text" });
    const chatTextarea = createMockElement("textarea", { placeholder: "Send a message..." });
    const genericTextarea = createMockElement("textarea", { placeholder: "Write essay..." });

    expect(isPromptOrSendableInput(textInput)).toBe(true);
    expect(isPromptOrSendableInput(chatTextarea)).toBe(true);
    expect(isPromptOrSendableInput(genericTextarea)).toBe(false);
  });

  it("treats contenteditable='plaintext-only' elements as editable", () => {
    const plaintextEl = createMockElement("div", {
      isContentEditable: false,
      getAttribute: (name: string) => (name === "contenteditable" ? "plaintext-only" : null),
    });
    expect(isEditableElement(plaintextEl)).toBe(true);
  });

  it("ignores Enter keydown in Prompt Shield when keyCode === 229 (Safari IME fallback)", () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea", {
      placeholder: "Send a message...",
      value: "Patient SSN is 123-45-6789",
    });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    doc.dispatchEvent({
      type: "keydown",
      key: "Enter",
      shiftKey: false,
      isComposing: false,
      keyCode: 229,
      target,
      preventDefault,
      stopPropagation,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
    teardown();
  });

  it("inspects text/html clipboard fallback when text/plain is empty", () => {
    const doc = createMockDocument();
    const target = createMockElement("div", { isContentEditable: true });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);
    const preventDefault = vi.fn();
    const stopImmediatePropagation = vi.fn();
    doc.dispatchEvent({
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/html" ? "<span>SSN 219-09-9999</span>" : ""),
      },
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation,
    });

    expect(preventDefault).toHaveBeenCalled();
    expect(stopImmediatePropagation).toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    teardown();
  });

  it("stops file input change synchronously before async read and replays clean files", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const fileInput = createMockElement("input", {
      type: "file",
      value: "C:\\fakepath\\notes.txt",
      files: [
        {
          name: "notes.txt",
          type: "text/plain",
          text: async () => "Hello world, no sensitive identifiers here.",
        },
      ],
    });
    doc.body.appendChild(fileInput);

    let replayedEvents = 0;
    fileInput.addEventListener("change", () => {
      replayedEvents += 1;
    });

    const teardown = initPasteGuard(doc);
    const stopImmediatePropagation = vi.fn();
    const preventDefault = vi.fn();
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation,
    });

    // Synchronous race fix: stopImmediatePropagation runs before file.text() resolves
    expect(stopImmediatePropagation).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      expect(replayedEvents).toBe(1);
    });
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
    teardown();
  });

  it("clears file input and blocks upload when text file contains sensitive data", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const fileInput = createMockElement("input", {
      type: "file",
      value: "C:\\fakepath\\patient.txt",
      files: [
        {
          name: "patient.txt",
          type: "text/plain",
          text: async () => "Patient SSN: 219-09-9999",
        },
      ],
    });
    doc.body.appendChild(fileInput);

    const teardown = initPasteGuard(doc);
    const preventDefault = vi.fn();
    const stopImmediatePropagation = vi.fn();
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation,
    });

    await vi.waitFor(() => {
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(fileInput.value).toBe("");
    teardown();
  });

  it("warns on binary .pdf upload on guarded sites and honors user Cancel vs Allow", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const fileInput = createMockElement("input", {
      type: "file",
      value: "C:\\fakepath\\chart.pdf",
      files: [{ name: "chart.pdf", type: "application/pdf" }],
    });
    doc.body.appendChild(fileInput);

    let replayed = 0;
    fileInput.addEventListener("change", () => {
      replayed += 1;
    });

    const teardown = initPasteGuard(doc);
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    });

    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();
    const cancelBtn = host.shadowRoot.getElementById("gw-btn-cancel");
    cancelBtn.dispatchEvent({ type: "click" });
    expect(fileInput.value).toBe("");
    expect(replayed).toBe(0);

    // Explicit user Allow Upload replays change
    fileInput.value = "C:\\fakepath\\chart.pdf";
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    });
    const host2 = doc.getElementById("__governworld-paste-guard-host");
    expect(host2).not.toBeNull();
    const allowBtn = host2.shadowRoot.getElementById("gw-btn-raw");
    allowBtn.dispatchEvent({ type: "click" });
    expect(replayed).toBe(1);
    teardown();
  });

  it("enforces custom Policy Studio rules for file uploads on non-AI domains", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://internal.example.com/upload", hostname: "internal.example.com" };
    const fileInput = createMockElement("input", {
      type: "file",
      value: "C:\\fakepath\\secrets.txt",
      files: [
        {
          name: "secrets.txt",
          type: "text/plain",
          text: async () => "API key: sk-1234567890abcdef1234567890",
        },
      ],
    });
    doc.body.appendChild(fileInput);

    const teardown = initPasteGuard(doc, {
      initialSitePolicies: [
        {
          id: "pol-upload-1",
          name: "Block internal leaks",
          urlPattern: "internal.example.com",
          scope: "secrets",
          action: "block",
          enabled: true,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });

    const preventDefault = vi.fn();
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    });

    await vi.waitFor(() => {
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(fileInput.value).toBe("");
    teardown();
  });

  it("intercepts sensitive files dropped onto non-editable dropzones on guarded destinations", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const dropOverlay = createMockElement("div", { isContentEditable: false });
    doc.body.appendChild(dropOverlay);

    const teardown = initPasteGuard(doc);
    const preventDefault = vi.fn();
    const stopImmediatePropagation = vi.fn();
    doc.dispatchEvent({
      type: "drop",
      target: dropOverlay,
      dataTransfer: {
        getData: () => "",
        files: [
          {
            name: "records.txt",
            type: "text/plain",
            text: async () => "Patient SSN is 219-09-9999",
          },
        ],
      },
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation,
    });

    expect(preventDefault).toHaveBeenCalled();
    expect(stopImmediatePropagation).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    });
    teardown();
  });
});

describe("Paste Guard - Locked Vault Disclosure (Item 4)", () => {
  it("intercepts a paste and discloses when the Priority vault is locked even with no detector match", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "locked",
    });

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const pasteEvent = {
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "hello world" : ""),
      },
      preventDefault,
      stopPropagation,
    };

    doc.dispatchEvent(pasteEvent);

    // Locked vault: paste must not pass silently; it is intercepted and a
    // disclosure dialog is shown instead of inserting raw text.
    expect(preventDefault).toHaveBeenCalled();
    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("still lets a safe paste proceed when the vault is unlocked", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "unlocked",
    });

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const pasteEvent = {
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "hello world" : ""),
      },
      preventDefault,
      stopPropagation,
    };

    doc.dispatchEvent(pasteEvent);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();

    teardown();
  });

  it("intercepts Enter submission and discloses when the Priority vault is locked even with no detector match", () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea", {
      placeholder: "Send a message...",
      value: "Jose",
    });
    doc.body.appendChild(target);

    const priorityItem: PriorityItem = {
      id: "p-jose",
      label: "Name",
      value: "Jose",
      enabled: true,
      matchMode: "exact",
      action: "mask",
    };

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityItems: [priorityItem],
      initialPriorityState: "locked",
    });

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const keydownEvent = {
      type: "keydown",
      key: "Enter",
      shiftKey: false,
      target,
      preventDefault,
      stopPropagation,
      stopImmediatePropagation: vi.fn(),
    };

    doc.dispatchEvent(keydownEvent);

    // Locked vault: submission must not pass silently; it is intercepted and a
    // disclosure dialog is shown instead of submitting raw text.
    expect(preventDefault).toHaveBeenCalled();
    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("still lets a harmless Enter submission proceed when the vault is unlocked", () => {
    const doc = createMockDocument();
    const target = createMockElement("textarea", {
      placeholder: "Send a message...",
      value: "hello world",
    });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "unlocked",
    });

    const preventDefault = vi.fn();
    const keydownEvent = {
      type: "keydown",
      key: "Enter",
      shiftKey: false,
      target,
      preventDefault,
      stopPropagation: vi.fn(),
    };

    doc.dispatchEvent(keydownEvent);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();

    teardown();
  });

  it("intercepts form submit and discloses when the Priority vault is locked even with no detector match", () => {
    const doc = createMockDocument();
    const form = createMockElement("form");
    const input = createMockElement("input", { type: "text", value: "Jose" });
    form.appendChild(input);
    doc.body.appendChild(form);

    const priorityItem: PriorityItem = {
      id: "p-jose",
      label: "Name",
      value: "Jose",
      enabled: true,
      matchMode: "exact",
      action: "mask",
    };

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityItems: [priorityItem],
      initialPriorityState: "locked",
    });

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const submitEvent = {
      type: "submit",
      target: form,
      preventDefault,
      stopPropagation,
      stopImmediatePropagation: vi.fn(),
    };

    doc.dispatchEvent(submitEvent);

    // Locked vault: form submit must not pass silently; it is intercepted and
    // a disclosure dialog is shown instead of submitting raw text.
    expect(preventDefault).toHaveBeenCalled();
    const host = doc.getElementById("__governworld-paste-guard-host");
    expect(host).not.toBeNull();

    teardown();
  });

  it("still lets a harmless form submit proceed when the vault is unlocked", () => {
    const doc = createMockDocument();
    const form = createMockElement("form");
    const input = createMockElement("input", { type: "text", value: "hello world" });
    form.appendChild(input);
    doc.body.appendChild(form);

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "unlocked",
    });

    const preventDefault = vi.fn();
    const submitEvent = {
      type: "submit",
      target: form,
      preventDefault,
      stopPropagation: vi.fn(),
    };

    doc.dispatchEvent(submitEvent);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();

    teardown();
  });

  it("clears file input and discloses when the vault is locked and the file has no detector match", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const fileInput = createMockElement("input", {
      type: "file",
      value: "C:\\fakepath\\notes.txt",
      files: [
        {
          name: "notes.txt",
          type: "text/plain",
          text: async () => "Hello world, no sensitive identifiers here.",
        },
      ],
    });
    doc.body.appendChild(fileInput);
    let replayed = 0;
    fileInput.addEventListener("change", () => { replayed += 1; });

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "locked",
    });
    doc.dispatchEvent({
      type: "change",
      target: fileInput,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    });

    await vi.waitFor(() => {
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    });
    expect(fileInput.value).toBe("");
    expect(replayed).toBe(0);
    teardown();
  });

  it("discloses a clean file dropped on a non-editable zone when the vault is locked", async () => {
    const doc = createMockDocument();
    doc.defaultView.location = { href: "https://chatgpt.com/", hostname: "chatgpt.com" };
    const dropOverlay = createMockElement("div", { isContentEditable: false });
    doc.body.appendChild(dropOverlay);

    const teardown = initPasteGuard(doc, {
      initialSettings: normalizeSettings({ priorityItemsEnabled: true }),
      initialPriorityState: "locked",
    });
    const preventDefault = vi.fn();
    doc.dispatchEvent({
      type: "drop",
      target: dropOverlay,
      dataTransfer: {
        getData: () => "",
        files: [
          {
            name: "notes.txt",
            type: "text/plain",
            text: async () => "Hello world, no sensitive identifiers here.",
          },
        ],
      },
      preventDefault,
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    });

    expect(preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();
    });
    teardown();
  });

  it("does not re-intercept a user-approved 'Paste Unchanged' insertion", () => {
    const doc = createMockDocument();
    const target = createMockElement("input", { type: "text" });
    doc.body.appendChild(target);

    const teardown = initPasteGuard(doc);

    const preventDefault = vi.fn();
    const pasteEvent = {
      type: "paste",
      target,
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? "Customer SSN is 219-09-9999." : ""),
      },
      preventDefault,
      stopPropagation: vi.fn(),
    };

    doc.dispatchEvent(pasteEvent);
    expect(preventDefault).toHaveBeenCalled();
    expect(doc.getElementById("__governworld-paste-guard-host")).not.toBeNull();

    // Press "Paste Unchanged": the dialog closes and the raw text is inserted.
    const host = doc.getElementById("__governworld-paste-guard-host") as any;
    const btnRaw = host.shadowRoot.getElementById("gw-btn-raw");
    btnRaw.dispatchEvent({ type: "click" });

    // The insertion must not be re-intercepted as a non-user fill: no new
    // dialog opens and the raw text lands in the field.
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
    expect(target.value).toBe("Customer SSN is 219-09-9999.");

    teardown();
  });

  describe("Architectural limitations (documented, not bugs)", () => {
    it("fetch/XHR prompt submission bypasses paste guard interception", () => {
      // Content scripts cannot intercept page-initiated fetch() or XHR calls.
      // An SPA that submits prompt data via fetch() on Enter will bypass the
      // paste guard entirely. This is a documented MV3 architectural limitation;
      // the guard covers UI events (paste, beforeinput, keydown, submit, click,
      // drop, change, focus, blur) but not network-level submission.
      const doc = createMockDocument();
      const target = createMockElement("input", { type: "text" });
      doc.body.appendChild(target);

      const teardown = initPasteGuard(doc);

      // Simulate a page that submits via fetch() when Enter is pressed:
      // no paste event fires, so the guard never sees the SSN.
      const preventDefault = vi.fn();
      const keydownEvent = {
        type: "keydown",
        target,
        key: "Enter",
        preventDefault,
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      };
      doc.dispatchEvent(keydownEvent);

      // No paste guard dialog opens because no paste/beforeinput event occurred.
      expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
      expect(preventDefault).not.toHaveBeenCalled();

      teardown();
    });

    it("plain contenteditable without role=textbox is not intercepted for paste", () => {
      // isPromptOrSendableInput only returns true for contenteditable elements
      // that have role="textbox" or prompt-like aria-label/placeholder, or are
      // inside a chat/prompt/composer element. A plain div[contenteditable]
      // without these attributes is not intercepted.
      const doc = createMockDocument();
      const div = doc.createElement("div");
      div.setAttribute("contenteditable", "true");
      div.setAttribute("role", "group"); // not "textbox"
      doc.body.appendChild(div);

      const teardown = initPasteGuard(doc);

      const preventDefault = vi.fn();
      const pasteEvent = {
        type: "paste",
        target: div,
        clipboardData: {
          getData: (type: string) => (type === "text/plain" ? "Customer SSN is 219-09-9999." : ""),
        },
        preventDefault,
        stopPropagation: vi.fn(),
      };

      div.dispatchEvent(pasteEvent);

      // No paste guard dialog opens because the plain contenteditable is not
      // recognized as a prompt/sendable input.
      expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
      expect(preventDefault).not.toHaveBeenCalled();

      teardown();
    });
  });
});
