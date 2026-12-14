// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redeemSupabasePairingCode } from "../src/api/supabasePairing.js";
import { SUPPORTED_LANGUAGES, UI_TRANSLATIONS, t } from "../src/shared/i18n.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const JARGON = ["signing key", "Supabase", "127.0.0.1", "Office Coordinator", "envelope"];

describe("B9 plain-language managed-mode messages", () => {
  it("unconfigured managed mode fails closed with a plain next step", async () => {
    // When the trusted key is unconfigured, the message must say so in words
    // a clinic admin can act on.
    const res = await redeemSupabasePairingCode({
      code: "12345678",
      trustedKey: { kty: "OKP", crv: "Ed25519", x: "", key_ops: ["verify"] },
    });
    expect(res.ok).toBe(false);
    expect(res.pairingState).toBe("local_only");
    expect(res.error).toContain("Managed mode isn't set up yet");
    expect(res.error).toContain("Ask your administrator");
    for (const word of JARGON) expect(res.error).not.toContain(word);
  });

  it("managed-mode status/errors are localized in every locale", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const key of [
        "office_status_managed",
        "office_status_local",
        "office_err_invalid_code",
        "office_err_managed_not_set_up",
        "office_connecting",
        "office_err_unreachable",
      ]) {
        expect(UI_TRANSLATIONS[code][key], `${code}:${key}`).toBeTruthy();
        expect(t(code, key)).not.toBe(key);
        for (const word of JARGON) expect(UI_TRANSLATIONS[code][key]).not.toContain(word);
      }
    }
    expect(t("en", "office_err_managed_not_set_up")).toContain("Ask your administrator");
    expect(t("en", "office_status_local")).toContain("Not managed by an organization");
    expect(t("en", "office_err_unreachable", { detail: "x" })).toContain("try again");
  });

  it("popup shows the localized message, not hardcoded jargon", () => {
    const popup = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
    expect(popup).toContain('t(currentLang, "office_err_managed_not_set_up")');
    expect(popup).not.toContain("trusted policy signing key is not configured");
  });
});
