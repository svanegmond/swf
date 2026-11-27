import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostFiles, MAX_FILE_BYTES } from "../server/host-files.ts";

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "hf-"));
  const outside = mkdtempSync(join(tmpdir(), "hf-out-"));
  mkdirSync(join(root, ".swf"));
  writeFileSync(join(root, ".swf", "settings.json"), '{"refreshToken":"secret"}');
  writeFileSync(join(root, "a.csv"), "x,y\n1,2\n");
  writeFileSync(join(outside, "private.txt"), "private");
  symlinkSync(outside, join(root, "escape"));
  return { root, files: hostFiles(root) };
};

describe("host files", () => {
  it("reads and writes workspace files", () => {
    const { root, files } = setup();
    expect(files.read("a.csv")).toEqual({ filename: "a.csv", content: Buffer.from("x,y\n1,2\n") });
    files.write("out/b.bin", Buffer.from("hello"));
    expect(readFileSync(join(root, "out", "b.bin"), "utf8")).toBe("hello");
  });

  it("refuses credentials, history, escapes and symlinks that leave the workspace", () => {
    const { files } = setup();
    expect(() => files.read(".swf/settings.json")).toThrow(/not available/);
    expect(() => files.write(".swf/settings.json", Buffer.from("x"))).toThrow(/not available/);
    expect(() => files.read(".git/config")).toThrow(/not available/);
    expect(() => files.read("../etc/passwd")).toThrow(/invalid segment/);
    expect(() => files.read("escape/private.txt")).toThrow(/outside the workspace/);
    expect(() => files.write("escape/new.txt", Buffer.from("x"))).toThrow(/outside the workspace/);
  });

  it("stops at 5 MB in both directions", () => {
    const { root, files } = setup();
    writeFileSync(join(root, "big.bin"), Buffer.alloc(MAX_FILE_BYTES + 1));
    expect(() => files.read("big.bin")).toThrow(/limit is 5 MB/);
    expect(() => files.write("big2.bin", Buffer.alloc(MAX_FILE_BYTES + 1))).toThrow(/limit is 5 MB/);
    files.write("ok.bin", Buffer.alloc(MAX_FILE_BYTES));
  });

  it("reads a file of exactly the limit", () => {
    const { root, files } = setup();
    writeFileSync(join(root, "edge.bin"), Buffer.alloc(MAX_FILE_BYTES, 7));
    const read = files.read("edge.bin");
    expect(read.content.length).toBe(MAX_FILE_BYTES);
    expect(read.content[MAX_FILE_BYTES - 1]).toBe(7);
  });
});
