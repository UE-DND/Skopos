import { logger } from "@/utils/logging/logger";
import { getGithubConfig, isStaticDataMode } from "@/config";
import { GITHUB_REPO_BRANCH } from "../core/Config";
import { isBundledStaticAssetUrl, staticDataProvider } from "../providers";

function applyProxyToUrl(url: string, proxyUrl: string): string {
  const proxy = proxyUrl.trim();
  const parsed = URL.parse(url);
  if (proxy === "" || parsed === null || !/^https?:$/u.test(parsed.protocol)) {
    return url;
  }
  if (proxy.endsWith("?url=") || proxy.endsWith("&url=")) {
    // SVG fragments select a view on the client, outside the proxy's query.
    const hash = parsed.hash;
    parsed.hash = "";
    return `${proxy}${encodeURIComponent(parsed.href)}${hash}`;
  }

  const base = proxy.replace(/\/+$/u, "");
  const host = URL.parse(base)?.hostname;
  if (host === "staticdn.net" || host?.endsWith(".staticdn.net") === true) {
    return parsed.hostname === "raw.githubusercontent.com"
      ? `${base}${parsed.pathname}${parsed.search}${parsed.hash}`
      : url;
  }
  return `${base}/${parsed.href.slice(parsed.protocol.length + 2)}`;
}

function proxySources(url: string, proxies: readonly string[]) {
  const seen = new Set([url]);
  const sources: { url: string; proxy: string }[] = [];
  for (const proxy of proxies) {
    const candidate = applyProxyToUrl(url, proxy);
    if (!seen.has(candidate)) {
      seen.add(candidate);
      sources.push({ url: candidate, proxy });
    }
  }
  return sources;
}

function resolveRelativeRepoPath(markdownFilePath: string, normalizedSrc: string): string {
  const slash = markdownFilePath.lastIndexOf("/");
  const baseSegments = slash === -1 ? [] : markdownFilePath.slice(0, slash).split("/");
  const combined = normalizedSrc.startsWith("/")
    ? normalizedSrc.split("/")
    : [...baseSegments, ...normalizedSrc.split("/")];
  const resolved: string[] = [];
  for (const segment of combined) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved.join("/");
}

function transformImageUrl(
  src: string | undefined,
  markdownFilePath: string,
  getProxiedUrlSync: (url: string) => string,
  branch?: string,
): string | undefined {
  if (src === undefined || src === "") {
    return undefined;
  }
  const normalizedSrc = src.replace(/\\/g, "/");
  if (isBundledStaticAssetUrl(normalizedSrc)) {
    return normalizedSrc;
  }

  if (/^https?:\/\//u.test(normalizedSrc)) {
    try {
      if (!/(^|\.)github(?:usercontent)?\.com$/u.test(new URL(normalizedSrc).hostname)) {
        return normalizedSrc;
      }
    } catch {
      logger.warn("解析图片URL主机失败，按原逻辑处理");
    }
    return getProxiedUrlSync(normalizedSrc);
  }

  const fullPath = resolveRelativeRepoPath(markdownFilePath, normalizedSrc);
  const activeBranch = branch ?? GITHUB_REPO_BRANCH;

  if (isStaticDataMode()) {
    const resolved = staticDataProvider.resolveAssetUrl(fullPath, activeBranch);
    if (resolved !== null) {
      return resolved.storage === "bundled" || resolved.storage === "lfs"
        ? resolved.url
        : getProxiedUrlSync(resolved.url);
    }
  }

  const { repoOwner, repoName } = getGithubConfig();
  return getProxiedUrlSync(
    `https://raw.githubusercontent.com/${repoOwner}/${repoName}/${activeBranch}/${fullPath}`,
  );
}

export const ProxyUrlTransformer = {
  applyProxyToUrl,
  proxySources,
  transformImageUrl,
};
