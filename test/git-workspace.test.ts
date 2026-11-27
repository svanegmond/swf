import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { containedGitChanges, parsePorcelain, readGitDiff } from "../server/git-workspace.ts";
import type { DiffText, GitChange } from "../shared/protocol.ts";
import { fauxApp } from "./support/faux.ts";

const trash: string[] = [];
const open: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  for (const dir of trash.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "swf-git-"));
  trash.push(dir);
  return dir;
};

const git = (cwd: string, args: string[]) => {
  const result = spawnSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`${args.join(" ")}\n${result.stderr}`);
};

const commitAll = (cwd: string, message: string) => {
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-m", message]);
};

describe("parsePorcelain", () => {
  it("reads modified, untracked, and rename records and stops on a broken record", () => {
    const raw = " M a.txt\0?? b/c.txt\0R  new.txt\0old.txt\0C  copy.txt\0src.txt\0 M no-nul";
    expect(parsePorcelain(raw)).toEqual([
      { path: "a.txt", status: " M" },
      { path: "b/c.txt", status: "??" },
      { path: "new.txt", status: "R " },
      { path: "copy.txt", status: "C " },
    ]);
    expect(parsePorcelain("")).toEqual([]);
    expect(parsePorcelain("?? spaced name.txt\0")).toEqual([{ path: "spaced name.txt", status: "??" }]);
  });
});

describe("git status and diff", () => {
  it("lists changes inside the workspace and returns one file patch without writing", () => {
    const parent = temp();
    const child = join(parent, "child");
    mkdirSync(child);
    git(parent, ["init"]);
    writeFileSync(join(parent, "secret.txt"), "secret-contents\n");
    writeFileSync(join(child, "note.txt"), "same\n");
    commitAll(parent, "init");
    writeFileSync(join(parent, "secret.txt"), "secret-contents\nleaked\n");
    writeFileSync(join(child, "note.txt"), "same\nnext\n");
    writeFileSync(join(child, "fresh.txt"), "brand new\n");
    writeFileSync(join(child, "gone.txt"), "old\n");
    git(parent, ["add", "child/gone.txt"]);
    git(parent, ["commit", "-m", "gone"]);
    rmSync(join(child, "gone.txt"));

    const contain = (input: string) => {
      if (input.split("/").includes("..")) throw new Error("outside");
      return input;
    };
    const changes = containedGitChanges(child, contain);
    expect(changes.map((change) => change.path).sort()).toEqual(["fresh.txt", "gone.txt", "note.txt"]);
    expect(changes.find((change) => change.path === "note.txt")?.status).toBe(" M");
    expect(changes.find((change) => change.path === "fresh.txt")?.status).toBe("??");
    expect(changes.find((change) => change.path === "gone.txt")?.status.replace(/ /g, "")).toBe("D");
    expect(JSON.stringify(changes)).not.toContain("secret");

    const before = containedGitChanges(child, contain);
    const modified = readGitDiff(child, "note.txt");
    const untracked = readGitDiff(child, "fresh.txt");
    const deleted = readGitDiff(child, "gone.txt");
    const clean = readGitDiff(child, "missing-clean.txt");
    expect(modified.patch).toContain("+next");
    expect(modified.patch).not.toContain("secret");
    expect(untracked.patch).toContain("+brand new");
    expect(deleted.patch).toContain("-old");
    expect(clean.patch).toBe("");
    expect(containedGitChanges(child, contain)).toEqual(before);
  });

  it("shows a rename as the new path", () => {
    const dir = temp();
    git(dir, ["init"]);
    writeFileSync(join(dir, "old.txt"), "hello-renamed\n");
    commitAll(dir, "init");
    git(dir, ["mv", "old.txt", "new.txt"]);
    expect(containedGitChanges(dir, (input) => input)).toEqual([{ path: "new.txt", status: "R " }]);
    const patch = readGitDiff(dir, "new.txt");
    expect(patch).toMatchObject({ path: "new.txt" });
    expect(patch.patch).toContain("hello-renamed");
    expect(patch.patch).toMatch(/rename from|new\.txt/);
  });

  it("does not treat the path as a git option", () => {
    const dir = temp();
    const marker = join(temp(), "pwned.diff");
    git(dir, ["init"]);
    writeFileSync(join(dir, "keep.txt"), "keep\n");
    commitAll(dir, "keep");
    const diff = readGitDiff(dir, `--output=${marker}`);
    expect(diff.patch).toBe("");
    expect(existsSync(marker)).toBe(false);
  });

  it("drops a symlink that leaves the workspace", () => {
    const dir = temp();
    const outside = temp();
    git(dir, ["init"]);
    writeFileSync(join(dir, "inside.txt"), "inside\n");
    writeFileSync(join(outside, "secret.txt"), "secret-contents\n");
    commitAll(dir, "init");
    symlinkSync(join(outside, "secret.txt"), join(dir, "leak.txt"));
    const changes = containedGitChanges(dir, (input) => {
      if (input === "leak.txt") throw new Error("outside");
      return input;
    });
    expect(changes).toEqual([]);
    expect(JSON.stringify(changes)).not.toContain("secret-contents");
  });
});

describe("workspace git RPCs", () => {
  it("returns status and a patch, and refuses a path that escapes the workspace", async () => {
    const { app, dir } = await fauxApp({}, { files: { "notes.txt": "hi\n" } });
    open.push(app);
    git(dir, ["init"]);
    commitAll(dir, "init");
    writeFileSync(join(dir, "notes.txt"), "hi\nthere\n");
    writeFileSync(join(dir, "extra.txt"), "extra\n");

    const listed = (await app.operations.callFromBrowser("workspace_git_status", undefined)) as { changes: GitChange[] };
    expect(listed.changes.map((change) => change.path)).toEqual(["extra.txt", "notes.txt"]);
    expect(listed.changes.find((change) => change.path === "notes.txt")?.status).toBe(" M");

    const diff = (await app.operations.callFromBrowser("workspace_git_diff", { path: "notes.txt" })) as DiffText;
    expect(diff).toMatchObject({ path: "notes.txt" });
    expect(diff.patch).toContain("+there");

    const marker = join(temp(), "pwned.diff");
    const tricky = (await app.operations.callFromBrowser("workspace_git_diff", { path: `--output=${marker}` })) as DiffText;
    expect(tricky.patch).toBe("");
    expect(existsSync(marker)).toBe(false);

    await expect(app.operations.callFromBrowser("workspace_git_diff", { path: "../evil.txt" })).rejects.toThrow(/invalid|outside/);
    await expect(app.operations.callFromBrowser("workspace_git_diff", undefined)).rejects.toThrow("workspace_git_diff needs path");
    expect(existsSync(join(dir, "..", "evil.txt"))).toBe(false);
  });
});
