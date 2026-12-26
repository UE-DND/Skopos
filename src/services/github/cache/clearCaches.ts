import { resetFailedProxyServices } from "../proxy/ProxyHealthManager";
import { clearBranchTreeCache } from "../core/search/trees";
import { clearContentCacheState } from "../core/content/cacheState";
import { clearStaticDataProviderCache } from "../providers";
import { clearInitialContent } from "../core/content/hydrationStore";
import { CacheManager } from "./CacheManager";

export async function clearCaches(): Promise<void> {
  clearInitialContent();
  clearContentCacheState();
  clearBranchTreeCache();
  clearStaticDataProviderCache();
  resetFailedProxyServices();
  await CacheManager.clearAllCaches();
}
