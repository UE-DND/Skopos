import { getProxyConfig } from "@/config";
import { logger } from "@/utils/logging/logger";
import { ProxyUrlTransformer } from "./ProxyUrlTransformer";

interface ProxyHealth {
  url: string;
  lastFailure: number;
  isHealthy: boolean;
  consecutiveFailures: number;
}

class ProxyHealthManager {
  private readonly proxyHealth = new Map<string, ProxyHealth>();
  private readonly MAX_FAILURES = 3;

  constructor() {
    this.initializeProxies();
  }

  private initializeProxies(): void {
    for (const url of getProxyConfig().urls) {
      if (url.trim() !== "") {
        this.proxyHealth.set(url, {
          url,
          lastFailure: 0,
          isHealthy: true,
          consecutiveFailures: 0,
        });
      }
    }
  }

  public recordFailure(proxyUrl: string): void {
    const health = this.proxyHealth.get(proxyUrl);
    if (health !== undefined) {
      health.consecutiveFailures++;
      health.lastFailure = Date.now();
      health.isHealthy = health.consecutiveFailures < this.MAX_FAILURES;
      logger.warn(`代理连续失败 ${health.consecutiveFailures} 次`);
    }
  }

  public recordSuccess(proxyUrl: string): void {
    const health = this.proxyHealth.get(proxyUrl);
    if (health !== undefined) {
      health.consecutiveFailures = 0;
      health.isHealthy = true;
    }
  }

  public getAvailableProxies(): string[] {
    const now = Date.now();
    const recoveryTime = getProxyConfig().recoveryTime;
    return Array.from(this.proxyHealth.values())
      .filter((h) => h.isHealthy || now - h.lastFailure > recoveryTime)
      .sort((a, b) =>
        a.isHealthy !== b.isHealthy
          ? a.isHealthy
            ? -1
            : 1
          : a.consecutiveFailures - b.consecutiveFailures,
      )
      .map((h) => h.url);
  }

  public reset(): void {
    this.proxyHealth.clear();
    this.initializeProxies();
  }
}

const proxyHealthManager = new ProxyHealthManager();

export function markProxyServiceFailed(proxyUrl: string): void {
  if (proxyUrl !== "") {
    proxyHealthManager.recordFailure(proxyUrl);
  }
}

export function markProxyServiceSucceeded(proxyUrl: string): void {
  if (proxyUrl !== "") {
    proxyHealthManager.recordSuccess(proxyUrl);
  }
}

export const getAvailableProxyServices = (): string[] => proxyHealthManager.getAvailableProxies();
export const resetFailedProxyServices = (): void => proxyHealthManager.reset();
export const getImageSources = (src: string, sourcePath: string, branch: string) =>
  ProxyUrlTransformer.imageSources(src, sourcePath, branch, getAvailableProxyServices());
