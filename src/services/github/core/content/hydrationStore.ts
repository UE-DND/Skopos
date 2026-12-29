import type {
  GitHubContent,
  InitialContentFileEntry,
  InitialContentHydrationPayload,
} from "@/types";
import { logger } from "@/utils/logging/logger";
import { isAbortError, throwIfAborted } from "@/utils/network/abort";
import { filterAndNormalizeGitHubContents } from "../../schemas/apiSchemas";
import { loadInitialContentPayload } from "./initialContentLoader";
import { normalizeDirectoryPath, normalizeFilePath } from "./pathUtils";

export const INITIAL_CONTENT_EXCLUDE_FILES = [".gitkeep", "Thumbs.db", ".DS_Store"] as const;
const PRELOAD_TIMEOUT_MS = 800;

let pendingPreload: { branch: string; controller: AbortController; task: Promise<void> } | null =
  null;
const directories = new Map<string, GitHubContent[]>();
const files = new Map<string, InitialContentFileEntry>();
let meta: { branch: string; repoOwner: string; repoName: string } | null = null;

export function prepareInitialContent(branch: string): void {
  if (pendingPreload !== null) {
    return;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PRELOAD_TIMEOUT_MS);
  const task = loadInitialContentPayload(controller.signal)
    .then((payload) => {
      if (!controller.signal.aborted) {
        hydrateInitialContent(payload);
      }
    })
    .catch((error: unknown) => {
      if (!isAbortError(error)) {
        logger.warn("ContentHydration: 首屏预载失败", error);
      }
    })
    .finally(() => {
      clearTimeout(timeout);
      if (pendingPreload?.controller === controller) {
        pendingPreload = null;
      }
    });
  pendingPreload = { branch, controller, task };
}

export function clearInitialContent(): void {
  pendingPreload?.controller.abort();
  pendingPreload = null;
  hydrateInitialContent(null);
}

function decodeInitialFileContent(entry: InitialContentFileEntry): string | null {
  if (entry.encoding !== "base64") {
    return entry.content;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(entry.content), (c) => c.charCodeAt(0)),
    );
  } catch (error) {
    if (
      !(
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "InvalidCharacterError")
      )
    ) {
      throw error;
    }
    logger.warn("ContentHydration: Base64 解码失败，已跳过条目", entry.path, error);
    return null;
  }
}

export async function consumeHydratedDirectory(
  path: string,
  branch: string,
  signal?: AbortSignal,
): Promise<GitHubContent[] | null> {
  const key = normalizeDirectoryPath(path);
  if (key === "/" && pendingPreload?.branch === branch) {
    throwIfAborted(signal);
    if (signal === undefined) {
      await pendingPreload.task;
    } else {
      // A cancelled navigation must not consume or abort another caller's preload.
      const cancelled = Promise.withResolvers<void>();
      const onAbort = () => cancelled.resolve();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await Promise.race([pendingPreload.task, cancelled.promise]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }
  throwIfAborted(signal);
  if (meta?.branch !== branch) {
    return null;
  }
  const contents = directories.get(key);
  directories.delete(key);
  return contents ?? null;
}

function rawFilePath(url: URL, repoOwner: string, repoName: string, branch: string): string | null {
  if (
    url.origin !== "https://raw.githubusercontent.com" &&
    url.origin !== "http://raw.githubusercontent.com"
  ) {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(1));
  } catch (error) {
    if (error instanceof URIError) {
      return null;
    }
    throw error;
  }

  const prefix = `${repoOwner}/${repoName}/`;
  if (
    path.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase() ||
    !path.startsWith(`${branch}/`, prefix.length)
  ) {
    return null;
  }
  return path.slice(prefix.length + branch.length + 1);
}

export function consumeHydratedFile(
  fileUrl: string,
  branch: string,
  sha?: string,
  targetPath?: string,
): string | null {
  if (meta?.branch !== branch || files.size === 0) {
    return null;
  }
  // A renamed repository may have a different canonical name in GitHub's download URL.
  const url = URL.parse(fileUrl.replace(/^\/github-raw\//u, "https://raw.githubusercontent.com/"));
  if (url === null) {
    return null;
  }
  const rawPath = rawFilePath(url, meta.repoOwner, meta.repoName, branch);
  const key = targetPath ?? rawPath;
  if (key === null) {
    return null;
  }
  const entry = files.get(key);
  if (
    entry === undefined ||
    (rawPath !== key && (sha === undefined || entry.downloadUrl !== fileUrl))
  ) {
    return null;
  }
  const version = sha ?? url.searchParams.get("v");
  if (version !== null && version !== entry.sha) {
    return null;
  }
  files.delete(key);
  return decodeInitialFileContent(entry);
}

export function hydrateInitialContent(
  payload: InitialContentHydrationPayload | null | undefined,
): void {
  directories.clear();
  files.clear();
  meta = null;
  if (payload === undefined || payload === null) {
    return;
  }

  const { branch, repo } = payload;
  const allowReadmeHydration = payload.metadata?.["allowReadmeHydration"] === true;
  meta = { branch, repoOwner: repo.owner, repoName: repo.name };

  for (const directory of payload.directories) {
    directories.set(
      normalizeDirectoryPath(directory.path),
      filterAndNormalizeGitHubContents(directory.contents, {
        excludeHidden: true,
        excludeFiles: INITIAL_CONTENT_EXCLUDE_FILES,
      }),
    );
  }

  for (const file of payload.files) {
    const normalizedPath = normalizeFilePath(file.path);
    const isReadme = normalizedPath
      .slice(normalizedPath.lastIndexOf("/") + 1)
      .toLowerCase()
      .includes("readme");
    if (normalizedPath !== "" && (allowReadmeHydration || !isReadme)) {
      files.set(normalizedPath, file);
    }
  }
}
