import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const getProxyUrls = vi.hoisted(() => vi.fn(() => ["https://gh-proxy.com"]));

vi.mock("@/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config")>();
  return {
    ...actual,
    getProxyConfig: () => ({ urls: getProxyUrls(), recoveryTime: 60_000 }),
  };
});

import {
  getAvailableProxyServices,
  markProxyServiceFailed,
  markProxyServiceSucceeded,
  resetFailedProxyServices,
} from "./ProxyHealthManager";
import { fetchResponseWithStaticHybridFallback } from "../core/content/remoteFetch";

describe("ProxyHealthManager", () => {
  beforeEach(() => {
    getProxyUrls.mockReturnValue(["https://gh-proxy.com"]);
    resetFailedProxyServices();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("skips proxies while all are down", () => {
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");

    expect(getAvailableProxyServices()).toEqual([]);
  });

  it("allows retrying a down proxy after the recovery window", () => {
    vi.useFakeTimers();
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");

    vi.advanceTimersByTime(61_000);

    expect(getAvailableProxyServices()).toEqual(["https://gh-proxy.com"]);
  });

  it("re-promotes a proxy to healthy after a successful request", () => {
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");
    expect(getAvailableProxyServices()).toEqual([]);

    markProxyServiceSucceeded("https://gh-proxy.com");

    expect(getAvailableProxyServices()).toEqual(["https://gh-proxy.com"]);
  });

  it("discards a response received after cancellation without penalizing the proxy", async () => {
    markProxyServiceFailed("https://gh-proxy.com");
    markProxyServiceFailed("https://gh-proxy.com");
    const controller = new AbortController();
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => pending.promise);
    const request = fetchResponseWithStaticHybridFallback(
      "https://example.org/file",
      controller.signal,
    );
    controller.abort();
    const response = new Response("late");
    pending.resolve(response);
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(response.bodyUsed).toBe(true);
    expect(getAvailableProxyServices()).toEqual(["https://gh-proxy.com"]);
  });

  it("tries the next available proxy even when the failed proxy still ranks first", async () => {
    const first = "https://proxy-a.example";
    const backup = "https://proxy-b.example";
    getProxyUrls.mockReturnValue([first, `${first}/`, backup]);
    resetFailedProxyServices();
    markProxyServiceFailed(backup);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response("file from backup"));
    vi.stubGlobal("fetch", fetchMock);

    const path = "raw.githubusercontent.com/owner/repo/main/file.txt";
    const response = await fetchResponseWithStaticHybridFallback(`https://${path}`);

    await expect(response.text()).resolves.toBe("file from backup");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${first}/${path}`,
      `${backup}/${path}`,
    ]);
  });
});
