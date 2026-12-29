import { saveAs } from "file-saver";
import { Zip, ZipDeflate, ZipPassThrough, type DeflateOptions } from "fflate";
import { LFS_MAX_POINTER_BYTES, parseGitLfsPointer } from "@/shared/staticSnapshot";
import { readFileChunks } from "@/utils/network/fileChunks";
import { isAbortError, throwIfAborted } from "@/utils/network/abort";

const ZIP_MIME_TYPE = "application/zip";
type ZipCompressionLevel = NonNullable<DeflateOptions["level"]>;
const DEFAULT_COMPRESSION_LEVEL: ZipCompressionLevel = 6;
const ALREADY_COMPRESSED =
  /\.(?:7z|avif|br|bz2|docx|epub|flac|gif|gz|jpe?g|m4a|mkv|mov|mp3|mp4|ogg|opus|png|pptx|rar|webm|webp|woff2?|xlsx|xz|zip|zst)$/iu;
const ZIP_MAX_ENTRIES = 65_535;
const ZIP_MAX_BYTES = 0xffff_ffff;

const toArrayBufferView = (chunk: Uint8Array): Uint8Array<ArrayBuffer> =>
  chunk.buffer instanceof ArrayBuffer ? (chunk as Uint8Array<ArrayBuffer>) : new Uint8Array(chunk);

type SaveAsLike = (data: Blob, filename: string) => void;
type ShowSaveFilePickerLike = (options?: {
  suggestedName?: string;
  types?: Array<{ description?: string; accept: Record<string, string[]> }>;
}) => Promise<FileSystemFileHandle>;

export interface FolderDownloadEntry {
  path: string;
  url: string;
  size?: number;
  gitBlobSha?: string;
}

export interface ZipOutputSink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

type FetchFile = (
  url: string,
  options: { signal: AbortSignal },
  file: FolderDownloadEntry,
) => Promise<Response>;

export interface DownloadFolderAsZipOptions {
  files: FolderDownloadEntry[];
  signal: AbortSignal;
  archiveName: string;
  outputSink?: ZipOutputSink;
  compressionLevel?: ZipCompressionLevel;
  onFileComplete?: (processedCount: number, totalFiles: number) => void;
  beforeSave?: () => void | Promise<void>;
  fetchImpl?: FetchFile;
  saveAsImpl?: SaveAsLike;
  showSaveFilePickerImpl?: ShowSaveFilePickerLike | null;
}

export class FolderZipFileError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`Unable to archive ${path}`, { cause });
  }
}
export class FolderZipLfsPointerError extends Error {}
export class FolderZipSizeLimitError extends Error {}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

const getDefaultShowSaveFilePicker = (): ShowSaveFilePickerLike | null => {
  const picker = (globalThis as typeof globalThis & { showSaveFilePicker?: ShowSaveFilePickerLike })
    .showSaveFilePicker;
  return typeof picker === "function" ? picker.bind(globalThis) : null;
};

const createBlobSink = (archiveName: string, saveAsImpl: SaveAsLike): ZipOutputSink => {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let done = false;
  return {
    async write(chunk) {
      if (!done) {
        chunks.push(toArrayBufferView(chunk));
      }
    },
    async close() {
      if (!done) {
        saveAsImpl(new Blob(chunks, { type: ZIP_MIME_TYPE }), archiveName);
        done = true;
        chunks.length = 0;
      }
    },
    async abort() {
      done = true;
      chunks.length = 0;
    },
  };
};

const createNativeFileSink = (writable: FileSystemWritableFileStream): ZipOutputSink => {
  let done = false;
  return {
    async write(chunk) {
      if (!done) {
        await writable.write(toArrayBufferView(chunk));
      }
    },
    async close() {
      if (!done) {
        await writable.close();
        done = true;
      }
    },
    async abort(reason) {
      if (!done) {
        done = true;
        await writable.abort(reason);
      }
    },
  };
};

export const prepareZipOutputSink = async ({
  archiveName,
  saveAsImpl = saveAs,
  showSaveFilePickerImpl = getDefaultShowSaveFilePicker(),
}: Pick<
  DownloadFolderAsZipOptions,
  "archiveName" | "saveAsImpl" | "showSaveFilePickerImpl"
>): Promise<ZipOutputSink> => {
  if (showSaveFilePickerImpl === null) {
    return createBlobSink(archiveName, saveAsImpl);
  }
  const handle = await showSaveFilePickerImpl({
    suggestedName: archiveName,
    types: [{ description: "ZIP archive", accept: { [ZIP_MIME_TYPE]: [".zip"] } }],
  });
  return createNativeFileSink(await handle.createWritable());
};

// Check the whole inventory before downloading even the first entry.
function validateArchive(files: FolderDownloadEntry[]): void {
  if (files.length >= ZIP_MAX_ENTRIES) {
    throw new FolderZipSizeLimitError("ZIP entry count limit exceeded");
  }
  const paths = new Set<string>();
  const encoder = new TextEncoder();
  for (const { path, size, gitBlobSha } of files) {
    if (
      paths.has(path) ||
      !path.isWellFormed() ||
      path.split("/").some((s) => s === "" || s === "." || s === "..") ||
      /[\\\0]/u.test(path) ||
      /^[a-z]:/iu.test(path)
    ) {
      throw new FolderZipFileError(path, new Error("Invalid or duplicate ZIP path"));
    }
    paths.add(path);
    if (encoder.encode(path).length > 0xffff || (size !== undefined && size >= ZIP_MAX_BYTES)) {
      throw new FolderZipFileError(path, new FolderZipSizeLimitError("ZIP entry limit exceeded"));
    }
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) {
      throw new FolderZipFileError(path, new Error("Invalid ZIP entry size"));
    }
    if (
      gitBlobSha !== undefined &&
      (!/^[a-f0-9]{40}$/iu.test(gitBlobSha) ||
        size === undefined ||
        globalThis.crypto.subtle === undefined)
    ) {
      throw new FolderZipFileError(path, new Error("Cannot verify mutable snapshot file"));
    }
  }
  for (const path of paths) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      if (paths.has(path.slice(0, i))) {
        throw new FolderZipFileError(path, new Error("ZIP parent is a file"));
      }
    }
  }
}

const appendFileToZip = async (
  zip: Zip,
  flushWriter: () => Promise<void>,
  file: FolderDownloadEntry,
  fetchImpl: FetchFile,
  signal: AbortSignal,
  compressionLevel: ZipCompressionLevel | undefined,
): Promise<void> => {
  throwIfAborted(signal, "Download aborted");

  const response = await fetchImpl(file.url, { signal }, file);
  if (response.status !== 200 || signal.aborted) {
    void response.body?.cancel().catch(() => {});
    throwIfAborted(signal);
    throw new Error(`下载失败: ${response.status} ${response.statusText}`);
  }
  if (response.body === null) {
    throw new Error("当前浏览器不支持流式读取下载内容");
  }

  const { gitBlobSha: expectedSha, size: expectedSize } = file;
  let normalizedExpectedSha: string | null = null;
  let verificationContent: Uint8Array<ArrayBuffer> | null = null;
  let headerLength = 0;

  // A mutable remote URL has to match the exact blob represented in the static index.
  if (expectedSha !== undefined && expectedSize !== undefined) {
    normalizedExpectedSha = expectedSha.toLowerCase();
    const header = new TextEncoder().encode(`blob ${expectedSize}\0`);
    headerLength = header.byteLength;
    verificationContent = new Uint8Array(headerLength + expectedSize);
    verificationContent.set(header);
  }

  const level =
    compressionLevel ?? (ALREADY_COMPRESSED.test(file.path) ? 0 : DEFAULT_COMPRESSION_LEVEL);
  const zipEntry =
    level === 0 ? new ZipPassThrough(file.path) : new ZipDeflate(file.path, { level });
  zip.add(zipEntry);

  const pointerBytes =
    expectedSize !== undefined && expectedSize > LFS_MAX_POINTER_BYTES
      ? null
      : new Uint8Array(LFS_MAX_POINTER_BYTES);
  let byteCount = 0;

  for await (const value of readFileChunks(response.body, signal)) {
    const nextByteCount = byteCount + value.byteLength;
    if (nextByteCount >= ZIP_MAX_BYTES) {
      throw new FolderZipSizeLimitError("ZIP entry size limit exceeded");
    }
    if (expectedSize !== undefined && nextByteCount > expectedSize) {
      throw new Error("Downloaded file size does not match the repository entry");
    }
    verificationContent?.set(value, headerLength + byteCount);
    if (pointerBytes !== null && nextByteCount <= pointerBytes.length) {
      pointerBytes.set(value, byteCount);
    }
    byteCount = nextByteCount;
    zipEntry.push(value, false);
    await flushWriter();
  }

  if (
    pointerBytes !== null &&
    byteCount <= pointerBytes.length &&
    parseGitLfsPointer(pointerBytes.subarray(0, byteCount)) !== null
  ) {
    throw new FolderZipLfsPointerError("Git LFS pointer returned instead of file");
  }
  if (expectedSize !== undefined && byteCount !== expectedSize) {
    throw new Error("Downloaded file size does not match the repository entry");
  }
  if (verificationContent !== null) {
    const digest = await crypto.subtle.digest("SHA-1", verificationContent);
    const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    if (hash !== normalizedExpectedSha) {
      throw new Error("Downloaded file does not match the static snapshot");
    }
    throwIfAborted(signal, "Download aborted");
  }
  zipEntry.push(new Uint8Array(0), true);
  await flushWriter();
};

export const downloadFolderAsZip = async ({
  files,
  signal,
  archiveName,
  outputSink,
  compressionLevel,
  onFileComplete,
  beforeSave,
  fetchImpl = globalThis.fetch.bind(globalThis),
  saveAsImpl = saveAs,
  showSaveFilePickerImpl = getDefaultShowSaveFilePicker(),
}: DownloadFolderAsZipOptions): Promise<void> => {
  if (outputSink === undefined) {
    throwIfAborted(signal, "Download aborted");
  }
  const sink =
    outputSink ?? (await prepareZipOutputSink({ archiveName, saveAsImpl, showSaveFilePickerImpl }));

  let pendingWrite = Promise.resolve();
  let writtenBytes = 0;
  let zipCallbackError: Error | null = null;
  const flushWriter = () => pendingWrite;

  const zip = new Zip((error, chunk) => {
    if (error !== null) {
      zipCallbackError = toError(error);
      return;
    }
    if (chunk.byteLength === 0) {
      return;
    }
    pendingWrite = pendingWrite.then(async () => {
      throwIfAborted(signal, "Download aborted");
      writtenBytes += chunk.byteLength;
      if (writtenBytes >= ZIP_MAX_BYTES) {
        throw new FolderZipSizeLimitError("ZIP size limit exceeded (ZIP64 is unsupported)");
      }
      await sink.write(chunk);
    });
    void pendingWrite.catch((writerError) => {
      zipCallbackError = toError(writerError);
    });
  });

  try {
    throwIfAborted(signal, "Download aborted");
    validateArchive(files);
    let processedCount = 0;

    for (const file of files) {
      throwIfAborted(signal, "Download aborted");
      try {
        await appendFileToZip(zip, flushWriter, file, fetchImpl, signal, compressionLevel);
        throwIfAborted(signal);
        processedCount += 1;
        onFileComplete?.(processedCount, files.length);
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        throw new FolderZipFileError(file.path, error);
      }
      if (zipCallbackError !== null) {
        throw zipCallbackError;
      }
    }

    throwIfAborted(signal);
    zip.end();
    await flushWriter();
    if (zipCallbackError !== null) {
      throw zipCallbackError;
    }
    throwIfAborted(signal);
    await beforeSave?.();
    throwIfAborted(signal, "Download aborted");
    await sink.close();
  } catch (error) {
    zip.terminate();
    try {
      await sink.abort(error);
    } catch {
      // Preserve the original error and leave the unfinished archive uncommitted.
    }
    if (isAbortError(error)) {
      throw error;
    }
    throw toError(error);
  }
};
