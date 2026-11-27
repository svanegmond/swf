import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { CODE_ROOT } from "./paths.ts";

/**
 * Running source revision: `REVISION` beside the install (deploy writes `/opt/swf/REVISION`),
 * else `git rev-parse HEAD` in a development checkout, else `null`.
 */
export function readRevision(codeRoot: string = CODE_ROOT): string | null {
  try {
    const text = readFileSync(join(codeRoot, "REVISION"), "utf8").trim();
    if (text.length > 0) return text;
  } catch {
    // no REVISION file
  }
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: codeRoot, encoding: "utf8" });
  if (git.status === 0) {
    const sha = git.stdout.trim();
    if (sha.length > 0) return sha;
  }
  return null;
}
