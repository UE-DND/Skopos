import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { clearContentCacheState } from "./cacheState";
import { getContents, getFileContent, PreviewSizeLimitError } from "./service";

const { previewLimit, axiosGet, staticMode, snapshotId, staticContents } = vi.hoisted(() => ({
  previewLimit: vi.fn(() => 1024),
  axiosGet: vi.fn(),
  staticMode: vi.fn(() => false),
  snapshotId: vi.fn(async () => "one"),
  staticContents: vi.fn(async () => []),
}));

vi.mock("axios", () => ({ default: { get: axiosGet } }));
vi.mock(import("@/config"), async (original) => ({
  ...(await original()),
  isStaticDataMode: staticMode,
  getDataConfig: () => ({
    mode: staticMode() ? "static" : "api",
    staticBasePath: "/static-repo",
    maxTextPreviewBytes: previewLimit(),
  }),
  getGithubConfig: () => ({ repoOwner: "octo", repoName: "skopos", repoBranch: "main" }),
}));
vi.mock("../../providers", async (original) => ({
  ...(await original<typeof import("../../providers")>()),
  getStaticSnapshotId: snapshotId,
  staticDataProvider: { getContents: staticContents },
}));
vi.mock("../../proxy/ProxyHealthManager", () => ({
  getAvailableProxyServices: () => ["https://proxy.example.com"],
  markProxyServiceFailed: () => {},
  markProxyServiceSucceeded: () => {},
}));

// Exercise the real memory fallback without browser persistence.
vi.mock(import("./cacheState"), async (original) => ({
  ...(await original()),
  ensureCacheInitialized: async () => {},
}));

const fileUrl = "https://raw.githubusercontent.com/octo/skopos/main/file.md";
const file = {
  name: "file.md",
  path: "file.md",
  type: "file",
  sha: "original",
  url: "",
  git_url: "",
  html_url: "",
  download_url: fileUrl,
};
const target = { path: file.path, branch: "main" };

beforeEach(() => {
  vi.resetAllMocks();
  clearContentCacheState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("repository directories", () => {
  const nested = { ...file, path: "docs/file.md" };

  it.each([
    ["file instead of directory", nested],
    ["wrong parent", [file]],
    ["wrong name", [{ ...nested, name: "other" }]],
    ["traversal", [{ ...nested, name: "..", path: "docs/.." }]],
    ["duplicate", [nested, nested]],
  ])("rejects %s without caching it", async (_, data) => {
    axiosGet.mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: [nested] });
    await expect(getContents("docs")).rejects.toThrow("API响应格式错误");
    await expect(getContents("docs")).resolves.toEqual([nested]);
  });

  it("isolates listings by branch and keeps static browsing out of the API cache", async () => {
    axiosGet.mockImplementation(async (url: string) => ({
      data: url === "/api/github?action=getContents&path=docs&branch=release%2Fv2" ? [nested] : [],
    }));
    const release = { branch: "release/v2" };
    await expect(getContents("docs")).resolves.toEqual([]);
    await expect(getContents("docs", undefined, release)).resolves.toEqual([nested]);
    staticMode.mockReturnValue(true);
    await expect(getContents("docs", undefined, release)).resolves.toEqual([]);
    staticMode.mockReturnValue(false);
    axiosGet.mockRejectedValue(new Error("offline"));
    await expect(getContents("docs", undefined, release)).resolves.toEqual([nested]);
  });

  it("rejects an incomplete archive listing even with a cached directory", async () => {
    axiosGet
      .mockResolvedValueOnce({ data: [nested] })
      .mockResolvedValueOnce({ data: Array(1000).fill(nested) });
    await getContents("docs");
    await expect(getContents("docs", undefined, { archive: true })).rejects.toThrow("entry limit");
    await expect(getContents("docs")).resolves.toEqual([nested]);
  });

  it("propagates cancellation to Axios and reports AbortError to the caller", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const delayed = Promise.withResolvers<never>();
    axiosGet.mockImplementationOnce((_url, { signal }) => {
      started.resolve(signal);
      return delayed.promise;
    });
    const request = getContents("docs", controller.signal);
    const signal = await started.promise;
    controller.abort();
    delayed.reject(Object.assign(new Error("canceled"), { code: "ERR_CANCELED" }));
    expect(signal.aborted).toBe(true);
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps the newest refresh despite an intervening cache hit and a late response", async () => {
    const started = Promise.withResolvers<void>();
    const stale = Promise.withResolvers<{ data: unknown }>();
    const fresh = { ...file, sha: "fresh" };
    const refresh = Promise.withResolvers<{ data: unknown }>();
    axiosGet
      .mockResolvedValueOnce({ data: [file] })
      .mockImplementationOnce(() => {
        started.resolve();
        return stale.promise;
      })
      .mockReturnValueOnce(refresh.promise);
    await getContents("");
    const options = { forceRefresh: true };
    const slow = getContents("", undefined, options);
    await started.promise;
    const latest = getContents("", undefined, options);
    await expect(getContents("")).resolves.toEqual([file]);
    refresh.resolve({ data: [fresh] });
    await expect(latest).resolves.toEqual([fresh]);
    stale.resolve({ data: [] });
    await slow;
    await expect(getContents("")).resolves.toEqual([fresh]);
  });
});

describe("file previews", () => {
  it("keeps signed download URLs out of preview requests", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return new Response("from repository");
    });
    await expect(getFileContent(fileUrl + "?token=private", undefined, target)).resolves.toBe(
      "from repository",
    );
    expect(requests).toEqual(["/api/github?action=getFileContent&path=file.md&branch=main"]);
  });

  it("uses the blob revision even if the download URL stays constant or its token changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(new Response("one")).mockResolvedValueOnce(new Response("two")),
    );
    const first = { ...target, sha: "first" };
    await expect(getFileContent(fileUrl, undefined, first)).resolves.toBe("one");
    await expect(getFileContent(fileUrl, undefined, { ...target, sha: "second" })).resolves.toBe(
      "two",
    );
    await expect(getFileContent(fileUrl + "?token=new", undefined, first)).resolves.toBe("one");
  });

  it("isolates different snapshots and API content for the same URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("api"))
        .mockResolvedValueOnce(new Response("one"))
        .mockResolvedValueOnce(new Response("two")),
    );
    await getFileContent(fileUrl);
    staticMode.mockReturnValue(true);
    await expect(getFileContent(fileUrl)).resolves.toBe("one");
    await expect(getFileContent(fileUrl)).resolves.toBe("one");
    snapshotId.mockResolvedValue("two");
    await expect(getFileContent(fileUrl)).resolves.toBe("two");
    staticMode.mockReturnValue(false);
    await expect(getFileContent(fileUrl)).resolves.toBe("api");
  });

  it("loads bundled files locally and retries a failed static proxy directly", async () => {
    staticMode.mockReturnValue(true);
    const bundled = "/static-repo/files/main/README.md";
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      if (url === bundled) {
        return new Response("bundled");
      }
      return url === fileUrl ? new Response("direct") : new Response(null, { status: 502 });
    });
    await expect(getFileContent(bundled)).resolves.toBe("bundled");
    await expect(getFileContent(fileUrl)).resolves.toBe("direct");
    expect(requests).toEqual([
      bundled,
      "https://proxy.example.com/raw.githubusercontent.com/octo/skopos/main/file.md",
      fileUrl,
    ]);
  });

  it("ignores late writes from requests started before a cache clear", async () => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => {
          started.resolve();
          return pending.promise;
        })
        .mockResolvedValueOnce(new Response("fresh")),
    );
    const old = getFileContent(fileUrl);
    await started.promise;
    clearContentCacheState();
    pending.resolve(new Response("stale"));
    await expect(old).resolves.toBe("stale");
    await expect(getFileContent(fileUrl)).resolves.toBe("fresh");
  });
});

it("reports connection loss during both file and directory requests", async () => {
  const network = { onLine: true };
  vi.stubGlobal("navigator", network);
  const disconnect = async () => {
    network.onLine = false;
    throw new TypeError("Failed to fetch");
  };
  vi.stubGlobal("fetch", disconnect);
  await expect(getFileContent(fileUrl)).rejects.toThrow("当前处于离线状态");
  network.onLine = true;
  axiosGet.mockImplementationOnce(disconnect);
  await expect(getContents("docs")).rejects.toThrow("当前处于离线状态");
});

it.each([206, 204])("never caches an HTTP %i response as the whole preview", async (status) => {
  const partial = new Response(status === 204 ? null : "part", { status });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(partial).mockResolvedValueOnce(new Response("complete")),
  );
  await expect(getFileContent(fileUrl)).rejects.toMatchObject({ cause: { statusCode: status } });
  await expect(getFileContent(fileUrl)).resolves.toBe("complete");
});

it("discards a partial proxy response and reads the complete static file", async () => {
  staticMode.mockReturnValue(true);
  const partial = new Response("part", { status: 206 });
  vi.stubGlobal("fetch", async (url: string) =>
    url === fileUrl ? new Response("whole") : partial,
  );
  await expect(getFileContent(fileUrl)).resolves.toBe("whole");
  expect(partial.bodyUsed).toBe(true);
});

it.each([true, false])(
  "limits actual preview bytes and retries after overflow (static=%s)",
  async (mode) => {
    staticMode.mockReturnValue(mode);
    previewLimit.mockReturnValue(4);
    const bytes = new TextEncoder().encode("图A");
    let cancelled = false;
    const oversized = new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.enqueue(Uint8Array.of(33));
      },
      cancel() {
        cancelled = true;
      },
    });
    const exact = new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(0, 1));
        c.enqueue(bytes.slice(1));
        c.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(oversized))
        .mockResolvedValueOnce(new Response(exact)),
    );
    await expect(getFileContent(fileUrl)).rejects.toBeInstanceOf(PreviewSizeLimitError);
    expect(cancelled).toBe(true);
    await expect(getFileContent(fileUrl)).resolves.toBe("图A");
    previewLimit.mockReturnValue(3);
    await expect(getFileContent(fileUrl)).rejects.toBeInstanceOf(PreviewSizeLimitError);
  },
);
