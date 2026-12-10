// @vitest-environment happy-dom
// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { build as esbuildBuild } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initPasteGuard } from "../src/content/pasteGuard.js";
import { DEFAULT_SETTINGS } from "../src/shared/settings.js";
import {
  classifyDestination,
  evaluateDestinationPolicy,
  fetchWithPolicy,
  readBoundedArrayBuffer,
} from "../src/shared/networkGuard.js";
import {
  canonicalizeManagedPolicyEnvelope as clientCanonicalizeEnvelope,
  verifyAndValidateManagedPolicy,
  verifyManagedPolicySignature,
  type ManagedPolicyEnvelope,
  type ManagementEnrollment,
} from "../src/shared/managedPolicy.js";

interface PolicySignerModule {
  PolicyBodyValidationError: new (message: string) => Error;
  normalizeAndValidatePolicyBody(raw: unknown): {
    settings: ManagedPolicyEnvelope["settings"];
    rules: ManagedPolicyEnvelope["rules"];
  };
  canonicalizeManagedPolicyEnvelope(
    envelope: Omit<ManagedPolicyEnvelope, "policy_signature" | "signature_algorithm">,
  ): string;
  computeManagedPolicyContentHash(
    rules: ManagedPolicyEnvelope["rules"],
    settings: ManagedPolicyEnvelope["settings"],
  ): Promise<string>;
  buildAndSignManagedPolicyEnvelope(params: {
    policy: { id: string; body: unknown } | null;
    organisation_id: string;
    organisation_name: string;
    seat_id: string;
    installation_id: string;
    unlocked: boolean;
    unlocked_features?: string[];
    policy_seq: number;
  }): Promise<{ policy_envelope: ManagedPolicyEnvelope | null; policy_version: number }>;
}

async function loadPolicySignerModule(): Promise<PolicySignerModule> {
  const result = await esbuildBuild({
    entryPoints: [join(process.cwd(), "supabase/functions/_shared/policySigner.ts")],
    bundle: true,
    format: "cjs",
    platform: "neutral",
    target: "es2022",
    write: false,
  });
  // Load the bundle through Node's real module loader, not eval: the MV3
  // gate bans `new Function` / `eval` in src/ and tests/ alike, and the
  // extension CSP would reject dynamic code evaluation at runtime anyway.
  // A plain require() of a file on disk is ordinary module loading, not
  // dynamic code evaluation. (A direct TS import of the server module is
  // not possible: tsc cannot typecheck the Deno edge-function sources —
  // `npm:` specifiers, the `Deno` global, `.ts` extension imports — and
  // dynamic import() of a file:// URL is intercepted by the test runner.)
  const dir = await mkdtemp(join(tmpdir(), "gw-policy-signer-"));
  const file = join(dir, "policySigner.cjs");
  try {
    await writeFile(file, result.outputFiles[0].text, "utf8");
    const require = createRequire(import.meta.url);
    return require(file) as PolicySignerModule;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("PasteGuard Security Hardening Fixes", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("blocks concurrent sensitive events while a dialog is open and recovers automatically if SPA removes host", () => {
    const input = document.createElement("textarea");
    input.setAttribute("placeholder", "Ask a prompt");
    document.body.appendChild(input);

    const teardown = initPasteGuard(document, {
      initialSettings: { ...DEFAULT_SETTINGS, protectionMode: "always-on" },
    });
    cleanups.push(teardown);

    const paste1 = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste1, "clipboardData", {
      value: { getData: (t: string) => (t === "text/plain" ? "SSN: 123-45-6789" : "") },
    });
    input.dispatchEvent(paste1);
    expect(paste1.defaultPrevented).toBe(true);

    const host1 = document.getElementById("__governworld-paste-guard-host");
    expect(host1).not.toBeNull();
    expect(host1?.isConnected).toBe(true);

    // Concurrent paste while dialog is open must be blocked fail-closed (not dropped early)
    const paste2 = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste2, "clipboardData", {
      value: { getData: (t: string) => (t === "text/plain" ? "sk-1234567890abcdef1234567890" : "") },
    });
    input.dispatchEvent(paste2);
    expect(paste2.defaultPrevented).toBe(true);

    // Simulate SPA route transition wiping the dialog host from the DOM
    host1?.remove();
    expect(host1?.isConnected).toBe(false);

    // Next paste must NOT stay permanently locked; it opens a fresh dialog
    const paste3 = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste3, "clipboardData", {
      value: { getData: (t: string) => (t === "text/plain" ? "sk-1234567890abcdef1234567890" : "") },
    });
    input.dispatchEvent(paste3);
    expect(paste3.defaultPrevented).toBe(true);
    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });

  it("intercepts capture-phase mouse Send button clicks and dispatches send after Sanitize & Send", () => {
    const container = document.createElement("div");
    container.className = "chat-composer";
    const textarea = document.createElement("textarea");
    textarea.setAttribute("placeholder", "Message assistant");
    const sendBtn = document.createElement("button");
    sendBtn.setAttribute("data-testid", "send-button");
    sendBtn.setAttribute("aria-label", "Send message");
    container.append(textarea, sendBtn);
    document.body.appendChild(container);

    let sentValues: string[] = [];
    sendBtn.addEventListener("click", () => {
      sentValues.push(textarea.value);
    });

    const teardown = initPasteGuard(document, {
      initialSettings: { ...DEFAULT_SETTINGS, protectionMode: "always-on" },
    });
    cleanups.push(teardown);

    textarea.value = "Debug API key sk-1234567890abcdef1234567890 please";

    // Mouse click on Send button must be intercepted synchronously before host click handler runs
    const userClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    sendBtn.dispatchEvent(userClick);
    expect(userClick.defaultPrevented).toBe(true);
    expect(sentValues).toEqual([]);

    // Confirming Enter on the Prompt Shield ("Sanitize & Send") replaces text AND triggers send
    const enterApprove = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.dispatchEvent(enterApprove);

    expect(textarea.value).toBe("Debug API key [REDACTED] please");
    expect(sentValues).toEqual(["Debug API key [REDACTED] please"]);
  });

  it("inspects beforeinput paste when dataTransfer is null via queueMicrotask diff and reverts sensitive input", async () => {
    const input = document.createElement("textarea");
    input.value = "Existing prefix: ";
    document.body.appendChild(input);

    const teardown = initPasteGuard(document, {
      initialSettings: { ...DEFAULT_SETTINGS, protectionMode: "always-on" },
    });
    cleanups.push(teardown);

    const beforeInputEv = new Event("beforeinput", { bubbles: true, cancelable: true }) as InputEvent;
    Object.defineProperty(beforeInputEv, "inputType", { value: "insertFromPaste" });
    Object.defineProperty(beforeInputEv, "dataTransfer", { value: null });

    input.dispatchEvent(beforeInputEv);
    // Browser inserts text right after beforeinput when dataTransfer was null
    input.value = "Existing prefix: 123-45-6789";

    await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

    expect(input.value).toBe("Existing prefix: ");
    expect(document.getElementById("__governworld-paste-guard-host")).not.toBeNull();
  });

  it("uses admin-enforced effectiveSettings.defaultStampText rather than cachedSettings in prompt & autofill handlers", async () => {
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({
            settings: {
              ...DEFAULT_SETTINGS,
              protectionMode: "always-on",
              defaultStampText: "[USER-OVERRIDE-ATTEMPT]",
            },
          })),
        },
        managed: {
          get: vi.fn(async () => ({
            protectionMode: "always-on",
            userCanDisable: false,
            defaultStampText: "[CORP-LOCKED]",
          })),
        },
      },
      runtime: { sendMessage: vi.fn(async () => undefined) },
    });

    const container = document.createElement("div");
    container.className = "chat-composer";
    const textarea = document.createElement("textarea");
    textarea.setAttribute("placeholder", "Prompt");
    const sendBtn = document.createElement("button");
    sendBtn.setAttribute("data-testid", "send-button");
    container.append(textarea, sendBtn);
    document.body.appendChild(container);

    const teardown = initPasteGuard(document, {
      initialSettings: {
        ...DEFAULT_SETTINGS,
        protectionMode: "always-on",
        defaultStampText: "[USER-OVERRIDE-ATTEMPT]",
      },
    });
    cleanups.push(teardown);

    // Wait for loadStored + refreshPolicy async initialization
    await new Promise((r) => setTimeout(r, 20));

    textarea.value = "Patient SSN: 123-45-6789";
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(textarea.value).toBe("Patient SSN: [CORP-LOCKED]");

    // Also test inspectPotentialAutofill via non-user fill change
    const field = document.createElement("input");
    field.type = "text";
    field.name = "notes";
    document.body.appendChild(field);
    field.value = "Autofilled SSN 123-45-6789";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(field.value).toBe("Autofilled SSN [CORP-LOCKED]");
  });

  it("blocks .xlsx/.pptx/.rtf/.eml/.zip binary drops and hides Allow Upload on non-editable drop zones", async () => {
    const win = new Window({ url: "https://chatgpt.com/" });
    const doc = win.document as unknown as Document;

    const dropZone = doc.createElement("div");
    doc.body.appendChild(dropZone);

    const teardown = initPasteGuard(doc, {
      initialSettings: { ...DEFAULT_SETTINGS, protectionMode: "always-on" },
    });
    cleanups.push(() => {
      teardown();
      void win.close();
    });

    for (const filename of ["financials.xlsx", "deck.pptx", "archive.zip", "message.eml", "memo.rtf"]) {
      const dropEv = new win.Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
      Object.defineProperty(dropEv, "dataTransfer", {
        value: {
          getData: () => "",
          files: [{ name: filename, type: "application/octet-stream" }],
        },
      });
      dropZone.dispatchEvent(dropEv as unknown as Event);
      expect(dropEv.defaultPrevented).toBe(true);

      const host = doc.getElementById("__governworld-paste-guard-host");
      expect(host).not.toBeNull();

      // Dismiss dialog via Esc before next file
      doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
      expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
    }

    // Verify non-editable drop zone does NOT expose a no-op Allow Upload action
    const origAttachShadow = win.HTMLElement.prototype.attachShadow;
    let capturedShadow: ReturnType<typeof origAttachShadow> | null = null;
    win.HTMLElement.prototype.attachShadow = function (init: Parameters<typeof origAttachShadow>[0]) {
      capturedShadow = origAttachShadow.call(this, init);
      return capturedShadow;
    };

    const dropXlsx = new win.Event("drop", { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(dropXlsx, "dataTransfer", {
      value: {
        getData: () => "",
        files: [{ name: "report.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
      },
    });
    dropZone.dispatchEvent(dropXlsx as unknown as Event);

    const xlsxHost = doc.getElementById("__governworld-paste-guard-host");
    expect(xlsxHost).not.toBeNull();
    expect(capturedShadow).not.toBeNull();
    expect(capturedShadow!.querySelector("#gw-btn-raw")).toBeNull();
    expect(capturedShadow!.textContent).not.toContain("Allow Upload");
    expect(capturedShadow!.textContent).toContain("Cancel & Keep Local");

    // Clicking the Cancel & Keep Local (primary) button closes cleanly without leaving dialog open
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
    expect(doc.getElementById("__governworld-paste-guard-host")).toBeNull();
  });
});

describe("NetworkGuard Security Hardening Fixes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("blocks wildcard loopback DNS aliases (*.nip.io, *.sslip.io, *.xip.io, *.localtest.me, localtest.me)", () => {
    for (const host of [
      "https://127.0.0.1.nip.io/secret",
      "https://app.192.168.1.1.sslip.io/admin",
      "https://10.0.0.1.xip.io/",
      "https://sub.localtest.me:8080/api",
      "https://localtest.me/",
    ]) {
      expect(classifyDestination(host).type).toBe("loopback");
      expect(evaluateDestinationPolicy(host, "public_only").allowed).toBe(false);
    }
  });

  it("defaults fetchWithPolicy credentials to 'omit' and downgrades credentials on cross-origin redirects", async () => {
    const calls: Array<{ url: string; credentials?: RequestCredentials }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, credentials: init?.credentials });
        if (url === "https://a.example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { Location: "https://b.example.com/end" },
          });
        }
        return new Response("ok", { status: 200 });
      }),
    );

    await fetchWithPolicy("https://a.example.com/start");
    expect(calls[0].credentials).toBe("omit");

    calls.length = 0;
    await fetchWithPolicy("https://a.example.com/start", { credentials: "include" });
    expect(calls[0].credentials).toBe("include");
    expect(calls[1].credentials).toBe("omit");
  });

  it("marks aborted: true in readBoundedArrayBuffer on mid-stream errors", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.error(new Error("socket reset"));
      },
    });
    const response = new Response(stream);
    const result = await readBoundedArrayBuffer(response, 1024);
    expect(result.exceeded).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.buffer.byteLength).toBe(0);
  });
});

describe("PolicySigner & ManagedPolicy Hardening Fixes", () => {
  let signer: PolicySignerModule;

  beforeAll(async () => {
    signer = await loadPolicySignerModule();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("enforces rule count caps, pattern length limits, regex syntax, and nested/adjacent quantifier rejection", () => {
    const { normalizeAndValidatePolicyBody, PolicyBodyValidationError } = signer;
    // 1. > 250 rules rejected
    const tooManyRules = Array.from({ length: 251 }, (_, i) => ({
      id: `r-${i}`,
      category: "custom",
      pattern: `TOKEN_${i}`,
      confidence: 0.9,
    }));
    expect(() => normalizeAndValidatePolicyBody({ rules: tooManyRules })).toThrow(PolicyBodyValidationError);

    // 2. > 512 char pattern rejected
    expect(() =>
      normalizeAndValidatePolicyBody({
        rules: [{ id: "long", category: "custom", pattern: "a".repeat(513), confidence: 0.9 }],
      }),
    ).toThrow(PolicyBodyValidationError);

    // 3. Invalid regex syntax rejected
    expect(() =>
      normalizeAndValidatePolicyBody({
        rules: [{ id: "bad-syntax", category: "custom", pattern: "[unclosed", confidence: 0.9 }],
      }),
    ).toThrow(PolicyBodyValidationError);

    // 4. Catastrophic / nested / adjacent quantifiers rejected
    for (const badPattern of ["(a+)+", "(a*)*", "([a-z]+){2,}", "(a|ab)+", "((a)+)+", "a++", "a+*" ]) {
      expect(() =>
        normalizeAndValidatePolicyBody({
          rules: [{ id: "redos", category: "custom", pattern: badPattern, confidence: 0.9 }],
        }),
      ).toThrow(PolicyBodyValidationError);
    }

    // 5. Valid safe regexes (including lazy quantifiers) accepted
    const valid = normalizeAndValidatePolicyBody({
      rules: [
        { id: "safe-1", category: "custom", pattern: String.raw`\bPRJ-[0-9]{4}\b`, confidence: 0.95 },
        { id: "safe-2", category: "custom", pattern: String.raw`ID:\s*?[A-Z0-9]{6}`, confidence: 0.9 },
      ],
    });
    expect(valid.rules).toHaveLength(2);
  });

  it("canonicalizes key_id identically across server policySigner and client managedPolicy and signs/verifies rotation keys", async () => {
    const {
      buildAndSignManagedPolicyEnvelope,
      canonicalizeManagedPolicyEnvelope: serverCanonicalizeEnvelope,
      computeManagedPolicyContentHash,
    } = signer;

    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const privateJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);

    vi.stubGlobal("Deno", {
      env: {
        get: (name: string) => {
          if (name === "GW_POLICY_SIGNING_PRIVATE_KEY_JWK") return JSON.stringify(privateJwk);
          if (name === "GW_POLICY_SIGNING_KEY_ID") return "v2";
          return undefined;
        },
      },
    });

    const signed = await buildAndSignManagedPolicyEnvelope({
      policy: {
        id: "pol-rot-1",
        body: {
          settings: { protectionMode: "always-on", userCanDisable: false },
          rules: [{ id: "r1", category: "custom", pattern: "SECRET-[0-9]{4}", confidence: 0.9 }],
        },
      },
      organisation_id: "org-123",
      organisation_name: "Test Org",
      seat_id: "seat-1",
      installation_id: "dev-1",
      unlocked: false,
      policy_seq: 1,
    });

    expect(signed.policy_envelope?.key_id).toBe("v2");
    expect(serverCanonicalizeEnvelope(signed.policy_envelope!)).toBe(
      clientCanonicalizeEnvelope(signed.policy_envelope!),
    );

    const enrollment: ManagementEnrollment = {
      organization_id: "org-123",
      employee_id: "seat-1",
      device_id: "dev-1",
      enrolled_at: new Date().toISOString(),
      management_mode: "MANAGE",
    };

    const verified = await verifyAndValidateManagedPolicy(
      signed.policy_envelope,
      enrollment,
      null,
      Date.now(),
      publicJwk,
    );
    expect(verified.valid).toBe(true);
    expect(verified.policy?.key_id).toBe("v2");

    // Tampering with key_id must invalidate the Ed25519 signature
    const tampered: ManagedPolicyEnvelope = {
      ...signed.policy_envelope!,
      key_id: "v1",
    };
    expect(await verifyManagedPolicySignature(tampered, publicJwk)).toBe(false);

    // Default key_id ("v1") parity when key_id is omitted
    const legacyUnsigned: Omit<ManagedPolicyEnvelope, "policy_signature" | "signature_algorithm"> = {
      policy_id: "pol-legacy",
      organization_id: "org-123",
      target: { organization_id: "org-123", employee_id: "*", device_id: "*" },
      policy_version: 2,
      schema_version: "2026-11",
      effective_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      created_at: new Date().toISOString(),
      nonce: "nonce-12345678",
      policy_hash: await computeManagedPolicyContentHash([], { protectionMode: "always-on" }),
      rules: [],
      settings: { protectionMode: "always-on" },
    };
    expect(serverCanonicalizeEnvelope(legacyUnsigned)).toBe(clientCanonicalizeEnvelope(legacyUnsigned));
    expect(JSON.parse(clientCanonicalizeEnvelope(legacyUnsigned)).key_id).toBe("v1");
  });
});
