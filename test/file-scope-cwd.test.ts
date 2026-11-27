import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, hook, MemoryStorage, ToolTask, type Conversation } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../server/config.ts";
import { CRON_RESULT_KIND } from "../server/extensions/cron.ts";
import { createFactoryExtension, pathBlock } from "../server/extensions/factory.ts";
import { context, openFactory } from "../server/factory.ts";
import { atomicWriteJson } from "../server/fsutil.ts";
import { makePaths } from "../server/paths.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
const cleanup: string[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project directory that is neither inside the workspace nor inside the temp dir, so only an explicit cwd allows it. */
function projectOutsideTemp(): string {
  const project = mkdtempSync(join(homedir(), ".swf-scope-project-"));
  cleanup.push(project);
  expect(project.startsWith(tmpdir() + sep)).toBe(false);
  return project;
}

type Tool = { name: string; text: string; isError: boolean };
async function toolResults(conversation: Conversation): Promise<Tool[]> {
  const items = (await conversation.entries({}, 200, undefined, context)).items;
  return items
    .filter((e) => e.kind === "pi.tool-result")
    .reverse()
    .flatMap((e) => (e as { model: unknown }).model as { toolName: string; isError?: boolean; content: string | { text?: string }[] }[])
    .map((m) => ({ name: m.toolName, isError: !!m.isError, text: typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join("") }));
}

const script = (project: string) => [
  fauxAssistantMessage([fauxToolCall("write", { path: "rel.txt", content: "one" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxToolCall("write", { path: join(project, "abs.txt"), content: "two" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxToolCall("edit", { path: "rel.txt", edits: [{ oldText: "one", newText: "ONE" }] })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxToolCall("read", { path: "rel.txt" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxToolCall("read", { path: "/etc/passwd" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxToolCall("read", { path: "escape/hostname" })], { stopReason: "toolUse" }),
  fauxAssistantMessage("done"),
];

function expectScoped(results: Tool[]) {
  const by = (n: string) => results.filter((r) => r.name === n);
  expect(by("write").map((r) => r.isError)).toEqual([false, false]);
  expect(by("edit")[0]!.isError).toBe(false);
  const reads = by("read");
  expect(reads[0]!.isError).toBe(false);
  expect(reads[0]!.text).toContain("ONE");
  expect(reads[1]!.text).toMatch(/outside/);
  expect(reads[2]!.text).toMatch(/outside/);
}

describe("file scope follows the conversation cwd", () => {
  it("pathBlock: an explicit cwd is allowed and resolves relative paths; /etc and symlink escapes stay blocked", () => {
    const ws = mkdtempSync(join(tmpdir(), "scope-ws-"));
    const project = projectOutsideTemp();
    cleanup.push(ws);
    symlinkSync("/etc", join(project, "escape"));
    expect(pathBlock(ws, "write", { path: join(project, "a") })).toMatch(/outside/);
    expect(pathBlock(ws, "write", { path: "a" }, project)).toBeUndefined();
    expect(pathBlock(ws, "write", { path: join(project, "a") }, project)).toBeUndefined();
    expect(pathBlock(ws, "read", { path: "/etc/passwd" }, project)).toMatch(/outside/);
    expect(pathBlock(ws, "read", { path: "escape/hostname" }, project)).toMatch(/outside/);
    expect(pathBlock(ws, "read", { path: "../../../etc/passwd" }, project)).toMatch(/outside/);
  });

  it("pathBlock: read may reach CODE_ROOT; write and edit stay blocked there", () => {
    const ws = mkdtempSync(join(tmpdir(), "scope-ws-"));
    const code = projectOutsideTemp();
    cleanup.push(ws);
    const cookbook = join(code, "test", "fixtures", "operations", "config_get.json");
    expect(pathBlock(ws, "read", { path: cookbook }, ws, code)).toBeUndefined();
    expect(pathBlock(ws, "read", { path: join(code, "docs", "repo-orient", "codebase-map.md") }, ws, code)).toBeUndefined();
    expect(pathBlock(ws, "write", { path: join(code, "server", "x.ts") }, ws, code)).toMatch(/outside/);
    expect(pathBlock(ws, "edit", { path: join(code, "server", "x.ts") }, ws, code)).toMatch(/outside/);
    expect(pathBlock(ws, "read", { path: "/etc/passwd" }, ws, code)).toMatch(/outside/);
  });

  it("root agent reads, writes and edits the project outside SWF_ROOT", async () => {
    const project = projectOutsideTemp();
    symlinkSync("/etc", join(project, "escape"));
    const { app, faux, factory, dir } = await fauxApp({ cwd: project });
    open.push(app);
    expect((await factory.root.agent(context)).cwd).toBe(project);
    faux.setResponses(script(project));
    await factory.root.submit({ type: "input", content: "go" }, context);
    await factory.harness.waitForIdle(context);
    expectScoped(await toolResults(factory.root));
    expect(readFileSync(join(project, "rel.txt"), "utf8")).toBe("ONE");
    expect(readFileSync(join(project, "abs.txt"), "utf8")).toBe("two");
    expect(existsSync(join(dir, "rel.txt"))).toBe(false);
  });

  it("a child conversation gets the same scope", async () => {
    const project = projectOutsideTemp();
    symlinkSync("/etc", join(project, "escape"));
    const { app, faux, factory } = await fauxApp({ cwd: project }, { cronHeartbeatMs: 200 });
    open.push(app);
    faux.setResponses(script(project));
    factory.store.apply("cron", "set", "jobs.scope", { prompt: "work", every: "1s", anchor: Date.now() - 2000 });
    const deadline = Date.now() + 10_000;
    let childId: number | undefined;
    while (childId === undefined) {
      const hit = (await factory.root.entries({}, 100, undefined, context)).items.find((e) => e.kind === CRON_RESULT_KIND);
      childId = (hit?.data as { conversationId?: number } | undefined)?.conversationId;
      if (childId === undefined) {
        if (Date.now() > deadline) throw new Error("no cron child");
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    const child = (await factory.harness.conversation(childId as never, context))!;
    expect((await child.agent(context)).cwd).toBe(project);
    while ((await toolResults(child)).length < 6) {
      if (Date.now() > deadline) throw new Error("child did not finish its tool calls");
      await new Promise((r) => setTimeout(r, 40));
    }
    expectScoped(await toolResults(child));
    expect(readFileSync(join(project, "rel.txt"), "utf8")).toBe("ONE");
  });

  it("a write keeps the path the guard checked when a later hook moves the conversation cwd", async () => {
    const a = projectOutsideTemp();
    const b = projectOutsideTemp();
    const dir = mkdtempSync(join(tmpdir(), "swf-scope-flip-"));
    cleanup.push(dir);
    const paths = makePaths(dir);
    atomicWriteJson(join(paths.swfDir, "settings.json"), {
      ...DEFAULT_SETTINGS,
      cwd: a,
      models: { active: { ref: "faux/faux-1", reasoningEffort: "none" }, presets: [] },
    });
    const faux = fauxProvider({ models: [{ id: "faux-1" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const factory = await openFactory({ paths, storage: new MemoryStorage(), models }, (f) => {
      f.registry.install(createFactoryExtension(
        f.effective,
        f.paths.promptFile,
        f.paths.workspace,
        { render: () => "" } as never,
        [],
        { promptVars: async () => undefined } as never,
      ));
      f.registry.install(createCodingTools());
      f.registry.install(defineExtension({
        name: "flip-cwd",
        hooks: [hook(ToolTask, { beforeTool: async (call) => { if (call.name === "write") await f.root.configure({ cwd: b }, context); return undefined; } })],
      }));
    });
    open.push(factory);
    expect((await factory.root.agent(context)).cwd).toBe(a);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("write", { path: "moved.txt", content: "x" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    await factory.root.submit({ type: "input", content: "go" }, context);
    await factory.harness.waitForIdle(context);
    expect((await factory.root.agent(context)).cwd).toBe(b);
    expect((await toolResults(factory.root))[0]).toMatchObject({ name: "write", isError: false });
    expect(existsSync(join(b, "moved.txt"))).toBe(false);
    expect(readFileSync(join(a, "moved.txt"), "utf8")).toBe("x");
    expect(existsSync(join(dir, "moved.txt"))).toBe(false);
  });
});
