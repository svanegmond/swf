import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pathBlock } from "../server/extensions/factory.ts";
import { markReloadDone, readSentinel } from "../server/extensions/reload.ts";

describe("file scope", () => {
  const ws = mkdtempSync(join(tmpdir(), "scope-"));
  it("allows the workspace and the temp dir, blocks everything else", () => {
    expect(pathBlock(ws, "read", { path: "src/a.ts" })).toBeUndefined();
    expect(pathBlock(ws, "write", { path: join(ws, "x.md") })).toBeUndefined();
    expect(pathBlock(ws, "read", { path: join(tmpdir(), "scratch.txt") })).toBeUndefined();
    expect(pathBlock(ws, "read", { path: "/etc/passwd" })).toMatch(/outside/);
    expect(pathBlock(ws, "edit", { path: "../../etc/hosts" })).toMatch(/outside/);
    expect(pathBlock(ws, "bash", { command: "cat /etc/passwd" })).toBeUndefined(); // bash is not fenced in process
  });
  it("follows symlinks out of the workspace", () => {
    const link = join(ws, "escape");
    symlinkSync("/etc", link);
    expect(pathBlock(ws, "read", { path: "escape/hostname" })).toMatch(/outside/);
  });
});

describe("reload sentinel", () => {
  it("boot marks a requested reload done without changing it on later boots", () => {
    const dir = mkdtempSync(join(tmpdir(), "rl-"));
    try {
      const file = join(dir, "reload.json");
      writeFileSync(file, JSON.stringify({ taskId: 5, requestedAt: 1, state: "requested" }));
      markReloadDone(file, 99);
      const expected = { taskId: 5, requestedAt: 1, state: "done", bootedAt: 99 };
      expect(readSentinel(file)).toEqual(expected);
      markReloadDone(file, 100);
      expect(readSentinel(file)).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
