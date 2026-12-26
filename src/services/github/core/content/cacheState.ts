import type { GitHubContent } from "@/types";
import { logger } from "@/utils/logging/logger";
import { SmartCache } from "@/utils/cache/SmartCache";
import { CacheManager } from "../../cache/CacheManager";

const fallbackCache = new SmartCache<string, unknown>({
  maxSize: 50,
  ttl: 5 * 60 * 1000,
  cleanupThreshold: 0.8,
  cleanupRatio: 0.2,
});

let cacheInitialized = false;
let cacheAvailable = false;
let initializationAttempts = 0;
const MAX_INIT_ATTEMPTS = 3;
let initializationPromise: Promise<void> | null = null;

export const isCacheAvailable = (): boolean => cacheAvailable;

// A cache hit or cancelled request must not suppress an earlier refresh.
const writers = new Map<string, { pending: number; committed: number }>();
let sequence = 0;
export function beginCacheWrite(key: string) {
  const state = writers.get(key) ?? { pending: 0, committed: 0 };
  writers.set(key, state);
  state.pending++;
  const id = ++sequence;
  return {
    claim(): boolean {
      if (writers.get(key) !== state || id < state.committed) {
        return false;
      }
      state.committed = id;
      return true;
    },
    finish() {
      state.pending--;
      if (state.pending === 0 && writers.get(key) === state) {
        writers.delete(key);
      }
    },
  };
}

export function clearContentCacheState(): void {
  writers.clear();
  fallbackCache.clear();
}

export async function ensureCacheInitialized(): Promise<void> {
  if (cacheInitialized) {
    return;
  }
  initializationPromise ??= initializeCache().finally(() => {
    initializationPromise = null;
  });
  await initializationPromise;
}

async function initializeCache(): Promise<void> {
  if (initializationAttempts >= MAX_INIT_ATTEMPTS) {
    logger.warn("ContentCache: 已达到最大初始化尝试次数，使用内存降级缓存");
    cacheInitialized = true;
    cacheAvailable = false;
    return;
  }
  initializationAttempts += 1;
  try {
    await CacheManager.initialize();
    cacheInitialized = true;
    cacheAvailable = true;
  } catch (error) {
    logger.warn(
      `ContentCache: 缓存系统初始化失败（尝试 ${initializationAttempts}/${MAX_INIT_ATTEMPTS}），使用内存降级缓存`,
      error,
    );
    if (import.meta.env.DEV) {
      logger.error("缓存初始化失败详情:", error);
    }
  }
}

export async function getCachedDirectoryContents(key: string): Promise<GitHubContent[] | null> {
  if (cacheAvailable) {
    return (await CacheManager.getContentCache().get(key)) ?? null;
  }
  return (fallbackCache.get(key) as GitHubContent[] | null) ?? null;
}

export async function getCachedFileContent(key: string): Promise<string | null> {
  if (cacheAvailable) {
    return (await CacheManager.getFileCache().get(key)) ?? null;
  }
  return (fallbackCache.get(key) as string | null) ?? null;
}

export async function storeDirectoryContents(
  key: string,
  contents: GitHubContent[],
): Promise<void> {
  if (cacheAvailable) {
    await CacheManager.getContentCache().set(key, contents);
  } else {
    fallbackCache.set(key, contents);
  }
}

export async function storeFileContent(key: string, content: string): Promise<void> {
  if (cacheAvailable) {
    await CacheManager.getFileCache().set(key, content);
  } else {
    fallbackCache.set(key, content);
  }
}
