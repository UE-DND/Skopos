import { beforeEach, expect, it, vi } from "vite-plus/test";

const { initialize } = vi.hoisted(() => ({ initialize: vi.fn() }));

vi.mock("../../cache/CacheManager", () => ({ CacheManager: { initialize } }));

beforeEach(() => {
  vi.resetModules();
  initialize.mockReset();
});

it("shares a failed startup across callers and retries on the next request", async () => {
  const { ensureCacheInitialized, isCacheAvailable } = await import("./cacheState");
  initialize.mockRejectedValueOnce(new Error("storage unavailable")).mockResolvedValue(undefined);
  await Promise.all([ensureCacheInitialized(), ensureCacheInitialized()]);
  expect(isCacheAvailable()).toBe(false);
  await ensureCacheInitialized();
  expect(isCacheAvailable()).toBe(true);
});

it("retains the memory fallback after exhausting the startup retry budget", async () => {
  const { ensureCacheInitialized, storeFileContent, getCachedFileContent } =
    await import("./cacheState");
  initialize.mockRejectedValue(new Error("storage unavailable"));
  for (let attempt = 0; attempt < 3; attempt++) {
    await ensureCacheInitialized();
  }
  await storeFileContent("readme", "cached");
  initialize.mockResolvedValue(undefined);
  await ensureCacheInitialized();
  await expect(getCachedFileContent("readme")).resolves.toBe("cached");
});
