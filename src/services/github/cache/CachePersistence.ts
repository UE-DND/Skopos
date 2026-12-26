import { logger } from "@/utils/logging/logger";

export interface CacheConfig {
  defaultTTL: number;
  maxTTL: number;
  minTTL: number;
  enableAdaptiveTTL: boolean;
  frequentAccessThreshold: number;
  frequentAccessMultiplier: number;
  maxSize: number;
  memoryPressureThreshold: number;
  enablePersistence: boolean;
  useIndexedDB: boolean;
  storageKey: string;
  validateValue?: (value: unknown) => boolean;
}

export interface CacheItemMeta {
  value: unknown;
  timestamp: number;
  accessCount: number;
  lastAccess: number;
}

export interface IndexedDBCacheRecord {
  key: string;
  data: CacheItemMeta;
  timestamp: number;
}

function isValidCacheItemMeta(value: unknown, config: CacheConfig): value is CacheItemMeta {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const r = value as Record<string, unknown>;
  return (
    Object.hasOwn(r, "value") &&
    typeof r["timestamp"] === "number" &&
    Number.isSafeInteger(r["timestamp"]) &&
    r["timestamp"] >= 0 &&
    typeof r["accessCount"] === "number" &&
    Number.isSafeInteger(r["accessCount"]) &&
    r["accessCount"] >= 0 &&
    typeof r["lastAccess"] === "number" &&
    Number.isSafeInteger(r["lastAccess"]) &&
    r["lastAccess"] >= 0 &&
    config.validateValue?.(r["value"]) !== false
  );
}

export function isValidIndexedDBRecord(
  value: unknown,
  config: CacheConfig,
): value is IndexedDBCacheRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const r = value as Record<string, unknown>;
  return (
    typeof r["key"] === "string" &&
    isValidCacheItemMeta(r["data"], config) &&
    r["timestamp"] === r["data"].timestamp
  );
}

export const buildDbName = (storageKey: string): string =>
  `SkoposCache_${storageKey.replace(/[^a-zA-Z0-9]/g, "_")}`;

function runStoreRequest<T, R = unknown>(
  db: IDBDatabase,
  config: CacheConfig,
  mode: IDBTransactionMode,
  fallback: T,
  errorLabel: string,
  makeRequest: (store: IDBObjectStore) => IDBRequest<R>,
  mapResult: (result: R) => T,
): Promise<T> {
  return new Promise((resolve) => {
    try {
      if (!db.objectStoreNames.contains(config.storageKey)) {
        logger.warn(`IndexedDB object store 不存在: ${config.storageKey}`);
        resolve(fallback);
        return;
      }
      const tx = db.transaction([config.storageKey], mode);
      const onFail = (): void => {
        logger.warn(`IndexedDB 事务失败: ${config.storageKey}`, tx.error);
        resolve(fallback);
      };
      tx.onerror = onFail;
      tx.onabort = onFail;
      const req = makeRequest(tx.objectStore(config.storageKey));
      // A successful request can still belong to a transaction that rolls back.
      tx.oncomplete = () => resolve(mapResult(req.result));
      req.onerror = () => {
        logger.warn(errorLabel, req.error);
        resolve(fallback);
      };
    } catch (error) {
      logger.warn(`IndexedDB 操作异常: ${config.storageKey}`, error);
      resolve(fallback);
    }
  });
}

export function initIndexedDB(
  dbName: string,
  config: CacheConfig,
  onDisconnect: () => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let expired = false;
    // An open queued behind another tab's upgrade may never receive a blocked event.
    const timeout = setTimeout(() => {
      expired = true;
      reject(new Error("IndexedDB打开超时"));
    }, 5000);
    function fail(cause: unknown): void {
      clearTimeout(timeout);
      reject(new Error("IndexedDB打开失败", { cause }));
    }
    function open(version?: number): void {
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(dbName, version);
      } catch (error) {
        fail(error);
        return;
      }
      req.onerror = () => fail(req.error);
      req.onupgradeneeded = () => {
        if (expired) {
          req.transaction?.abort();
          return;
        }
        const db = req.result;
        if (!db.objectStoreNames.contains(config.storageKey)) {
          const store = db.createObjectStore(config.storageKey, { keyPath: "key" });
          store.createIndex("timestamp", "timestamp");
          store.createIndex("lastAccess", "lastAccess");
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (expired) {
          db.close();
          return;
        }
        if (!db.objectStoreNames.contains(config.storageKey)) {
          db.close();
          open(db.version + 1);
          return;
        }
        clearTimeout(timeout);
        db.onclose = onDisconnect;
        db.onversionchange = () => {
          db.close();
          onDisconnect();
        };
        resolve(db);
      };
    }
    open();
  });
}

export const loadItemFromIndexedDB = (
  db: IDBDatabase,
  config: CacheConfig,
  key: string,
): Promise<CacheItemMeta | undefined> =>
  runStoreRequest(
    db,
    config,
    "readonly",
    undefined,
    `从IndexedDB读取缓存项失败: ${key}`,
    (store) => store.get(key),
    (result: unknown) => {
      if (result === undefined) {
        return undefined;
      }
      if (!isValidIndexedDBRecord(result, config) || result.key !== key) {
        logger.warn(`跳过损坏的IndexedDB缓存项: ${key}`);
        return undefined;
      }
      return result.data;
    },
  );

export const saveItemToIndexedDB = (
  db: IDBDatabase,
  config: CacheConfig,
  key: string,
  item: CacheItemMeta,
): Promise<void> =>
  runStoreRequest(
    db,
    config,
    "readwrite",
    undefined,
    `保存缓存项到IndexedDB失败: ${key}`,
    (store) =>
      store.put({ key, data: item, timestamp: item.timestamp, lastAccess: item.lastAccess }),
    () => undefined,
  );

export const deleteItemFromIndexedDB = (
  db: IDBDatabase,
  config: CacheConfig,
  key: string,
): Promise<void> =>
  runStoreRequest(
    db,
    config,
    "readwrite",
    undefined,
    `从IndexedDB删除缓存项失败: ${key}`,
    (store) => store.delete(key),
    () => undefined,
  );

export const clearIndexedDB = (db: IDBDatabase, config: CacheConfig): Promise<void> =>
  runStoreRequest(
    db,
    config,
    "readwrite",
    undefined,
    `清除IndexedDB失败: ${config.storageKey}`,
    (store) => store.clear(),
    () => undefined,
  );

export const loadAllFromIndexedDB = (db: IDBDatabase, config: CacheConfig): Promise<unknown[]> =>
  runStoreRequest(
    db,
    config,
    "readonly",
    [] as unknown[],
    `读取IndexedDB全部缓存项失败: ${config.storageKey}`,
    (store) => store.getAll(),
    (result) => result as unknown[],
  );

export function getLocalStorageKeys(storageKey: string): string[] {
  const prefix = `${storageKey}_`;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(prefix) === true) {
      keys.push(k.slice(prefix.length));
    }
  }
  return keys;
}

function runLocalStorage<T>(label: string, fallback: T, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    logger.warn(label, error);
    return fallback;
  }
}

export const loadItemFromLocalStorage = (
  config: CacheConfig,
  key: string,
): CacheItemMeta | undefined =>
  runLocalStorage("从localStorage加载缓存项失败", undefined, () => {
    const raw = localStorage.getItem(`${config.storageKey}_${key}`);
    if (raw === null) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isValidCacheItemMeta(parsed, config)) {
      logger.warn(`跳过损坏的localStorage缓存项: ${key}`);
      return undefined;
    }
    return parsed;
  });

export const saveItemToLocalStorage = (
  config: CacheConfig,
  key: string,
  item: CacheItemMeta,
): void =>
  runLocalStorage("保存缓存项到localStorage失败", undefined, () =>
    localStorage.setItem(`${config.storageKey}_${key}`, JSON.stringify(item)),
  );

export const deleteItemFromLocalStorage = (config: CacheConfig, key: string): void =>
  runLocalStorage("从localStorage删除缓存项失败", undefined, () =>
    localStorage.removeItem(`${config.storageKey}_${key}`),
  );

export const clearLocalStorage = (config: CacheConfig): void =>
  runLocalStorage("清除localStorage失败", undefined, () => {
    for (const key of getLocalStorageKeys(config.storageKey)) {
      localStorage.removeItem(`${config.storageKey}_${key}`);
    }
  });

// Inspect and remove in the same transaction so a concurrent refresh cannot be deleted.
export const pruneIndexedDB = (
  db: IDBDatabase,
  config: CacheConfig,
  expired: (item: CacheItemMeta) => boolean,
): Promise<void> =>
  runStoreRequest(
    db,
    config,
    "readwrite",
    undefined,
    `清理IndexedDB失败: ${config.storageKey}`,
    (store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor !== null) {
          const record: unknown = cursor.value;
          if (!isValidIndexedDBRecord(record, config) || expired(record.data)) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      return request;
    },
    () => undefined,
  );
