import { describe, expect, it } from "vite-plus/test";
import { rehypeHeadingIds, resolveDocumentLink } from "./linkNavigation";

const route = { path: "docs", preview: "README.md" };

describe("resolveDocumentLink", () => {
  it("preserves the current preview and decodes its heading link", () => {
    expect(resolveDocumentLink("#%E6%A0%87%E9%A2%98", "docs/README.md", route)).toEqual({
      kind: "repo",
      target: { ...route, anchor: "标题" },
    });
  });

  it("resolves cross-directory links and leaves entry type for the repository", () => {
    expect(resolveDocumentLink("../guide.v2/README#usage", "docs/README.md", route)).toEqual({
      kind: "repo",
      target: {
        path: "guide.v2",
        entry: "guide.v2/README",
        anchor: "usage",
      },
    });
  });

  it("uses the repository root for absolute paths and decodes each name once", () => {
    expect(resolveDocumentLink("/Bibliography%2520notes.md", "docs/README.md", route)).toEqual({
      kind: "repo",
      target: {
        path: "",
        entry: "Bibliography%20notes.md",
      },
    });
  });

  it("keeps external links actionable and avoids misinterpreting unavailable anchors", () => {
    expect(resolveDocumentLink("https://example.org/docs", "docs/README.md", route)).toEqual({
      kind: "external",
      href: "https://example.org/docs",
    });
    expect(resolveDocumentLink("#invalid%xx", "docs/README.md", route)).toEqual({
      kind: "invalid",
    });
  });
});

it("reserves explicit numeric headings while numbering repeated Markdown anchors", () => {
  const headings = ["Title", "Title-1", "Title", "Title", "Title-1"].map((value) => ({
    type: "element",
    tagName: "h2",
    properties: {},
    children: [{ type: "text", value }],
  }));
  rehypeHeadingIds()({ type: "root", children: headings });
  expect(headings.map(({ properties }) => properties)).toEqual([
    { id: "skopos-md-title" },
    { id: "skopos-md-title-1" },
    { id: "skopos-md-title-2" },
    { id: "skopos-md-title-3" },
    { id: "skopos-md-title-1-1" },
  ]);
});
