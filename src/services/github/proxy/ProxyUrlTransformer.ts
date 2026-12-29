import { getGithubConfig, isStaticDataMode } from "@/config";
import { resolveRepoRelativePath } from "@/utils/routing/urlManager";
import {
  buildRepoFileContentApiUrl,
  buildServerApiUrlForGitHubResource,
} from "../core/content/serverApiUrls";
import { buildGitHubRawUrl, isBundledStaticAssetUrl, staticDataProvider } from "../providers";

interface ImageSource {
  url: string;
  proxy?: string;
}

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

function remoteSources(url: string, proxies: readonly string[]): ImageSource[] {
  return [...proxySources(url, proxies), { url }];
}

function imageSources(
  src: string,
  sourcePath: string,
  branch: string,
  proxies: readonly string[],
): ImageSource[] {
  const link = src.trim().replaceAll("\\", "/");
  const staticMode = isStaticDataMode();
  if (staticMode && isBundledStaticAssetUrl(link)) {
    return [{ url: link }];
  }
  if (/^(?:[a-z][\w+.-]*:|\/\/)/iu.test(link)) {
    const parsed = URL.parse(link.startsWith("//") ? `https:${link}` : link);
    if (
      parsed === null ||
      !/^https?:$/u.test(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      return [];
    }
    if (
      !parsed.hostname.endsWith(".githubusercontent.com") &&
      parsed.hostname !== "github.githubassets.com"
    ) {
      return [{ url: parsed.href }];
    }
    if (staticMode) {
      return remoteSources(parsed.href, proxies);
    }
    parsed.protocol = "https:";
    const hash = parsed.hash;
    parsed.hash = "";
    return [{ url: buildServerApiUrlForGitHubResource(parsed.href, branch) + hash }];
  }

  const split = link.search(/[?#]/u);
  const path = split === -1 ? link : link.slice(0, split);
  const suffix = link.slice(path.length);
  const fullPath = resolveRepoRelativePath(sourcePath, path);
  if (path === "" || !fullPath) {
    return [];
  }
  const hash = suffix.indexOf("#");
  const fragment = hash === -1 ? "" : suffix.slice(hash);
  if (!staticMode) {
    return [{ url: buildRepoFileContentApiUrl(fullPath, branch) + fragment }];
  }
  const asset = staticDataProvider.resolveAssetUrl(fullPath, branch);
  if (asset !== null) {
    // Signed queries must survive byte-for-byte, even if the document adds ?raw=true.
    const anchor = asset.url.indexOf("#");
    const base = anchor === -1 ? asset.url : asset.url.slice(0, anchor);
    const query = base.includes("?") ? "" : suffix.slice(0, suffix.length - fragment.length);
    const url = base + query + (fragment || asset.url.slice(base.length));
    return asset.storage === "remote" ? remoteSources(url, proxies) : [{ url }];
  }
  const { repoOwner, repoName } = getGithubConfig();
  return remoteSources(buildGitHubRawUrl(repoOwner, repoName, branch, fullPath) + suffix, proxies);
}

export const ProxyUrlTransformer = { applyProxyToUrl, proxySources, imageSources };
