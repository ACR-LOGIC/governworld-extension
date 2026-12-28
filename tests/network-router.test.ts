import { describe, it, expect, vi, afterEach } from "vitest";
import {
  NetworkRouter,
  loadRoutingConfig,
  LOCAL_PROXY_PORT_NAME,
  type RoutingConfig,
} from "../src/service-worker/networkRouter.js";
import { GovernWorldApiClient } from "../src/api/client.js";
import { SUPABASE_URL } from "../src/api/config.js";

const PROXY_ID = "abcdefghijklmnopabcdefghijklmnop";
const base: RoutingConfig = {
  useLocalProxy: false,
  supabaseUrl: "https://lkgcehdwasewwoieyoip.supabase.co",
  supabaseKey: "publishable-test-key",
};

function jsonResponse(status: number, data: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => data,
    text: async () => JSON.stringify(data),
  } as unknown as Response;
}

class FakePort {
  name = "";
  sent: Array<{ id: string; endpoint: string; options: unknown }> = [];
  private msgListeners = new Set<(m: unknown) => void>();
  private discListeners = new Set<() => void>();
  onMessage = {
    addListener: (fn: (m: unknown) => void) => this.msgListeners.add(fn),
    removeListener: (fn: (m: unknown) => void) => this.msgListeners.delete(fn),
  };
  onDisconnect = {
    addListener: (fn: () => void) => this.discListeners.add(fn),
  };
  postMessage = (m: { id: string; endpoint: string; options: unknown }) => {
    this.sent.push(m);
  };
  emit(m: unknown) {
    for (const fn of [...this.msgListeners]) fn(m);
  }
  disconnect() {
    for (const fn of [...this.discListeners]) fn();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (globalThis as any).chrome;
});

describe("NetworkRouter Supabase traffic split", () => {
  it("direct when local proxy not configured: REST endpoint + apikey/Bearer headers", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { rows: [] }));
    const connectFn = vi.fn();
    const router = new NetworkRouter(base, { fetchFn, connectFn });
    const data = await router.routeRequest("widgets?select=*", { method: "GET" });
    expect(data).toEqual({ rows: [] });
    expect(connectFn).not.toHaveBeenCalled();
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${base.supabaseUrl}/rest/v1/widgets?select=*`);
    expect(init.headers).toMatchObject({
      apikey: "publishable-test-key",
      Authorization: "Bearer publishable-test-key",
      "Content-Type": "application/json",
    });
  });

  it("direct preserves existing Edge Function path and caller headers override", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { ok: true }));
    const router = new NetworkRouter(base, { fetchFn });
    await router.routeRequest("/functions/v1/policy-deliver", {
      method: "POST",
      headers: { "x-seat-session": "seat-token", Authorization: "Bearer caller" },
      body: "{}",
    });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${base.supabaseUrl}/functions/v1/policy-deliver`);
    expect(init.headers).toMatchObject({
      "x-seat-session": "seat-token",
      Authorization: "Bearer caller",
    });
  });

  it("local proxy when configured: port name, message shape, no direct fetch", async () => {
    const port = new FakePort();
    const connectFn = vi.fn((id: string, info: { name: string }) => {
      port.name = info.name;
      expect(id).toBe(PROXY_ID);
      return port as unknown as chrome.runtime.Port;
    });
    const fetchFn = vi.fn(async () => jsonResponse(200, { direct: true }));
    const router = new NetworkRouter(
      { ...base, useLocalProxy: true, localProxyExtensionId: PROXY_ID },
      { fetchFn, connectFn },
    );
    const promise = router.routeRequest("/functions/v1/heartbeat-ingest", {
      method: "POST",
      body: "{}",
    });
    expect(port.name).toBe(LOCAL_PROXY_PORT_NAME);
    expect(port.sent).toHaveLength(1);
    expect(port.sent[0].endpoint).toBe("/functions/v1/heartbeat-ingest");
    port.emit({ id: port.sent[0].id, status: 200, data: { via: "proxy" } });
    await expect(promise).resolves.toEqual({ via: "proxy" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("proxy HTTP status is preserved (410 reaches caller, no fallback)", async () => {
    const port = new FakePort();
    const fetchFn = vi.fn(async () => jsonResponse(200, {}));
    const router = new NetworkRouter(
      { ...base, useLocalProxy: true, localProxyExtensionId: PROXY_ID },
      { fetchFn, connectFn: () => port as unknown as chrome.runtime.Port },
    );
    const promise = router.routeRequestWithStatus("/functions/v1/policy-deliver", {
      method: "POST",
    });
    port.emit({ id: port.sent[0].id, status: 410, data: { error: "gone" } });
    await expect(promise).resolves.toMatchObject({ status: 410, ok: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fallback to direct on proxy error response", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = new FakePort();
    const fetchFn = vi.fn(async () => jsonResponse(200, { via: "direct" }));
    const router = new NetworkRouter(
      { ...base, useLocalProxy: true, localProxyExtensionId: PROXY_ID },
      { fetchFn, connectFn: () => port as unknown as chrome.runtime.Port },
    );
    const promise = router.routeRequest("widgets", { method: "GET" });
    port.emit({ id: port.sent[0].id, error: "proxy down" });
    await expect(promise).resolves.toEqual({ via: "direct" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("fallback to direct on disconnect, and reconnects on next request", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ports: FakePort[] = [];
    const fetchFn = vi.fn(async () => jsonResponse(200, { via: "direct" }));
    const router = new NetworkRouter(
      { ...base, useLocalProxy: true, localProxyExtensionId: PROXY_ID },
      {
        fetchFn,
        connectFn: () => {
          const p = new FakePort();
          ports.push(p);
          return p as unknown as chrome.runtime.Port;
        },
      },
    );
    const first = router.routeRequest("widgets", { method: "GET" });
    ports[0].disconnect();
    await expect(first).resolves.toEqual({ via: "direct" });

    const second = router.routeRequest("widgets", { method: "GET" });
    expect(ports).toHaveLength(2);
    ports[1].emit({ id: ports[1].sent[0].id, data: { via: "proxy-again" } });
    await expect(second).resolves.toEqual({ via: "proxy-again" });
  });

  it("fallback to direct on native-messaging timeout", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const port = new FakePort();
    const fetchFn = vi.fn(async () => jsonResponse(200, { via: "direct" }));
    const router = new NetworkRouter(
      { ...base, useLocalProxy: true, localProxyExtensionId: PROXY_ID },
      { fetchFn, connectFn: () => port as unknown as chrome.runtime.Port },
    );
    await expect(router.routeRequest("widgets", { method: "GET" }, 20)).resolves.toEqual({
      via: "direct",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("routeRequest throws on direct HTTP failure (script behavior)", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(500, { error: "x" }));
    const router = new NetworkRouter(base, { fetchFn });
    await expect(router.routeRequest("widgets")).rejects.toThrow(/500/);
  });

  it("managed config: only valid admin proxy config enables the split", async () => {
    const setManaged = (value: Record<string, unknown>) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).chrome = {
        storage: { managed: { get: async () => value } },
        runtime: {},
      };
    };
    setManaged({});
    expect((await loadRoutingConfig()).useLocalProxy).toBe(false);
    setManaged({ useLocalProxy: true, localProxyExtensionId: "not-an-id" });
    expect((await loadRoutingConfig()).useLocalProxy).toBe(false);
    setManaged({ useLocalProxy: true, localProxyExtensionId: PROXY_ID });
    const cfg = await loadRoutingConfig();
    expect(cfg.useLocalProxy).toBe(true);
    expect(cfg.localProxyExtensionId).toBe(PROXY_ID);
    expect(cfg.supabaseUrl).toBe(SUPABASE_URL);
  });

  it("end-to-end: GovernWorldApiClient Supabase traffic uses the proxy split", async () => {
    const port = new FakePort();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).chrome = {
      storage: {
        managed: {
          get: async () => ({ useLocalProxy: true, localProxyExtensionId: PROXY_ID }),
        },
        local: {
          get: async () => ({}),
          set: async () => {},
        },
      },
      runtime: {
        connect: () => port as unknown as chrome.runtime.Port,
        lastError: undefined,
      },
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(200, { via: "direct" }));
    const client = new GovernWorldApiClient(SUPABASE_URL);
    const promise = client.post("/functions/v1/policy-deliver", { installation_id: "x" });
    // Let config load + port post happen.
    await vi.waitFor(() => expect(port.sent).toHaveLength(1));
    expect(port.sent[0].endpoint).toBe("/functions/v1/policy-deliver");
    port.emit({ id: port.sent[0].id, status: 200, data: { ok: true, via: "proxy" } });
    const res = await promise;
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data).toMatchObject({ via: "proxy" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
