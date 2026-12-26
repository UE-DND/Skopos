import { expect, it, vi } from "vite-plus/test";
import { clearCaches } from "./clearCaches";
import {
  ensureCacheInitialized,
  getCachedDirectoryContents,
  storeDirectoryContents,
} from "../core/content/cacheState";
import { consumeHydratedDirectory, hydrateInitialContent } from "../core/content/hydrationStore";

vi.mock("./CacheManager", () => ({
  CacheManager: {
    initialize: async () => {
      throw new Error("storage unavailable");
    },
    clearAllCaches: async () => {},
  },
}));

it("clears both the memory fallback and unused preload when storage is unavailable", async () => {
  await ensureCacheInitialized();
  await storeDirectoryContents("docs", []);
  hydrateInitialContent({
    version: 1,
    branch: "main",
    generatedAt: "2026-01-01",
    repo: { owner: "octo", name: "skopos" },
    directories: [{ path: "", contents: [] }],
    files: [],
  });
  await expect(getCachedDirectoryContents("docs")).resolves.toEqual([]);
  await clearCaches();
  await expect(getCachedDirectoryContents("docs")).resolves.toBeNull();
  await expect(consumeHydratedDirectory("", "main")).resolves.toBeNull();
});
