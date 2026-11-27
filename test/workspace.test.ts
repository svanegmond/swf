import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceEntry, WorkspaceRead } from "../shared/protocol.ts";
import { WorkspaceService } from "../server/workspace.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const make = () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  return { dir, ws: new WorkspaceService(dir) };
};

const text = (file: WorkspaceRead) => {
  if ("binary" in file) throw new Error("expected text");
  return file;
};

describe("WorkspaceService", () => {
  it("lists one level at the root and skips noise directories", () => {
    const { dir, ws } = make();
    mkdirSync(join(dir, ".swf"), { recursive: true });
    mkdirSync(join(dir, "pages", "notes"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, ".beads"), { recursive: true });
    mkdirSync(join(dir, "_worktrees", "x"), { recursive: true });
    writeFileSync(join(dir, "SYSTEM_PROMPT.md"), "# Prompt\n");
    writeFileSync(join(dir, ".swf", "settings.json"), "{}\n");
    writeFileSync(join(dir, "pages", "notes", "a.md"), "# A\n");
    writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "x");
    writeFileSync(join(dir, ".git", "config"), "x");
    writeFileSync(join(dir, ".beads", "bead.json"), "{}");
    writeFileSync(join(dir, "_worktrees", "x", "noop"), "x");
    writeFileSync(join(dir, "factory.sqlite"), "db");
    writeFileSync(join(dir, "factory.sqlite-wal"), "wal");
    const paths = ws.list().entries.map((entry) => entry.path);
    expect(paths).toContain("SYSTEM_PROMPT.md");
    expect(paths).toContain(".swf");
    expect(paths).toContain("pages");
    expect(paths).not.toContain(".swf/settings.json");
    expect(paths).not.toContain("pages/notes/a.md");
    expect(paths).not.toContain("node_modules");
    expect(paths).not.toContain(".git");
    expect(paths).not.toContain(".beads");
    expect(paths).not.toContain("_worktrees");
    expect(paths).not.toContain("factory.sqlite");
    const file = ws.list().entries.find((entry) => entry.path === "SYSTEM_PROMPT.md");
    expect(file).toMatchObject({ name: "SYSTEM_PROMPT.md", kind: "file", size: expect.any(Number) });
    expect(file).not.toHaveProperty("mtimeMs");
  });

  it("lists a subfolder at depth one and caps entry count", () => {
    const { dir, ws } = make();
    for (let index = 0; index < 3; index++) writeFileSync(join(dir, `f${index}.txt`), "x");
    const shallow = ws.list("", { depth: 1 });
    expect(shallow.entries.map((entry) => entry.path)).toEqual(["f0.txt", "f1.txt", "f2.txt"]);
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "sub", "inner.txt"), "x");
    expect(ws.list("sub").entries.map((entry) => entry.path)).toEqual(["sub/inner.txt"]);
    for (let index = 0; index < 5; index++) writeFileSync(join(dir, `cap${index}.txt`), "x");
    const capped = ws.list("", { depth: 1, limit: 4 });
    expect(capped.entries).toHaveLength(4);
    expect(capped.truncated).toBe(true);
  });

  it("reads text and reports binary without content", () => {
    const { dir, ws } = make();
    writeFileSync(join(dir, "note.txt"), "hello\n");
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    expect(text(ws.read("note.txt"))).toMatchObject({ content: "hello\n", encoding: "utf8" });
    const binary = ws.read("blob.bin");
    expect(binary).toMatchObject({ binary: true, size: 4 });
    expect("content" in binary).toBe(false);
  });

  it("refuses a text file over the size limit and still describes a large binary", () => {
    const { dir, ws } = make();
    writeFileSync(join(dir, "big.txt"), Buffer.alloc(2 * 1024 * 1024 + 1, "a"));
    writeFileSync(join(dir, "big.bin"), Buffer.concat([Buffer.from([0]), Buffer.alloc(2 * 1024 * 1024, "b")]));
    expect(() => ws.read("big.txt")).toThrow(/too large/);
    expect(ws.read("big.bin")).toMatchObject({ binary: true });
  });

  it("writes, uploads, and deletes a folder", () => {
    const { dir, ws } = make();
    ws.write("notes/todo.txt", "milk\n");
    expect(readFileSync(join(dir, "notes", "todo.txt"), "utf8")).toBe("milk\n");
    ws.upload("pic.bin", Buffer.from([9, 0, 9]).toString("base64"));
    expect(readFileSync(join(dir, "pic.bin"))).toEqual(Buffer.from([9, 0, 9]));
    mkdirSync(join(dir, "empty", "nested"), { recursive: true });
    expect(ws.list("empty", { depth: 2 }).entries.some((entry) => entry.path === "empty/nested" && entry.kind === "dir")).toBe(true);
    ws.delete("notes");
    expect(existsSync(join(dir, "notes"))).toBe(false);
    expect(() => ws.delete("missing.txt")).toThrow(/no such path/);
    expect(() => ws.write("empty", "x")).toThrow(/folder/);
  });

  it("refuses escapes, symlinks that leave the root, and the database files", () => {
    const { dir, ws } = make();
    const outside = mkdtempSync(join(tmpdir(), "ws-out-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "secret");
      symlinkSync(join(outside, "secret.txt"), join(dir, "secret.txt"));
      symlinkSync(join(outside, "pwned.txt"), join(dir, "broken"));
      symlinkSync(outside, join(dir, "link"));
      expect(() => ws.read("secret.txt")).toThrow(/outside/);
      expect(() => ws.write("broken", "x")).toThrow(/outside/);
      expect(existsSync(join(outside, "pwned.txt"))).toBe(false);
      expect(() => ws.write("link/nope.txt", "x")).toThrow(/outside/);
      expect(existsSync(join(outside, "nope.txt"))).toBe(false);
      expect(ws.list().entries.map((entry) => entry.path)).not.toContain("secret.txt");
      expect(() => ws.write("../evil.txt", "x")).toThrow(/invalid|outside/);
      expect(() => ws.delete("factory.sqlite")).toThrow(/not available/);
      expect(() => ws.read("factory.sqlite-wal")).toThrow(/not available/);
      writeFileSync(join(dir, "factory.sqlite"), "db");
      expect(() => ws.upload("factory.sqlite", Buffer.from("no").toString("base64"))).toThrow(/not available/);
      expect(readFileSync(join(dir, "factory.sqlite"), "utf8")).toBe("db");
      const inside = join(dir, "keep");
      mkdirSync(inside);
      writeFileSync(join(inside, "a.txt"), "a");
      symlinkSync(inside, join(dir, "alias"));
      ws.delete("alias");
      expect(existsSync(join(inside, "a.txt"))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("workspace RPCs", () => {
  it("lists and writes through the app without taking over pages", async () => {
    const { app, dir } = await fauxApp({}, { files: { "notes.txt": "hi\n", "pages/welcome.md": "# Hi\n" } });
    open.push(app);
    const listed = (await app.operations.callFromBrowser("workspace_list", {})) as { entries: WorkspaceEntry[] };
    const paths = listed.entries.map((entry) => entry.path);
    expect(paths).toContain("notes.txt");
    expect(paths).toContain("pages");
    expect(paths).toContain(".swf");
    expect(paths).not.toContain("pages/welcome.md");
    expect(paths.some((path) => path.startsWith("factory.sqlite"))).toBe(false);
    const underPages = (await app.operations.callFromBrowser("workspace_list", { path: "pages" })) as { entries: WorkspaceEntry[] };
    expect(underPages.entries.map((entry) => entry.path)).toContain("pages/welcome.md");
    const read = (await app.operations.callFromBrowser("workspace_read", { path: "notes.txt" })) as WorkspaceRead;
    expect(text(read).content).toBe("hi\n");
    await app.operations.callFromBrowser("workspace_write", { path: "notes.txt", content: "yo\n" });
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("yo\n");
    expect(app.pages.index().pages.map((page) => page.path)).toEqual(["welcome.md"]);
    await expect(app.operations.callFromBrowser("workspace_read", undefined)).rejects.toThrow("workspace_read needs path");
  });
});
