import { escapeRegExp } from "@/utils/string/escapeRegExp";

export function getHighlightRegex(keyword: string): RegExp | null {
  const tokens = [...new Set(keyword.trim().split(/\s+/).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  return tokens.length > 0 ? new RegExp(`(${tokens.join("|")})`, "giu") : null;
}
