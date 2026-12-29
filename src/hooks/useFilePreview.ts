import { useEffect, useEffectEvent, useState } from "react";
import { getDataConfig, isStaticDataMode } from "@/config";
import { useI18n } from "@/contexts/I18nContext";
import { GitHub } from "@/services/github";
import { PreviewSizeLimitError } from "@/services/github/core/content/service";
import { buildRepoFileContentApiUrl } from "@/services/github/core/content/serverApiUrls";
import type { GitHubContent, PreviewState } from "@/types";
import { getPreviewType } from "@/utils/files/fileHelpers";
import { formatFileSize } from "@/utils/format/formatters";
import { isAbortError } from "@/utils/network/abort";

const EMPTY_PREVIEW: PreviewState = {
  previewContent: null,
  previewingItem: null,
  loadingPreview: false,
  previewType: null,
  imagePreviewUrl: null,
  previewingImageItem: null,
};

export function useFilePreview(
  onError: (message: string) => void,
  item: GitHubContent | undefined,
  branch: string,
  retry = 0,
): PreviewState {
  const { t } = useI18n();
  const reportError = useEffectEvent((key: string, params?: Record<string, string>) => {
    onError(t(key, params));
  });
  const [loaded, setLoaded] = useState<{ key: string; content: string | null } | null>(null);
  const detectedType = item?.type === "file" ? getPreviewType(item.name) : null;
  const type = item?.staticStorage === "lfs" && detectedType !== "pdf" ? null : detectedType;
  const path = item?.path;
  const downloadUrl = item?.download_url;
  const size = item?.size;
  const sha = item?.sha ?? "";
  const textKey =
    type === "markdown" || type === "text"
      ? JSON.stringify([branch, path, sha, downloadUrl, size, retry])
      : null;

  useEffect(() => {
    if (textKey === null || path === undefined) {
      return;
    }
    const controller = new AbortController();
    const limit = getDataConfig().maxTextPreviewBytes;
    const fail = (key: string, params?: Record<string, string>) => {
      reportError(key, params);
      setLoaded({ key: textKey, content: null });
    };

    void (async () => {
      try {
        if (!downloadUrl) {
          fail("error.preview.downloadLinkUnavailable");
          return;
        }
        if (size !== undefined && size > limit) {
          fail("error.preview.fileTooLarge", {
            size: formatFileSize(size),
            limit: formatFileSize(limit),
          });
          return;
        }
        const content = await GitHub.Content.getFileContent(downloadUrl, controller.signal, {
          branch,
          path,
          sha,
        });
        if (!controller.signal.aborted) {
          setLoaded({ key: textKey, content });
        }
      } catch (error) {
        if (!controller.signal.aborted && !isAbortError(error)) {
          if (error instanceof PreviewSizeLimitError) {
            fail("error.preview.limitExceeded", { limit: formatFileSize(limit) });
            return;
          }
          fail(
            type === "markdown"
              ? "error.preview.markdownLoadFailed"
              : "error.preview.textLoadFailed",
            { message: error instanceof Error ? error.message : String(error) },
          );
        }
      }
    })();

    return () => controller.abort();
  }, [branch, downloadUrl, path, sha, size, textKey, type]);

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
      loadingPreview: current === null,
    };
  }
  return {
    ...EMPTY_PREVIEW,
    previewingItem: item,
    previewType: type === "pdf" ? type : "external",
  };
}
