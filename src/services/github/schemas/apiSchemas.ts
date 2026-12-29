import { z } from "zod";
import type { GitHubContent } from "@/types";

import { isRepoPath, normalizeDirectoryPath } from "../core/content/pathUtils";

const GitHubContentItemSchema = z.object({
  name: z
    .string()
    .min(1)
    .refine((name) => !name.includes("/")),
  path: z.string().refine(isRepoPath),
  sha: z.string(),
  size: z.int().nonnegative().exactOptional(),
  url: z.string(),
  html_url: z.string().nullable(),
  git_url: z.string().nullable(),
  download_url: z.string().nullable(),
  type: z.enum(["file", "dir"]),
  _links: z
    .object({ self: z.string(), git: z.string().nullable(), html: z.string().nullable() })
    .optional(),
});

export const CachedDirectorySchema = z.array(
  z.object({
    ...GitHubContentItemSchema.shape,
    html_url: z.string().exactOptional(),
    git_url: z.string().exactOptional(),
    url: z.string().exactOptional(),
  }),
);

const GitHubContentsResponseSchema = z.array(GitHubContentItemSchema);

type GitHubContentItem = z.infer<typeof GitHubContentItemSchema>;

export function safeValidateGitHubContentsResponse(
  data: unknown,
  directory: string,
): { success: true; data: GitHubContent[] } | { success: false; error: string } {
  const result = GitHubContentsResponseSchema.safeParse(data);
  if (!result.success) {
    return { success: false, error: result.error.message };
  }
  const normalized = normalizeDirectoryPath(directory);
  const prefix = normalized === "/" ? "" : normalized + "/";
  const names = new Set<string>();
  for (const item of result.data) {
    if (item.path !== prefix + item.name || names.has(item.name)) {
      return { success: false, error: "Invalid or duplicate directory entry" };
    }
    names.add(item.name);
  }
  return { success: true, data: result.data.map(transformItem) };
}

function transformItem({
  _links: _ignored,
  html_url,
  git_url,
  ...rest
}: GitHubContentItem): GitHubContent {
  return {
    ...rest,
    ...(html_url !== null ? { html_url } : {}),
    ...(git_url !== null ? { git_url } : {}),
  };
}

export function filterAndNormalizeGitHubContents(
  contents: GitHubContent[],
  {
    excludeHidden = true,
    excludeFiles = [],
  }: { excludeHidden?: boolean; excludeFiles?: readonly string[] } = {},
): GitHubContent[] {
  return contents.filter(
    (item) =>
      (!excludeHidden || !item.name.startsWith(".")) &&
      (excludeFiles.length === 0 || !excludeFiles.includes(item.name)),
  );
}
