import {
  useRef,
  isValidElement,
  type HTMLAttributes,
  type ReactNode,
  type TableHTMLAttributes,
} from "react";
import type { ExtraProps } from "react-markdown";
import { Box, IconButton, Tooltip, useTheme } from "@mui/material";
import { alpha } from "@mui/material/styles";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import { useI18n } from "@/contexts/I18nContext";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";

function CopyableBlock({
  className,
  buttonTitle,
  ariaLabel,
  getText,
  children,
}: {
  className?: string;
  buttonTitle: string;
  ariaLabel: string;
  getText: () => string | null;
  children: ReactNode;
}) {
  const theme = useTheme();
  const { t } = useI18n();
  const { copied, copy } = useCopyToClipboard();

  return (
    <Box
      className={className}
      sx={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 44px",
        gap: 0.5,
        alignItems: "start",
        width: "100%",
      }}
    >
      {children}
      <Tooltip
        title={copied ? t("ui.markdown.copy.copied") : buttonTitle}
        placement="left"
        enterDelay={200}
        leaveDelay={150}
      >
        <IconButton
          size="small"
          aria-label={copied ? t("ui.markdown.copy.copied") : ariaLabel}
          onClick={() => {
            const text = getText();
            if (text !== null) {
              void copy(text);
            }
          }}
          sx={{
            width: 44,
            height: 44,
            color: copied ? theme.palette.success.main : theme.palette.text.secondary,
            "&:hover": { bgcolor: alpha(theme.palette.primary.main, 0.08) },
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" },
          }}
        >
          {copied ? (
            <CheckRoundedIcon sx={{ fontSize: 20 }} />
          ) : (
            <ContentCopyRoundedIcon sx={{ fontSize: 20 }} />
          )}
        </IconButton>
      </Tooltip>
    </Box>
  );
}

export function MarkdownCodeBlock({
  node: _node,
  children,
  ...props
}: HTMLAttributes<HTMLPreElement> & ExtraProps) {
  const { t } = useI18n();
  const preRef = useRef<HTMLPreElement>(null);
  if (!isValidElement<HTMLAttributes<HTMLElement>>(children) || children.type !== "code") {
    return <pre {...props}>{children}</pre>;
  }
  const language = /(?:^|\s)language-(\S+)/u.exec(children.props.className ?? "")?.[1];
  return (
    <CopyableBlock
      buttonTitle={t("ui.markdown.copy.button")}
      ariaLabel={t("ui.markdown.copy.aria")}
      getText={() => preRef.current?.textContent.replace(/\n$/u, "") ?? null}
    >
      <pre
        {...props}
        ref={preRef}
        role="region"
        aria-label={
          language === undefined
            ? t("ui.markdown.codeBlock")
            : t("ui.markdown.languageBlock", { language })
        }
        data-language={language}
      >
        {children}
      </pre>
    </CopyableBlock>
  );
}

// KaTeX renders both visual and assistive text. Copy the source expression once.
function cellText(node: Node): string {
  if (node instanceof Element && node.classList.contains("katex")) {
    const tex = node.querySelector('annotation[encoding="application/x-tex"]');
    if (tex !== null) {
      return tex.textContent;
    }
  }
  return node.hasChildNodes()
    ? Array.from(node.childNodes, cellText).join("")
    : (node.textContent ?? "");
}

export function MarkdownTable({
  node: _node,
  children,
  className,
  ...props
}: TableHTMLAttributes<HTMLTableElement> & ExtraProps) {
  const { t } = useI18n();
  const tableRef = useRef<HTMLTableElement>(null);

  return (
    <CopyableBlock
      className="markdown-table-wrap"
      buttonTitle={t("ui.markdown.copy.tableButton")}
      ariaLabel={t("ui.markdown.copy.tableAria")}
      getText={() => {
        const table = tableRef.current;
        if (table === null) {
          return null;
        }
        return Array.from(table.rows, (row) =>
          Array.from(row.cells, (cell) =>
            cellText(cell)
              .replace(/[\r\n\t]+/g, " ")
              .trim(),
          ).join("\t"),
        ).join("\n");
      }}
    >
      <Box className="markdown-table-scroll" sx={{ overflowX: "auto", width: "100%" }}>
        <table ref={tableRef} className={className} {...props}>
          {children}
        </table>
      </Box>
    </CopyableBlock>
  );
}
