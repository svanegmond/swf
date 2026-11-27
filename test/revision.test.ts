import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readRevision } from "../server/revision.ts";
import { fauxApp } from "./support/faux.ts";

describe("readRevision", () => {
  it("prefers the REVISION file over git", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-rev-"));
    writeFileSync(join(dir, "REVISION"), "abc123deadbeef\n");
    // A git HEAD would disagree; REVISION must win.
    execFileSync("git", ["init"], { cwd: dir });
    writeFileSync(join(dir, "tracked.txt"), "x\n");
    execFileSync("git", ["add", "tracked.txt"], { cwd: dir });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"], { cwd: dir });
    expect(readRevision(dir)).toBe("abc123deadbeef");
  });

  it("falls back to git HEAD when REVISION is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-rev-git-"));
    execFileSync("git", ["init"], { cwd: dir });
    writeFileSync(join(dir, "tracked.txt"), "x\n");
    execFileSync("git", ["add", "tracked.txt"], { cwd: dir });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"], { cwd: dir });
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    expect(readRevision(dir)).toBe(head);
  });

  it("returns null when neither REVISION nor git is available", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-rev-none-"));
    expect(readRevision(dir)).toBeNull();
  });
});

describe("revision on health and factory_status", () => {
  it("includes revision on /api/health and factory_status", async () => {
    const { app, factory } = await fauxApp();
    try {
      const health = await (await fetch(`http://127.0.0.1:${app.port}/api/health`)).json();
      expect(health).toMatchObject({ ok: true, revision: factory.revision });

      const status = (await app.operations.callFromBrowser("factory_status", {})) as { revision: string | null };
      expect(status.revision).toBe(factory.revision);
      // Development checkout: revision should resolve from git HEAD.
      expect(typeof status.revision).toBe("string");
      expect(status.revision!.length).toBeGreaterThan(7);
    } finally {
      await app.close();
    }
  });
});
