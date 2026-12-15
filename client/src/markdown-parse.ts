/** Pure block parser for the small markdown renderer; no DOM, so tests can import it. */
type ListItem = { text: string; checked?: boolean };

type Block =
  | { kind: "code"; lang: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "quote"; text: string }
  | { kind: "table"; rows: string[][] }
  | { kind: "hr" }
  | { kind: "para"; text: string };

const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+(?:\[([ xX])\]\s+)?(.*)$/;

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?|[\u2028\u2029]/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      blocks.push({ kind: "code", lang: fence[1]!, text: body.join("\n") });
    } else if (/^\s*$/.test(line)) i++;
    else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      i++;
    } else if (/^#{1,6}\s/.test(line)) {
      const level = /^#+/.exec(line)![0].length;
      blocks.push({ kind: "heading", level, text: line.replace(/^#+\s+/, "") });
      i++;
    } else if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: ListItem[] = [];
      for (; i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i]!); i++) {
        const match = LIST_ITEM.exec(lines[i]!)!;
        const mark = match[1];
        items.push(mark === undefined ? { text: match[2]! } : { text: match[2]!, checked: mark.toLowerCase() === "x" });
      }
      blocks.push({ kind: "list", ordered, items });
    } else if (/^>\s?/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i++) body.push(lines[i]!.replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", text: body.join(" ") });
    } else if (/^\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\|.*\|\s*$/.test(lines[i]!); i++) {
        if (/^\|[\s:|-]+\|\s*$/.test(lines[i]!)) continue;
        rows.push(lines[i]!.trim().slice(1, -1).split("|").map((cell) => cell.trim()));
      }
      blocks.push({ kind: "table", rows });
    } else {
      const body: string[] = [];
      for (; i < lines.length && !/^\s*$/.test(lines[i]!) && !/^(```|#{1,6}\s|>|\|)/.test(lines[i]!) && !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]!); i++) {
        body.push(lines[i]!);
      }
      if (body.length === 0) {
        body.push(line);
        i++;
      }
      blocks.push({ kind: "para", text: body.join(" ") });
    }
  }
  return blocks;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Workspace-relative path to a `/w/` URL. `..` that would leave the workspace is refused. */
export function workspaceFileUrl(rel: string): string | undefined {
  if (typeof rel !== "string") return undefined;
  const path = safeWorkspacePath(rel.replace(/\\/g, "/").split("/"));
  return path === undefined ? undefined : `/w/${path}`;
}

/** Markdown image href resolved against the open page, or the workspace root outside a page (chat). Remote http(s) URLs pass through. */
function markdownImageUrl(href: string, pagePath: string | undefined): string | undefined {
  const raw = href.trim().split(/[?#]/)[0] ?? "";
  if (raw === "") return undefined;
  if (SCHEME.test(raw)) return /^https?:\/\//i.test(raw) ? raw : undefined;
  if (raw.startsWith("//")) return undefined;
  if (raw.startsWith("/w/")) {
    try {
      return workspaceFileUrl(decodeURIComponent(raw.slice(3)));
    } catch {
      return undefined;
    }
  }
  if (raw.startsWith("/")) return undefined;
  const dir = (pagePath ?? "").split("/").slice(0, -1).filter((part) => part !== "");
  return workspaceFileUrl([...dir, ...raw.replace(/\\/g, "/").split("/")].join("/"));
}

export function imageToken(token: string, pagePath: string | undefined): { alt: string; src: string | undefined } | undefined {
  const match = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token);
  if (!match) return undefined;
  return { alt: match[1]!, src: markdownImageUrl(match[2]!, pagePath) };
}

function safeWorkspacePath(segments: string[]): string | undefined {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return undefined;
      out.pop();
      continue;
    }
    if (segment.includes("\0")) return undefined;
    out.push(segment);
  }
  if (out.length === 0 || out.some((segment) => segment.startsWith("factory.sqlite"))) return undefined;
  return out.map((segment) => encodeURIComponent(segment)).join("/");
}

/** Flip the `index`-th task checkbox in source (`[ ]` ↔ `[x]`). Returns undefined when that index is missing. */
export function toggleCheckboxAt(source: string, index: number): string | undefined {
  const re = /^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\](\s+)/gm;
  let n = 0;
  let found = false;
  const next = source.replace(re, (full, prefix: string, mark: string, space: string) => {
    if (n++ !== index) return full;
    found = true;
    return `${prefix}[${mark === " " ? "x" : " "}]${space}`;
  });
  return found ? next : undefined;
}
