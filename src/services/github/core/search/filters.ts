import { normalizeDirectoryPath } from "../content/pathUtils";

export function getSearchScope(pathPrefix = "", extensions: string | string[] = []) {
  const directory = normalizeDirectoryPath(pathPrefix);
  const values = Array.isArray(extensions) ? extensions : [extensions];
  return {
    prefix: directory === "/" ? "" : directory + "/",
    extensions: new Set(
      values.map((v) => v.trim().toLowerCase().replace(/^\./u, "")).filter(Boolean),
    ),
  };
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
