import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { axiosGet } = vi.hoisted(() => ({
  axiosGet: vi.fn(),
}));

vi.mock("axios", () => ({
  default: {
    get: axiosGet,
  },
}));

import { clearBranchTreeCache, getBranchTree } from "./trees";

const firstCommit = "a".repeat(40);
const nextCommit = "b".repeat(40);
describe("getBranchTree", () => {
  beforeEach(() => {
    clearBranchTreeCache();
    axiosGet.mockReset();
  });

  it("pins each tree to the resolved commit and refreshes when the branch advances", async () => {
    let head = firstCommit;
    let treeAvailable = true;
    const original = [{ path: "a.ts", type: "blob" }];
    const updated = [{ path: "b.ts", type: "blob" }];
    axiosGet.mockImplementation(async (url: string) => {
      const query = new URL(url, "https://example.org").searchParams;
      if (query.get("action") === "getGitRef") {
        return { data: { object: { sha: head } } };
      }
      if (!treeAvailable) {
        throw new Error("Tree unavailable");
      }
      const revision = query.get("branch");
      return {
        data: {
          tree: revision === firstCommit ? original : revision === nextCommit ? updated : [],
        },
      };
    });
    await expect(getBranchTree("main")).resolves.toEqual(original);
    treeAvailable = false;
    await expect(getBranchTree("main")).resolves.toEqual(original);
    treeAvailable = true;
    head = nextCommit;
    await expect(getBranchTree("main")).resolves.toEqual(updated);
  });

  it("retries after network failures and invalid entries without caching an empty tree", async () => {
    const tree = [{ path: "guide.md", type: "blob" }];
    const fetchTree = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ data: { tree: [...tree, { type: "blob", path: 42 }] } })
      .mockResolvedValueOnce({ data: { tree } });
    axiosGet.mockImplementation((url: string) =>
      url.includes("getGitRef")
        ? Promise.resolve({ data: { object: { sha: firstCommit } } })
        : fetchTree(),
    );
    await expect(getBranchTree("main")).rejects.toThrow("offline");
    await expect(getBranchTree("main")).resolves.toBeNull();
    await expect(getBranchTree("main")).resolves.toEqual(tree);
  });

  it("keeps a request started before cache clearing out of the new cache", async () => {
    const oldTree = [{ path: "src/old.ts", type: "blob", sha: "old" }];
    const newTree = [{ path: "src/new.ts", type: "blob", sha: "new" }];
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<{ data: { tree: typeof oldTree } }>();
    const fetchTree = vi
      .fn()
      .mockImplementationOnce(() => {
        started.resolve();
        return pending.promise;
      })
      .mockResolvedValueOnce({ data: { tree: newTree } });
    axiosGet.mockImplementation((url: string) =>
      url.includes("action=getGitRef")
        ? Promise.resolve({ data: { object: { sha: firstCommit } } })
        : fetchTree(),
    );

    const oldRequest = getBranchTree("main");
    await started.promise;
    clearBranchTreeCache();
    pending.resolve({ data: { tree: oldTree } });

    await expect(oldRequest).resolves.toEqual(oldTree);
    await expect(getBranchTree("main")).resolves.toEqual(newTree);
  });

  it("discards a successful tree response after cancellation", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const delayed = Promise.withResolvers<{ data: { tree: unknown[] } }>();
    axiosGet
      .mockResolvedValueOnce({ data: { object: { sha: firstCommit } } })
      .mockImplementationOnce((_url, { signal }) => {
        started.resolve(signal);
        return delayed.promise;
      });
    const result = getBranchTree("main", controller.signal);
    const signal = await started.promise;
    controller.abort();
    delayed.resolve({ data: { tree: [] } });
    expect(signal.aborted).toBe(true);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("expires the branch fallback even when searches keep hitting it", async () => {
    vi.useFakeTimers();
    try {
      let path = "old";
      axiosGet.mockImplementation(async (url: string) =>
        url.includes("getGitRef")
          ? { data: { object: { sha: "invalid" } } }
          : { data: { tree: [{ type: "blob", path }] } },
      );
      await getBranchTree("main");
      vi.advanceTimersByTime(240000);
      path = "fresh";
      await expect(getBranchTree("main")).resolves.toEqual([{ path: "old", type: "blob" }]);
      vi.advanceTimersByTime(61000);
      await expect(getBranchTree("main")).resolves.toEqual([{ path: "fresh", type: "blob" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
