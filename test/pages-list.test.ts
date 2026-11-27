import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PagesService } from "../server/pages.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

/** CI's node image runs as root, and root ignores mode 0. Drop to nobody so the drill hits EACCES. */
function drillLimited(dir: string, input: { path?: string; depth?: number; limit?: number } = {}) {
  if (typeof process.getuid !== "function" || process.getuid() !== 0) {
    try {
      const drill = new PagesService(dir).drill(input);
      return { truncated: drill.truncated === true, paths: drill.entries.map((entry) => entry.path) };
    } catch (error) {
      return { message: error instanceof Error ? error.message : String(error) };
    }
  }
  const id = spawnSync("id", ["-u", "nobody"], { encoding: "utf8" });
  if (id.status !== 0) throw new Error(id.stderr || "id nobody failed");
  const child = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", fileURLToPath(new URL("./support/drill-unprivileged.ts", import.meta.url))],
    { encoding: "utf8", env: { ...process.env, DRILL_UID: id.stdout.trim(), DRILL_DIR: dir, DRILL_INPUT: JSON.stringify(input) } },
  );
  if (child.status !== 0) throw new Error(child.stderr || `drill child exited ${child.status}`);
  return JSON.parse(child.stdout) as { truncated?: boolean; paths?: string[]; message?: string };
}

function sizeOf(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

function stressPageFiles(count: number) {
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    files[`pages/bucket-${i % 10}/page-${i}.md`] = `# P${i}\n\n${"body ".repeat(120)}\n`;
  }
  return files;
}

describe("pages_list drill and index", () => {
  it("drill default stays within agent budget on a stress tree", async () => {
    const { app } = await fauxApp({}, { files: stressPageFiles(200) });
    open.push(app);
    const drill = await app.operations.callFromBrowser("pages_list", {});
    expect(drill).toMatchObject({ entries: expect.any(Array) });
    const entries = (drill as { entries: unknown[] }).entries;
    expect(entries.length).toBeLessThanOrEqual(128);
    expect(sizeOf(drill)).toBeLessThanOrEqual(32 * 1024);
    const index = await app.operations.callFromBrowser("pages_list", { index: true });
    expect((index as { pages: unknown[] }).pages).toHaveLength(200);
    expect(sizeOf(index)).toBeGreaterThan(sizeOf(drill));
  });

  it("does not mark a complete one-page drill truncated", () => {
    const pages = new PagesService(mkdtempSync(join(tmpdir(), "pages-one-")));
    writeFileSync(join(pages.dir, "only.md"), "# only\n");
    const one = pages.drill({ limit: 1 });
    expect(one.truncated).toBeUndefined();
    expect(one.entries).toHaveLength(1);
    writeFileSync(join(pages.dir, "second.md"), "# second\n");
    const capped = pages.drill({ limit: 1 });
    expect(capped.truncated).toBe(true);
    expect(capped.entries).toHaveLength(1);
  });

  it("marks a drill truncated when a nested folder cannot be read, and throws when the root cannot", () => {
    const pages = new PagesService(mkdtempSync(join(tmpdir(), "pages-deny-")));
    const sub = join(pages.dir, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "a.md"), "# a\n");
    chmodSync(pages.dir, 0o755);
    chmodSync(sub, 0);
    try {
      const drill = drillLimited(pages.dir, { depth: 2, limit: 10 });
      expect(drill.message).toBeUndefined();
      expect(drill.truncated).toBe(true);
      expect(drill.paths).toEqual(["sub"]);
    } finally {
      chmodSync(sub, 0o700);
    }
    chmodSync(pages.dir, 0);
    try {
      expect(drillLimited(pages.dir).message).toMatch(/cannot read folder/);
    } finally {
      chmodSync(pages.dir, 0o700);
    }
  });

  it("scan push rows are stat-only PageIndexRow shapes", () => {
    const pages = new PagesService(mkdtempSync(join(tmpdir(), "pages-scan-")));
    for (let i = 0; i < 5; i++) writeFileSync(join(pages.dir, `p-${i}.md`), `# ${i}\n`);
    const push = pages.scan();
    expect(push.updates).toHaveLength(5);
    for (const row of push.updates) expect(Object.keys(row).sort()).toEqual(["mtimeMs", "path", "size"]);
    expect(pages.scan().updates).toEqual([]);
  });

  it("records before/after style sizes on the bead stress fixture", async () => {
    const pageFiles: Record<string, string> = {};
    for (let i = 0; i < 40; i++) {
      pageFiles[`pages/incidents/2026-11-${String(i % 30).padStart(2, "0")}/host-${i}.md`] = `# Incident ${i}\n\n${"detail ".repeat(80)}\n`;
    }
    for (let i = 0; i < 20; i++) {
      pageFiles[`pages/notes/topic-${i}.md`] = `# Note ${i}\n\nBody ${i}\n`;
    }
    const { app } = await fauxApp({}, { files: pageFiles });
    open.push(app);
    const drill = await app.operations.callFromBrowser("pages_list", {});
    const index = await app.operations.callFromBrowser("pages_list", { index: true });
    const metrics = {
      drillEntries: (drill as { entries: unknown[] }).entries.length,
      drillBytes: sizeOf(drill),
      indexEntries: (index as { pages: unknown[] }).pages.length,
      indexBytes: sizeOf(index),
    };
    expect(metrics).toMatchObject({ drillEntries: expect.any(Number), indexEntries: 60 });
    expect(metrics.drillBytes).toBeLessThan(4096);
    expect(metrics.indexBytes).toBeLessThan(6000);
  });
});