import { useEffect, useRef, useState } from "react";
import { saveAs } from "file-saver";
import { isStaticDataMode } from "@/config";
import { useI18n } from "@/contexts/I18nContext";
import { GitHub } from "@/services/github";
import { fetchResponseWithStaticHybridFallback } from "@/services/github/core/content/remoteFetch";
import { buildRepoFileContentApiUrl } from "@/services/github/core/content/serverApiUrls";
import { getStaticSnapshotId } from "@/services/github/providers";
import type { DownloadState, GitHubContent } from "@/types";
import {
  downloadFolderAsZip,
  FolderZipFileError,
  FolderZipLfsPointerError,
  FolderZipSizeLimitError,
  prepareZipOutputSink,
  type FolderDownloadEntry,
  type ZipOutputSink,
} from "@/utils/download/folderZipPipeline";
import { logger } from "@/utils/logging/logger";
import { isAbortError } from "@/utils/network/abort";

const isCommitSha = (v: string): boolean => /^[a-f0-9]{40}$/iu.test(v);

function isCommitPinnedRawUrl(url: string): boolean {
  const raw = URL.parse(url);
  return (
    raw?.origin === "https://raw.githubusercontent.com" &&
    isCommitSha(raw.pathname.split("/")[3] ?? "")
  );
}

export const useDownload = (repoBranch: string, onError: (message: string) => void) => {
  const [downloadState, setDownloadState] = useState<DownloadState>(null);
  const activeTask = useRef<AbortController | null>(null);
  const { t } = useI18n();
  const staticMode = isStaticDataMode();

  useEffect(() => () => activeTask.current?.abort(), []);

  const startTask = (state: NonNullable<DownloadState>): AbortSignal | null => {
    if (activeTask.current !== null) {
      onError(t("error.file.downloadInProgress"));
      return null;
    }
    const controller = new AbortController();
    activeTask.current = controller;
    setDownloadState(state);
    return controller.signal;
  };

  const finishTask = (signal: AbortSignal): void => {
    if (activeTask.current?.signal === signal) {
      activeTask.current = null;
      setDownloadState(null);
    }
  };

  const cancelDownload = (): void => {
    if (
      activeTask.current !== null &&
      !activeTask.current.signal.aborted &&
      downloadState !== null &&
      downloadState.phase !== "saving"
    ) {
      activeTask.current.abort();
      setDownloadState({ name: downloadState.name, phase: "cancelling" });
    }
  };

  const downloadFile = async (item: GitHubContent): Promise<void> => {
    const downloadUrl = item.download_url;
    if (downloadUrl === null || downloadUrl === "") {
      onError(t("error.file.downloadLinkUnavailable"));
      return;
    }
    if (item.staticStorage === "lfs") {
      window.open(downloadUrl, "_blank", "noopener,noreferrer");
      return;
    }
    const signal = startTask({ name: item.name, phase: "downloading" });
    if (signal === null) {
      return;
    }
    try {
      const response = staticMode
        ? await fetchResponseWithStaticHybridFallback(downloadUrl, signal)
        : await fetch(buildRepoFileContentApiUrl(item.path, repoBranch), { signal });
      if (response.status !== 200 || signal.aborted) {
        void response.body?.cancel().catch(() => {});
        signal.throwIfAborted();
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      const blob = await response.blob();
      signal.throwIfAborted();
      if (item.size !== undefined && blob.size !== item.size) {
        onError(t("error.file.download"));
        return;
      }
      saveAs(blob, item.name);
    } catch (error) {
      if (!signal.aborted && !isAbortError(error)) {
        logger.error("下载文件失败:", error);
        onError(
          t("error.file.downloadFailed", {
            message: error instanceof Error ? error.message : t("error.unknown"),
          }),
        );
      }
    } finally {
      finishTask(signal);
    }
  };

  const downloadFolder = async (path: string, folderName: string): Promise<void> => {
    const signal = startTask({ name: folderName, phase: "preparing" });
    if (signal === null) {
      return;
    }
    const archiveName = `${folderName}.zip`;
    let outputSink: ZipOutputSink | null = null;

    try {
      // The picker must start during the click, before enumerating the folder.
      outputSink = await prepareZipOutputSink({ archiveName });
      signal.throwIfAborted();

      const snapshotId = staticMode ? await getStaticSnapshotId(signal) : null;
      const revision = staticMode
        ? repoBranch
        : await GitHub.Branch.resolveHeadSha(repoBranch, signal);
      if (revision === null || (staticMode ? revision === "" : !isCommitSha(revision))) {
        throw new Error(t("error.file.folderRevisionUnavailable", { branch: repoBranch }));
      }

      const verifySnapshot = async (): Promise<void> => {
        signal.throwIfAborted();
        if (snapshotId !== null && (await getStaticSnapshotId(signal)) !== snapshotId) {
          throw new Error(t("error.file.folderSnapshotChanged"));
        }
      };

      const files: FolderDownloadEntry[] = [];
      const directories = [path];
      const visited = new Set(directories);
      for (const directory of directories) {
        await verifySnapshot();
        let contents: GitHubContent[];
        try {
          contents = await GitHub.Content.getContents(directory, signal, {
            branch: revision,
            archive: true,
          });
        } catch (error) {
          if (isAbortError(error) || signal.aborted) {
            throw error;
          }
          throw new Error(t("error.file.folderDirectoryUnavailable", { path: directory || "/" }), {
            cause: error,
          });
        }
        await verifySnapshot();

        const prefix = directory === "" ? "" : `${directory}/`;
        for (const item of contents) {
          const basename = item.path.slice(prefix.length);
          if (
            !item.path.startsWith(prefix) ||
            basename === "" ||
            basename === "." ||
            basename === ".." ||
            /[/\\\0]/u.test(basename) ||
            visited.has(item.path)
          ) {
            throw new FolderZipFileError(item.path, new Error("Invalid directory entry"));
          }
          visited.add(item.path);
          if (item.type === "dir") {
            directories.push(item.path);
            continue;
          }
          if (item.staticStorage === "lfs") {
            throw new FolderZipFileError(item.path, new FolderZipLfsPointerError());
          }
          const url = staticMode
            ? item.download_url
            : buildRepoFileContentApiUrl(item.path, revision);
          if (url === null || url === "") {
            throw new FolderZipFileError(item.path, new Error("Missing download URL"));
          }
          files.push({
            path: path === "" ? item.path : item.path.slice(path.length + 1),
            url,
            ...(item.size !== undefined ? { size: item.size } : {}),
            ...(item.staticStorage === "remote" && !isCommitPinnedRawUrl(url)
              ? { gitBlobSha: item.sha }
              : {}),
          });
        }
      }

      const sink = outputSink;
      outputSink = null; // The pipeline owns the sink from this point through commit or abort.
      if (files.length > 0) {
        setDownloadState({
          name: folderName,
          phase: "archiving",
          completed: 0,
          total: files.length,
        });
      }
      await downloadFolderAsZip({
        files,
        signal,
        archiveName,
        outputSink: sink,
        ...(staticMode
          ? {
              fetchImpl: (url, { signal: fileSignal }) =>
                fetchResponseWithStaticHybridFallback(url, fileSignal),
            }
          : {}),
        onFileComplete: (completed, total) => {
          if (!signal.aborted) {
            setDownloadState({ name: folderName, phase: "archiving", completed, total });
          }
        },
        beforeSave: async () => {
          await verifySnapshot();
          signal.throwIfAborted();
          setDownloadState({ name: folderName, phase: "saving" });
        },
      });
    } catch (error) {
      if (outputSink !== null) {
        try {
          await outputSink.abort(error);
        } catch (cleanupError) {
          logger.warn("清理未完成的归档失败:", cleanupError);
        }
      }
      if (!signal.aborted && !isAbortError(error)) {
        logger.error("下载文件夹失败:", error);
        const cause = error instanceof FolderZipFileError ? error.cause : error;
        const message =
          cause instanceof FolderZipSizeLimitError
            ? t("error.file.folderZipLimit")
            : error instanceof FolderZipFileError
              ? t(
                  cause instanceof FolderZipLfsPointerError
                    ? "error.file.folderLfsUnavailable"
                    : "error.file.folderEntryUnavailable",
                  { path: error.path },
                )
              : error instanceof Error
                ? error.message
                : t("error.unknown");
        onError(t("error.file.folderDownloadFailed", { message }));
      }
    } finally {
      finishTask(signal);
    }
  };

  return { downloadState, downloadFile, downloadFolder, cancelDownload };
};
