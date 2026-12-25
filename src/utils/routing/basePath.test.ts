import { describe, expect, it } from "vite-plus/test";

import {
  buildAbsoluteAppUrl,
  buildAppPath,
  getAppBasePath,
  normalizeBaseUrl,
  stripBasePath,
} from "./basePath";

describe("basePath", () => {
  it("normalizes configured base urls", () => {
    expect(normalizeBaseUrl("skopos")).toBe("/skopos/");
    expect(normalizeBaseUrl("/skopos")).toBe("/skopos/");
    expect(normalizeBaseUrl("/skopos/")).toBe("/skopos/");
    expect(normalizeBaseUrl("/")).toBe("/");
  });

  it("builds app-local paths with base prefix", () => {
    expect(getAppBasePath("/skopos/")).toBe("/skopos");
    expect(buildAppPath("", "/skopos/")).toBe("/skopos/");
    expect(buildAppPath("docs/guide", "/skopos/")).toBe("/skopos/docs/guide");
    expect(buildAppPath("/docs/guide", "/skopos/")).toBe("/skopos/docs/guide");
  });

  it("strips the configured base from window pathname values", () => {
    expect(stripBasePath("/skopos/docs/guide", "/skopos/")).toBe("/docs/guide");
    expect(stripBasePath("/skopos", "/skopos/")).toBe("/");
    expect(stripBasePath("/docs/guide", "/skopos/")).toBe("/docs/guide");
  });

  it("builds absolute app urls from the configured base", () => {
    expect(
      buildAbsoluteAppUrl("assets/manifest.json", {
        baseUrl: "/skopos/",
        origin: "https://example.com",
      }),
    ).toBe("https://example.com/skopos/assets/manifest.json");
  });
});
