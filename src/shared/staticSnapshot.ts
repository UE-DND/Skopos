export interface GitLfsPointerInfo {
  oid: string;
  size: number;
}

const SAFE_BRANCH_KEY_REGEX = /^[a-z0-9._-]{1,48}$/u;
const LFS_VERSION_HEADER = "version https://git-lfs.github.com/spec/v1";
export const LFS_MAX_POINTER_BYTES = 1023;

const HARD_DENIED_SEGMENTS = new Set([".git", ".svn", ".hg", "node_modules", "dist", ".vite"]);
const HARD_DENIED_PREFIXES = [
  "public/static-repo",
  "public/initial-content",
  "public/pwa",
  ".vercel",
] as const;
const HARD_DENIED_BASENAMES = new Set([
  ".ds_store",
  "thumbs.db",
  ".gitkeep",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
]);
const ALLOWED_ENV_BASENAMES = new Set([".env.example", ".env.sample", ".env.template"]);
const HARD_DENIED_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"] as const;

function shortHexHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function toSafeBranchKey(branch: string): string {
  const trimmed = branch.trim();
  if (trimmed !== "." && trimmed !== ".." && SAFE_BRANCH_KEY_REGEX.test(trimmed)) {
    return trimmed;
  }
  const sanitized = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  const prefix =
    sanitized.length > 0 && sanitized !== "." && sanitized !== ".." ? sanitized : "branch";
  return `${prefix}~${shortHexHash(trimmed)}`;
}

export function parseGitLfsPointer(input: Uint8Array | string): GitLfsPointerInfo | null {
  if (input.length > LFS_MAX_POINTER_BYTES) {
    return null;
  }
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (bytes.length > LFS_MAX_POINTER_BYTES || bytes[0] !== LFS_VERSION_HEADER.charCodeAt(0)) {
    return null;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return null;
    }
    throw error;
  }
  const [header, ...lines] = text.replace(/\r\n/gu, "\n").replace(/\n$/u, "").split("\n");
  if (header !== LFS_VERSION_HEADER) {
    return null;
  }
  let previousKey = "";
  let oid: string | undefined;
  let size: number | undefined;
  for (const line of lines) {
    const match = /^([a-z0-9.-]+) ([^ \r\n\0][^\r\n\0]*)$/u.exec(line);
    const key = match?.[1];
    const value = match?.[2];
    if (key === undefined || value === undefined || key <= previousKey || key === "version") {
      return null;
    }
    previousKey = key;
    if (key === "oid" && /^sha256:[a-f0-9]{64}$/u.test(value)) {
      oid = value.slice(7);
    }
    if (key === "size" && /^\d+$/u.test(value)) {
      size = Number(value);
    }
  }
  return oid !== undefined && size !== undefined && Number.isSafeInteger(size)
    ? { oid, size }
    : null;
}

export const normalizeStaticRelativePath = (input: string): string =>
  input
    .replace(/\\/gu, "/")
    .replace(/\/+/gu, "/")
    .replace(/^\/+|\/+$/gu, "");

function globToRegExp(pattern: string): RegExp {
  const regexStr = pattern.replace(
    /\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/gu,
    (token) =>
      ({
        "**/": "(?:.*/)?",
        "**": ".*",
        "*": "[^/]*",
        "?": "[^/]",
      })[token] ?? `\\${token}`,
  );
  return new RegExp(`^${regexStr}(?:/|$)`, "isu");
}

// A flat Git or tar listing must skip the same subtrees as the directory walker.
export function createStaticPathExcluder(extraPatterns: readonly string[] = []) {
  const patterns = [...HARD_DENIED_PREFIXES, ...extraPatterns]
    .map((pattern) => normalizeStaticRelativePath(pattern.trim()))
    .filter(Boolean)
    .map(globToRegExp);
  return (relativePath: string): boolean => {
    const normalized = normalizeStaticRelativePath(relativePath);
    return (
      normalized === "" ||
      normalized
        .toLowerCase()
        .split("/")
        .some(
          (part) =>
            part === "." ||
            part === ".." ||
            HARD_DENIED_SEGMENTS.has(part) ||
            HARD_DENIED_BASENAMES.has(part) ||
            part === ".env" ||
            (part.startsWith(".env.") && !ALLOWED_ENV_BASENAMES.has(part)) ||
            HARD_DENIED_EXTENSIONS.some((ext) => part.endsWith(ext)),
        ) ||
      patterns.some((pattern) => pattern.test(normalized))
    );
  };
}
