import { describe, expect, it } from "vite-plus/test";
import { parseGitLfsPointer, createStaticPathExcluder, toSafeBranchKey } from "./staticSnapshot";

describe("toSafeBranchKey", () => {
  it("keeps simple branch names unchanged", () => {
    expect(toSafeBranchKey("master")).toBe("master");
    expect(toSafeBranchKey("release-v1.2_0")).toBe("release-v1.2_0");
  });

  it("sanitizes slashes and special characters deterministically without percent encoding", () => {
    const keyA = toSafeBranchKey("feature/docs/v2");
    const keyB = toSafeBranchKey("feature/docs/v2");
    const keyC = toSafeBranchKey("feature-docs-v2");

    expect(keyA).toBe(keyB);
    expect(keyA).toMatch(/^feature-docs-v2~[0-9a-f]{8}$/u);
    expect(keyA).not.toContain("/");
    expect(keyA).not.toContain("%");
    expect(keyA).not.toBe(keyC);
  });

  it("keeps path keys distinct on case-insensitive filesystems and reserves the hashed namespace", () => {
    expect(toSafeBranchKey("Docs").toLowerCase()).not.toBe(toSafeBranchKey("docs"));
    const escaped = toSafeBranchKey("feature/docs");
    expect(toSafeBranchKey(escaped)).not.toBe(escaped);
  });
});

describe("parseGitLfsPointer", () => {
  it("detects valid Git LFS pointers and extracts real byte size", () => {
    const pointer = [
      "version https://git-lfs.github.com/spec/v1",
      "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393",
      "size 52428800",
      "",
    ].join("\n");

    expect(parseGitLfsPointer(pointer)).toEqual({
      oid: "4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393",
      size: 52428800,
    });
    expect(parseGitLfsPointer(new TextEncoder().encode(pointer))).toEqual({
      oid: "4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393",
      size: 52428800,
    });
  });

  it("checks UTF-8 bytes and rejects duplicate fields or free-form text", () => {
    const header = "version https://git-lfs.github.com/spec/v1\n";
    const fields = `oid sha256:${"a".repeat(64)}\nsize 15\n`;
    const pointer = header + fields;
    const extended = header + "ext-0-name value\n" + fields;
    expect(parseGitLfsPointer(extended)).toEqual({ oid: "a".repeat(64), size: 15 });
    expect(parseGitLfsPointer(pointer + "size 16\n")).toBeNull();
    expect(parseGitLfsPointer(pointer + "# sample pointer\n")).toBeNull();
    expect(
      parseGitLfsPointer(header + "ext-0-name " + "界".repeat(310) + "\n" + fields),
    ).toBeNull();
    const corrupt = new TextEncoder().encode(extended);
    corrupt[extended.indexOf("value")] = 255;
    expect(parseGitLfsPointer(corrupt)).toBeNull();
  });

  it("returns null for regular files", () => {
    expect(parseGitLfsPointer("# Hello World\n")).toBeNull();
    expect(parseGitLfsPointer(new Uint8Array(0))).toBeNull();
  });
});

describe("static snapshot exclusions", () => {
  const shouldExcludeStaticPath = createStaticPathExcluder();
  it("excludes sensitive and generated directories while allowing safe assets", () => {
    expect(shouldExcludeStaticPath(".git/config")).toBe(true);
    expect(shouldExcludeStaticPath("packages/app/node_modules/pkg/index.js")).toBe(true);
    expect(shouldExcludeStaticPath(".env")).toBe(true);
    expect(shouldExcludeStaticPath(".env.local")).toBe(true);
    expect(shouldExcludeStaticPath("certs/private.pem")).toBe(true);
    expect(shouldExcludeStaticPath("public/static-repo/manifest.json")).toBe(true);
    expect(shouldExcludeStaticPath("public/initial-content/manifest.json")).toBe(true);
    expect(shouldExcludeStaticPath("../secret.txt")).toBe(true);

    expect(shouldExcludeStaticPath(".env.example")).toBe(false);
    expect(shouldExcludeStaticPath(".github/assets/dark.png")).toBe(false);
    expect(shouldExcludeStaticPath("docs/guide.md")).toBe(false);
  });

  it("applies custom prefix and glob exclude patterns", () => {
    const excluded = createStaticPathExcluder([
      "archive",
      "**/*.tmp",
      "drafts/*.md",
      "**/private-?",
    ]);
    expect(excluded("a/private-b/data.json")).toBe(true);
    expect(excluded("a/private-bb/data.json")).toBe(false);
    expect(excluded("a/.env.prod/token")).toBe(true);
    expect(excluded("archive.zip")).toBe(false);
    expect(excluded("archive/old.zip")).toBe(true);
    expect(excluded("docs/notes.tmp")).toBe(true);
    expect(excluded("drafts/intro.md")).toBe(true);
    expect(excluded("src/App.tsx")).toBe(false);
  });
});
