// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");

describe("Supabase Migration 4 hardening & UI/a11y regressions", () => {
  const migration4 = readFileSync(
    resolve(ROOT, "supabase/migrations/20261128000100_multi_browser_licensing_and_health_states.sql"),
    "utf8",
  );

  it("revokes PUBLIC/anon/authenticated EXECUTE on all recreated & new public RPCs and internal helpers", () => {
    const revokeIdx = migration4.lastIndexOf("REVOKE ALL ON FUNCTION");
    expect(revokeIdx).toBeGreaterThan(-1);
    const tail = migration4.slice(revokeIdx);

    for (const fnSig of [
      "public.rpc_generate_pairing_code(uuid, uuid, text, text, timestamptz, text)",
      "public.rpc_redeem_pairing_code(text, text, text, text, text, timestamptz, text, text, text, boolean)",
      "public.rpc_ingest_heartbeat(text, text, uuid, uuid, text, text, text, text, integer, text, text, jsonb, text, text, boolean, timestamptz, text)",
      "public.rpc_record_uninstall_signal(uuid, text, text, text)",
      "public.rpc_seat_feature_unlock(uuid, uuid, text, boolean)",
      "public.rpc_set_org_subscription_status(uuid, text)",
      "internal.resolve_effective_policy(uuid)",
      "internal.verify_seat_session(text, text)",
      "internal.deliver_policy_for_seat(text, text)",
      "internal.rotate_seat_session_atomic(text, text, text, timestamptz)",
      "internal.unpair_seat_atomic(text, text)",
    ]) {
      expect(tail).toContain(fnSig);
    }

    expect(tail).toContain("FROM PUBLIC, anon, authenticated;");
    expect(tail).toContain("TO service_role;");
  });

  it("updates heartbeat_state CHECK constraints for locked_lapsed and offline_clean", () => {
    expect(migration4).toContain("heartbeat_state_policy_status_check");
    expect(migration4).toContain("'locked_lapsed'");
    expect(migration4).toContain("heartbeat_state_health_status_check");
    expect(migration4).toContain("'offline_clean'");
  });

  it("keys internal.seat_sessions per (seat_id, installation_id) for multi-browser concurrency", () => {
    expect(migration4).toContain("DROP CONSTRAINT IF EXISTS seat_sessions_seat_id_key");
    expect(migration4).toContain("seat_sessions_seat_install_key UNIQUE (seat_id, installation_id)");
    expect(migration4).toContain("ON CONFLICT (seat_id, installation_id) DO UPDATE");
  });

  it("defines non-partial FK covering indexes on public.seat_browser_instances", () => {
    expect(migration4).toContain("seat_browser_instances_organisation_id_idx");
    expect(migration4).toContain("seat_browser_instances_seat_id_idx");
  });

  it("requires activation prefix when device_activation_hash is stored on uninstall signals and revokes session", () => {
    expect(migration4).toMatch(
      /sbi\.device_activation_hash IS NULL[\r\n]+\s*OR \(p_activation_prefix IS NOT NULL/,
    );
    expect(migration4).toContain("revocation_reason = 'uninstalled'");
  });

  it("enforces reduced-motion, focus-visible, and WCAG contrast tokens in UI styles and download page", () => {
    const popupCss = readFileSync(resolve(ROOT, "src/popup/popup.css"), "utf8");
    const sidepanelCss = readFileSync(resolve(ROOT, "src/sidepanel/sidepanel.css"), "utf8");
    const downloadHtml = readFileSync(resolve(ROOT, "download/index.html"), "utf8");

    expect(popupCss).toBe(sidepanelCss);
    expect(popupCss).toContain("--text-faint: #7d8fa8;");
    expect(popupCss).toContain("color: var(--warning);");
    expect(popupCss).toContain(".preset-select::picker-icon");
    expect(downloadHtml).toContain("@media (prefers-reduced-motion: reduce)");
    expect(downloadHtml).toContain(":focus-visible");
  });
});
