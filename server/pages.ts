import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  PAGES_DRILL_DEFAULT_DEPTH,
  PAGES_DRILL_DEFAULT_LIMIT,
  PAGES_DRILL_MAX_LIMIT,
  PAGES_INDEX_DEFAULT_LIMIT,
  PAGES_INDEX_MAX_LIMIT,
} from "../shared/pages-list.ts";
import {
  isPagesRelativePath,
  SURFACE_FILE_SUFFIX,
  type PageIndexRow,
  type PageInfo,
  type PageListDrill,
  type PageListEntry,
  type PageListIndex,
  type PagesIndexPush,
} from "../shared/protocol.ts";
import { atomicWrite } from "./fsutil.ts";
import { PathRoot } from "./path-root.ts";

function normalizePagesInput(input: string): string {
  const trimmed = input.trim();
  const cleaned = trimmed.replace(/\\/g, "/");
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || isAbsolute(cleaned)) throw new Error(`path "${input}" must be relative`);
  return cleaned.replace(/^pages\//, "");
}

/** Markdown pages under one directory. The tools, the UI RPCs and the watcher all go through this one class. */
export class PagesService {
  readonly dir: string;
  readonly #paths: PathRoot;
  #known = new Map<string, PageIndexRow>();
  #watcher: FSWatcher | undefined;
  #timer: NodeJS.Timeout | undefined;
  #poll: NodeJS.Timeout | undefined;
  #stamp = "";
  #listeners = new Set<(change: PagesIndexPush) => void>();

  constructor(dir: string) {
    this.dir = resolve(dir);
    mkdirSync(this.dir, { recursive: true });
    this.#paths = new PathRoot(this.dir, { followLinks: false, outsideLabel: "pages/" });
  }

  /** Normalize "a/b", "a/b.md" or the workspace path "pages/a/b.md" to "a/b.md" and refuse anything that leaves the pages directory. */
  resolvePath(input: string): { rel: string; abs: string } {
    const cleaned = normalizePagesInput(input);
    if (cleaned === "" || cleaned.endsWith("/")) throw new Error("page path is empty");
    return this.#resolveSegments(input, cleaned.endsWith(".md") ? cleaned : `${cleaned}.md`);
  }

  #resolveSegments(input: string, rel: string): { rel: string; abs: string } {
    if (!isPagesRelativePath(rel)) throw new Error(`path "${input}" has an invalid segment`);
    return this.#paths.resolve(rel);
  }

  #resolveFolder(input = ""): { rel: string; abs: string } {
    const cleaned = normalizePagesInput(input).replace(/\/+$/, "");
    if (cleaned !== "" && cleaned.split("/").some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) {
      throw new Error(`path "${input}" has an invalid segment`);
    }
    const rel = cleaned;
    const { abs } = rel === "" ? { abs: this.dir } : this.#paths.resolve(rel);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`no folder "${rel || input}" under pages/`);
    return { rel, abs };
  }

  /** First line of body text after the heading, for create/update returns. */
  static excerptOf(text: string): string {
    for (const line of text.split("\n")) {
      const clean = line.replace(/^[#>*\-+\s`|]+/, "").replace(/[*_`]/g, "").trim();
      if (clean && !/^#/.test(line)) return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean;
    }
    return "";
  }

  static titleOf(path: string, text: string): string {
    const heading = /^#\s+(.+)$/m.exec(text);
    return heading ? heading[1]!.trim() : (path.split("/").pop() ?? path).replace(/\.md$/, "");
  }

  /** Create a folder (and parents). Fine if it exists. */
  mkdir(path: string): { path: string } {
    const cleaned = normalizePagesInput(path).replace(/\/+$/, "");
    if (cleaned === "") throw new Error("folder path is empty");
    if (cleaned.split("/").some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) throw new Error(`path "${path}" has an invalid segment`);
    const { abs } = this.#paths.resolve(cleaned);
    mkdirSync(abs, { recursive: true });
    return { path: cleaned };
  }

  drill(input: { path?: string; depth?: number; limit?: number } = {}): PageListDrill {
    const depth = Math.max(1, input.depth ?? PAGES_DRILL_DEFAULT_DEPTH);
    const limit = Math.min(Math.max(1, input.limit ?? PAGES_DRILL_DEFAULT_LIMIT), PAGES_DRILL_MAX_LIMIT);
    const { rel: baseRel, abs: baseAbs } = this.#resolveFolder(input.path ?? "");
    const entries: PageListEntry[] = [];
    let truncated = false;

    const walk = (abs: string, rel: string, remaining: number, root: boolean) => {
      if (truncated) return;
      let dirEntries;
      try {
        dirEntries = readdirSync(abs, { withFileTypes: true });
      } catch (error) {
        if (root) {
          const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
          throw new Error(`cannot read folder "${rel || "pages"}" (${code})`);
        }
        truncated = true;
        return;
      }
      for (const entry of dirEntries) {
        if (truncated) return;
        if (entry.name.startsWith(".")) continue;
        const name = entry.name;
        const listed = entry.isDirectory() || (entry.isFile() && name.endsWith(".md"));
        if (!listed) continue;
        if (entries.length >= limit) {
          truncated = true;
          return;
        }
        const childRel = rel ? `${rel}/${name}` : name;
        const full = join(abs, name);
        if (entry.isDirectory()) {
          entries.push({ path: childRel, kind: "dir" });
          if (remaining > 1) walk(full, childRel, remaining - 1, false);
        } else {
          let stat;
          try {
            stat = statSync(full);
          } catch {
            continue;
          }
          entries.push({ path: childRel, kind: "page", mtimeMs: Math.round(stat.mtimeMs), size: stat.size });
        }
      }
    };

    walk(baseAbs, baseRel, depth, true);
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return truncated ? { entries, truncated: true } : { entries };
  }

  index(input: { limit?: number } = {}): PageListIndex {
    const limit = Math.min(Math.max(1, input.limit ?? PAGES_INDEX_DEFAULT_LIMIT), PAGES_INDEX_MAX_LIMIT);
    const pages = this.#indexRows();
    if (pages.length > limit) return { pages: pages.slice(0, limit), truncated: true };
    return { pages };
  }

  #indexRows(): PageIndexRow[] {
    const out: PageIndexRow[] = [];
    const walk = (abs: string) => {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = join(abs, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".md")) {
          let stat;
          try {
            stat = statSync(full);
          } catch {
            continue;
          }
          const path = relative(this.dir, full).split(sep).join("/");
          out.push({ path, mtimeMs: Math.round(stat.mtimeMs), size: stat.size });
        }
      }
    };
    if (existsSync(this.dir)) walk(this.dir);
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  }

  read(path: string): { path: string; content: string; mtimeMs: number } {
    const { rel, abs } = this.resolvePath(path);
    if (!existsSync(abs)) throw new Error(`no page "${rel}"`);
    return { path: rel, content: readFileSync(abs, "utf8"), mtimeMs: Math.round(statSync(abs).mtimeMs) };
  }

  create(path: string, content: string): PageInfo {
    const { rel, abs } = this.resolvePath(path);
    if (existsSync(abs)) throw new Error(`page "${rel}" already exists; use pages_update`);
    mkdirSync(dirname(abs), { recursive: true });
    atomicWrite(abs, content);
    return this.#info(rel, abs, content);
  }

  update(path: string, content: string, append = false): PageInfo {
    const { rel, abs } = this.resolvePath(path);
    if (!existsSync(abs)) throw new Error(`no page "${rel}"; use pages_create`);
    const next = append ? readFileSync(abs, "utf8") + content : content;
    atomicWrite(abs, next);
    return this.#info(rel, abs, next);
  }

  /** Persist a surface document under pages/. Path must end in .surface.json (pages-relative or pages/… from workspace). */
  writeSurface(input: string, content: string): { path: string; workspacePath: string; mtimeMs: number } {
    const cleaned = normalizePagesInput(input);
    if (!cleaned.endsWith(SURFACE_FILE_SUFFIX)) throw new Error(`surface path must end in "${SURFACE_FILE_SUFFIX}"`);
    const { rel: resolved, abs } = this.#resolveSegments(input, cleaned);
    mkdirSync(dirname(abs), { recursive: true });
    atomicWrite(abs, content);
    const mtimeMs = Math.round(statSync(abs).mtimeMs);
    if (this.#watcher) {
      const change = this.scan();
      if (change.changed.length > 0) for (const listener of this.#listeners) listener(change);
    }
    return { path: resolved, workspacePath: `pages/${resolved}`, mtimeMs };
  }

  delete(path: string): { path: string } {
    const { rel, abs } = this.resolvePath(path);
    if (!existsSync(abs)) throw new Error(`no page "${rel}"`);
    rmSync(abs);
    // drop folders the delete emptied, never the pages root
    for (let dir = dirname(abs); dir !== this.dir && this.#paths.contained(dir); dir = dirname(dir)) {
      if (readdirSync(dir).length > 0) break;
      rmSync(dir, { recursive: true });
    }
    return { path: rel };
  }

  #info(rel: string, abs: string, content: string): PageInfo {
    const stat = statSync(abs);
    return { path: rel, title: PagesService.titleOf(rel, content), excerpt: PagesService.excerptOf(content), mtimeMs: Math.round(stat.mtimeMs), size: stat.size };
  }

  /** Cheap change detector: names, sizes and mtimes of every page and folder, no file reads. */
  #fingerprint(): string {
    const parts: string[] = [];
    const walk = (abs: string) => {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = join(abs, entry.name);
        if (entry.isDirectory()) {
          parts.push(`${full}/`);
          walk(full);
        } else if (entry.name.endsWith(".md") || entry.name.endsWith(".surface.json")) {
          const stat = statSync(full);
          parts.push(`${full}:${stat.size}:${Math.round(stat.mtimeMs)}`);
        }
      }
    };
    if (existsSync(this.dir)) walk(this.dir);
    return parts.sort().join("|");
  }

  /** Stat-only re-index; report incremental page rows for WS push. */
  scan(): PagesIndexPush {
    const fingerprint = this.#fingerprint();
    const structureChanged = fingerprint !== this.#stamp;
    this.#stamp = fingerprint;
    const rows = this.#indexRows();
    const next = new Map(rows.map((row) => [row.path, row]));
    const changed: string[] = [];
    const updates: PageIndexRow[] = [];
    for (const [path, row] of next) {
      const before = this.#known.get(path);
      if (!before || before.mtimeMs !== row.mtimeMs || before.size !== row.size) {
        changed.push(path);
        updates.push(row);
      }
    }
    for (const path of this.#known.keys()) if (!next.has(path)) changed.push(path);
    if (structureChanged && changed.length === 0) changed.push("");
    this.#known = next;
    const unique = [...new Set(changed)];
    return { changed: unique, updates };
  }

  onChange(listener: (change: PagesIndexPush) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Watch the directory (recursive) and emit a change for every settled batch of file events. */
  start(): void {
    this.scan();
    const emit = () => {
      const change = this.scan();
      if (change.changed.length > 0) for (const listener of this.#listeners) listener(change);
    };
    this.#watcher = watch(this.dir, { recursive: true }, () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(emit, 80);
    });
    // Node's recursive watcher can lose a file after an atomic rename replaced it; a stat-only poll is the safety net.
    this.#poll = setInterval(() => {
      if (this.#fingerprint() !== this.#stamp) emit();
    }, 700);
    this.#poll.unref();
  }

  stop(): void {
    clearTimeout(this.#timer);
    clearInterval(this.#poll);
    this.#watcher?.close();
  }
}