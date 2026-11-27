import { spawnSync } from "node:child_process";
import type { SwfGoodLag } from "../shared/swf-good.ts";

/** Undefined without git or without the tag. */
export function swfGoodLag(codeRoot: string, now = Date.now()): SwfGoodLag | undefined {
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: codeRoot, encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : undefined;
  };
  const sha = git("rev-parse", "--short", "swf-good");
  const behind = git("rev-list", "--count", "swf-good..HEAD");
  const tagged = git("log", "-1", "--format=%ct", "swf-good");
  const status = git("status", "--porcelain");
  if (sha === undefined || behind === undefined || tagged === undefined || status === undefined) return undefined;
  return { sha, behind: Number(behind), ageMs: now - Number(tagged) * 1000, dirty: status !== "" };
}
