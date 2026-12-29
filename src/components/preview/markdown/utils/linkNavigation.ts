import {
  getParentDirectory,
  resolveRepoRelativePath,
  type RepoRoute,
} from "@/utils/routing/urlManager";

export type DocumentLink =
  | { kind: "external"; href: string }
  | { kind: "repo"; target: RepoRoute }
  | { kind: "invalid" };

export function resolveDocumentLink(
  href: string,
  sourcePath: string,
  route: RepoRoute,
): DocumentLink {
  const link = href.trim();
  if (link === "") {
    return { kind: "invalid" };
  }
  if (/^(?:(?:https?|mailto|tel|ftp):|\/\/)/iu.test(link)) {
    return { kind: "external", href: link };
  }
  if (/^[a-z][\w+.-]*:/iu.test(link)) {
    return { kind: "invalid" };
  }

  const hashIndex = link.indexOf("#");
  const rawAnchor = hashIndex < 0 ? "" : link.slice(hashIndex + 1);
  const rawPath = (hashIndex < 0 ? link : link.slice(0, hashIndex)).split("?")[0] ?? "";
  try {
    const anchor = rawAnchor === "" ? {} : { anchor: decodeURIComponent(rawAnchor) };
    if (rawPath === "") {
      return {
        kind: "repo",
        target: {
          path: route.path,
          ...(route.preview !== undefined ? { preview: route.preview } : {}),
          ...anchor,
        },
      };
    }

    const entry = resolveRepoRelativePath(sourcePath, rawPath);
    if (entry === null) {
      return { kind: "invalid" };
    }
    if (entry === "") {
      return { kind: "repo", target: { path: "", ...anchor } };
    }
    return {
      kind: "repo",
      target: { path: getParentDirectory(entry), entry, ...anchor },
    };
  } catch (error) {
    if (!(error instanceof URIError)) {
      throw error;
    }
    return { kind: "invalid" };
  }
}

export function headingId(anchor: string): string {
  return `skopos-md-${anchor}`;
}

interface MarkdownNode {
  type: string;
  tagName?: string;
  value?: unknown;
  properties?: Record<string, unknown>;
  children?: MarkdownNode[];
}

function getHeadingText(node: MarkdownNode): string {
  if (node.type === "text" && typeof node.value === "string") {
    return node.value;
  }
  return node.children?.map(getHeadingText).join("") ?? "";
}

export function rehypeHeadingIds() {
  return (root: MarkdownNode) => {
    const suffixes = new Map<string, number>();
    const visit = (node: MarkdownNode) => {
      if (
        node.type === "element" &&
        node.tagName !== undefined &&
        /^h[1-6]$/u.test(node.tagName) &&
        node.properties !== undefined
      ) {
        const slug = getHeadingText(node)
          .toLowerCase()
          .trim()
          .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
          .replace(/\s/gu, "-");
        if (slug !== "") {
          let unique = slug;
          let suffix = suffixes.get(slug) ?? 0;
          while (suffixes.has(unique)) {
            suffix += 1;
            unique = `${slug}-${String(suffix)}`;
          }
          suffixes.set(slug, suffix);
          suffixes.set(unique, 0);
          node.properties["id"] = headingId(unique);
        }
      }
      node.children?.forEach(visit);
    };
    visit(root);
  };
}
