import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
const children: ChildProcess[] = [];
beforeEach(() => {
  vi.stubEnv("SWF_DB", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const child of children.splice(0)) child.kill("SIGTERM");
  for (const item of open.splice(0)) await item.close();
});

const EXPORTER = join(import.meta.dirname, "..", "server", "exporter.ts");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

function runExporter(root: string, dbFile: string, port: number) {
  const env: NodeJS.ProcessEnv = { ...process.env, SWF_ROOT: root, SWF_DB: dbFile, EXPORTER_PORT: String(port) };
  delete env.SWF_KEY;
  const child = spawn("node", [EXPORTER], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk));
  child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk));
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return { child, exited, output: () => `stdout: ${stdout}\nstderr: ${stderr}`, stdout: () => stdout, stderr: () => stderr };
}

async function startExporter(root: string, dbFile: string) {
  const port = await freePort();
  const run = runExporter(root, dbFile, port);
  await vi.waitFor(() => expect(run.stdout(), run.output()).toContain("read-only metrics"), { timeout: 20_000, interval: 50 });
  const scrape = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(response.status, run.output()).toBe(200);
    return response.text();
  };
  return { ...run, scrape };
}

const sample = (text: string, name: string) => text.split("\n").filter((line) => line === name || line.startsWith(`${name} `) || line.startsWith(`${name}{`));

describe("read-only exporter", () => {
  it("reports a run in flight and queued input from stored data, and keeps serving the same values after the factory is gone", async () => {
    const first = await fauxApp({}, { sqlite: true });
    open.push(first.app);
    let release!: (message: ReturnType<typeof fauxAssistantMessage>) => void;
    const held = new Promise<ReturnType<typeof fauxAssistantMessage>>((resolve) => (release = resolve));
    open.unshift({ close: async () => release(fauxAssistantMessage("released on cleanup")) });
    first.faux.setResponses([() => held, fauxAssistantMessage("queued answer")]);
    const running = await first.factory.root.submit({ type: "input", content: "long job" }, context);
    await vi.waitFor(() => expect(first.faux.state.callCount).toBe(1));
    await first.factory.root.submit({ type: "input", content: "behind the job" }, context);

    // the writer stays open: a reader must coexist with it (WAL), never write
    const exporter = await startExporter(first.dir, first.paths.dbFile);
    let busy = "";
    await vi.waitFor(
      async () => {
        busy = await exporter.scrape();
        expect(sample(busy, "swf_run_busy")).toEqual(["swf_run_busy 1"]);
        expect(sample(busy, "swf_inbox_queued")).toEqual(["swf_inbox_queued 1"]);
      },
      { timeout: 15_000, interval: 250 },
    );

    release(fauxAssistantMessage("job done"));
    await running.wait(context);
    await first.factory.harness.waitForIdle(context);
    let settled = "";
    await vi.waitFor(
      async () => {
        settled = await exporter.scrape();
        expect(sample(settled, "swf_run_busy")).toEqual(["swf_run_busy 0"]);
        expect(sample(settled, "swf_inbox_queued")).toEqual(["swf_inbox_queued 0"]);
      },
      { timeout: 15_000, interval: 250 },
    );
    expect(settled).toContain("swf_exporter_up 1");
    expect(settled).toContain("swf_tasks_live{");
    expect(Number(/swf_db_bytes (\d+)/.exec(settled)![1])).toBeGreaterThanOrEqual(Number(/swf_db_bytes (\d+)/.exec(busy)![1]));

    const before = await exporter.scrape();
    await first.app.close();
    open.splice(open.indexOf(first.app), 1);
    const after = await exporter.scrape();
    for (const name of ["swf_exporter_up", "swf_run_busy", "swf_inbox_queued", "swf_tasks_live", "swf_cost_dollars"]) {
      expect(sample(before, name), name).not.toEqual([]);
      expect(sample(after, name), name).toEqual(sample(before, name));
    }
    expect(sample(before, "swf_run_busy")).toEqual(["swf_run_busy 0"]);
    expect(after).toMatch(/swf_db_bytes \d+/);
  });

  it("exits 1 and names the missing database when there is none", async () => {
    const empty = mkdtempSync(join(tmpdir(), "swf-exporter-empty-"));
    const missing = join(empty, ".swf", "factory.sqlite");
    const run = runExporter(empty, missing, await freePort());
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain(`no database at ${missing}`);
  });

  it("never writes to the database it reads", async () => {
    const first = await fauxApp({}, { sqlite: true });
    first.faux.setResponses([fauxAssistantMessage("hello")]);
    await (await first.factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    await first.factory.harness.waitForIdle(context);
    await first.app.close();
    const files = [first.paths.dbFile, `${first.paths.dbFile}-wal`];
    const bytes = () => files.map((file) => (existsSync(file) ? readFileSync(file).toString("hex") : null));
    const before = bytes();
    const mtime = statSync(first.paths.dbFile).mtimeMs;

    const exporter = await startExporter(first.dir, first.paths.dbFile);
    expect(await exporter.scrape()).toMatch(/swf_tasks_live\{/);
    expect(await exporter.scrape()).toContain("swf_run_busy 0");
    exporter.child.kill("SIGTERM");
    await exporter.exited;

    expect(bytes()).toEqual(before);
    expect(statSync(first.paths.dbFile).mtimeMs).toBe(mtime);
  });
});
