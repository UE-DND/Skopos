import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ResolvedAssetLocation } from "../providers";

const { isStaticDataModeMock, resolveAssetUrlMock } = vi.hoisted(() => ({
  isStaticDataModeMock: vi.fn(() => false),
  resolveAssetUrlMock: vi.fn<(path: string, branch: string) => ResolvedAssetLocation | null>(
    () => null,
  ),
}));

vi.mock("@/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config")>();
  return {
    ...actual,
    getGithubConfig: () => ({ repoOwner: "o", repoName: "r", repoBranch: "main" }),
    isStaticDataMode: isStaticDataModeMock,
    getDataConfig: () => ({
      mode: isStaticDataModeMock() ? "static" : "api",
      staticBasePath: "/static-repo",
      maxTextPreviewBytes: 10 * 1024 * 1024,
    }),
  };
});

vi.mock("../providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../providers")>();
  return {
    ...actual,
    staticDataProvider: {
      ...actual.staticDataProvider,
      resolveAssetUrl: resolveAssetUrlMock,
    },
  };
});

vi.mock("../core/Config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/Config")>();
  return {
    ...actual,
    GITHUB_REPO_BRANCH: "main",
  };
});

import { ProxyUrlTransformer } from "./ProxyUrlTransformer";

describe("ProxyUrlTransformer.applyProxyToUrl", () => {
  beforeEach(() => {
    isStaticDataModeMock.mockReturnValue(false);
    resolveAssetUrlMock.mockReset();
    resolveAssetUrlMock.mockReturnValue(null);
  });
  it("encodes CJK path segments", () => {
    const result = ProxyUrlTransformer.applyProxyToUrl(
      "https://raw.githubusercontent.com/o/r/main/图片.png",
      "https://gh-proxy.com",
    );
    expect(result).toBe(
      "https://gh-proxy.com/raw.githubusercontent.com/o/r/main/%E5%9B%BE%E7%89%87.png",
    );
  });

  it("preserves query strings and fragments with CJK paths", () => {
    const result = ProxyUrlTransformer.applyProxyToUrl(
      "https://raw.githubusercontent.com/o/r/main/图.svg?raw=true#sec",
      "https://gh-proxy.com",
    );
    expect(result).toBe(
      "https://gh-proxy.com/raw.githubusercontent.com/o/r/main/%E5%9B%BE.svg?raw=true#sec",
    );
  });
});

const proxies = ["https://proxy.example/", "https://cdn.example/load?url="];
const branch = "feature/docs";
const source = "docs/README.md";
const { imageSources } = ProxyUrlTransformer;

describe("Markdown image sources", () => {
  beforeEach(() => {
    isStaticDataModeMock.mockReturnValue(true);
    resolveAssetUrlMock.mockReset();
    resolveAssetUrlMock.mockReturnValue(null);
  });

  it("preserves the pinned revision across distinct proxy attempts followed by one direct request", () => {
    const url = `https://raw.githubusercontent.com/o/r/${"c".repeat(40)}/docs/img%23.png`;
    resolveAssetUrlMock.mockReturnValue({ url, storage: "remote" });
    expect(
      imageSources("./img%23.png", source, branch, [...proxies, "https://proxy.example"]),
    ).toEqual([
      { proxy: proxies[0], url: `https://proxy.example/${url.slice(8)}` },
      { proxy: proxies[1], url: `https://cdn.example/load?url=${encodeURIComponent(url)}` },
      { url },
    ]);
  });

  it.each(["http-diagram.png", "github.com/logo.png", "图 #1.png", "notes%20.png"])(
    "resolves %s against the snapshot, decoding once before lookup",
    (filename) => {
      const url = "/static-repo/files/main/file.png";
      resolveAssetUrlMock.mockImplementation((path, ref) =>
        path === `docs/${filename}` && ref === branch ? { url, storage: "bundled" } : null,
      );
      const src = filename.split("/").map(encodeURIComponent).join("/");
      expect(imageSources(`./${src}?v=2#part`, source, branch, proxies)).toEqual([
        { url: url + "?v=2#part" },
      ]);
      expect(imageSources(url, source, branch, proxies)).toEqual([{ url }]);
    },
  );

  it("keeps a signed URL intact and applies SVG fragments outside the proxy query", () => {
    const url = "https://raw.githubusercontent.com/o/r/main/img.svg?key=a%2Bb&v=2";
    resolveAssetUrlMock.mockReturnValue({ url, storage: "remote" });
    const proxy = "https://cdn.example/load?url=";
    expect(imageSources("img.svg?raw=true#icon", source, branch, [proxy])).toEqual([
      { proxy, url: `${proxy}${encodeURIComponent(url)}#icon` },
      { url: `${url}#icon` },
    ]);
  });

  it("keeps literal special characters in the parent folder distinct from URL escapes", () => {
    expect(imageSources("img%23.png", "a#%/README.md", branch, [])).toEqual([
      { url: "https://raw.githubusercontent.com/o/r/feature/docs/a%23%25/img%23.png" },
    ]);
  });

  it("does not treat external images or proxy names inside a query as GitHub resources", () => {
    const url = "https://assets.example/icon.png?url=gh-proxy.com";
    expect(imageSources(url, source, branch, proxies)).toEqual([{ url }]);
    expect(imageSources("//cdn.example/icon.png", source, branch, proxies)).toEqual([
      { url: "https://cdn.example/icon.png" },
    ]);
    expect(imageSources("HTTPS://GitHub.Com.Example/img", source, branch, proxies)).toEqual([
      { url: "https://github.com.example/img" },
    ]);
  });

  it.each(["bad%GG", "%2Fother", "%00", "file:///logo", "https://user:pass@example.org/img"])(
    "rejects invalid image locations (%s)",
    (src) => expect(imageSources(src, source, branch, proxies)).toEqual([]),
  );

  it("routes API images through the site and keeps query parameters out of the repository path", () => {
    isStaticDataModeMock.mockReturnValue(false);
    const expected = [
      {
        url: "/api/github?action=getFileContent&path=docs%2Fimg%23.png&branch=feature%2Fdocs#part",
      },
    ];
    expect(imageSources("img%23.png?raw=true#part", source, branch, proxies)).toEqual(expected);
    expect(
      imageSources(
        "https://raw.githubusercontent.com/o/r/feature/docs/docs/img%23.png#part",
        source,
        branch,
        proxies,
      ),
    ).toEqual(expected);
    const url = "https://avatars.githubusercontent.com/u/1?v=4";
    expect(imageSources(url, source, branch, proxies)).toEqual([
      { url: `/api/github?action=getGitHubAsset&url=${encodeURIComponent(url)}` },
    ]);
  });

  it("only applies staticdn to raw resources and preserves embedded host-like paths", () => {
    const url = "https://raw.githubusercontent.com/o/r/main/raw.githubusercontent.com/图%23.png";
    const proxy = "https://raw.staticdn.net";
    expect(ProxyUrlTransformer.applyProxyToUrl(url, proxy)).toBe(
      "https://raw.staticdn.net/o/r/main/raw.githubusercontent.com/%E5%9B%BE%23.png",
    );
    const other = "https://example.org/raw.githubusercontent.com/x";
    expect(ProxyUrlTransformer.applyProxyToUrl(other, proxy)).toBe(other);
  });
});
