import { expect, it } from "vite-plus/test";
import {
  mergeSearchResults,
  sanitizeExtensions,
  type RepoSearchApiItem,
  type RepoSearchCodeItem,
} from "./useRepoSearch";

it("规范化扩展名并忽略空值和重复项", () => {
  expect(sanitizeExtensions([".TS", "ts", " md ", ".MD", ".", ""])).toEqual(["ts", "md"]);
});

it("按分支和路径去重，保留首次正文匹配及其他分支的同名文件", () => {
  const file = { name: "a.ts", path: "src/a.ts", branch: "main", sha: "abc" };
  const match: RepoSearchCodeItem = { ...file, source: "code-search", snippet: "first" };
  const entry: RepoSearchApiItem = {
    ...file,
    source: "github-api",
    type: "file",
    download_url: null,
  };
  const otherBranch = { ...entry, branch: "dev" };
  const otherPath = { ...entry, path: "lib/a.ts" };
  expect(
    mergeSearchResults(
      [match, { ...match, snippet: "second" }],
      [entry, otherBranch, otherPath, otherPath],
    ),
  ).toEqual([match, otherBranch, otherPath]);
});
