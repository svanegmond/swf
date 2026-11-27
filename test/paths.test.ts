import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makePaths } from "../server/paths.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("makePaths database location", () => {
  it("defaults new workspaces to .swf/factory.sqlite", () => {
    vi.stubEnv("SWF_DB", undefined);
    const dir = mkdtempSync(join(tmpdir(), "swf-paths-"));
    dirs.push(dir);
    expect(makePaths(dir).dbFile).toBe(join(dir, ".swf", "factory.sqlite"));
  });

  it("ignores an existing root factory.sqlite", () => {
    vi.stubEnv("SWF_DB", undefined);
    const dir = mkdtempSync(join(tmpdir(), "swf-paths-"));
    dirs.push(dir);
    writeFileSync(join(dir, "factory.sqlite"), "");
    expect(makePaths(dir).dbFile).toBe(join(dir, ".swf", "factory.sqlite"));
  });

  it("honors SWF_DB over the workspace default", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-paths-"));
    dirs.push(dir);
    writeFileSync(join(dir, "factory.sqlite"), "");
    vi.stubEnv("SWF_DB", join(dir, "custom.sqlite"));
    expect(makePaths(dir).dbFile).toBe(join(dir, "custom.sqlite"));
  });
});
