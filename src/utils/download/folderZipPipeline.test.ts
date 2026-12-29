import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { unzipSync } from "fflate";

import { createAbortError } from "@/utils/network/abort";

import {
  downloadFolderAsZip,
  FolderZipFileError,
  FolderZipLfsPointerError,
  prepareZipOutputSink,
} from "./folderZipPipeline";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const createStreamResponse = (
  chunks: string[],
  options: {
    blobSpy?: ReturnType<typeof vi.fn>;
  } = {},
): Response => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return {
    ok: true,
    status: 200,
    statusText: "OK",
    body: stream,
    blob: options.blobSpy ?? vi.fn(),
  } as unknown as Response;
};

const concatChunks = (chunks: Uint8Array[]): Uint8Array => {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
};

describe("downloadFolderAsZip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("falls back to Blob download and streams file chunks into the zip", async () => {
    const saveAsImpl = vi.fn();
    const blobSpy = vi.fn();
    const fetchImpl = vi.fn(async () => createStreamResponse(["hello ", "world"], { blobSpy }));

    await downloadFolderAsZip({
      files: [{ path: "docs/readme.txt", url: "https://example.com/readme.txt" }],
      signal: new AbortController().signal,
      archiveName: "docs.zip",
      fetchImpl,
      saveAsImpl,
      showSaveFilePickerImpl: null,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(blobSpy).not.toHaveBeenCalled();
    expect(saveAsImpl).toHaveBeenCalledTimes(1);

    const [savedBlob, savedName] = saveAsImpl.mock.calls[0] as [Blob, string];
    expect(savedName).toBe("docs.zip");

    const unzipped = unzipSync(new Uint8Array(await savedBlob.arrayBuffer()));
    expect(decoder.decode(unzipped["docs/readme.txt"])).toBe("hello world");
  });

  it("can prepare the native output sink before downloads start", async () => {
    const writtenChunks: Uint8Array[] = [];
    const saveAsImpl = vi.fn();
    const write = vi.fn(async (chunk: Uint8Array) => {
      writtenChunks.push(chunk);
    });
    const close = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const writable = {
      write,
      close,
      abort,
    } as unknown as FileSystemWritableFileStream;
    const createWritable = vi.fn(async () => writable);
    const showSaveFilePickerImpl = vi.fn(async () => ({
      createWritable,
    })) as unknown as (options?: unknown) => Promise<FileSystemFileHandle>;
    const fetchImpl = vi.fn(async () => createStreamResponse(["native sink"]));
    const outputSink = await prepareZipOutputSink({
      archiveName: "native.zip",
      saveAsImpl,
      showSaveFilePickerImpl,
    });

    expect(showSaveFilePickerImpl).toHaveBeenCalledTimes(1);
    expect(createWritable).toHaveBeenCalledTimes(1);

    await downloadFolderAsZip({
      files: [{ path: "docs/native.txt", url: "https://example.com/native.txt" }],
      signal: new AbortController().signal,
      archiveName: "native.zip",
      outputSink,
      fetchImpl,
      saveAsImpl,
      showSaveFilePickerImpl,
    });

    expect(showSaveFilePickerImpl).toHaveBeenCalledTimes(1);
    expect(saveAsImpl).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);

    const unzipped = unzipSync(concatChunks(writtenChunks));
    expect(decoder.decode(unzipped["docs/native.txt"])).toBe("native sink");
  });

  it("does not save an archive if one file returns 404", async () => {
    const saveAsImpl = vi.fn();
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith("kept.txt")
        ? createStreamResponse(["kept"])
        : new Response(null, { status: 404 }),
    );

    await expect(
      downloadFolderAsZip({
        files: [
          { path: "kept.txt", url: "https://example.com/kept.txt" },
          { path: "missing.txt", url: "https://example.com/missing.txt" },
        ],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        fetchImpl,
        saveAsImpl,
        showSaveFilePickerImpl: null,
      }),
    ).rejects.toMatchObject({ path: "missing.txt" });

    expect(saveAsImpl).not.toHaveBeenCalled();
  });

  it("aborts the archive on a mid-stream failure and skips subsequent files", async () => {
    const outputSink = {
      write: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    };
    const streamError = new Error("connection dropped");
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: encoder.encode("partial-") })
        .mockRejectedValueOnce(streamError),
      cancel: vi.fn(async () => {}),
      releaseLock: vi.fn(),
    };
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith("kept.txt")
        ? createStreamResponse(["kept"])
        : ({ ok: true, status: 200, body: { getReader: () => reader } } as unknown as Response),
    );

    await expect(
      downloadFolderAsZip({
        files: [
          { path: "docs/kept.txt", url: "https://example.com/kept.txt" },
          { path: "docs/broken.txt", url: "https://example.com/broken.txt" },
          { path: "docs/later.txt", url: "https://example.com/later.txt" },
        ],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        outputSink,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ path: "docs/broken.txt", cause: streamError });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(reader.cancel).toHaveBeenCalledWith(streamError);
    expect(outputSink.write).toHaveBeenCalled();
    expect(outputSink.abort).toHaveBeenCalledWith(expect.any(FolderZipFileError));
    expect(outputSink.close).not.toHaveBeenCalled();
  });

  it("does not close an unfinished native file when abort fails", async () => {
    const close = vi.fn(async () => {});
    const abort = vi.fn(async () => {
      throw new Error("abort unavailable");
    });
    const showSaveFilePickerImpl: () => Promise<FileSystemFileHandle> = async () =>
      ({ createWritable: async () => ({ close, abort }) }) as unknown as FileSystemFileHandle;

    await expect(
      downloadFolderAsZip({
        files: [{ path: "missing.txt", url: "https://example.com/missing.txt" }],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        fetchImpl: async () => new Response(null, { status: 404 }),
        showSaveFilePickerImpl,
      }),
    ).rejects.toMatchObject({ path: "missing.txt" });

    expect(abort).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it("rejects a file that does not match its expected size", async () => {
    const saveAsImpl = vi.fn();

    await expect(
      downloadFolderAsZip({
        files: [{ path: "short.txt", url: "https://example.com/short.txt", size: 5 }],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        fetchImpl: async () => createStreamResponse(["test"]),
        saveAsImpl,
        showSaveFilePickerImpl: null,
      }),
    ).rejects.toMatchObject({ path: "short.txt", cause: expect.any(Error) });
    expect(saveAsImpl).not.toHaveBeenCalled();
  });

  it("rejects an LFS pointer before saving the archive", async () => {
    const saveAsImpl = vi.fn();
    const pointer =
      "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a".repeat(64) + "\nsize 20000\n";

    await expect(
      downloadFolderAsZip({
        files: [
          { path: "pointer.txt", url: "https://example.com/pointer.txt", size: pointer.length },
        ],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        fetchImpl: async () => createStreamResponse([pointer.slice(0, 48), pointer.slice(48)]),
        saveAsImpl,
        showSaveFilePickerImpl: null,
      }),
    ).rejects.toMatchObject({ cause: expect.any(FolderZipLfsPointerError) });
    expect(saveAsImpl).not.toHaveBeenCalled();
  });

  it("checks the exact Git blob hash for mutable static files", async () => {
    const saveAsImpl = vi.fn();
    const signal = new AbortController().signal;
    const files = [
      {
        path: "file.txt",
        url: "https://example.com/file.txt",
        size: 4,
        gitBlobSha: "30d74d258442c7c65512eafab474568dd706c430",
      },
    ];
    const options = {
      files,
      signal,
      archiveName: "folder.zip",
      saveAsImpl,
      showSaveFilePickerImpl: null,
    };
    await downloadFolderAsZip({
      ...options,
      fetchImpl: async () => createStreamResponse(["test"]),
    });
    expect(saveAsImpl).toHaveBeenCalledOnce();
    await expect(
      downloadFolderAsZip({ ...options, fetchImpl: async () => createStreamResponse(["best"]) }),
    ).rejects.toMatchObject({ path: "file.txt" });
    expect(saveAsImpl).toHaveBeenCalledOnce();
  });

  it("aborts if the snapshot changes after all files are streamed", async () => {
    const saveAsImpl = vi.fn();
    const changed = new Error("snapshot changed");

    await expect(
      downloadFolderAsZip({
        files: [{ path: "file.txt", url: "https://example.com/file.txt" }],
        signal: new AbortController().signal,
        archiveName: "folder.zip",
        fetchImpl: async () => createStreamResponse(["test"]),
        saveAsImpl,
        showSaveFilePickerImpl: null,
        beforeSave: () => {
          throw changed;
        },
      }),
    ).rejects.toBe(changed);
    expect(saveAsImpl).not.toHaveBeenCalled();
  });

  it("aborts the active reader and sink when cancellation happens mid-stream", async () => {
    const abortController = new AbortController();
    const cancel = vi.fn(async () => {});
    const releaseLock = vi.fn();
    const write = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    let resolveSecondReadStart: (() => void) | null = null;
    const secondReadStarted = new Promise<void>((resolve) => {
      resolveSecondReadStart = resolve;
    });
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: encoder.encode("chunk-1") })
        .mockImplementationOnce(
          () =>
            new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) => {
              resolveSecondReadStart?.();
              abortController.signal.addEventListener(
                "abort",
                () => reject(createAbortError("Download aborted")),
                { once: true },
              );
            }),
        ),
      cancel,
      releaseLock,
    };
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      body: {
        getReader: () => reader,
      },
    })) as unknown as typeof fetch;
    const showSaveFilePickerImpl = vi.fn(async () => ({
      createWritable: async () =>
        ({
          write,
          close,
          abort,
        }) as unknown as FileSystemWritableFileStream,
    })) as unknown as (options?: unknown) => Promise<FileSystemFileHandle>;

    const promise = downloadFolderAsZip({
      files: [{ path: "docs/stream.txt", url: "https://example.com/stream.txt" }],
      signal: abortController.signal,
      archiveName: "stream.zip",
      fetchImpl,
      showSaveFilePickerImpl,
    });

    await secondReadStarted;
    abortController.abort();

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("treats picker cancellation as an abort without starting any fetches", async () => {
    const fetchImpl = vi.fn();
    const showSaveFilePickerImpl = vi.fn(async () => {
      throw createAbortError("User cancelled");
    }) as unknown as (options?: unknown) => Promise<FileSystemFileHandle>;

    await expect(
      downloadFolderAsZip({
        files: [{ path: "docs/ignored.txt", url: "https://example.com/ignored.txt" }],
        signal: new AbortController().signal,
        archiveName: "ignored.zip",
        fetchImpl: fetchImpl as typeof fetch,
        showSaveFilePickerImpl,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["/docs/file.txt", "docs\\nested\\file.txt", "../file.txt"])(
    "rejects unsafe archive paths (%s)",
    async (path) => {
      const saveAsImpl = vi.fn();
      const fetchImpl = vi.fn(async () => createStreamResponse(["file"]));

      await expect(
        downloadFolderAsZip({
          files: [{ path, url: "https://example.com/file.txt" }],
          signal: new AbortController().signal,
          archiveName: "folder.zip",
          fetchImpl,
          saveAsImpl,
          showSaveFilePickerImpl: null,
        }),
      ).rejects.toMatchObject({ path });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(saveAsImpl).not.toHaveBeenCalled();
    },
  );
});

describe("archive inventory", () => {
  it.each([
    ["duplicate", { path: "docs/file" }],
    ["parent after child", { path: "docs" }],
    ["child after parent", { path: "docs/file/child" }],
    ["invalid Unicode", { path: "docs/\ud800" }],
    ["UTF-8 name overflow", { path: "界".repeat(21846) }],
    ["invalid size", { path: "next", size: -1 }],
    ["ZIP64 size", { path: "next", size: 0xffffffff }],
    ["unverifiable snapshot", { path: "next", gitBlobSha: "a".repeat(40) }],
  ] as const)("rejects %s before transferring earlier files", async (_, entry) => {
    const events: string[] = [];
    await expect(
      downloadFolderAsZip({
        files: [
          { path: "docs/file", url: "first" },
          { ...entry, url: "second" },
        ],
        signal: new AbortController().signal,
        archiveName: "docs.zip",
        fetchImpl: async (url) => {
          events.push(url);
          return new Response("body");
        },
        outputSink: {
          async write() {
            events.push("write");
          },
          async close() {
            events.push("close");
          },
          async abort() {
            events.push("abort");
          },
        },
      }),
    ).rejects.toBeInstanceOf(FolderZipFileError);
    expect(events).toEqual(["abort"]);
  });
});

describe("ZIP response lifecycle", () => {
  it.each([206, 404])("discards an HTTP %i body without committing an archive", async (status) => {
    const response = new Response("not a full file", { status });
    const saved: Blob[] = [];
    await expect(
      downloadFolderAsZip({
        archiveName: "archive.zip",
        files: [{ path: "a", url: "a" }],
        signal: new AbortController().signal,
        fetchImpl: async () => response,
        showSaveFilePickerImpl: null,
        saveAsImpl: (blob) => saved.push(blob),
      }),
    ).rejects.toMatchObject({ path: "a" });
    expect(response.bodyUsed).toBe(true);
    expect(saved).toEqual([]);
  });

  it("interrupts a blocked read even when the transport ignores cancellation", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>(
      {
        pull() {
          started.resolve();
        },
      },
      { highWaterMark: 0 },
    );
    const result = downloadFolderAsZip({
      archiveName: "archive.zip",
      files: [{ path: "a", url: "a" }],
      signal: controller.signal,
      fetchImpl: async () => new Response(stream),
      showSaveFilePickerImpl: null,
    });
    await started.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(stream.locked).toBe(false);
    await expect(stream.getReader().read()).resolves.toMatchObject({ done: true });
  });

  it("does not announce saving after cancellation during the final write", async () => {
    const controller = new AbortController();
    const events: string[] = [];
    await expect(
      downloadFolderAsZip({
        archiveName: "empty.zip",
        files: [],
        signal: controller.signal,
        outputSink: {
          async write() {
            controller.abort();
          },
          async close() {
            events.push("close");
          },
          async abort() {
            events.push("abort");
          },
        },
        beforeSave: () => {
          events.push("save");
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual(["abort"]);
  });
});

it.each([
  ["photo.JPG", undefined, 0],
  ["doc.txt", undefined, 8],
  ["doc.txt", 0, 0],
  ["photo.jpg", 6, 8],
] as const)("stores %s with the appropriate ZIP method (level %s)", async (path, level, method) => {
  const chunks: Uint8Array[] = [];
  await downloadFolderAsZip({
    files: [{ path, url: "file", size: 6 }],
    archiveName: "test.zip",
    signal: new AbortController().signal,
    ...(level === undefined ? {} : { compressionLevel: level }),
    fetchImpl: async () => createStreamResponse(["abc", "def"]),
    outputSink: {
      async write(bytes) {
        chunks.push(bytes);
      },
      async close() {},
      async abort() {},
    },
  });
  const archive = concatChunks(chunks);
  expect(new DataView(archive.buffer).getUint16(8, true)).toBe(method);
  expect(decoder.decode(unzipSync(archive)[path])).toBe("abcdef");
  expect(chunks.every((chunk) => chunk.length > 0)).toBe(true);
});
