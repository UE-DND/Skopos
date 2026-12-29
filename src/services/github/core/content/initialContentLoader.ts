import { z } from "zod";
import { getGithubConfig } from "@/config";
import type { InitialContentHydrationPayload } from "@/types";
import { logger } from "@/utils/logging/logger";
import { isAbortError, throwIfAborted } from "@/utils/network/abort";
import { assertGitHubContentsPayload } from "@/utils/network/apiResponseGuards";
import { buildAbsoluteAppUrl } from "@/utils/routing/basePath";
import { safeValidateGitHubContentsResponse } from "../../schemas/apiSchemas";
import { isRepoPath, normalizeDirectoryPath, normalizeFilePath } from "./pathUtils";

const header = {
  version: z.literal(1),
  generatedAt: z.string().min(1),
  repo: z.object({ owner: z.string(), name: z.string() }),
};

const manifestSchema = z.object({
  ...header,
  branches: z.record(z.string(), z.object({ payloadPath: z.string() })),
});

const payloadSchema = z.object({
  ...header,
  branch: z.string(),
  directories: z.array(z.object({ path: z.string(), contents: z.array(z.unknown()) })),
  files: z.array(
    z.object({
      path: z.string(),
      content: z.string(),
      encoding: z.enum(["utf-8", "base64"]).exactOptional(),
      sha: z.string().exactOptional(),
      downloadUrl: z.string().nullable().exactOptional(),
    }),
  ),
  metadata: z.record(z.string(), z.unknown()).exactOptional(),
});

async function fetchInitialJson(path: string, signal?: AbortSignal): Promise<unknown> {
  throwIfAborted(signal);
  try {
    const response = await fetch(buildAbsoluteAppUrl(path), {
      method: "GET",
      signal: signal ?? null,
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throwIfAborted(signal);
      logger.debug(`[InitialContent] Skipping ${path}: HTTP ${response.status}`);
      return null;
    }
    const data: unknown = await response.json();
    throwIfAborted(signal);
    return data;
  } catch (error) {
    throwIfAborted(signal);
    if (isAbortError(error)) {
      throw error;
    }
    if (error instanceof TypeError || error instanceof SyntaxError) {
      logger.warn(`[InitialContent] Failed to read ${path}`, error);
      return null;
    }
    throw error;
  }
}

export async function loadInitialContentPayload(
  signal?: AbortSignal,
): Promise<InitialContentHydrationPayload | null> {
  const { repoOwner, repoName, repoBranch } = getGithubConfig();
  const matchesRepo = (repo: { owner: string; name: string }): boolean =>
    repo.owner.toLowerCase() === repoOwner.toLowerCase() &&
    repo.name.toLowerCase() === repoName.toLowerCase();

  const manifest = await fetchInitialJson("/initial-content/manifest.json", signal);
  if (
    !manifestSchema.validate(manifest) ||
    !matchesRepo(manifest.repo) ||
    !Object.hasOwn(manifest.branches, repoBranch)
  ) {
    return null;
  }
  const entry = manifest.branches[repoBranch];
  if (entry === undefined || !/^\/initial-content\/[^/\\?#]+\.json$/u.test(entry.payloadPath)) {
    return null;
  }
  const payload = await fetchInitialJson(entry.payloadPath, signal);
  if (
    !payloadSchema.validate(payload) ||
    payload.generatedAt !== manifest.generatedAt ||
    payload.branch !== repoBranch ||
    !matchesRepo(payload.repo)
  ) {
    return null;
  }

  const directories: InitialContentHydrationPayload["directories"] = [];
  const paths = new Set<string>();
  const listedFiles = new Map<string, string>();
  for (const { path, contents } of payload.directories) {
    const key = normalizeDirectoryPath(path);
    if ((key !== "/" && !isRepoPath(key)) || paths.has(key) || listedFiles.has(key)) {
      return null;
    }
    paths.add(key);
    assertGitHubContentsPayload(contents);
    const result = safeValidateGitHubContentsResponse(contents, path);
    if (!result.success) {
      return null;
    }
    for (const item of result.data) {
      if (item.type === "file") {
        if (paths.has(item.path)) {
          return null;
        }
        listedFiles.set(item.path, item.sha);
      }
    }
    directories.push({ path, contents: result.data });
  }
  for (const file of payload.files) {
    const key = normalizeFilePath(file.path);
    if (!isRepoPath(key) || paths.has(key)) {
      return null;
    }
    const parent = key.substring(0, key.lastIndexOf("/")) || "/";
    if (paths.has(parent) && (!listedFiles.has(key) || listedFiles.get(key) !== file.sha)) {
      return null;
    }
    paths.add(key);
  }
  return { ...payload, directories };
}
