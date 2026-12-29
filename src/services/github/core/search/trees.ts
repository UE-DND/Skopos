import axios from "axios";
import { z } from "zod";
import { isStaticDataMode } from "@/config";
import type { StaticFileStorage } from "@/types";
import { SmartCache } from "@/utils/cache/SmartCache";
import { createAbortError, isAbortError, throwIfAborted } from "@/utils/network/abort";
import { staticDataProvider } from "../../providers";
import { isRepoPath } from "../content/pathUtils";

export interface GitTreeItem {
  path?: string;
  type?: string;
  size?: number;
  url?: string;
  sha?: string;
  downloadUrl?: string | null;
  htmlUrl?: string;
  staticStorage?: StaticFileStorage;
}

export interface BranchTreeListing {
  tree: GitTreeItem[];
  truncated: boolean;
}

const treeSchema = z.object({
  tree: z.array(
    z.object({
      path: z.string().refine(isRepoPath),
      type: z.enum(["blob", "tree", "commit"]),
      size: z.int().nonnegative().exactOptional(),
      sha: z.string().exactOptional(),
      url: z.string().exactOptional(),
    }),
  ),
  truncated: z.boolean().exactOptional(),
});

const createBranchTreeCache = () => ({
  results: new SmartCache<string, BranchTreeListing>({
    maxSize: 24,
    ttl: 5 * 60 * 1000,
    // A branch-name fallback must expire even during continuous searches.
    ttlMode: "creation",
    cleanupThreshold: 0.75,
    cleanupRatio: 0.25,
  }),
  inFlight: new Map<string, Promise<BranchTreeListing | null>>(),
});

let branchTreeCache = createBranchTreeCache();

export async function resolveBranchHeadSha(
  branch: string,
  signal?: AbortSignal,
): Promise<string | null> {
  throwIfAborted(signal);
  const query = new URLSearchParams({ action: "getGitRef", ref: `heads/${branch}` });
  const { data } = await axios.get<{ object?: { sha?: unknown } } | null>(
    `/api/github?${query.toString()}`,
    signal !== undefined ? { signal } : undefined,
  );
  throwIfAborted(signal);
  const sha = data?.object?.sha;
  return typeof sha === "string" && /^[a-f0-9]{40}$/iu.test(sha) ? sha : null;
}

export function clearBranchTreeCache(): void {
  // Requests already running keep writing to the cache they started with.
  branchTreeCache = createBranchTreeCache();
}

export async function getBranchTreeListing(
  branch: string,
  signal?: AbortSignal,
): Promise<BranchTreeListing | null> {
  throwIfAborted(signal);
  const normalizedBranch = branch.trim();
  if (normalizedBranch === "") {
    return null;
  }

  if (isStaticDataMode()) {
    const tree = await staticDataProvider.getBranchTree(normalizedBranch, signal);
    throwIfAborted(signal);
    return tree === null ? null : { tree, truncated: false };
  }

  const { results, inFlight } = branchTreeCache;
  let branchHeadSha: string | null = null;
  try {
    branchHeadSha = await resolveBranchHeadSha(normalizedBranch, signal);
  } catch (error) {
    if (isAbortError(error)) {
      throw createAbortError("Request aborted");
    }
    // Fall back to branch-name caching when ref lookup fails.
  }

  throwIfAborted(signal);
  const cacheKey = branchHeadSha !== null ? `sha:${branchHeadSha}` : `branch:${normalizedBranch}`;
  const cached = results.get(cacheKey);
  if (cached !== null) {
    return cached;
  }

  if (signal === undefined) {
    const existing = inFlight.get(cacheKey);
    if (existing !== undefined) {
      return existing;
    }
  }

  const query = new URLSearchParams({
    action: "getTree",
    branch: branchHeadSha ?? normalizedBranch,
    recursive: "1",
  });
  const request = axios
    .get<unknown>(`/api/github?${query.toString()}`, signal !== undefined ? { signal } : undefined)
    .then(({ data }) => {
      throwIfAborted(signal);
      const result = treeSchema.safeParse(data);
      if (!result.success) {
        return null;
      }
      const listing = { tree: result.data.tree, truncated: result.data.truncated === true };
      results.set(cacheKey, listing);
      return listing;
    })
    .catch((error: unknown) => {
      throwIfAborted(signal);
      if (isAbortError(error)) {
        throw createAbortError("Request aborted");
      }
      throw error;
    });

  if (signal !== undefined) {
    return request;
  }
  const shared = request.finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, shared);
  return shared;
}

export async function getBranchTree(
  branch: string,
  signal?: AbortSignal,
): Promise<GitTreeItem[] | null> {
  return (await getBranchTreeListing(branch, signal))?.tree ?? null;
}
