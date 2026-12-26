import type { GitHubContent } from "@/types";
import { logger } from "@/utils/logging/logger";
import { CachedDirectorySchema } from "../schemas/apiSchemas";
import { AdvancedCache } from "./AdvancedCache";
import type { CacheConfig } from "./CachePersistence";

const BASE_CACHE_CONFIG: Omit<CacheConfig, "defaultTTL" | "storageKey"> = {
  maxTTL: 60 * 60 * 1000,
  minTTL: 30 * 1000,
  enableAdaptiveTTL: true,
  frequentAccessThreshold: 3,
  frequentAccessMultiplier: 3,
  maxSize: 100,
  memoryPressureThreshold: 0.8,
  enablePersistence: true,
  useIndexedDB: true,
};

const CONTENT_CACHE_CONFIG: CacheConfig = {
  ...BASE_CACHE_CONFIG,
  defaultTTL: 10 * 60 * 1000,
  storageKey: "skopos_content_cache",
  validateValue: (value) => CachedDirectorySchema.validate(value),
};

const FILE_CACHE_CONFIG: CacheConfig = {
  ...BASE_CACHE_CONFIG,
  defaultTTL: 30 * 60 * 1000,
  maxTTL: 2 * 60 * 60 * 1000,
  storageKey: "skopos_file_cache",
  validateValue: (value) => typeof value === "string",
};

class CacheManagerImpl {
  private contentCache: AdvancedCache<string, GitHubContent[]> | null = null;
  private fileCache: AdvancedCache<string, string> | null = null;
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;

  public initialize(): Promise<void> {
    if (this.initialized) {
      return Promise.resolve();
    }
    this.initializationPromise ??= this.initializeImpl().finally(() => {
      this.initializationPromise = null;
    });
    return this.initializationPromise;
  }

  private async initializeImpl(): Promise<void> {
    const contentCache = this.getContentCache();
    const fileCache = this.getFileCache();
    await Promise.all([contentCache.initializePersistence(), fileCache.initializePersistence()]);
    this.initialized = true;
  }

  public getContentCache(): AdvancedCache<string, GitHubContent[]> {
    return (this.contentCache ??= new AdvancedCache<string, GitHubContent[]>(CONTENT_CACHE_CONFIG));
  }

  public getFileCache(): AdvancedCache<string, string> {
    return (this.fileCache ??= new AdvancedCache<string, string>(FILE_CACHE_CONFIG));
  }

  public async clearAllCaches(): Promise<void> {
    await this.initialize();
    await Promise.all([this.getContentCache().clear(), this.getFileCache().clear()]);
    logger.info("已清除所有API缓存");
  }
}

export const CacheManager = new CacheManagerImpl();
