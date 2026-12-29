import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { axiosGet, isStaticDataModeMock } = vi.hoisted(() => ({
  axiosGet: vi.fn(),
  isStaticDataModeMock: vi.fn(() => false),
}));

vi.mock("axios", () => ({
  default: {
    get: axiosGet,
  },
}));

vi.mock("@/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config")>();
  return {
    ...actual,
    isStaticDataMode: isStaticDataModeMock,
    getGithubConfig: () => ({
      repoOwner: "owner",
      repoName: "repo",
      repoBranch: "master",
    }),
  };
});

import { searchCodeWithApi } from "./codeSearch";

describe("searchCodeWithApi", () => {
  beforeEach(() => {
    axiosGet.mockReset();
    isStaticDataModeMock.mockReturnValue(false);
  });

  it("静态模式下直接返回空数组，不发起服务端请求", async () => {
    isStaticDataModeMock.mockReturnValue(true);

    const results = await searchCodeWithApi({ keyword: "hello", branch: "main" });

    expect(results).toEqual({ items: [], incomplete: false });
  });

  it("构造正确的查询参数并映射结果", async () => {
    axiosGet.mockResolvedValue({
      data: {
        status: "success",
        data: {
          totalCount: 2,
          items: [
            {
              name: "guide.md",
              path: "docs/guide.md",
              sha: "abc123",
              htmlUrl: "https://example.com/1",
              textMatches: [{ fragment: "前端\n  hello   world  后端" }],
            },
            {
              path: "/docs/notes/a b.md",
              name: "",
              textMatches: [{ fragment: "" }],
            },
          ],
        },
      },
    });

    const results = await searchCodeWithApi({
      keyword: "hello",
      branch: "feat/1.0",
      pathPrefix: "/docs/",
      extensions: ["md", ".TS", " MD ", ".", ""],
      limit: 50,
    });

    const [url] = axiosGet.mock.calls[0] ?? [];
    expect(url).toContain("action=searchCode");
    expect(url).toContain("keyword=hello");
    expect(url).toContain("pathPrefix=docs");
    expect(url).toContain("extensions=md%2Cts");
    expect(url).toContain("limit=50");

    expect(results.items).toHaveLength(2);
    expect(results.incomplete).toBe(false);
    const first = results.items[0];
    expect(first).toEqual({
      branch: "feat/1.0",
      path: "docs/guide.md",
      name: "guide.md",
      extension: "md",
      sha: "abc123",
      snippet: "前端 hello world 后端",
      htmlUrl: "https://github.com/owner/repo/blob/feat/1.0/docs/guide.md",
      downloadUrl: "https://raw.githubusercontent.com/owner/repo/feat/1.0/docs/guide.md",
    });

    const second = results.items[1];
    expect(second).toMatchObject({
      name: "a b.md",
      path: "docs/notes/a b.md",
      htmlUrl: "https://github.com/owner/repo/blob/feat/1.0/docs/notes/a%20b.md",
    });
  });

  it("filters by exact directory and extension and excludes malformed paths", async () => {
    const entries = [
      "docs/.ts",
      "docs/note.ts",
      "Docs/test.ts",
      "docs/../other.ts",
      "docs-v2/a.ts",
      "docs/a.txt",
    ];
    axiosGet.mockResolvedValue({
      data: {
        status: "success",
        data: { items: entries.map((path) => ({ path, name: "wrong" })) },
      },
    });
    const result = await searchCodeWithApi({
      keyword: "abc",
      branch: "main",
      pathPrefix: "docs/",
      extensions: [".TS"],
    });
    expect(result.items.map((item) => item.name)).toEqual(["note.ts"]);
    expect(result.incomplete).toBe(true);
  });

  it("shows a late literal match without splitting Unicode characters at either edge", async () => {
    const fragment =
      "a".repeat(180) + "😀" + "b".repeat(39) + "C++" + "c".repeat(136) + "🌟" + "d".repeat(80);
    axiosGet.mockResolvedValue({
      data: {
        status: "success",
        data: {
          items: [
            {
              path: "x",
              textMatches: [{ fragment: "   " }, { fragment: "unrelated" }, { fragment }],
            },
          ],
        },
      },
    });
    const { items } = await searchCodeWithApi({ keyword: "c++", branch: "main" });
    expect(items[0]?.snippet).toBe("b".repeat(39) + "C++" + "c".repeat(136));
  });

  it("reports upstream incomplete results and the result limit", async () => {
    axiosGet
      .mockResolvedValueOnce({
        data: { status: "success", data: { items: [], incompleteResults: true } },
      })
      .mockResolvedValueOnce({
        data: { status: "success", data: { items: [], totalCount: 120 } },
      });

    await expect(searchCodeWithApi({ keyword: "hello", branch: "main" })).resolves.toMatchObject({
      incomplete: true,
    });
    await expect(searchCodeWithApi({ keyword: "hello", branch: "main" })).resolves.toMatchObject({
      incomplete: true,
    });
  });

  it("保留网络错误的原始原因", async () => {
    const cause = new Error("network down");
    axiosGet.mockRejectedValueOnce(cause);
    await expect(searchCodeWithApi({ keyword: "hello", branch: "main" })).rejects.toMatchObject({
      cause,
    });
  });

  it("rejects a cancelled result even if the transport returns success", async () => {
    const controller = new AbortController();
    axiosGet.mockResolvedValueOnce({ data: { status: "success", data: { items: [] } } });
    const result = searchCodeWithApi({
      keyword: "docs",
      branch: "main",
      signal: controller.signal,
    });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports invalid text match structures as response errors", async () => {
    axiosGet.mockResolvedValueOnce({
      data: { status: "success", data: { items: [{ path: "a", textMatches: [{}] }] } },
    });
    await expect(searchCodeWithApi({ keyword: "docs", branch: "main" })).rejects.toThrow(
      "响应格式错误",
    );
  });
});
