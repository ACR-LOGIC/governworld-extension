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
  };
}

export function initProxyStatusBar(): void {
  const container = document.getElementById("gw-proxy-status-bar");
  const label = document.getElementById("gw-proxy-status-label");
  const enableBtn = document.getElementById("gw-proxy-enable-btn") as HTMLButtonElement | null;
  if (!container || !label || !enableBtn) return;

  const render = (resp: ProxyStatusPayload | undefined): void => {
    const st = resp?.status;
    if (!st) {
      label.textContent = "Proxy: Local";
      enableBtn.hidden = false;
      return;
    }
    if (st.state === "PROXY_ATTESTED") {
      label.textContent = `Proxy: Attested${st.proxyId ? ` (${st.proxyId})` : ""}`;
      enableBtn.hidden = true;
    } else if (st.state === "PROXY_LOST_RATCHET") {
      label.textContent = "Proxy: Reconnecting";
      enableBtn.hidden = true;
    } else {
      label.textContent = "Proxy: Local";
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
