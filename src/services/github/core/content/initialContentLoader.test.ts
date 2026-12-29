import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadInitialContentPayload } from "./initialContentLoader";

vi.mock(import("@/config"), async (importOriginal) => ({
  ...(await importOriginal()),
  getGithubConfig: () => ({ repoOwner: "octo", repoName: "skopos", repoBranch: "main" }),
}));

const header = { version: 1, generatedAt: "2026-01-01", repo: { owner: "OCTO", name: "Skopos" } };
const manifest = { ...header, branches: { main: { payloadPath: "/initial-content/main.json" } } };
const payload = { ...header, branch: "main", directories: [], files: [] };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("loads the configured branch and normalizes off-site submodules like live listings", async () => {
  const submodule = {
    name: "vendor",
    path: "vendor",
    type: "file",
    sha: "abc",
    download_url: null,
    url: "https://api.github.com/example",
  };
  const entry = {
    ...submodule,
    git_url: null,
    html_url: null,
    _links: { git: null, html: null, self: submodule.url },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/initial-content/manifest.json") {
      return Response.json(manifest);
    }
    if (url === "/initial-content/main.json") {
      return Response.json({
        ...payload,
        directories: [{ path: "", contents: [entry] }],
        metadata: { allowReadmeHydration: true },
      });
    }
    return new Response(null, { status: 404 });
  });
  await expect(loadInitialContentPayload()).resolves.toEqual({
    ...payload,
    directories: [{ path: "", contents: [submodule] }],
    metadata: { allowReadmeHydration: true },
  });
});

const file = { path: "x", content: "example", sha: "abc" };
const item = {
  name: "x",
  path: "x",
  sha: "abc",
  url: "",
  html_url: null,
  git_url: null,
  download_url: null,
  type: "file",
};
it.each([
  { directories: [{ path: "docs", contents: [item] }] },
  {
    directories: [
      { path: "docs", contents: [] },
      { path: "/docs/", contents: [] },
    ],
  },
  { directories: [{ path: "", contents: [item] }], files: [{ ...file, sha: "changed" }] },
  { files: [file, { ...file, path: "/x" }] },
  { files: [{ ...file, path: "../x" }] },
  { generatedAt: "2025-12-31" },
  { repo: { owner: "octo", name: "other" } },
  { branch: "Main" },
  { directories: [{ path: "", contents: [null] }] },
])("rejects inconsistent or corrupt preloaded content %j", async (patch) => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(manifest))
      .mockResolvedValueOnce(Response.json({ ...payload, ...patch })),
  );
  await expect(loadInitialContentPayload()).resolves.toBeNull();
});

it("never requests a payload outside the preloaded files directory", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe("/initial-content/manifest.json");
    return Response.json({
      ...manifest,
      branches: { main: { payloadPath: "/initial-content/../config.json" } },
    });
  });
  await expect(loadInitialContentPayload()).resolves.toBeNull();
});

it("ignores partial manifests even when the JSON is parseable", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("manifest.json")
      ? Response.json(manifest, { status: 206 })
      : Response.json(payload),
  );
  await expect(loadInitialContentPayload()).resolves.toBeNull();
});

it("preserves cancellation if the transport reports a network failure", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", async () => {
    controller.abort();
    throw new TypeError("offline");
  });
  await expect(loadInitialContentPayload(controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});
