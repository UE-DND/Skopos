import { logger } from "@/utils/logging/logger";
import {
  buildDbName,
  clearIndexedDB,
  clearLocalStorage,
  deleteItemFromIndexedDB,
  deleteItemFromLocalStorage,
  getLocalStorageKeys,
  initIndexedDB,
  isValidIndexedDBRecord,
  loadAllFromIndexedDB,
  loadItemFromIndexedDB,
  loadItemFromLocalStorage,
  pruneIndexedDB,
  saveItemToIndexedDB,
  saveItemToLocalStorage,
  type CacheConfig,
  type CacheItemMeta,
} from "./CachePersistence";

function calculateTTL(config: CacheConfig, item: CacheItemMeta): number {
  if (!config.enableAdaptiveTTL) {
    return config.defaultTTL;
  }
  const ttl =
    item.accessCount >= config.frequentAccessThreshold
      ? config.defaultTTL * config.frequentAccessMultiplier
      : config.defaultTTL;
  return Math.min(Math.max(ttl, config.minTTL), config.maxTTL);
}

function extractRecordKey(entry: unknown): string | undefined {
  return typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { key?: unknown }).key === "string"
    ? (entry as { key: string }).key
    : undefined;
}

export class AdvancedCache<K extends string, V> {
  /** Native Map preserves insertion order for O(1) LRU eviction. */
  private readonly cache = new Map<K, CacheItemMeta>();
  private readonly dbName: string;
  private readonly reads = new Map<K, Promise<CacheItemMeta | undefined>>();
  private db: IDBDatabase | null = null;

  constructor(private readonly config: CacheConfig) {
    this.dbName = buildDbName(config.storageKey);
    this.scheduleCleanup();
  }

  private lruSet(key: K, item: CacheItemMeta): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.config.maxSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, item);
  }

  public async initializePersistence(): Promise<void> {
    if (!this.config.enablePersistence) {
      return;
    }
    if (this.config.useIndexedDB) {
      try {
        this.db = await initIndexedDB(this.dbName, this.config, () => {
          this.db = null;
          this.reads.clear();
        });
        await this.loadFromIndexedDB(this.db);
        return;
      } catch (error) {
        this.db?.close();
        this.db = null;
        logger.warn(`IndexedDB初始化失败，回退到localStorage: ${this.config.storageKey}`, error);
      }
    }
    this.loadFromLocalStorage();
  }

  async get(key: K): Promise<V | undefined> {
    let item = this.cache.get(key);
    if (item === undefined && this.config.enablePersistence) {
      if (this.db === null) {
        item = loadItemFromLocalStorage(this.config, key);
      } else {
        const read = this.reads.get(key) ?? loadItemFromIndexedDB(this.db, this.config, key);
        this.reads.set(key, read);
        item = await read;
        // A later write, deletion or clear supersedes the disk result.
        if (this.reads.get(key) === read) {
          this.reads.delete(key);
        } else {
          item = this.cache.get(key);
        }
      }
    }
    if (item === undefined) {
      return undefined;
    }

    const now = Date.now();
    if (now - item.timestamp > calculateTTL(this.config, item)) {
      await this.delete(key);
      return undefined;
    }

    this.lruSet(key, item);
    item.accessCount++;
    item.lastAccess = now;
    if (this.config.enablePersistence) {
      void this.persistSave(key, item);
    }
    return item.value as V;
  }

  async set(key: K, value: V): Promise<void> {
    this.reads.delete(key);
    const load = this.cache.size / this.config.maxSize;
    if (!this.cache.has(key) && load >= this.config.memoryPressureThreshold) {
      const ratio = load >= 0.95 ? 0.5 : load >= 0.9 ? 0.3 : 0.2;
      const toRemove = Math.max(1, Math.floor(this.config.maxSize * ratio));
      const ranked = Array.from(this.cache.entries(), ([k, v]) => ({
        key: k,
        score: v.accessCount * 1000 + v.lastAccess,
      })).sort((a, b) => a.score - b.score);
      for (const { key: k } of ranked.slice(0, toRemove)) {
        void this.delete(k);
      }
    }

    const now = Date.now();
    const item: CacheItemMeta = { value, timestamp: now, accessCount: 1, lastAccess: now };
    this.lruSet(key, item);
    if (this.config.enablePersistence) {
      void this.persistSave(key, item);
    }
  }

  async delete(key: K): Promise<boolean> {
    this.reads.delete(key);
    const deleted = this.cache.delete(key);
    if (this.config.enablePersistence) {
      if (this.db !== null) {
        await deleteItemFromIndexedDB(this.db, this.config, key);
      } else {
        deleteItemFromLocalStorage(this.config, key);
      }
    }
    return deleted;
  }

  async clear(): Promise<void> {
    this.reads.clear();
    this.cache.clear();
    if (this.config.enablePersistence) {
      if (this.db !== null) {
        await clearIndexedDB(this.db, this.config);
      }
      clearLocalStorage(this.config);
    }
  }

  private async persistSave(key: string, item: CacheItemMeta): Promise<void> {
    if (this.db !== null) {
      await saveItemToIndexedDB(this.db, this.config, key, item);
    } else {
      saveItemToLocalStorage(this.config, key, item);
    }
  }

  private scheduleCleanup(): void {
    const interval = this.cache.size > 100 ? 120_000 : this.cache.size > 50 ? 180_000 : 300_000;
    setTimeout(() => {
      void this.performPeriodicCleanup().finally(() => this.scheduleCleanup());
    }, interval);
  }

  private async performPeriodicCleanup(): Promise<void> {
    const now = Date.now();
    for (const [key, item] of this.cache) {
      if (now - item.timestamp > calculateTTL(this.config, item)) {
        if (this.db !== null) {
          this.cache.delete(key);
        } else {
          await this.delete(key);
        }
      }
    }
    if (this.db !== null) {
      await pruneIndexedDB(
        this.db,
        this.config,
        (item) => now - item.timestamp > calculateTTL(this.config, item),
      );
    }
  }

  private async loadFromIndexedDB(db: IDBDatabase): Promise<void> {
    const now = Date.now();
    for (const entry of await loadAllFromIndexedDB(db, this.config)) {
      if (!isValidIndexedDBRecord(entry, this.config)) {
        logger.warn(`跳过损坏的IndexedDB缓存项: ${extractRecordKey(entry) ?? "<unknown>"}`);
      } else if (now - entry.timestamp <= calculateTTL(this.config, entry.data)) {
        this.lruSet(entry.key as K, entry.data);
      }
    }
  }

  private loadFromLocalStorage(): void {
    try {
      const now = Date.now();
      for (const key of getLocalStorageKeys(this.config.storageKey)) {
        const item = loadItemFromLocalStorage(this.config, key);
        if (item !== undefined) {
          if (now - item.timestamp > calculateTTL(this.config, item)) {
            deleteItemFromLocalStorage(this.config, key);
          } else {
            this.lruSet(key as K, item);
          }
        }
      }
    } catch (error: unknown) {
      logger.warn("从localStorage加载缓存失败", error);
    }
  }
}
