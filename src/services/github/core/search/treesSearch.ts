import type { GitHubContent } from "@/types";
import { throwIfAborted } from "@/utils/network/abort";
import { buildGitHubRawUrl, buildGitHubWebUrl } from "../../providers";
import { GITHUB_REPO_NAME, GITHUB_REPO_OWNER } from "../Config";
import { fileExtension, getSearchScope } from "./filters";
import { getBranchTreeListing } from "./trees";

type FileTypeFilter = string | string[] | undefined;

export async function searchBranchWithTreesApi(
  searchTerm: string,
  branch: string,
  pathPrefix = "",
  fileTypeFilter?: FileTypeFilter,
  signal?: AbortSignal,
): Promise<{ items: GitHubContent[]; truncated: boolean }> {
  throwIfAborted(signal);

  const normalizedTerm = searchTerm.trim().toLowerCase();
  if (normalizedTerm === "") {
    return { items: [], truncated: false };
  }
  const listing = await getBranchTreeListing(branch, signal);
  throwIfAborted(signal);
  if (listing === null) {
    throw new Error("Branch tree unavailable");
  }

  const { prefix, extensions } = getSearchScope(pathPrefix, fileTypeFilter);
  const items: GitHubContent[] = [];
  for (const item of listing.tree) {
    const itemPath = item.path;
    if (item.type !== "blob" || itemPath === undefined || !itemPath.startsWith(prefix)) {
      continue;
    }
    if (!itemPath.toLowerCase().includes(normalizedTerm)) {
      continue;
    }
    const fileName = itemPath.slice(itemPath.lastIndexOf("/") + 1);
    if (extensions.size > 0 && !extensions.has(fileExtension(fileName))) {
      continue;
    }

    items.push({
      name: fileName,
      path: itemPath,
      type: "file",
      sha: item.sha ?? "",
      url: item.url ?? "",
      html_url:
        item.htmlUrl ?? buildGitHubWebUrl(GITHUB_REPO_OWNER, GITHUB_REPO_NAME, branch, itemPath),
      download_url:
        item.downloadUrl !== undefined
          ? item.downloadUrl
          : buildGitHubRawUrl(GITHUB_REPO_OWNER, GITHUB_REPO_NAME, branch, itemPath),
      ...(item.staticStorage !== undefined ? { staticStorage: item.staticStorage } : {}),
      ...(item.size !== undefined ? { size: item.size } : {}),
    });
  }

  return { items, truncated: listing.truncated };
}
