import { useEffect, useState } from "react";
import { getDataConfig, isStaticDataMode } from "@/config";
import { GitHub } from "@/services/github";
import { PreviewSizeLimitError } from "@/services/github/core/content/service";
import { buildRepoFileContentApiUrl } from "@/services/github/core/content/serverApiUrls";
import type { GitHubContent, PreviewState } from "@/types";
import { getPreviewType } from "@/utils/files/fileHelpers";

const EMPTY_PREVIEW: PreviewState = {
  previewContent: null,
  previewIssue: null,
  previewingItem: null,
  loadingPreview: false,
  previewType: null,
  imagePreviewUrl: null,
  previewingImageItem: null,
};

export function useFilePreview(
  item: GitHubContent | undefined,
  branch: string,
  retry = 0,
): PreviewState {
  const [loaded, setLoaded] = useState<{
    key: string;
    content: string | null;
    issue: PreviewState["previewIssue"];
  } | null>(null);
  const detectedType = item?.type === "file" ? getPreviewType(item.name) : null;
  const type = item?.staticStorage === "lfs" && detectedType !== "pdf" ? null : detectedType;
  const path = item?.path;
  const downloadUrl = item?.download_url;
  const size = item?.size;
  const sha = item?.sha ?? "";
  const blocked = !downloadUrl
    ? "missingLink"
    : size !== undefined && size > getDataConfig().maxTextPreviewBytes
      ? "tooLarge"
      : null;
  const textKey =
    blocked === null && (type === "markdown" || type === "text")
      ? JSON.stringify([branch, path, sha, downloadUrl, size, retry])
      : null;

  useEffect(() => {
    if (textKey === null || path === undefined || !downloadUrl) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const content = await GitHub.Content.getFileContent(downloadUrl, controller.signal, {
          branch,
          path,
          sha,
        });
        if (!controller.signal.aborted) {
          setLoaded({ key: textKey, content, issue: null });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoaded({
            key: textKey,
            content: null,
            issue: error instanceof PreviewSizeLimitError ? "tooLarge" : "failed",
          });
        }
      }
    })();

    return () => controller.abort();
  }, [branch, downloadUrl, path, sha, textKey]);

  if (item?.type !== "file") {
    return EMPTY_PREVIEW;
  }
  if (type === "image" && downloadUrl) {
    const imagePreviewUrl = isStaticDataMode()
      ? (GitHub.Proxy.getImageSources(downloadUrl, item.path, branch)[0]?.url ?? downloadUrl)
      : buildRepoFileContentApiUrl(item.path, branch);
    return { ...EMPTY_PREVIEW, previewingImageItem: item, imagePreviewUrl };
  }
  if (type === "markdown" || type === "text") {
    const current = loaded?.key === textKey ? loaded : null;
    return {
      ...EMPTY_PREVIEW,
      previewingItem: item,
      previewType: type,
      previewContent: current?.content ?? null,
      previewIssue: blocked ?? current?.issue ?? null,
      loadingPreview: blocked === null && current === null,
    };
  }
  return {
    ...EMPTY_PREVIEW,
    previewingItem: item,
    previewType: type === "pdf" ? type : "external",
  };
}
