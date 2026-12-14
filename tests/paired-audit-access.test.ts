// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIT_CHECKPOINT_KEY,
  AUDIT_KEY,
  auditAccessForPairingStatus,
  clearAuditLogIfAllowed,
} from "../src/shared/audit.js";
import { SUPPORTED_LANGUAGES, UI_TRANSLATIONS, t } from "../src/shared/i18n.js";

const extRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("V7 paired audit access", () => {
  let mockStorage: Record<string, unknown> = {};

  beforeEach(() => {
    mockStorage = { [AUDIT_KEY]: [{ ts: "2026-01-01T00:00:00.000Z" }], [AUDIT_CHECKPOINT_KEY]: {} };
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: mockStorage[key] }),
          set: async (items: Record<string, unknown>) => {
            Object.assign(mockStorage, items);
          },
          remove: async (keys: string | string[]) => {
            for (const key of Array.isArray(keys) ? keys : [keys]) delete mockStorage[key];
          },
        },
      },
    };
  });

  it("paired installs can send to admin but cannot delete", () => {
    for (const status of ["paired", "paired_offline"]) {
      expect(auditAccessForPairingStatus(status)).toEqual({
        paired: true,
        canDelete: false,
        canSendToAdmin: true,
      });
    }
    // A MANAGE enrollment counts as paired even if pairing status is stale.
    expect(auditAccessForPairingStatus("local_only", true).canDelete).toBe(false);
    expect(auditAccessForPairingStatus("local_only", true).canSendToAdmin).toBe(true);
  });

  it("unpaired/local-only installs can delete and cannot send to admin", () => {
    for (const status of ["local_only", "redeeming", null, undefined, "bogus"]) {
      expect(auditAccessForPairingStatus(status)).toEqual({
        paired: false,
        canDelete: true,
        canSendToAdmin: false,
      });
    }
  });

  it("clearAuditLogIfAllowed deletes nothing for a paired install", async () => {
    const cleared = await clearAuditLogIfAllowed(auditAccessForPairingStatus("paired"));
    expect(cleared).toBe(false);
    expect(mockStorage[AUDIT_KEY]).toBeDefined();
    expect(mockStorage[AUDIT_CHECKPOINT_KEY]).toBeDefined();
  });

  it("clearAuditLogIfAllowed clears log and checkpoint when unpaired", async () => {
    const cleared = await clearAuditLogIfAllowed(auditAccessForPairingStatus("local_only"), { confirmClearAudit: true });
    expect(cleared).toBe(true);
    expect(mockStorage[AUDIT_KEY]).toBeUndefined();
    expect(mockStorage[AUDIT_CHECKPOINT_KEY]).toBeUndefined();
  });

  it("popup and sidepanel ship the send-to-admin control disabled by default", () => {
    for (const page of ["src/popup/index.html", "src/sidepanel/sidepanel.html"]) {
      const html = readFileSync(join(extRoot, page), "utf8");
      expect(html).toContain('id="send-audit-admin-btn"');
      expect(html).toContain('id="audit-admin-status"');
      expect(html).toMatch(/id="send-audit-admin-btn"[^>]*disabled/);
    }
    const popup = readFileSync(join(extRoot, "src/popup/popup.ts"), "utf8");
    // Delete is re-checked against pairing at click time, not just disabled.
    expect(popup).toContain("clearAuditLogIfAllowed(await currentAuditAccess(), { confirmClearAudit: true })");
    expect(popup).toContain("refreshAuditAccessControls");
    // Sending reuses the signed export; no automatic egress path is added.
    expect(popup).toContain('audit_send_admin_instruction');
  });

  it("audit access messages exist in every locale", () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      for (const key of [
        "send_audit_admin_btn",
        "audit_paired_delete_locked",
        "audit_send_admin_unpaired",
        "audit_send_admin_instruction",
      ]) {
        expect(UI_TRANSLATIONS[code][key], `${code}:${key}`).toBeTruthy();
        expect(t(code, key)).not.toBe(key);
      }
    }
    expect(t("en", "audit_send_admin_instruction")).toContain("Nothing is sent automatically");
  });
});
