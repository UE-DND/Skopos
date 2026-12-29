import axios from "axios";

import { isStaticDataMode } from "@/config";
import type { GitHubContent } from "@/types";
import { hashStringSync } from "@/utils/crypto/hashUtils";
import { logger } from "@/utils/logging/logger";
import { createAbortError, isAbortError, throwIfAborted } from "@/utils/network/abort";
import {
  assertGitHubContentsPayload,
  createOfflineContentError,
  isOfflineEnvironment,
} from "@/utils/network/apiResponseGuards";

import { getStaticSnapshotId, staticDataProvider } from "../../providers";
import {
  filterAndNormalizeGitHubContents,
  safeValidateGitHubContentsResponse,
  transformGitHubContentsResponse,
} from "../../schemas/apiSchemas";
import { handleApiError } from "../apiError";
import { GITHUB_REPO_BRANCH, GITHUB_REPO_OWNER, GITHUB_REPO_NAME } from "../Config";
import {
  beginCacheWrite,
  ensureCacheInitialized,
  getCachedDirectoryContents,
  getCachedFileContent,
  storeDirectoryContents,
  storeFileContent,
} from "./cacheState";
import {
  consumeHydratedDirectory,
  consumeHydratedFile,
  INITIAL_CONTENT_EXCLUDE_FILES,
} from "./hydrationStore";
import { fetchTextWithStaticHybridFallback } from "./remoteFetch";
import { buildRepoFileContentApiUrl, buildServerApiUrlForGitHubResource } from "./serverApiUrls";

type ContentSource = "cache" | "hydration" | "network";

interface GetContentsOptions {
  branch?: string;
  archive?: boolean;
  forceRefresh?: boolean;
  onSource?: (source: ContentSource) => void;
}

function rethrowContentError(
  error: unknown,
  offlineAction: string,
  errorPrefix: string,
  target: string,
  preserveAxiosName = false,
): never {
  if (isAbortError(error)) {
    throw error instanceof DOMException && error.name === "AbortError"
      ? error
      : createAbortError("Request aborted");
  }
  if (isOfflineEnvironment()) {
    throw createOfflineContentError(offlineAction);
  }
  const cause = error instanceof Error ? error : new Error(String(error));
  logger.error(`${errorPrefix}: ${target}`, cause);
  const wrapped = new Error(`${errorPrefix}: ${cause.message}`, { cause });
  if (preserveAxiosName && cause.name === "AxiosError") {
    wrapped.name = "AxiosError";
  }
  throw wrapped;
}

export async function getContents(
  path: string,
  signal?: AbortSignal,
  options?: GetContentsOptions,
): Promise<GitHubContent[]> {
  throwIfAborted(signal);
  const branch = options?.branch ?? GITHUB_REPO_BRANCH;
  const cacheKey = `content:v3:${hashStringSync(JSON.stringify([GITHUB_REPO_OWNER, GITHUB_REPO_NAME, branch, path]))}`;
  const archive = options?.archive === true;
  const forceRefresh = options?.forceRefresh === true || archive;
  const staticMode = isStaticDataMode();

  const writer = staticMode || archive ? null : beginCacheWrite(cacheKey);
  try {
    if (staticMode) {
      const contents = await staticDataProvider.getContents(path, options?.branch, signal);
      throwIfAborted(signal);
      options?.onSource?.("network");
      return contents;
    }

    if (!archive) {
      await ensureCacheInitialized();
      throwIfAborted(signal);
    }
    if (!forceRefresh) {
      const cached = await getCachedDirectoryContents(cacheKey);
      throwIfAborted(signal);
      if (cached !== null) {
        options?.onSource?.("cache");
        return cached;
      }
      const hydrated = await consumeHydratedDirectory(path, branch, signal);
      throwIfAborted(signal);
      if (hydrated !== null) {
        if (writer?.claim()) {
          await storeDirectoryContents(cacheKey, hydrated);
        }
        options?.onSource?.("hydration");
        return hydrated;
      }
    }
    if (isOfflineEnvironment()) {
      throw createOfflineContentError("获取目录内容失败");
    }

    const query = new URLSearchParams({ action: "getContents", path, branch });
    const { data: rawData } = await axios.get<unknown>(
      `/api/github?${query.toString()}`,
      signal !== undefined ? { signal } : undefined,
    );

    throwIfAborted(signal);
    assertGitHubContentsPayload(rawData);
    // GitHub's Contents API can return at most 1,000 entries for a directory.
    if (archive && Array.isArray(rawData) && rawData.length >= 1000) {
      throw new Error("GitHub directory listing reached its entry limit");
    }

    const validation = safeValidateGitHubContentsResponse(rawData);
    if (!validation.success) {
      logger.error(`API响应验证失败: ${path}`, validation.error);
      throw new Error(`API响应格式错误: ${validation.error}`);
    }

    const contents = filterAndNormalizeGitHubContents(
      transformGitHubContentsResponse(validation.data),
      { excludeHidden: true, excludeFiles: INITIAL_CONTENT_EXCLUDE_FILES },
    );

    if (writer?.claim()) {
      await storeDirectoryContents(cacheKey, contents);
    }
    options?.onSource?.("network");
    return contents;
  } catch (error) {
    rethrowContentError(error, "获取目录内容失败", "获取内容失败", path, true);
  } finally {
    writer?.finish();
  }
}

export async function getFileContent(
  fileUrl: string,
  signal?: AbortSignal,
  target?: { branch: string; path: string; sha?: string },
): Promise<string> {
  throwIfAborted(signal);
  const branch = target?.branch ?? GITHUB_REPO_BRANCH;
  const staticMode = isStaticDataMode();
  const version = target?.sha === "" ? undefined : target?.sha;
  const fileKey =
    staticMode || target === undefined
      ? `file:${fileUrl}`
      : `file:v2:${hashStringSync(JSON.stringify([GITHUB_REPO_OWNER, GITHUB_REPO_NAME, branch, target.path, version ?? fileUrl]))}`;
  const writer = beginCacheWrite(fileKey);
  try {
    await ensureCacheInitialized();
    throwIfAborted(signal);
    const cacheKey = staticMode
      ? `file:static:${await getStaticSnapshotId(signal)}:${fileUrl}`
      : fileKey;
    const cached = await getCachedFileContent(cacheKey);
    throwIfAborted(signal);
    if (cached !== null) {
      return cached;
    }

    let content = staticMode ? null : consumeHydratedFile(fileUrl, branch, version, target?.path);
    if (staticMode) {
      content = await fetchTextWithStaticHybridFallback(fileUrl, signal);
    } else if (content === null) {
      if (isOfflineEnvironment()) {
        throw createOfflineContentError("获取文件内容失败");
      }
      const serverApiUrl =
        target === undefined
          ? buildServerApiUrlForGitHubResource(fileUrl, branch)
          : buildRepoFileContentApiUrl(target.path, branch);
      const response = await fetch(serverApiUrl, { signal: signal ?? null });
      if (response.status !== 200 || signal?.aborted === true) {
        void response.body?.cancel().catch(() => {});
        throwIfAborted(signal);
        throw handleApiError(response, serverApiUrl);
      }
      content = await response.text();
    }

    throwIfAborted(signal);
    if (writer.claim()) {
      await storeFileContent(cacheKey, content);
    }
    return content;
  } catch (error) {
    rethrowContentError(
      error,
      "获取文件内容失败",
      "获取文件内容失败",
      target?.path ?? fileUrl.split("?")[0] ?? "",
    );
  } finally {
    writer.finish();
  }
}
