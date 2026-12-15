import { Fragment, type ReactNode } from "react";
import temml from "temml";
import { MermaidBlock } from "./mermaid-block.tsx";
import { imageToken, parseBlocks } from "./markdown-parse.ts";

const SAFE_LINK = /^(https?:\/\/|\/|#|\.{1,2}\/|mailto:)/i;

function math(tex: string, display: boolean, key: string): ReactNode {
  const html = temml.renderToString(tex, { displayMode: display, throwOnError: false });
  return <span key={key} className={display ? "md-math md-math-block" : "md-math"} dangerouslySetInnerHTML={{ __html: html }} />;
}

function inline(text: string, keyBase: string, pagePath: string | undefined): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(?:`[^`]+`|\\\([^\n]+?\\\)|\\\[[^\n]+?\\\]|\*\*[^*]+\*\*|~~[^~\s](?:[^~\n]*[^~\s])?~~|!\[[^\]]*\]\([^)\s]+\)|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)\s]+\)|https?:\/\/\S*[^\s.,;:!?)])/g;
  let last = 0;
  let index = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyBase}-${index++}`;
    const image = imageToken(token, pagePath);
    if (token.startsWith("\\(")) nodes.push(math(token.slice(2, -2), false, key));
    else if (token.startsWith("\\[")) nodes.push(math(token.slice(2, -2), true, key));
    else if (token.startsWith("`")) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (token.startsWith("**")) nodes.push(<strong key={key}>{inline(token.slice(2, -2), key, pagePath)}</strong>);
    else if (token.startsWith("~~")) nodes.push(<del key={key}>{inline(token.slice(2, -2), key, pagePath)}</del>);
    else if (image) {
      if (image.src) nodes.push(<img key={key} src={image.src} alt={image.alt} />);
      else if (image.alt) nodes.push(image.alt);
    } else if (token.startsWith("*")) nodes.push(<em key={key}>{inline(token.slice(1, -1), key, pagePath)}</em>);
    else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = link?.[2] ?? token;
      nodes.push(
        SAFE_LINK.test(href) ? (
          <a key={key} href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">
            {link?.[1] ?? href}
          </a>
        ) : (
          token
        ),
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ source, pagePath, onToggleCheckbox }: { source: string; pagePath?: string; onToggleCheckbox?: (index: number) => void }) {
  let checkboxIndex = 0;
  return (
    <div className="md">
      {parseBlocks(source).map((block, index) => {
        const key = `b${index}`;
        switch (block.kind) {
          case "code":
            if (block.lang === "mermaid") return <MermaidBlock key={key} source={block.text} />;
            return (
              <pre key={key} data-lang={block.lang}>
                <code>{block.text}</code>
              </pre>
            );
          case "heading": {
            const Tag = `h${Math.min(block.level, 6)}` as "h1";
            return <Tag key={key}>{inline(block.text, key, pagePath)}</Tag>;
          }
          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag key={key} className={block.items.some((item) => item.checked !== undefined) ? "task-list" : undefined}>
                {block.items.map((item, n) => {
                  if (item.checked === undefined) {
                    return <li key={n}>{inline(item.text, `${key}-${n}`, pagePath)}</li>;
                  }
                  const box = checkboxIndex++;
                  return (
                    <li key={n} className="task-item">
                      <label className="task-check">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          disabled={onToggleCheckbox === undefined}
                          data-checkbox={box}
                          onChange={() => onToggleCheckbox?.(box)}
                        />
                        <span>{inline(item.text, `${key}-${n}`, pagePath)}</span>
                      </label>
                    </li>
                  );
                })}
              </Tag>
            );
          }
          case "quote":
            return <blockquote key={key}>{inline(block.text, key, pagePath)}</blockquote>;
          case "table":
            return (
              <table key={key}>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <Fragment key={c}>{r === 0 ? <th>{inline(cell, `${key}-${r}-${c}`, pagePath)}</th> : <td>{inline(cell, `${key}-${r}-${c}`, pagePath)}</td>}</Fragment>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          case "hr":
            return <hr key={key} />;
          default:
            return <p key={key}>{inline(block.text, key, pagePath)}</p>;
        }
      })}
    </div>
  );
}
