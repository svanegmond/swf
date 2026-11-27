import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, onTestFinished, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../server/config.ts";
import { context, openFactory } from "../server/factory.ts";
import { reloadOperation } from "../server/extensions/reload.ts";
import { atomicWriteJson } from "../server/fsutil.ts";
import { Operations } from "../server/operations.ts";
import { CODE_ROOT, makePaths } from "../server/paths.ts";

/** Per-test, so tests in one file can run concurrently without draining each other's fixtures. */
export const cleanup = onTestFinished;

/** The gate's real typecheck and build cost about 2s per run. Only tests that assert on their output pass "real"; the rest get a no-op gate. */
export async function fixture(source = "export const value: number = 1;", html = "<h1>new UI</h1>", sqlite = false, gate: "real" | "stub" = "stub") {
  const dir = mkdtempSync(join(tmpdir(), "reload-test-"));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const codeRoot = join(dir, "code");
  mkdirSync(codeRoot);
  symlinkSync(join(CODE_ROOT, "node_modules"), join(codeRoot, "node_modules"), "dir");
  const scripts = gate === "real" ? { typecheck: "tsc --noEmit --skipLibCheck source.ts", build: "vite build" } : { typecheck: "node ok.mjs", build: "node ok.mjs" };
  writeFileSync(join(codeRoot, "package.json"), JSON.stringify({ scripts }));
  writeFileSync(join(codeRoot, "ok.mjs"), "process.exit(0);");
  writeFileSync(join(codeRoot, "source.ts"), source);
  writeFileSync(join(codeRoot, "index.html"), html);
  mkdirSync(join(codeRoot, "dist"));
  writeFileSync(join(codeRoot, "dist", "index.html"), "old UI");
  const paths = makePaths(join(dir, "mount"));
  atomicWriteJson(join(paths.swfDir, "settings.json"), {
    ...DEFAULT_SETTINGS,
    models: { active: { ref: "faux/model", reasoningEffort: "none" }, presets: [] },
  });
  const faux = fauxProvider({ models: [{ id: "model" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  let exited: number | undefined;
  const storage = sqlite ? await openNodeSqliteStorage(paths.dbFile) : new MemoryStorage();
  const operations = new Operations(() => true);
  const row = reloadOperation({ sentinelFile: paths.reloadSentinel, buildErrorLog: paths.buildErrorLog, exit: (code) => { exited = code; }, codeRoot, graceMs: 0 });
  const factory = await openFactory({ paths, models, storage }, (f) => {
    f.registry.install(defineExtension({ name: "reload-test", tools: operations.add("reload-test", [row]) }));
  });
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await factory.close();
    }
  };
  cleanup(close);
  const reload = async () => {
    faux.setResponses([fauxAssistantMessage([fauxToolCall("factory_reload", { reason: "test" })], { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
    return factory.root.submit({ type: "input", content: "reload" }, context);
  };
  const result = async () => {
    const { items } = await factory.root.entries({ order: "ascending" }, 100, undefined, context);
    return items.flatMap((entry) => entry.model ?? []).find((message) => message.role === "toolResult");
  };
  const reloadFromBrowser = (params: { reason?: string }) => operations.callFromBrowser("factory_reload", params);
  return { paths, codeRoot, factory, reload, reloadFromBrowser, result, close, exited: () => exited };
}

export async function supervisedReplay(f: Awaited<ReturnType<typeof fixture>>, crashAfterBootMarking = false, immutable = false) {
  await f.close();
  mkdirSync(join(f.codeRoot, "scripts"), { recursive: true });
  mkdirSync(join(f.codeRoot, "server"), { recursive: true });
  mkdirSync(join(f.codeRoot, "client", "dist"), { recursive: true });
  const servedHtml = join(f.codeRoot, "client", "dist", "index.html");
  if (!existsSync(servedHtml)) writeFileSync(servedHtml, "old served UI");
  copyFileSync(join(CODE_ROOT, "scripts", "supervise.mjs"), join(f.codeRoot, "scripts", "supervise.mjs"));
  if (immutable) writeFileSync(join(f.codeRoot, ".swf-immutable"), "");
  const module = (file: string) => JSON.stringify(pathToFileURL(join(CODE_ROOT, file)).href);
  const replayFile = join(f.paths.swfDir, "replay.json");
  rmSync(replayFile, { force: true });
  writeFileSync(join(f.codeRoot, "server", "index.ts"), `
    import { createServer } from "node:http";
    import { existsSync, writeFileSync } from "node:fs";
    import { createModels } from "@earendil-works/pi-ai/models";
    import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
    import { defineExtension } from "@earendil-works/pi-durable";
    import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
    import { context, openFactory } from ${module("server/factory.ts")};
    import { makePaths } from ${module("server/paths.ts")};
    import { reloadOperation, markReloadDone } from ${module("server/extensions/reload.ts")};
    import { Operations } from ${module("server/operations.ts")};
    const crash = (stage) => {
      if (stage === ${JSON.stringify(crashAfterBootMarking ? "after" : "never")} && !existsSync("crashed-during-boot")) {
        writeFileSync("crashed-during-boot", "yes");
        process.exit(1);
      }
    };
    const paths = makePaths(process.env.SWF_ROOT);
    const faux = fauxProvider({ models: [{ id: "model" }] });
    faux.setResponses([fauxAssistantMessage("continued")]);
    const models = createModels();
    models.setProvider(faux.provider);
    const factory = await openFactory({ paths, models, storage: await openNodeSqliteStorage(paths.dbFile) }, (f) => {
      const row = reloadOperation({ sentinelFile: paths.reloadSentinel, buildErrorLog: paths.buildErrorLog, exit: () => { throw new Error("replay must not restart"); }, codeRoot: ${JSON.stringify(f.codeRoot)} });
      f.registry.install(defineExtension({ name: "reload-test", tools: new Operations(() => true).add("reload-test", [row]) }));
      markReloadDone(paths.reloadSentinel, f.bootedAt);
      crash("after");
    });
    const server = createServer((_, response) => response.end("ok")).listen(0, "127.0.0.1");
    process.on("SIGTERM", async () => { await factory.close(); server.close(); });
    await factory.harness.waitForIdle(context);
    const { items } = await factory.root.entries({ order: "ascending" }, 100, undefined, context);
    writeFileSync(${JSON.stringify(replayFile)}, JSON.stringify(items.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "toolResult")));
  `);
  const supervisor = spawn(process.execPath, [join(f.codeRoot, "scripts", "supervise.mjs")], {
    cwd: f.codeRoot,
    env: { PATH: process.env.PATH, SWF_ROOT: f.paths.workspace, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>((resolve) => supervisor.once("exit", () => resolve()));
  let output = "";
  supervisor.stdout.on("data", (chunk) => { output += chunk; });
  supervisor.stderr.on("data", (chunk) => { output += chunk; });
  const stop = async () => { supervisor.kill("SIGTERM"); await exited; };
  cleanup(stop);
  // Under heavy load a supervised boot (vite build, then the server) can take well over 15s; passing runs finish far sooner.
  await vi.waitFor(() => expect(existsSync(replayFile), output).toBe(true), { timeout: 60_000 });
  const results = JSON.parse(readFileSync(replayFile, "utf8"));
  await stop();
  return results;
}
