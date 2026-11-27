import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PathRoot } from "../server/path-root.ts";

describe("PathRoot", () => {
  it("lexical mode refuses paths outside the root and .. segments", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-lex-"));
    const root = new PathRoot(dir, { followLinks: false, outsideLabel: "pages/" });
    expect(root.resolve("a/b.md").rel).toBe("a/b.md");
    expect(() => root.resolve("../evil.md")).toThrow('path "../evil.md" has an invalid segment');
    expect(() => root.resolve("a/../../evil.md")).toThrow('path "a/../../evil.md" has an invalid segment');
    expect(() => root.resolve("a/./b.md")).toThrow(/invalid segment/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses absolute paths and leading slashes or backslashes", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-abs-"));
    const root = new PathRoot(dir, { followLinks: false, outsideLabel: "pages/" });
    expect(() => root.resolve("/etc/passwd")).toThrow('path "/etc/passwd" must be relative');
    expect(() => root.resolve("\\etc\\passwd")).toThrow('path "\\etc\\passwd" must be relative');
    rmSync(dir, { recursive: true, force: true });
  });

  it("contained() is false for a sibling directory that shares the root's name as a prefix", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-sib-"));
    const root = new PathRoot(dir, { followLinks: false, outsideLabel: "pages/" });
    expect(root.contained(join(dir, "a.md"))).toBe(true);
    expect(root.contained(`${dir}-evil/a.md`)).toBe(false);
    expect(root.contained(join(dir, "..", "a.md"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("linked mode refuses symlink escapes the way WorkspaceService did", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-link-"));
    const outside = mkdtempSync(join(tmpdir(), "pr-out-"));
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(dir, "secret.txt"));
    symlinkSync(outside, join(dir, "link"));
    const root = new PathRoot(dir, {
      followLinks: true,
      outsideLabel: "the workspace",
      blocked: (name) => name.startsWith("factory.sqlite"),
    });
    expect(() => root.resolve("secret.txt")).toThrow('path "secret.txt" is outside the workspace');
    expect(() => root.resolve("link/nope.txt")).toThrow('path "link/nope.txt" is outside the workspace');
    expect(() => root.resolve("../evil.txt")).toThrow('path "../evil.txt" has an invalid segment');
    expect(() => root.resolve("factory.sqlite")).toThrow('path "factory.sqlite" is not available');
    mkdirSync(join(dir, "ok"), { recursive: true });
    writeFileSync(join(dir, "ok", "a.txt"), "x");
    expect(root.resolve("ok/a.txt").rel).toBe("ok/a.txt");
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
});
