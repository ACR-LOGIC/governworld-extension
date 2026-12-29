// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Compact, non-intrusive Universal Proxy status bar & user-gesture permission
 * trigger for the extension popup. Never interferes with Supabase pairing UI.
 */

interface ProxyStatusPayload {
  ok?: boolean;
  status?: {
    state?: string;
    proxyId?: string | null;
    policyVersionFloor?: number;
    nativeMessagingGranted?: boolean;
    pendingTrustPin?: {
      proxy_id: string;
      jwk_thumbprint: string;
      cert_x5t_s256: string | null;
    } | null;
    trustPinCorrupt?: boolean;
  };
}

export function initProxyStatusBar(): void {
  const container = document.getElementById("gw-proxy-status-bar");
  const label = document.getElementById("gw-proxy-status-label");
  const enableBtn = document.getElementById("gw-proxy-enable-btn") as HTMLButtonElement | null;
  if (!container || !label || !enableBtn) return;

  let pendingThumbprint: string | null = null;
  const render = (resp: ProxyStatusPayload | undefined): void => {
    const st = resp?.status;
    pendingThumbprint = st?.pendingTrustPin?.jwk_thumbprint ?? null;
    if (!st) {
      label.textContent = "Proxy: Local";
      enableBtn.textContent = "Enable Enterprise Proxy Permission";
      enableBtn.hidden = false;
      return;
    }
    if (st.trustPinCorrupt) {
      label.textContent =
        "Proxy: Trust pin is corrupt or unreadable — pairing is blocked. Contact your administrator.";
      enableBtn.hidden = true;
    } else if (st.state === "PROXY_PENDING_TRUST" && st.pendingTrustPin) {
      // First-use trust is never silent: show the exact fingerprint and
      // require the user to compare it with the proxy installer/admin
      // before trusting. No receipts are sent before confirmation.
      label.textContent =
        `Proxy: Confirm fingerprint for ${st.pendingTrustPin.proxy_id}: ` +
        `${st.pendingTrustPin.jwk_thumbprint} — only trust if this matches ` +
        `the fingerprint from your administrator or proxy installer.`;
      enableBtn.textContent = "Trust this proxy fingerprint";
      enableBtn.hidden = false;
    } else if (st.state === "PROXY_ATTESTED") {
      label.textContent = `Proxy: Attested${st.proxyId ? ` (${st.proxyId})` : ""}`;
      enableBtn.hidden = true;
    } else if (st.state === "PROXY_LOST_RATCHET") {
      label.textContent = "Proxy: Reconnecting";
      enableBtn.hidden = true;
    } else {
      label.textContent = "Proxy: Local";
      enableBtn.textContent = "Enable Enterprise Proxy Permission";
      enableBtn.hidden = Boolean(st.nativeMessagingGranted);
    }
  };

  const refresh = async (): Promise<void> => {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
      const resp = (await chrome.runtime.sendMessage({
        type: "GW_PROXY_GET_STATUS",
      })) as ProxyStatusPayload;
      render(resp);
    } catch {
      render(undefined);
    }
  };

  enableBtn.addEventListener("click", async () => {
    enableBtn.disabled = true;
    try {
      if (pendingThumbprint) {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          const resp = (await chrome.runtime.sendMessage({
            type: "GW_PROXY_CONFIRM_TRUST_PIN",
            jwk_thumbprint: pendingThumbprint,
          })) as ProxyStatusPayload;
          render(resp);
        }
        return;
      }
      // Must run directly inside the UI click user gesture (MV3 requirement).
      if (typeof chrome !== "undefined" && typeof chrome.permissions?.request === "function") {
        const granted = await chrome.permissions.request({ permissions: ["nativeMessaging"] });
        if (!granted) {
          label.textContent = "Proxy: Permission denied";
          enableBtn.disabled = false;
          return;
        }
      }
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        const resp = (await chrome.runtime.sendMessage({
          type: "GW_PROXY_PAIR_NOW",
        })) as ProxyStatusPayload;
        render(resp);
      }
    } catch {
      label.textContent = "Proxy: Local";
    } finally {
      enableBtn.disabled = false;
    }
  });

  void refresh();
}
