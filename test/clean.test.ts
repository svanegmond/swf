import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const repo = join(import.meta.dirname, "..");

describe("npm run clean", () => {
  it("requires --yes and then wipes .swf except instance.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-clean-"));
    try {
      mkdirSync(join(dir, ".swf", "snippets"), { recursive: true });
      writeFileSync(join(dir, ".swf", "instance.json"), '{"port":4900}\n');
      writeFileSync(join(dir, ".swf", "settings.json"), "{}\n");
      writeFileSync(join(dir, ".swf", "factory.sqlite"), "db");
      writeFileSync(join(dir, ".swf", "snippets", "x.md"), "hi");
      mkdirSync(join(dir, "pages"));
      writeFileSync(join(dir, "pages", "keep.md"), "page");

      const dry = spawnSync("node", ["scripts/clean.mjs"], { cwd: repo, env: { ...process.env, SWF_ROOT: dir } });
      expect(dry.status).toBe(1);
      expect(existsSync(join(dir, ".swf", "factory.sqlite"))).toBe(true);

      const run = spawnSync("node", ["scripts/clean.mjs", "--yes"], { cwd: repo, env: { ...process.env, SWF_ROOT: dir } });
      expect(run.status).toBe(0);
      expect(readdirSync(join(dir, ".swf"))).toEqual(["instance.json"]);
      expect(existsSync(join(dir, "pages", "keep.md"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
