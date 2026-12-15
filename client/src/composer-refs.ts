/**
 * File references in the agent composer. Typing `@` offers agents and workspace files in one menu; a picked file is written
 * into the message as its path, the path, so agents read it as they always have. The chips over the
 * box are derived from that text, so editing around a reference keeps it and ✕ removes its text.
 */

const BOUNDARY_BEFORE = /(?:^|\s)$/;
const BOUNDARY_AFTER = /^(?:$|[\s.,;:!?)\]])/;

/** The files a reference may name: every loaded file and page, once each, sorted. Folders are not references. */
export function referenceCandidates(entries: readonly { path: string; kind: string }[], fileMtimes: Record<string, number>): string[] {
  const paths = new Set<string>();
  for (const entry of entries) if (entry.kind === "file") paths.add(entry.path);
  for (const path of Object.keys(fileMtimes)) paths.add(path);
  return [...paths].sort();
}

/**
 * The files an `@query` offers, best first, at most `limit`. A basename that starts with the query beats one that contains it,
 * which beats a path that contains it. The document on screen ranks first when it matches at all.
 */
export function rankFiles(paths: readonly string[], query: string, shown: string | undefined, limit = 8): string[] {
  const q = query.toLowerCase();
  const rank = (path: string): number => {
    if (path === shown) return -1;
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    if (base.startsWith(q)) return 0;
    if (base.includes(q)) return 1;
    return 2;
  };
  return paths
    .filter((path) => path.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b))
    .slice(0, limit);
}

/** Each candidate path written as a whole word in the text, in the order it first appears. */
export function referencesIn(text: string, paths: readonly string[]): string[] {
  const found: { path: string; at: number }[] = [];
  for (const path of paths) {
    let from = 0;
    while (from <= text.length) {
      const at = text.indexOf(path, from);
      if (at < 0) break;
      const end = at + path.length;
      if (BOUNDARY_BEFORE.test(text.slice(0, at)) && BOUNDARY_AFTER.test(text.slice(end))) {
        found.push({ path, at });
        break;
      }
      from = at + 1;
    }
  }
  return found.sort((a, b) => a.at - b.at).map((hit) => hit.path);
}

/** The text without every whole-word occurrence of `path`, and the single space that followed each. */
export function removeReference(text: string, path: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const at = text.indexOf(path, from);
    if (at < 0) break;
    const end = at + path.length;
    if (BOUNDARY_BEFORE.test(text.slice(0, at)) && BOUNDARY_AFTER.test(text.slice(end))) {
      out += text.slice(from, at);
      from = end + (text[end] === " " ? 1 : 0);
    } else {
      out += text.slice(from, at + 1);
      from = at + 1;
    }
  }
  return out + text.slice(from);
}
