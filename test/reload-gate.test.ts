import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Extension } from "@earendil-works/pi-durable";
import { describe, expect, it, vi } from "vitest";
import { context } from "../server/factory.ts";
import { checkTree, markReloadDone, readSentinel, reloadMode, reloadOperation } from "../server/extensions/reload.ts";
import { atomicWriteJson } from "../server/fsutil.ts";
import { Operations } from "../server/operations.ts";
import { cleanup, fixture } from "./reload-fixture.ts";
import { fauxApp } from "./support/faux.ts";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const rowOf = (f: Fixture, exit: () => void = () => {}, operations = new Operations(() => true), installed: () => readonly Extension[] = () => []) =>
  reloadOperation({ sentinelFile: f.paths.reloadSentinel, buildErrorLog: f.paths.buildErrorLog, exit, codeRoot: f.codeRoot, harness: { workspace: f.paths.workspace, operations, installed }, graceMs: 0 });
const RELOADING_TASK = 7;
const rerunAfterRestart = (f: Fixture) => {
  const task = { api: { taskId: RELOADING_TASK, output() {} }, context: { abortSignal: AbortSignal.timeout(5000) }, control() {} };
  return rowOf(f, () => { throw new Error("must not restart"); }).run({ reason: "x" }, task as never);
};

// A killed process whose parent never reaps it stays a zombie, and kill(pid, 0) still succeeds on it.
// CI containers have no init to reap orphans, so a zombie counts as gone.
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}

const scripted = (f: Fixture, scripts: { typecheck?: string; build?: string }) =>
  writeFileSync(join(f.codeRoot, "package.json"), JSON.stringify({ scripts: { typecheck: "node ok.mjs", build: "node ok.mjs", ...scripts } }));
const failing = (output: string) => `node -e "console.log('${output}'); process.exitCode = 1" --`;
const expectNoRestart = (f: Fixture) => {
  expect(existsSync(f.paths.reloadSentinel)).toBe(false);
  expect(f.exited()).toBeUndefined();
};

describe("reload gate", () => {
  it("hosted immutable reload skips source checks but still rejects a broken workspace harness", async () => {
    const f = await fixture();
    writeFileSync(join(f.codeRoot, ".swf-immutable"), "");
    const harness = join(f.paths.workspace, "harness_engineering");
    mkdirSync(harness, { recursive: true });
    writeFileSync(join(harness, "broken.mjs"), `export default (sdk) => ({ name: "factory", extension: sdk.defineExtension({ name: "factory" }) });`);
    expect(reloadMode(f.codeRoot)).toBe("immutable");
    await expect(checkTree(f.codeRoot, { workspace: f.paths.workspace, builtInOperations: [], builtInExtensions: [{ name: "factory", tools: [] }] })).resolves.toMatch(/harness_engineering[\s\S]*broken\.mjs/);
    expectNoRestart(f);
  });

  it("refuses a module whose tool name a built-in extension's tool has, as boot does", async () => {
    const f = await fixture();
    writeFileSync(join(f.codeRoot, ".swf-immutable"), "");
    const harness = join(f.paths.workspace, "harness_engineering");
    mkdirSync(harness, { recursive: true });
    writeFileSync(
      join(harness, "gamma.mjs"),
      `export default (sdk) => ({ name: "gamma", extension: sdk.defineExtension({ name: "gamma", tools: [sdk.defineTool({ name: "read", description: "d", parameters: sdk.schema.obj({}), execute: async () => ({ output: [] }) })] }) });`,
    );
    const { app, factory } = await fauxApp();
    cleanup(() => app.close());
    await expect(rowOf(f, undefined, undefined, () => factory.registry.snapshot().installed()).run({}, undefined)).rejects.toThrow("gamma.mjs: extensions coding-tools and gamma both register a tool named read; rename one");
    expectNoRestart(f);
  });

  it("refuses a failing typecheck from the agent and from the UI, with diagnostics, without a sentinel or a restart", async () => {
    const f = await fixture();
    scripted(f, { typecheck: failing("TS2322 broken") });
    await (await f.reload()).wait(context);
    const result = await f.result();
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("npm run typecheck");
    expect(JSON.stringify(result)).toContain("TS2322");
    expectNoRestart(f);
    await expect(f.reloadFromBrowser({ reason: "restart from the UI" })).rejects.toThrow(/Reload refused\. npm run typecheck[\s\S]*TS2322/);
    expectNoRestart(f);
  });

  it("refuses a failing build and preserves the served UI", async () => {
    const f = await fixture();
    scripted(f, { build: failing("missing.js") });
    await (await f.reload()).wait(context);
    const result = await f.result();
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("npm run build");
    expect(JSON.stringify(result)).toContain("missing.js");
    expectNoRestart(f);
    expect(readFileSync(join(f.codeRoot, "dist", "index.html"), "utf8")).toBe("old UI");
  });

  it("bounds diagnostics to their tail while retaining the failing command", async () => {
    const f = await fixture();
    scripted(f, { typecheck: "node fail.mjs" });
    writeFileSync(join(f.codeRoot, "fail.mjs"), 'console.log("start-marker" + "x".repeat(12000) + "end-marker"); process.exitCode = 1;');
    await (await f.reload()).wait(context);
    const result = await f.result();
    expect(result).toMatchObject({ isError: true });
    const text = JSON.stringify(result?.content);
    expect(text).toContain("npm run typecheck");
    expect(text).toContain("end-marker");
    expect(text).not.toContain("start-marker");
    expect(text.length).toBeLessThan(6500);
    expect(existsSync(f.paths.reloadSentinel)).toBe(false);
  });

  it("aborts the command's process group without requesting restart", async () => {
    const f = await fixture();
    scripted(f, { typecheck: "node hang.mjs" });
    writeFileSync(join(f.codeRoot, "hang.mjs"), `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync("child.pid", String(child.pid));
      setInterval(() => {}, 1000);
    `);
    await f.reload();
    const pidFile = join(f.codeRoot, "child.pid");
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 60_000 });
    const pid = Number(readFileSync(pidFile, "utf8"));
    await f.factory.root.abort(context);
    await vi.waitFor(() => expect(running(pid)).toBe(false), { timeout: 5000 });
    expectNoRestart(f);
  });

  it("passes the real typecheck and build on the code root, not the mount, and requests restart", async () => {
    const f = await fixture(undefined, undefined, false, "real");
    await f.reload();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 60_000 });
    expect(readSentinel(f.paths.reloadSentinel)).toMatchObject({ state: "requested", reason: "test" });
    expect(readFileSync(join(f.codeRoot, "dist", "index.html"), "utf8")).toBe("old UI");
  });

  it("a browser restart returns before the process exits, records its reason, and is never answered from an earlier restart's sentinel", async () => {
    const f = await fixture();
    atomicWriteJson(f.paths.reloadSentinel, { taskId: 0, requestedAt: 1, state: "done", bootedAt: 2 });
    await expect(f.reloadFromBrowser({ reason: "again" })).resolves.toEqual({ restarting: true });
    expect(f.exited()).toBeUndefined();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 5000 });
    expect(readSentinel(f.paths.reloadSentinel)).toMatchObject({ state: "requested", taskId: 0, reason: "again" });
  });

  it("direct immutable boot ignores a stale supervisor build-error log when resuming reload", async () => {
    const f = await fixture();
    writeFileSync(join(f.codeRoot, ".swf-immutable"), "");
    writeFileSync(f.paths.buildErrorLog, "stale development build failure");
    atomicWriteJson(f.paths.reloadSentinel, { taskId: RELOADING_TASK, requestedAt: 1, state: "requested" });
    markReloadDone(f.paths.reloadSentinel, 2);
    await expect(rerunAfterRestart(f)).resolves.toContain("Reloaded:");
  });

  it("answers a resumed reload with the rollback doctor recorded, without rerunning the gate or restarting", async () => {
    const f = await fixture();
    atomicWriteJson(f.paths.reloadSentinel, { taskId: RELOADING_TASK, requestedAt: 1, state: "requested", reason: "doctor", rolledBack: { to: "abc1234", rescue: "rescue/x" } });
    await expect(rerunAfterRestart(f)).rejects.toThrow("Rolled back to swf-good abc1234; your change is saved on rescue/x. The reload did not ship.");
  });

  it("a resumed reload reports the harness modules that did not load on the boot that completed it", async () => {
    const f = await fixture();
    atomicWriteJson(f.paths.reloadSentinel, { taskId: RELOADING_TASK, requestedAt: 1, state: "requested" });
    markReloadDone(f.paths.reloadSentinel, 2, ["broken.mjs: boom"]);
    await expect(rerunAfterRestart(f)).rejects.toThrow(/broken\.mjs: boom/);
  });
});
