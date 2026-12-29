import { getDataConfig } from "@/config";
import type {
  GitHubContent,
  StaticBranchTreePayload,
  StaticFileStorage,
  StaticRepoManifest,
  StaticTreeEntry,
} from "@/types";
import { throwIfAborted } from "@/utils/network/abort";
import { buildAbsoluteAppUrl, buildAppPath } from "@/utils/routing/basePath";

import { INITIAL_CONTENT_EXCLUDE_FILES } from "../core/content/hydrationStore";
import { normalizeFilePath } from "../core/content/pathUtils";
import type { GitTreeItem } from "../core/search/trees";
import { buildGitHubRawUrl, buildGitHubWebUrl, encodeStaticPathSegments } from "./staticAssetUrl";

export interface RepoMetadata {
  repoOwner: string;
  repoName: string;
  repoBranch: string;
}

export interface ResolvedAssetLocation {
  url: string;
  storage: StaticFileStorage;
}

interface BranchIndex {
  branch: string;
  directoryMap: Map<string, GitHubContent[]>;
  fileMap: Map<string, ResolvedAssetLocation>;
  gitTreeItems: GitTreeItem[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStorage = (v: unknown): v is StaticFileStorage =>
  v === "bundled" || v === "remote" || v === "lfs";

const isName = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "" && v !== "." && v !== ".." && !/[\\/?#\0]/u.test(v);

function isSnapshotPath(value: unknown, section: "branches" | "files"): boolean {
  if (
    typeof value !== "string" ||
    !value.startsWith(`${getDataConfig().staticBasePath}/${section}/`)
  ) {
    return false;
  }
  // Tree paths are URL paths, whereas file names are encoded only at download time.
  if (section === "branches" && /[?#%\s]/u.test(value)) {
    return false;
  }
  return (
    !/[\\\0]/u.test(value) &&
    value
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const isStaticRepoManifest = (v: unknown): v is StaticRepoManifest =>
  isRecord(v) &&
  v["version"] === 1 &&
  typeof v["generatedAt"] === "string" &&
  typeof v["maxFileSize"] === "number" &&
  Number.isSafeInteger(v["maxFileSize"]) &&
  v["maxFileSize"] >= 0 &&
  isRecord(v["repo"]) &&
  isName(v["repo"]["owner"]) &&
  isName(v["repo"]["name"]) &&
  typeof v["repo"]["defaultBranch"] === "string" &&
  v["repo"]["defaultBranch"].trim() !== "" &&
  isRecord(v["branches"]) &&
  Object.hasOwn(v["branches"], v["repo"]["defaultBranch"]) &&
  Object.values(v["branches"]).every(
    (e) =>
      isRecord(e) &&
      isName(e["branchKey"]) &&
      isSnapshotPath(e["treePath"], "branches") &&
      (e["commitSha"] === undefined || typeof e["commitSha"] === "string"),
  );

function isHttpsUrl(value: unknown): boolean {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.protocol === "https:" && url.username === "" && url.password === "";
}

const isStaticTreeEntry = (v: unknown): v is StaticTreeEntry =>
  isRecord(v) &&
  typeof v["name"] === "string" &&
  typeof v["path"] === "string" &&
  (v["type"] === "file" || v["type"] === "dir") &&
  typeof v["sha"] === "string" &&
  (v["storage"] === undefined || isStorage(v["storage"])) &&
  (v["downloadPath"] === undefined || isSnapshotPath(v["downloadPath"], "files")) &&
  (v["size"] === undefined ||
    (typeof v["size"] === "number" && Number.isSafeInteger(v["size"]) && v["size"] >= 0)) &&
  (v["htmlUrl"] === undefined || isHttpsUrl(v["htmlUrl"])) &&
  (v["remoteUrl"] === undefined || isHttpsUrl(v["remoteUrl"]));

const isStaticBranchTreePayload = (v: unknown): v is StaticBranchTreePayload =>
  isRecord(v) &&
  v["version"] === 1 &&
  typeof v["generatedAt"] === "string" &&
  typeof v["branch"] === "string" &&
  typeof v["branchKey"] === "string" &&
  (v["commitSha"] === undefined || typeof v["commitSha"] === "string") &&
  Array.isArray(v["entries"]) &&
  v["entries"].every(isStaticTreeEntry);

function resolveEntryDownloadUrl(
  entry: StaticTreeEntry,
  cleanPath: string,
  manifest: StaticRepoManifest,
  branch: string,
  commitSha?: string,
): ResolvedAssetLocation {
  if (
    entry.downloadPath !== undefined &&
    (entry.storage === undefined || entry.storage === "bundled")
  ) {
    return {
      url: buildAppPath(encodeStaticPathSegments(entry.downloadPath)),
      storage: "bundled",
    };
  }
  const ref = commitSha !== undefined && commitSha.trim() !== "" ? commitSha.trim() : branch;
  return {
    url:
      entry.remoteUrl?.trim() ??
      buildGitHubRawUrl(manifest.repo.owner, manifest.repo.name, ref, cleanPath),
    storage: entry.storage === "lfs" ? "lfs" : "remote",
  };
}

function buildBranchIndex(
  payload: StaticBranchTreePayload,
  manifest: StaticRepoManifest,
): BranchIndex {
  const directoryMap = new Map<string, GitHubContent[]>([["", []]]);
  const fileMap = new Map<string, ResolvedAssetLocation>();
  const gitTreeItems: GitTreeItem[] = [];
  const { owner, name } = manifest.repo;

  // Declare directories first. A child may precede its parent in the snapshot.
  for (const entry of payload.entries) {
    if (entry.type === "dir") {
      if (directoryMap.has(entry.path)) {
        throw new Error(`静态分支索引格式无效: ${payload.branch}`);
      }
      directoryMap.set(entry.path, []);
    }
  }
  const excluded = new Set<string>(INITIAL_CONTENT_EXCLUDE_FILES);
  for (const entry of payload.entries) {
    const cleanPath = entry.path;
    const slash = cleanPath.lastIndexOf("/");
    const parent = directoryMap.get(slash === -1 ? "" : cleanPath.slice(0, slash));
    if (
      parent === undefined ||
      cleanPath.slice(slash + 1) !== entry.name ||
      entry.name === "" ||
      entry.name === "." ||
      entry.name === ".." ||
      /[\\\0]/u.test(entry.name) ||
      cleanPath.startsWith("/") ||
      (entry.type === "file" && (directoryMap.has(cleanPath) || fileMap.has(cleanPath)))
    ) {
      throw new Error(`静态分支索引格式无效: ${payload.branch}`);
    }
    if (entry.type === "file" && excluded.has(entry.name)) {
      continue;
    }
    const htmlUrl =
      entry.htmlUrl ??
      buildGitHubWebUrl(
        owner,
        name,
        payload.branch,
        cleanPath,
        entry.type === "dir" ? "tree" : "blob",
      );

    if (entry.type === "dir") {
      parent.push({
        name: entry.name,
        path: cleanPath,
        type: "dir",
        sha: entry.sha,
        download_url: null,
        html_url: htmlUrl,
      });
      gitTreeItems.push({ path: cleanPath, type: "tree", sha: entry.sha, htmlUrl });
      continue;
    }

    const location = resolveEntryDownloadUrl(
      entry,
      cleanPath,
      manifest,
      payload.branch,
      payload.commitSha,
    );
    const { url: downloadUrl, storage } = location;
    const sizeField = entry.size !== undefined ? { size: entry.size } : {};
    const fileItem: GitHubContent = {
      name: entry.name,
      path: cleanPath,
      type: "file",
      sha: entry.sha,
      download_url: downloadUrl,
      staticStorage: storage,
      html_url: htmlUrl,
      ...sizeField,
    };
    parent.push(fileItem);
    fileMap.set(cleanPath, location);
    gitTreeItems.push({
      path: cleanPath,
      type: "blob",
      sha: entry.sha,
      downloadUrl,
      htmlUrl,
      staticStorage: storage,
      ...sizeField,
    });
  }

  return { branch: payload.branch, directoryMap, fileMap, gitTreeItems };
}

interface CacheSlot<T> {
  value: T | null;
  inFlight: Promise<T> | null;
}

function createSnapshotCache() {
  return {
    manifest: { value: null, inFlight: null } as CacheSlot<StaticRepoManifest>,
    branchIndex: { value: null, inFlight: null } as CacheSlot<BranchIndex>,
  };
}

let snapshotCache = createSnapshotCache();

async function fetchJson(
  url: string,
  signal?: AbortSignal,
  cache?: RequestCache,
): Promise<unknown> {
  const res = await fetch(url, {
    method: "GET",
    ...(signal !== undefined ? { signal } : {}),
    ...(cache !== undefined ? { cache } : {}),
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  const data: unknown = await res.json();
  throwIfAborted(signal);
  return data;
}

function loadCachedOnce<T>(
  slot: CacheSlot<T>,
  loader: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  if (slot.value !== null) {
    return Promise.resolve(slot.value);
  }
  if (signal === undefined && slot.inFlight !== null) {
    return slot.inFlight;
  }
  const task = loader().then((result) => {
    throwIfAborted(signal);
    slot.value ??= result;
    return slot.value;
  });
  if (signal === undefined) {
    slot.inFlight = task.finally(() => {
      slot.inFlight = null;
    });
    return slot.inFlight;
  }
  return task;
}

function getManifest(
  cache: ReturnType<typeof createSnapshotCache>,
  signal?: AbortSignal,
): Promise<StaticRepoManifest> {
  return loadCachedOnce(
    cache.manifest,
    async () => {
      const data = await fetchJson(
        buildAbsoluteAppUrl(`${getDataConfig().staticBasePath}/manifest.json`),
        signal,
        "no-cache",
      );
      if (!isStaticRepoManifest(data)) {
        throw new Error("静态仓库清单 manifest.json 格式无效");
      }
      return data;
    },
    signal,
  );
}

function loadBranchIndex(
  cache: ReturnType<typeof createSnapshotCache>,
  manifest: StaticRepoManifest,
  signal?: AbortSignal,
): Promise<BranchIndex> {
  return loadCachedOnce(
    cache.branchIndex,
    async () => {
      const branch = manifest.repo.defaultBranch;
      const branchEntry = Object.hasOwn(manifest.branches, branch)
        ? manifest.branches[branch]
        : undefined;
      if (branchEntry === undefined) {
        throw new Error(`静态快照未包含分支: ${branch}`);
      }
      const rawTree = await fetchJson(buildAbsoluteAppUrl(branchEntry.treePath), signal);
      if (!isStaticBranchTreePayload(rawTree)) {
        throw new Error(`静态分支索引格式无效: ${branch}`);
      }
      if (
        rawTree.version !== manifest.version ||
        rawTree.generatedAt !== manifest.generatedAt ||
        rawTree.branch !== branch ||
        rawTree.branchKey !== branchEntry.branchKey ||
        rawTree.commitSha !== branchEntry.commitSha
      ) {
        throw new Error(`静态分支索引与快照清单不匹配: ${branch}`);
      }
      return buildBranchIndex(rawTree, manifest);
    },
    signal,
  );
}

export async function getStaticSnapshotId(signal?: AbortSignal): Promise<string> {
  const m = await getManifest(snapshotCache, signal);
  const branch = m.branches[m.repo.defaultBranch];
  return JSON.stringify([
    m.version,
    m.generatedAt,
    m.repo.owner,
    m.repo.name,
    m.repo.defaultBranch,
    branch?.treePath,
    branch?.commitSha,
  ]);
}

export function clearStaticDataProviderCache(): void {
  // New requests use a new cache even if an earlier manifest or tree fetch is still running.
  snapshotCache = createSnapshotCache();
}

export const staticDataProvider = {
  async getRepoInfo(signal?: AbortSignal): Promise<RepoMetadata> {
    const { repo } = await getManifest(snapshotCache, signal);
    return { repoOwner: repo.owner, repoName: repo.name, repoBranch: repo.defaultBranch };
  },

  async getContents(path: string, branch?: string, signal?: AbortSignal): Promise<GitHubContent[]> {
    const cache = snapshotCache;
    const manifest = await getManifest(cache, signal);
    const requested = branch?.trim() ?? "";
    if (requested !== "" && requested !== manifest.repo.defaultBranch) {
      throw new Error(`静态快照只提供默认分支: ${manifest.repo.defaultBranch}`);
    }
    const index = await loadBranchIndex(cache, manifest, signal);
    const lookupDir = path.replace(/^\/+|\/+$/u, "").replace(/\/+/gu, "/");
    const items = index.directoryMap.get(lookupDir);
    if (items === undefined) {
      throw new Error(`目录不存在: ${lookupDir}`);
    }
    return items.slice();
  },

  async getBranchTree(branch: string, signal?: AbortSignal): Promise<GitTreeItem[] | null> {
    const trimmed = branch.trim();
    if (trimmed === "") {
      return null;
    }
    const cache = snapshotCache;
    const manifest = await getManifest(cache, signal);
    if (trimmed !== manifest.repo.defaultBranch) {
      return null;
    }
    return (await loadBranchIndex(cache, manifest, signal)).gitTreeItems;
  },

  resolveAssetUrl(repoRelativePath: string, branch: string): ResolvedAssetLocation | null {
    const index = snapshotCache.branchIndex.value;
    const requested = branch.trim();
    if (index === null || (requested !== "" && requested !== index.branch)) {
      return null;
    }
    const entry = index.fileMap.get(normalizeFilePath(repoRelativePath).replace(/\/+$/u, ""));
    return entry === undefined ? null : { ...entry };
  },

  clearCache: clearStaticDataProviderCache,
};
