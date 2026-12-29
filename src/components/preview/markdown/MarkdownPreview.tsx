import { useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkAlert } from "remark-github-blockquote-alert";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import { Box, Paper, useTheme } from "@mui/material";
import "katex/dist/katex.min.css";
import { MarkdownPreviewSkeleton } from "@/components/ui/skeletons";
import { useContentContext } from "@/contexts/unified";
import type { MarkdownPreviewProps } from "./types";
import { createMarkdownStyles } from "./styles/markdownStyles";
import { MarkdownCodeBlock, MarkdownTable } from "./components/CopyableBlock";
import { MarkdownImage } from "./components/MarkdownImage";
import { MarkdownLink } from "./components/MarkdownLink";
import { headingId, rehypeHeadingIds } from "./utils/linkNavigation";

// Repository markup should not embed browsing contexts or change page metadata.
const BLOCKED_ELEMENTS = [
  "base",
  "embed",
  "form",
  "frame",
  "frameset",
  "iframe",
  "link",
  "meta",
  "object",
  "script",
  "style",
  "title",
];

// KaTeX mutates the macro dictionary for global definitions within a document.
function renderDocumentMath() {
  return rehypeKatex({
    strict: false,
    trust: false,
    maxSize: 100,
    output: "htmlAndMathml",
    macros: {
      "\\R": "\\mathbb{R}",
      "\\N": "\\mathbb{N}",
      "\\Z": "\\mathbb{Z}",
      "\\C": "\\mathbb{C}",
      "\\Q": "\\mathbb{Q}",
    },
    colorIsTextColor: true,
  });
}

export default function MarkdownPreview({
  readmeContent,
  loadingReadme,
  isSmallScreen,
  previewingItem,
}: MarkdownPreviewProps) {
  const theme = useTheme();
  const { route, repoBranch } = useContentContext();
  const markdownRef = useRef<HTMLDivElement>(null);
  const sourcePath =
    previewingItem?.path ?? (route.path === "" ? "README.md" : `${route.path}/README.md`);
  const hasReadmeContent = readmeContent !== null && readmeContent.length > 0;

  useEffect(() => {
    if (route.anchor === undefined || loadingReadme || markdownRef.current === null) {
      return;
    }
    const id = headingId(route.anchor);
    const heading = Array.from(markdownRef.current.querySelectorAll<HTMLElement>("[id]")).find(
      (el) => el.id === id || el.id === route.anchor,
    );
    heading?.scrollIntoView({ block: "start" });
  }, [route.anchor, route.path, route.preview, loadingReadme, readmeContent]);

  if (loadingReadme) {
    return <MarkdownPreviewSkeleton isSmallScreen={isSmallScreen} />;
  }
  if (!hasReadmeContent) {
    return null;
  }

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100%" }} ref={markdownRef}>
      <Paper square elevation={0} sx={createMarkdownStyles(theme, isSmallScreen)}>
        <Box
          key={readmeContent}
          className="markdown-body markdown-fade-in"
          data-color-mode={theme.palette.mode}
          data-light-theme="light"
          data-dark-theme="dark"
        >
          <ReactMarkdown
            disallowedElements={BLOCKED_ELEMENTS}
            remarkPlugins={[remarkGfm, remarkAlert, remarkMath]}
            rehypePlugins={[rehypeRaw, rehypeHeadingIds, renderDocumentMath]}
            components={{
              a: ({ href, children, node: _node, ...props }) =>
                href === undefined || href.trim().length === 0 ? (
                  <>{children}</>
                ) : (
                  <MarkdownLink {...props} href={href} sourcePath={sourcePath}>
                    {children}
                  </MarkdownLink>
                ),
              img: ({ src, node: _node, ...props }) =>
                typeof src !== "string" || src.trim().length === 0 ? null : (
                  <MarkdownImage
                    {...props}
                    key={JSON.stringify([repoBranch, sourcePath, src])}
                    src={src}
                    sourcePath={sourcePath}
                    repoBranch={repoBranch}
                  />
                ),
              pre: MarkdownCodeBlock,
              table: MarkdownTable,
            }}
          >
            {readmeContent}
          </ReactMarkdown>
        </Box>
      </Paper>
    </Box>
  );
}
