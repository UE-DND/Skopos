import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

let root: string;
vi.mock("./utils/paths.ts", () => ({ resolveRepoRoot: () => root }));

beforeEach(async () => {
  vi.resetModules();
  root = await mkdtemp(path.join(tmpdir(), "skopos-hydration-"));
  vi.stubEnv("GITHUB_TOKEN", "first,second");
  vi.stubEnv("MAX_TEXT_PREVIEW_SIZE", "1MB");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

const sha = "c".repeat(40);
const entry = {
  name: "README.md",
  path: "README.md",
  type: "file",
  sha,
  size: 5,
  download_url: "https://raw.githubusercontent.com/o/r/main/README.md?token=temporary",
};

async function generate(branch: string) {
  vi.stubEnv("GITHUB_REPO", "o/r@" + branch);
  await import("./generateInitialContent.ts");
  const dir = path.join(root, "public/initial-content");
  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  const { payloadPath } = manifest.branches[branch];
  const json = await readFile(path.join(root, "public", payloadPath), "utf8");
  return { payloadPath, json, payload: JSON.parse(json) };
}

it.each(["manifest", "feature/示例", "__proto__"])(
  "publishes an addressable payload pinned to the listed blob for %s",
  async (branch) => {
    const limited = new Response("retry", { status: 429 });
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      if (new Headers(options.headers).get("Authorization") === "token first") {
        return limited;
      }
      return url.includes("/contents?")
        ? Response.json([entry])
        : new Response(url.endsWith("/git/blobs/" + sha) ? "hello" : "moved");
    });
    const { payloadPath, json, payload } = await generate(branch);
    expect(limited.bodyUsed).toBe(true);
    expect(payloadPath).toMatch(/^\/initial-content\/payload-[\w.~-]+\.json$/u);
    expect(json).not.toContain("temporary");
    expect(payload).toMatchObject({ branch, files: [{ sha, content: "hello" }] });
  },
);

it.each([2, 2 * 1024 * 1024])(
  "keeps the directory but skips invalid or oversized README data (%i)",
  async (size) => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/contents?")) return Response.json([{ ...entry, size }]);
      requests.push(url);
      return new Response("longer");
    });
    const { payload } = await generate("main");
    expect(payload.directories[0].contents[0].name).toBe("README.md");
    expect(payload.files).toEqual([]);
    expect(requests).toEqual(
      size === 2 ? ["https://api.github.com/repos/o/r/git/blobs/" + sha] : [],
    );
  },
);
