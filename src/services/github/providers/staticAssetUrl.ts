import { getDataConfig } from "@/config";
import { buildAppPath } from "@/utils/routing/basePath";

export const encodeStaticPathSegments = (filePath: string): string =>
  filePath.replace(/^\/+/u, "").split("/").map(encodeURIComponent).join("/");

export const buildGitHubRawUrl = (owner: string, name: string, ref: string, path: string): string =>
  `https://raw.githubusercontent.com/${owner}/${name}/${encodeStaticPathSegments(ref)}/${encodeStaticPathSegments(path)}`;

export const buildGitHubWebUrl = (
  owner: string,
  name: string,
  branch: string,
  path: string,
  kind: "blob" | "tree" = "blob",
): string =>
  `https://github.com/${owner}/${name}/${kind}/${encodeStaticPathSegments(branch)}/${encodeStaticPathSegments(path)}`;

export const getStaticBaseAppPath = (): string =>
  buildAppPath(getDataConfig().staticBasePath).replace(/\/+$/u, "");

export function isBundledStaticAssetUrl(url: string): boolean {
  const trimmed = url.trim();
  const staticBase = getStaticBaseAppPath();
  if (trimmed === "" || staticBase === "") {
    return false;
  }
  const origin = typeof window === "undefined" ? undefined : window.location.origin;
  if (!trimmed.startsWith("/") && (origin === undefined || !/^https?:\/\//iu.test(trimmed))) {
    return false;
  }
  const base = origin ?? "https://localhost";
  const parsed = URL.parse(trimmed, base);
  return parsed?.origin === base && parsed.pathname.startsWith(`${staticBase}/`);
}
