import { logger } from "@/utils/logging/logger";
import { isAbortError, throwIfAborted } from "@/utils/network/abort";
import { isBundledStaticAssetUrl } from "../../providers";
import {
  getAvailableProxyServices,
  markProxyServiceFailed,
  markProxyServiceSucceeded,
} from "../../proxy/ProxyHealthManager";
import { ProxyUrlTransformer } from "../../proxy/ProxyUrlTransformer";

/**
 * 静态/混合模式拉取策略：同源静态文件直连（允许 SW 命中），远端大文件先尝试健康代理，
 * 失败后降级至浏览器直连 raw.githubusercontent.com，绝不回退到 /api/github。
 */
export async function fetchResponseWithStaticHybridFallback(
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  throwIfAborted(signal);
  const fetchInit = signal !== undefined ? { signal } : undefined;

  const proxies = isBundledStaticAssetUrl(url)
    ? []
    : ProxyUrlTransformer.proxySources(url, getAvailableProxyServices());
  for (const { proxy, url: proxiedUrl } of proxies) {
    throwIfAborted(signal);
    try {
      const response = await fetch(proxiedUrl, fetchInit);
      if (signal?.aborted === true) {
        void response.body?.cancel().catch(() => {});
        throwIfAborted(signal);
      }
      if (response.status === 200) {
        markProxyServiceSucceeded(proxy);
        return response;
      }
      void response.body?.cancel().catch(() => {});
      logger.warn(`代理请求返回异常状态 (${response.status})，尝试下一个节点`);
      markProxyServiceFailed(proxy);
    } catch (error) {
      throwIfAborted(signal);
      if (isAbortError(error)) {
        throw error;
      }
      logger.warn("代理请求失败，准备回退");
      markProxyServiceFailed(proxy);
    }
  }

  throwIfAborted(signal);
  const directResponse = await fetch(url, fetchInit);
  if (directResponse.status !== 200 || signal?.aborted === true) {
    void directResponse.body?.cancel().catch(() => {});
    throwIfAborted(signal);
    throw new Error(`HTTP ${directResponse.status} ${directResponse.statusText}`);
  }
  return directResponse;
}

export async function fetchTextWithStaticHybridFallback(
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  return (await fetchResponseWithStaticHybridFallback(url, signal)).text();
}
