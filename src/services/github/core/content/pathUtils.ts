export const normalizeDirectoryPath = (path: string): string =>
  path.replace(/^\/+|\/+$/gu, "").replace(/\/+/gu, "/") || "/";

export const normalizeFilePath = (path: string): string => path.replace(/^\/+/u, "");

export const isRepoPath = (path: string): boolean =>
  path.isWellFormed() &&
  !/[\\\0]/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
