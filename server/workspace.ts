import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { WorkspaceEntry, WorkspaceList, WorkspaceRead } from "../shared/protocol.ts";
import { atomicWrite } from "./fsutil.ts";
import { PathRoot } from "./path-root.ts";

// node_modules is noise. .git is large and the file tree cannot usefully show it.
const SKIP_LIST = new Set(["node_modules", ".git", ".beads", "_worktrees"]);
const TEXT_LIMIT = 2 * 1024 * 1024;
const LIST_LIMIT = 2000;

const blocked = (name: string) => name.startsWith("factory.sqlite");

const linked = (abs: string): boolean => {
  try {
    lstatSync(abs);
    return true;
  } catch {
    return false;
  }
};

/**
 * Files and folders under one workspace root.
 * Path checks live in PathRoot. Callers pass a relative path and get a relative path back.
 */
export class WorkspaceService {
  readonly root: string;
  readonly #paths: PathRoot;

  constructor(root: string) {
    this.#paths = new PathRoot(root, {
      followLinks: true,
      blocked,
      outsideLabel: "the workspace",
    });
    this.root = this.#paths.root;
  }

  resolvePath(input: string): { rel: string; abs: string } {
    return this.#paths.resolve(input);
  }

  list(input = "", options?: { depth?: number; limit?: number }): WorkspaceList {
    const depth = options?.depth ?? 1;
    const limit = options?.limit ?? LIST_LIMIT;
    const { rel: baseRel, abs: baseAbs } = input === "" ? { rel: "", abs: this.#paths.base } : this.resolvePath(input);
    if (!statSync(baseAbs).isDirectory()) throw new Error(`"${baseRel || input}" is not a folder`);
    const out: WorkspaceEntry[] = [];
    let truncated = false;

    const walk = (abs: string, rel: string, remaining: number) => {
      if (truncated) return;
      let entries;
      try {
        entries = readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (truncated) return;
        if (entry.isSymbolicLink() || blocked(entry.name)) continue;
        if (entry.isDirectory() && SKIP_LIST.has(entry.name)) continue;
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        const full = join(abs, entry.name);
        if (entry.isDirectory()) {
          out.push({ path, name: entry.name, kind: "dir" });
          if (out.length >= limit) {
            truncated = true;
            return;
          }
          if (remaining > 1) walk(full, path, remaining - 1);
        } else if (entry.isFile()) {
          let stat;
          try {
            stat = statSync(full);
          } catch {
            continue;
          }
          out.push({ path, name: entry.name, kind: "file", size: stat.size });
          if (out.length >= limit) {
            truncated = true;
            return;
          }
        }
      }
    };

    walk(baseAbs, baseRel, depth);
    out.sort((a, b) => a.path.localeCompare(b.path));
    return truncated ? { entries: out, truncated: true } : { entries: out };
  }

  read(input: string): WorkspaceRead {
    const { rel, abs } = this.resolvePath(input);
    const stat = statSync(abs);
    if (!stat.isFile()) throw new Error(`"${rel}" is not a file`);
    const mtimeMs = Math.round(stat.mtimeMs);
    if (stat.size > TEXT_LIMIT) {
      if (headHasNul(abs, stat.size)) return { path: rel, binary: true, mtimeMs, size: stat.size };
      throw new Error(`"${rel}" is too large to open (${stat.size} bytes)`);
    }
    const buf = readFileSync(abs);
    if (buf.includes(0)) return { path: rel, binary: true, mtimeMs, size: stat.size };
    return { path: rel, content: buf.toString("utf8"), mtimeMs, encoding: "utf8" };
  }

  write(input: string, content: string): { path: string; mtimeMs: number } {
    if (typeof content !== "string") throw new Error("content is required");
    const { rel, abs } = this.#file(input);
    atomicWrite(abs, content);
    return { path: rel, mtimeMs: Math.round(statSync(abs).mtimeMs) };
  }

  delete(input: string): { path: string } {
    const { rel, abs } = this.resolvePath(input);
    if (!linked(abs)) throw new Error(`no such path "${rel}"`);
    if (lstatSync(abs).isSymbolicLink()) unlinkSync(abs);
    else rmSync(abs, { recursive: true });
    return { path: rel };
  }

  upload(input: string, bytesBase64: string): { path: string; mtimeMs: number; size: number } {
    if (typeof bytesBase64 !== "string") throw new Error("bytesBase64 is required");
    const { rel, abs } = this.#file(input);
    atomicWrite(abs, Buffer.from(bytesBase64, "base64"));
    const stat = statSync(abs);
    return { path: rel, mtimeMs: Math.round(stat.mtimeMs), size: stat.size };
  }

  #file(input: string): { rel: string; abs: string } {
    const located = this.resolvePath(input);
    if (linked(located.abs) && lstatSync(located.abs).isDirectory()) throw new Error(`"${located.rel}" is a folder`);
    return located;
  }
}

function headHasNul(abs: string, size: number): boolean {
  const fd = openSync(abs, "r");
  try {
    const n = Math.min(size, 8192);
    if (n === 0) return false;
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, 0);
    return buf.includes(0);
  } finally {
    closeSync(fd);
  }
}