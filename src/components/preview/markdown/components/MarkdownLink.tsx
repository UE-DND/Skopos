import { createContext, type AnchorHTMLAttributes } from "react";
import { Link } from "@mui/material";
import { isPlainLinkClick } from "@/utils/routing/urlManager";
import { useContentContext } from "@/contexts/unified";
import { resolveDocumentLink } from "../utils/linkNavigation";

export const InsideMarkdownLink = createContext(false);

interface MarkdownLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  sourcePath: string;
}

export function MarkdownLink({ href = "", sourcePath, children, ...props }: MarkdownLinkProps) {
  const { route, routeHref, navigateRoute } = useContentContext();
  const link = resolveDocumentLink(href, sourcePath, route);
  if (link.kind === "invalid") {
    return <>{children}</>;
  }
  const content = <InsideMarkdownLink value={true}>{children}</InsideMarkdownLink>;
  if (link.kind === "external") {
    return (
      <Link {...props} href={link.href} target="_blank" rel="noopener noreferrer" underline="hover">
        {content}
      </Link>
    );
  }

  return (
    <Link
      {...props}
      href={routeHref(link.target)}
      underline="hover"
      onClick={(event) => {
        if (isPlainLinkClick(event)) {
          event.preventDefault();
          navigateRoute(link.target);
        }
      }}
    >
      {content}
    </Link>
  );
}
