import type { ReactNode } from "react";

/** Inline Markdown for the notices: `code`, **bold** and links, as React elements and text, never as HTML. A link becomes its words,
 *  and, where it points off the page, the address after them: the window must not navigate away from the app. */
/** The website's address, which the notices' own links ("/products/journeyman/ai") are relative to. */
export const SITE = "crystalwardenlabs.com";

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)]+\))/g;

/** A link's words, with the address after them when the words are not the address. */
function linkText(text: string, href: string): string {
  if (href.startsWith("mailto:")) return text === href.slice(7) ? text : `${text} (${href.slice(7)})`;
  const shown = href.startsWith("/") ? `${SITE}${href}` : href.replace(/^https?:\/\//, "");
  return `${text} (${shown})`;
}

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [token] = m;
    if (m[1]) out.push(<code key={m.index}>{token.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={m.index}>{token.slice(2, -2)}</strong>);
    else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!;
      out.push(linkText(link[1], link[2]));
    }
    last = m.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
