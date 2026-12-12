// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Resend email delivery for Supabase Edge Functions (pairing tokens, admin grants).
 * Moved from supabase/functions/_shared/email.ts so the extension test suite
 * can import it without the supabase/ folder being tracked in the public repo.
 * The extension calls the deployed Supabase functions over HTTPS at runtime;
 * this module is test-only fixture/logic, not part of the extension bundle.
 */

/** Default Resend fetch timeout. Injectable per call for tests only;
 * production callers omit it and get exactly this value. */
export const EMAIL_FETCH_TIMEOUT_MS = 10_000;

export function isEmailDeliveryConfigured(): boolean {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.GW_GRANT_EMAIL_FROM?.trim();
  return Boolean(apiKey && apiKey.length > 0 && from && from.length > 0);
}

export async function sendAdminGrantEmail(params: {
  to: string;
  organisationName: string;
  username: string;
  tempPassword: string;
  expiresAt: string;
  timeoutMs?: number;
}): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.GW_GRANT_EMAIL_FROM?.trim();

  if (!apiKey || !from) {
    return {
      ok: false,
      error: "Email delivery provider is not configured (RESEND_API_KEY / GW_GRANT_EMAIL_FROM)",
    };
  }

  const subject = `GovernWorld Admin Access Granted — ${params.organisationName}`;
  const text = [
    `You have been granted administrator access for ${params.organisationName}.`,
    ``,
    `Username: ${params.username}`,
    `Temporary Password: ${params.tempPassword}`,
    `Expires At (UTC): ${params.expiresAt}`,
    ``,
    `You must change this temporary password on first login before accessing any administrator actions.`,
  ].join("\n");

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(params.timeoutMs ?? EMAIL_FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject,
        text,
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Email provider rejected request (${res.status}): ${detail.slice(0, 200)}`,
      };
    }

    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, messageId: data.id ?? "sent" };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Email dispatch failed",
    };
  }
}

export async function sendPairingTokenEmail(params: {
  to: string;
  organisationName: string;
  code: string;
  expiresAt: string;
  timeoutMs?: number;
}): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.GW_GRANT_EMAIL_FROM?.trim();

  if (!apiKey || !from) {
    return {
      ok: false,
      error: "Email delivery provider is not configured (RESEND_API_KEY / GW_GRANT_EMAIL_FROM)",
    };
  }

  const subject = `Your GovernWorld Extension Pairing Token — ${params.organisationName}`;
  const text = [
    `An administrator for ${params.organisationName} issued a single-use GovernWorld pairing token for this email address.`,
    ``,
    `Pairing Token: ${params.code}`,
    `Expires At (UTC): ${params.expiresAt}`,
    ``,
    `Enter your email address and this token in GovernWorld Settings -> Profile to pair your browser.`,
    `Your account covers up to one active instance per browser family (Chrome, Edge, Firefox, Safari) under a single seat.`,
  ].join("\n");

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(params.timeoutMs ?? EMAIL_FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject,
        text,
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Email provider rejected request (${res.status}): ${detail.slice(0, 200)}`,
      };
    }

    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return { ok: true, messageId: data.id ?? "sent" };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Email dispatch failed",
    };
  }
}
