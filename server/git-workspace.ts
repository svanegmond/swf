import { spawnSync } from "node:child_process";
import type { DiffText, GitChange } from "../shared/protocol.ts";

const PATCH_LIMIT = 2 * 1024 * 1024;

/** Parse `git status --porcelain=v1 -z`. Rename and copy records append the original path after the first NUL. */
export function parsePorcelain(raw: string): GitChange[] {
  const changes: GitChange[] = [];
  let i = 0;
  while (i < raw.length) {
    if (raw.charCodeAt(i) === 0) {
      i += 1;
      continue;
    }
    if (i + 4 > raw.length) break;
    const status = raw.slice(i, i + 2);
    if (raw[i + 2] !== " ") break;
    const pathEnd = raw.indexOf("\0", i + 3);
    if (pathEnd < 0) break;
    const path = raw.slice(i + 3, pathEnd);
    i = pathEnd + 1;
    if (status.includes("R") || status.includes("C")) {
      const originEnd = raw.indexOf("\0", i);
      if (originEnd < 0) break;
      i = originEnd + 1;
    }
    if (path !== "") changes.push({ path, status });
  }
  return changes;
}

function git(cwd: string, args: string[], maxBuffer: number): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" },
    windowsHide: true,
  });
  if (result.error) {
    const err = result.error as NodeJS.ErrnoException;
    if (err.code === "ENOBUFS") return { status: result.status ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    if (err.code === "ETIMEDOUT") throw new Error("git timed out");
    if (err.code === "ENOENT") throw new Error("git is not installed");
    throw new Error(err.message);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function gitFailure(stderr: string, status: number): Error {
  const line = stderr
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  return new Error((line ?? `git exited ${status}`).replace(/^fatal:\s*/, ""));
}

function repoPrefix(cwd: string): string {
  const result = git(cwd, ["rev-parse", "--show-prefix"], 64 * 1024);
  if (result.status !== 0) throw gitFailure(result.stderr, result.status);
  let prefix = result.stdout.replace(/\n$/, "");
  if (prefix !== "" && !prefix.endsWith("/")) prefix = `${prefix}/`;
  return prefix;
}

/** `git status` prints paths from the repository root. Keep only the part under cwd. */
function underCwd(path: string, prefix: string): string | undefined {
  if (prefix === "") return path;
  if (!path.startsWith(prefix)) return undefined;
  const rel = path.slice(prefix.length);
  return rel === "" ? undefined : rel;
}

export function listGitChanges(cwd: string): GitChange[] {
  const result = git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."], 4 * 1024 * 1024);
  if (result.status !== 0) throw gitFailure(result.stderr, result.status);
  const prefix = repoPrefix(cwd);
  const changes: GitChange[] = [];
  for (const change of parsePorcelain(result.stdout)) {
    const path = underCwd(change.path, prefix);
    if (path !== undefined) changes.push({ path, status: change.status });
  }
  return changes;
}

/** Drop paths that the workspace root refuses. `contain` returns the canonical relative path or throws. */
export function containedGitChanges(cwd: string, contain: (path: string) => string): GitChange[] {
  const changes: GitChange[] = [];
  for (const change of listGitChanges(cwd)) {
    try {
      changes.push({ path: contain(change.path), status: change.status });
    } catch {
      // The path leaves the workspace, or the workspace blocks it.
    }
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return changes;
}

export function readGitDiff(cwd: string, rel: string): DiffText {
  const untracked = listGitChanges(cwd).some((change) => change.path === rel && change.status === "??");
  const args = untracked
    ? ["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", rel]
    : ["diff", "--no-color", "--no-ext-diff", "--find-renames", "-U3", "HEAD", "--", rel];
  const result = git(cwd, args, PATCH_LIMIT + 65_536);
  // git diff exits 1 when the two sides differ.
  if (result.stdout === "" && result.status !== 0 && result.status !== 1) throw gitFailure(result.stderr, result.status);
  let patch = result.stdout;
  if (patch.length > PATCH_LIMIT) patch = `${patch.slice(0, PATCH_LIMIT)}\n\n[truncated]\n`;
  return { path: rel, patch };
}
