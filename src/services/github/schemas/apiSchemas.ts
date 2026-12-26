import { z } from "zod";
import type { GitHubContent } from "@/types";

const GitHubContentItemSchema = z.object({
  name: z.string(),
  path: z.string(),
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

const GitHubContentsResponseSchema = z.union([
  GitHubContentItemSchema,
  z.array(GitHubContentItemSchema),
]);

type GitHubContentItem = z.infer<typeof GitHubContentItemSchema>;
export type GitHubContentsResponse = z.infer<typeof GitHubContentsResponseSchema>;

export function safeValidateGitHubContentsResponse(
  data: unknown,
): { success: true; data: GitHubContentsResponse } | { success: false; error: string } {
  const result = GitHubContentsResponseSchema.safeParse(data);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: result.error.message };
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

export function transformGitHubContentsResponse(
  apiResponse: GitHubContentsResponse,
): GitHubContent[] {
  return Array.isArray(apiResponse) ? apiResponse.map(transformItem) : [transformItem(apiResponse)];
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
