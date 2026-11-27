import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { describeLag } from "../shared/swf-good.ts";
import { swfGoodLag } from "../server/swf-good.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("reports commits behind and dirtiness, and stays quiet when current and clean", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf-good-"));
  dirs.push(dir);
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  expect(swfGoodLag(dir)).toBeUndefined();
  writeFileSync(join(dir, "a"), "1");
  git("add", "-A");
  git("commit", "-qm", "one");
  git("tag", "swf-good");
  expect(describeLag(swfGoodLag(dir))).toBeUndefined();
  writeFileSync(join(dir, "a"), "2");
  git("commit", "-qam", "two");
  writeFileSync(join(dir, "b"), "x");
  const lag = swfGoodLag(dir, Date.now() + 3 * 86_400_000);
  expect(lag).toMatchObject({ behind: 1, dirty: true });
  expect(describeLag(lag)).toMatch(/1 commit behind HEAD \(3d old\); uncommitted changes/);
});
