import axios from "axios";
import { z } from "zod";
import { getGithubConfig, isStaticDataMode } from "@/config";
import { getHighlightRegex } from "@/utils/string/searchHighlight";
import { logger } from "@/utils/logging/logger";
import { createAbortError, isAbortError, throwIfAborted } from "@/utils/network/abort";
import { buildGitHubRawUrl, buildGitHubWebUrl } from "../../providers";
import { isRepoPath, normalizeFilePath } from "../content/pathUtils";
import { fileExtension, getSearchScope } from "./filters";

export interface CodeSearchOptions {
  keyword: string;
  branch: string;
  pathPrefix?: string;
  extensions?: string[];
  limit?: number;
  signal?: AbortSignal;
}

export interface CodeSearchResultItem {
  branch: string;
  path: string;
  name: string;
  extension?: string;
  snippet?: string;
  htmlUrl?: string;
  downloadUrl?: string;
  sha?: string;
}

const codeSearchSchema = z.object({
  status: z.literal("success"),
  data: z.object({
    totalCount: z.int().nonnegative().optional(),
    incompleteResults: z.boolean().optional(),
    items: z.array(
      z.object({
        path: z.string(),
        sha: z.string().optional(),
        textMatches: z.array(z.object({ fragment: z.string() })).optional(),
      }),
    ),
  }),
});

function searchSnippet(matches: { fragment: string }[] | undefined, pattern: RegExp | null) {
  const limit = 180;
  let fallback = "";
  let offset = 0;
  for (const { fragment } of matches ?? []) {
    const text = fragment.replace(/\s+/gu, " ").trim();
    const index = pattern === null ? -1 : text.search(pattern);
    if (index >= 0) {
      fallback = text;
      offset = index;
      break;
    }
    fallback ||= text;
  }
  if (fallback.length <= limit) {
    return fallback;
  }
  const start = Math.max(0, Math.min(offset - 40, fallback.length - limit));
  // Keep surrogate pairs intact at both edges of the excerpt.
  return fallback.slice(start, start + limit).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "");
}

export async function searchCodeWithApi(
  options: CodeSearchOptions,
): Promise<{ items: CodeSearchResultItem[]; incomplete: boolean }> {
  throwIfAborted(options.signal);
  const keyword = options.keyword.trim();
  if (isStaticDataMode() || keyword.length === 0) {
    return { items: [], incomplete: false };
  }

  const { repoOwner, repoName } = getGithubConfig();
  const params = new URLSearchParams({
    action: "searchCode",
    keyword,
    limit: String(options.limit ?? 100),
  });
  const { prefix, extensions } = getSearchScope(options.pathPrefix, options.extensions);
  if (prefix !== "") {
    params.set("pathPrefix", prefix.slice(0, -1));
  }
  if (extensions.size > 0) {
    params.set("extensions", [...extensions].join(","));
  }

  try {
    const { data: payload } = await axios.get<unknown>(
      `/api/github?${params.toString()}`,
      options.signal !== undefined ? { signal: options.signal } : undefined,
    );
    throwIfAborted(options.signal);
    if (!codeSearchSchema.validate(payload)) {
      throw new Error("Code Search 响应格式错误");
    }

    const safeBranch = options.branch.trim();
    const items: CodeSearchResultItem[] = [];
    const pattern = getHighlightRegex(keyword);
    let skippedInvalidPath = false;
    for (const item of payload.data.items) {
      const path = normalizeFilePath(item.path);
      if (!isRepoPath(path)) {
        skippedInvalidPath = true;
        continue;
      }
      if (!path.startsWith(prefix)) {
        continue;
      }
      const name = path.slice(path.lastIndexOf("/") + 1);
      const extension = fileExtension(name);
      if (extensions.size > 0 && !extensions.has(extension)) {
        continue;
      }
      const snippet = searchSnippet(item.textMatches, pattern);

      items.push({
        branch: safeBranch,
        path,
        name,
        ...(extension !== "" ? { extension } : {}),
        ...(item.sha !== undefined && item.sha !== "" ? { sha: item.sha } : {}),
        ...(snippet !== "" ? { snippet } : {}),
        htmlUrl: buildGitHubWebUrl(repoOwner, repoName, safeBranch, path, "blob"),
        downloadUrl: buildGitHubRawUrl(repoOwner, repoName, safeBranch, path),
      });
    }

    return {
      items,
      incomplete:
        skippedInvalidPath ||
        payload.data.incompleteResults === true ||
        (payload.data.totalCount ?? 0) > payload.data.items.length,
    };
  } catch (error) {
    throwIfAborted(options.signal);
    const cause = error instanceof Error ? error : new Error(String(error));
    if (isAbortError(cause)) {
      throw createAbortError("Request aborted");
    }
    logger.error("Code Search 搜索失败:", cause);
    throw new Error(`Code Search 搜索失败: ${cause.message}`, { cause });
  }
}
