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
  return new RegExp(`^${regexStr}$`, "iu");
}

function matchesExcludePattern(normalizedPath: string, rawPattern: string): boolean {
  const pattern = normalizeStaticRelativePath(rawPattern.trim());
  if (pattern.length === 0) {
    return false;
  }
  if (!pattern.includes("*") && !pattern.includes("?")) {
    const lowerPath = normalizedPath.toLowerCase();
    const lowerPattern = pattern.toLowerCase();
    return lowerPath === lowerPattern || lowerPath.startsWith(`${lowerPattern}/`);
  }
  return globToRegExp(pattern).test(normalizedPath);
}

export function shouldExcludeStaticPath(
  relativePath: string,
  extraPatterns?: readonly string[],
): boolean {
  const normalized = normalizeStaticRelativePath(relativePath);
  if (normalized.length === 0) {
    return true;
  }
  const segments = normalized.split("/");
  if (segments.some((s) => s === "." || s === ".." || HARD_DENIED_SEGMENTS.has(s.toLowerCase()))) {
    return true;
  }
  const lowerPath = normalized.toLowerCase();
  if (HARD_DENIED_PREFIXES.some((p) => lowerPath === p || lowerPath.startsWith(`${p}/`))) {
    return true;
  }
  const basename = lowerPath.slice(lowerPath.lastIndexOf("/") + 1);
  if (
    HARD_DENIED_BASENAMES.has(basename) ||
    basename === ".env" ||
    (basename.startsWith(".env.") && !ALLOWED_ENV_BASENAMES.has(basename)) ||
    HARD_DENIED_EXTENSIONS.some((ext) => basename.endsWith(ext))
  ) {
    return true;
  }
  return extraPatterns?.some((p) => matchesExcludePattern(normalized, p)) === true;
}
