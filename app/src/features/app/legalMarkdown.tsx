import type { ReactNode } from "react";
import { renderInline } from "./legalInline";

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

const isRule = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(line.trim());

/**
 * Renders the small Markdown subset the notices use (headings, paragraphs, lists, quotes, tables) as React elements. It
 * never sets HTML from the text and makes no anchors (see legalInline.tsx). `top` is the heading level a `##` becomes,
 * since the dialog's own title is the page's `h2` and each notice sits under an `h3`.
 */
export function LegalMarkdown({ source, top = 4 }: { source: string; top?: number }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  const Heading = (level: number, text: string, key: number) => {
    const Tag = `h${Math.min(6, top + level - 2)}` as "h4";
    return <Tag key={key}>{renderInline(text)}</Tag>;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
    } else if (/^#{2,4} /.test(line)) {
      const [, hashes, text] = /^(#+) (.*)$/.exec(line)!;
      blocks.push(Heading(hashes.length, text, i));
      i++;
    } else if (line.startsWith("|") && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].startsWith("|")) rows.push(cells(lines[j++]));
      blocks.push(
        <table key={i} className="legal-table">
          <thead>
            <tr>
              {head.map((h, k) => (
                <th key={k} scope="col">
                  {renderInline(h)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) => (
              <tr key={k}>
                {r.map((c, n) => (
                  <td key={n}>{renderInline(c)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      i = j;
    } else if (/^(- |\d+\. )/.test(line)) {
      const ordered = /^\d+\. /.test(line);
      const items: string[] = [];
      let j = i;
      while (j < lines.length && /^(- |\d+\. )/.test(lines[j])) items.push(lines[j++].replace(/^(- |\d+\. )/, ""));
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={i}>
          {items.map((t, k) => (
            <li key={k}>{renderInline(t)}</li>
          ))}
        </Tag>,
      );
      i = j;
    } else if (line.startsWith(">")) {
      const quoted: string[] = [];
      let j = i;
      while (j < lines.length && lines[j].startsWith(">")) quoted.push(lines[j++].replace(/^> ?/, ""));
      blocks.push(<blockquote key={i}>{renderInline(quoted.join(" ").trim())}</blockquote>);
      i = j;
    } else {
      const para: string[] = [];
      let j = i;
      while (j < lines.length && lines[j].trim() !== "" && !/^(#{2,4} |- |\d+\. |>|\|)/.test(lines[j]))
        para.push(lines[j++]);
      if (para.length === 0) para.push(lines[j++]);
      blocks.push(<p key={i}>{renderInline(para.join(" "))}</p>);
      i = j;
    }
  }
  return <>{blocks}</>;
}
