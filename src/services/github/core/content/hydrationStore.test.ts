import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { InitialContentHydrationPayload } from "@/types";
import {
  clearInitialContent,
  consumeHydratedDirectory,
  consumeHydratedFile,
  hydrateInitialContent,
  prepareInitialContent,
} from "./hydrationStore";

vi.mock(import("@/config"), async (importOriginal) => ({
  ...(await importOriginal()),
  getGithubConfig: () => ({ repoOwner: "octo", repoName: "docs", repoBranch: "feat/说明" }),
}));

const payload: InitialContentHydrationPayload = {
  version: 1,
  generatedAt: "2026-01-01",
  branch: "feat/说明",
  repo: { owner: "octo", name: "docs" },
  directories: [{ path: "", contents: [] }],
  files: [{ path: "README.md", content: "preloaded", sha: "first" }],
  metadata: { allowReadmeHydration: true },
};
const prefix = "https://raw.githubusercontent.com/Octo/docs/feat%2F%E8%AF%B4%E6%98%8E/";
const url = prefix + "README.md";

afterEach(() => {
  clearInitialContent();
  vi.unstubAllGlobals();
});

describe("single-use initial content", () => {
  it("does not substitute a different branch, URL origin or revision for the requested file", () => {
    hydrateInitialContent(payload);
    for (const wrong of [
      url.replace("feat", "Feat"),
      "https://example.org/" + url,
      url + "?v=newer",
      prefix + "%ZZ",
    ]) {
      expect(consumeHydratedFile(wrong, payload.branch)).toBeNull();
    }
    expect(consumeHydratedFile(url, payload.branch, "second")).toBeNull();
    expect(consumeHydratedFile(url + "?v=first", payload.branch)).toBe("preloaded");
    expect(consumeHydratedFile(url, payload.branch)).toBeNull();
  });

  it("matches renamed repositories by the configured path and blob revision", () => {
    const canonical = url.replace("/docs/", "/new-name/");
    hydrateInitialContent({
      ...payload,
      files: payload.files.map((file) => ({ ...file, downloadUrl: canonical })),
    });
    expect(
      consumeHydratedFile("https://example.org/wrong", payload.branch, "first", "README.md"),
    ).toBeNull();
    expect(consumeHydratedFile(canonical, payload.branch, "wrong", "README.md")).toBeNull();
    expect(consumeHydratedFile(canonical, payload.branch, "first", "README.md")).toBe("preloaded");
  });

  it("requires an explicit README opt-in and still hydrates other files", () => {
    hydrateInitialContent({
      ...payload,
      metadata: {},
      files: [...payload.files, { path: "guide.txt", content: "b2s=", encoding: "base64" }],
    });
    expect(consumeHydratedFile(url, payload.branch)).toBeNull();
    expect(consumeHydratedFile(prefix + "guide.txt", payload.branch)).toBe("ok");
  });

  it.each(["!", "/w=="])("discards only the corrupt encoded file (%s)", (content) => {
    hydrateInitialContent({
      ...payload,
      files: [...payload.files, { path: "broken", encoding: "base64", content }],
    });
    expect(consumeHydratedFile(prefix + "broken", payload.branch)).toBeNull();
    expect(consumeHydratedFile(url, payload.branch)).toBe("preloaded");
  });

  it("cancels one waiter without blocking on or discarding the shared directory", async () => {
    const delayed = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (input: string) =>
      input.endsWith("manifest.json") ? delayed.promise : Response.json({ ...payload, files: [] }),
    );
    prepareInitialContent(payload.branch);
    const controller = new AbortController();
    const first = consumeHydratedDirectory("", payload.branch, controller.signal);
    const second = consumeHydratedDirectory("", payload.branch);
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    delayed.resolve(
      Response.json({
        ...payload,
        branches: { [payload.branch]: { payloadPath: "/initial-content/branch.json" } },
      }),
    );
    await expect(second).resolves.toEqual([]);
  });

  it("preserves an unused directory on cancellation", async () => {
    hydrateInitialContent(payload);
    await expect(
      consumeHydratedDirectory("", payload.branch, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(consumeHydratedDirectory("", payload.branch)).resolves.toEqual([]);
  });

  it("clears pending data even if the preload finishes after cancellation", async () => {
    const started = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", async (input: string) => {
      if (input.endsWith("manifest.json")) {
        return Response.json({
          ...payload,
          branches: { [payload.branch]: { payloadPath: "/initial-content/feat%2Fdocs.json" } },
        });
      }
      started.resolve();
      return delayed.promise;
    });
    prepareInitialContent(payload.branch);
    const result = consumeHydratedDirectory("", payload.branch);
    await started.promise;
    clearInitialContent();
    delayed.resolve(Response.json(payload));
    await expect(result).resolves.toBeNull();
    expect(consumeHydratedFile(url, payload.branch)).toBeNull();
  });
});
