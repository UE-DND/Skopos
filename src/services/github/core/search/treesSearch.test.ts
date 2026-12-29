import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("./trees", () => ({
  getBranchTreeListing: vi.fn(),
}));

import { searchBranchWithTreesApi } from "./treesSearch";
import { getBranchTreeListing } from "./trees";

const mockedGetBranchTree = vi.mocked(getBranchTreeListing);

describe("searchBranchWithTreesApi", () => {
  beforeEach(() => {
    mockedGetBranchTree.mockReset();
  });

  it("applies all extension filters", async () => {
    mockedGetBranchTree.mockResolvedValue({
      truncated: false,
      tree: [
        { path: "docs/readme.md", type: "blob", sha: "1", url: "https://example.com/1" },
        { path: "src/readme.ts", type: "blob", sha: "2", url: "https://example.com/2" },
        { path: "src/readme.js", type: "blob", sha: "3", url: "https://example.com/3" },
        { path: "docs/guide.md", type: "blob", sha: "4", url: "https://example.com/4" },
      ],
    });

    const { items } = await searchBranchWithTreesApi("readme", "main", "", ["md", ".TS"]);

    expect(items.map((item) => item.path)).toEqual(["docs/readme.md", "src/readme.ts"]);
  });

  it("URL-encodes branch and path segments in result links", async () => {
    mockedGetBranchTree.mockResolvedValue({
      truncated: false,
      tree: [
        {
          path: "docs/指南#v1.md",
          type: "blob",
          sha: "1",
          url: "https://example.com/1",
        },
      ],
    });

    const branch = "release/文档";
    const { items } = await searchBranchWithTreesApi("指南", branch);

    const item = items[0];
    const suffix = `/release/${encodeURIComponent("文档")}/docs/${encodeURIComponent("指南#v1.md")}`;
    expect(item?.download_url?.endsWith(suffix)).toBe(true);
    expect(item?.html_url?.endsWith(`/blob${suffix}`)).toBe(true);
    expect(item?.download_url).not.toContain("#");
  });

  it("searches path segments within the exact directory and reports truncation", async () => {
    mockedGetBranchTree.mockResolvedValue({
      truncated: true,
      tree: [
        { path: "docs/en/guide.md", type: "blob" },
        { path: "Docs/en/guide.md", type: "blob" },
        { path: "docs-v2/en/guide.md", type: "blob" },
        { path: "docs/en/guide.txt", type: "blob" },
      ],
    });
    const result = await searchBranchWithTreesApi("en/guide", "main", "docs", "md");
    expect(result.truncated).toBe(true);
    expect(result.items.map((item) => item.path)).toEqual(["docs/en/guide.md"]);
  });

  it("does not match a whole repository for whitespace", async () => {
    mockedGetBranchTree.mockResolvedValue(null);
    await expect(searchBranchWithTreesApi("  ", "main")).resolves.toEqual({
      items: [],
      truncated: false,
    });
  });

  it("accepts surrounding slashes but treats a single leading dot as part of the filename", async () => {
    mockedGetBranchTree.mockResolvedValue({
      truncated: false,
      tree: [
        { type: "blob", path: "docs/.ts" },
        { type: "blob", path: "docs/test.TS" },
      ],
    });
    const result = await searchBranchWithTreesApi("ts", "main", "/docs/", "ts");
    expect(result.items.map((item) => item.path)).toEqual(["docs/test.TS"]);
  });

  it("discards a listing returned after cancellation", async () => {
    const controller = new AbortController();
    mockedGetBranchTree.mockResolvedValue({ truncated: false, tree: [] });
    const result = searchBranchWithTreesApi("docs", "main", "", undefined, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("distinguishes an unavailable tree from an empty result", async () => {
    mockedGetBranchTree.mockResolvedValue(null);
    await expect(searchBranchWithTreesApi("guide", "main")).rejects.toThrow(
      "Branch tree unavailable",
    );
  });
});
