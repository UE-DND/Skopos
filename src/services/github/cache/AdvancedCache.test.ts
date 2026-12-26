import { describe, expect, it, vi } from "vite-plus/test";
import type { CacheConfig, CacheItemMeta } from "./CachePersistence";

const { loadAllFromIndexedDBMock, loadItemFromIndexedDBMock } = vi.hoisted(() => ({
  loadAllFromIndexedDBMock: vi.fn(async (): Promise<unknown[]> => []),
  loadItemFromIndexedDBMock: vi.fn<() => Promise<CacheItemMeta | undefined>>(),
}));

vi.mock("./CachePersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./CachePersistence")>()),
  initIndexedDB: async () => ({}),
  loadAllFromIndexedDB: loadAllFromIndexedDBMock,
  loadItemFromIndexedDB: loadItemFromIndexedDBMock,
  saveItemToIndexedDB: async () => {},
  deleteItemFromIndexedDB: async () => {},
  clearIndexedDB: async () => {},
  clearLocalStorage: () => {},
}));

import { AdvancedCache } from "./AdvancedCache";

const TEST_CONFIG: CacheConfig = {
  defaultTTL: 60_000,
  maxTTL: 300_000,
  minTTL: 10_000,
  enableAdaptiveTTL: true,
  frequentAccessThreshold: 3,
  frequentAccessMultiplier: 2,
  maxSize: 50,
  memoryPressureThreshold: 0.9,
  enablePersistence: true,
  useIndexedDB: true,
  storageKey: "test_cache",
};

describe("AdvancedCache", () => {
  it("skips corrupt records without losing valid ones during startup", async () => {
    const now = Date.now();
    const data = { value: "cached", timestamp: now, accessCount: 1, lastAccess: now };
    loadAllFromIndexedDBMock.mockResolvedValueOnce([
      { key: "wrong-time", data, timestamp: now - 1 },
      { key: "wrong-type", data: { ...data, value: 42 }, timestamp: now },
      { key: "valid", data, timestamp: now },
    ]);
    const cache = new AdvancedCache<string, string>({
      ...TEST_CONFIG,
      validateValue: (value) => typeof value === "string",
    });
    await cache.initializePersistence();
    await expect(cache.get("wrong-time")).resolves.toBeUndefined();
    await expect(cache.get("wrong-type")).resolves.toBeUndefined();
    await expect(cache.get("valid")).resolves.toBe("cached");
  });

  it("keeps unrelated entries while overwriting at capacity", async () => {
    const cache = new AdvancedCache<string, number>({
      ...TEST_CONFIG,
      maxSize: 2,
      enablePersistence: false,
    });
    await cache.set("a", 1);
    await cache.set("b", 2);
    await cache.set("b", 3);
    await expect(cache.get("a")).resolves.toBe(1);
    await expect(cache.get("b")).resolves.toBe(3);
  });

  it.each(["clear", "delete", "replace"])(
    "does not revive a delayed read after %s",
    async (action) => {
      const cache = new AdvancedCache<string, string>(TEST_CONFIG);
      await cache.initializePersistence();
      const pending = Promise.withResolvers<CacheItemMeta>();
      loadItemFromIndexedDBMock.mockReturnValueOnce(pending.promise);
      const first = cache.get("doc");
      const second = cache.get("doc");
      if (action === "replace") {
        await cache.set("doc", "fresh");
      } else if (action === "delete") {
        await cache.delete("doc");
      } else {
        await cache.clear();
      }
      pending.resolve({
        value: "old",
        timestamp: Date.now(),
        accessCount: 1,
        lastAccess: Date.now(),
      });
      const expected = action === "replace" ? "fresh" : undefined;
      await expect(Promise.all([first, second])).resolves.toEqual([expected, expected]);
      await expect(cache.get("doc")).resolves.toBe(expected);
    },
  );
});
