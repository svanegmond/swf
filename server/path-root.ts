import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type PathRootOptions = {
  /** When true, resolve through symlinks and refuse escapes (workspace). When false, lexical prefix under root (pages). */
  followLinks: boolean;
  /** Refuse these segment names (optional). */
  blocked?: (segment: string) => boolean;
  /** Label for escape errors: `pages/` or `the workspace`. */
  outsideLabel: string;
};

const linked = (abs: string): boolean => {
  try {
    lstatSync(abs);
    return true;
  } catch {
    return false;
  }
};

/**
 * One path authority for a rooted tree.
 * Pages and Workspace keep separate product APIs; both resolve through this.
 */
export class PathRoot {
  readonly root: string;
  /** Directory to walk for listings: realpath when followLinks, else `root`. */
  readonly base: string;
  readonly #followLinks: boolean;
  readonly #blocked: ((segment: string) => boolean) | undefined;
  readonly #outsideLabel: string;

  constructor(root: string, options: PathRootOptions) {
    this.root = resolve(root);
    this.#followLinks = options.followLinks;
    this.#blocked = options.blocked;
    this.#outsideLabel = options.outsideLabel;
    this.base = options.followLinks ? realpathSync(this.root) : this.root;
  }

  /** True when `abs` stays inside this root. */
  contained(abs: string): boolean {
    return this.#followLinks ? this.#containedLinked(abs) : this.#containedLexical(abs);
  }

  /**
   * Resolve a relative path that must stay inside this root; callers own product rules like `.md`.
   */
  resolve(rel: string): { rel: string; abs: string } {
    if (typeof rel !== "string") throw new Error("path is required");
    const trimmed = rel.trim();
    const cleaned = trimmed.replace(/\\/g, "/");
    if (trimmed.startsWith("/") || trimmed.startsWith("\\") || isAbsolute(cleaned)) throw new Error(`path "${rel}" must be relative`);
    if (cleaned === "" || cleaned.endsWith("/")) throw new Error("path is empty");
    const parts = cleaned.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) throw new Error(`path "${rel}" has an invalid segment`);
    if (this.#blocked && parts.some((part) => this.#blocked!(part))) throw new Error(`path "${rel}" is not available`);
    const abs = resolve(this.base, cleaned);
    if (!this.contained(abs)) throw new Error(`path "${rel}" is outside ${this.#outsideLabel}`);
    return { rel: parts.join("/"), abs };
  }

  #containedLexical(abs: string): boolean {
    return abs === this.root || abs.startsWith(this.root + sep);
  }

  #within(abs: string): boolean {
    const rel = relative(this.base, abs);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
  }

  #containedLinked(abs: string, seen = new Set<string>()): boolean {
    const key = resolve(abs);
    if (seen.has(key)) return false;
    seen.add(key);
    const missing: string[] = [];
    let cursor = abs;
    while (!linked(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) return false;
      missing.push(basename(cursor));
      cursor = parent;
    }
    if (lstatSync(cursor).isSymbolicLink()) {
      const target = resolve(dirname(cursor), readlinkSync(cursor));
      const rest = missing.length === 0 ? target : join(target, ...missing.reverse());
      return this.#containedLinked(rest, seen);
    }
    let real: string;
    try {
      real = realpathSync(cursor);
    } catch {
      return false;
    }
    const full = missing.length === 0 ? real : join(real, ...missing.reverse());
    return this.#within(full);
  }
}
