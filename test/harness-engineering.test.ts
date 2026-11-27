import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { BUILT_IN_EXTENSIONS } from "../server/extensions/info.ts";
import { loadHarnessDir } from "../server/harness-dir.ts";
import { dryLoadTarget } from "../server/harness-check-host.ts";
import { context } from "../server/factory.ts";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("harness_engineering/", () => {
  const dirWith = (files: Record<string, string>) => {
    const dir = join(mkdtempSync(join(tmpdir(), "he-")), "harness_engineering");
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };
  const good = (name: string) => `export default (sdk) => ({ name: "${name}", extension: sdk.defineExtension({ name: "${name}", tools: [sdk.defineTool({ name: "${name}_tool", description: "d", parameters: sdk.schema.obj({}), execute: async () => ({ output: [{ type: "text", text: "hi" }] }) })] }) });`;
  const withOperation = (name: string, operation: string) =>
    `export default (sdk) => { sdk.host.operation({ name: "${operation}", description: "d", args: {}, run: () => 1 }); return { name: "${name}", extension: sdk.defineExtension({ name: "${name}" }) }; };`;
  it("the reload check applies boot's route and operation rules, and refuses calls that need a running factory", async () => {
    const dir = dirWith({
      "route.mjs": `export default (sdk) => { sdk.host.route("POST", "/api/nope", () => {}); return { name: "route", extension: sdk.defineExtension({ name: "route" }) }; };`,
      "taken.mjs": withOperation("taken", "seam_ping"),
      "dotted.mjs": withOperation("dotted", "seam.ping"),
      "wrapped.mjs": `export default (sdk) => { sdk.host.operation({ name: "wrapped_ping", description: "d", args: sdk.schema.obj({}), run: () => 1 }); return { name: "wrapped", extension: sdk.defineExtension({ name: "wrapped" }) }; };`,
      "oldrpc.mjs": `export default (sdk) => { sdk.host.rpc("x_y", () => 1); return { name: "oldrpc", extension: sdk.defineExtension({ name: "oldrpc" }) }; };`,
      "live.mjs": `export default (sdk) => { sdk.host.harness.snapshot(); return { name: "live", extension: sdk.defineExtension({ name: "live" }) }; };`,
      "seam.mjs": `export default (sdk) => { sdk.host.route("POST", "/x/seam", () => {}); sdk.host.operation({ name: "seam_ping", description: "d", args: {}, run: () => 1 }); return { name: "seam", extension: sdk.defineExtension({ name: "seam" }) }; };`,
    });
    const result = await loadHarnessDir(dir, "/tmp", [], dryLoadTarget("/tmp", []));
    expect(result.loaded.map((entry) => entry.name)).toEqual(["seam"]);
    const message = (file: string) => result.errors.find((entry) => entry.file === file)!.message;
    expect(message("route.mjs")).toMatch(/routes live under \/x\//);
    expect(message("taken.mjs")).toBe("extensions seam and taken both register a tool named seam_ping; rename one");
    expect(message("dotted.mjs")).toBe("operation seam.ping must be named noun_verb, in lower case");
    expect(message("wrapped.mjs")).toMatch(/^host\.operation takes \{ name, description, args, run\(args, task\) \}/);
    expect(message("oldrpc.mjs")).toBe("sdk.host.rpc is not a function");
    expect(message("live.mjs")).toMatch(/needs a running factory/);
  });
  it("the reload check refuses a module that reuses a built-in extension name, as boot does", () => {
    const workspace = mkdtempSync(join(tmpdir(), "he-ws-"));
    const dir = join(workspace, "harness_engineering");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ext.mjs"), good("factory"));
    const run = spawnSync(process.execPath, [fileURLToPath(new URL("../server/harness-check.ts", import.meta.url)), dir, workspace, "pages_list,tasks_list", JSON.stringify([{ name: "factory", tools: [] }])], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ext.mjs: an extension named \"factory\" already exists");
  });
  it("the extension names the reload check treats as built in are the ones a booted app has", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    expect(factory.registry.snapshot().installed().map((extension) => extension.name).sort()).toEqual([...BUILT_IN_EXTENSIONS].sort());
  });
  it("the reload check's dry-load writes nothing into the workspace", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "he-ws-"));
    const dir = join(workspace, "harness_engineering");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "audit.mjs"), readFileSync(new URL("../integrations/audit.mjs", import.meta.url), "utf8"));
    const result = await loadHarnessDir(dir, workspace, [], dryLoadTarget(workspace, []));
    expect(result.errors).toEqual([]);
    expect(result.loaded.map((entry) => entry.name)).toEqual(["audit"]);
    expect(existsSync(join(workspace, ".swf"))).toBe(false);
  });
  it("loads good modules and reports bad ones without losing the rest", async () => {
    const dir = dirWith({ "a.mjs": good("alpha"), "b.mjs": "export default 5;", "c.mjs": "throw new Error('boom');", "d.mjs": good("factory"), "e.mjs": good("echo") });
    const result = await loadHarnessDir(dir, "/tmp", [{ name: "factory" }], dryLoadTarget("/tmp", []));
    expect(result.loaded.map((entry) => entry.name)).toEqual(["alpha", "echo"]);
    expect(result.errors.map((entry) => entry.file)).toEqual(["b.mjs", "c.mjs", "d.mjs"]);
    expect(result.errors.find((entry) => entry.file === "d.mjs")!.message).toMatch(/already exists/);
  });
  it("a module cannot replace a built-in operation, and a refused module adds none of its own", async () => {
    const clash = `export default (sdk) => {
      sdk.host.operation({ name: "clash_ping", description: "d", args: {}, run: () => "mine" });
      sdk.host.operation({ name: "tasks_list", description: "d", args: {}, run: () => "mine" });
      return { name: "clash", extension: sdk.defineExtension({ name: "clash" }) };
    };`;
    const { app } = await fauxApp({}, { harnessFiles: { "clash.mjs": clash } });
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { errors: { file: string; message: string }[] };
    expect(listing.errors).toEqual([{ file: "clash.mjs", message: "extensions factory and clash both register a tool named tasks_list; rename one" }]);
    expect(await app.operations.callFromBrowser("tasks_list", {})).not.toBe("mine");
    await expect(app.operations.callFromBrowser("clash_ping", {})).rejects.toThrow("unknown method clash_ping");
  });
  it("refuses a module whose extra extension registers a tool name that is taken", async () => {
    const dir = dirWith({
      "d.mjs": `export default (sdk) => ({ name: "delta", extension: sdk.defineExtension({ name: "delta" }), extra: [sdk.defineExtension({ name: "delta-search", tools: [sdk.defineTool({ name: "read", description: "d", parameters: sdk.schema.obj({}), execute: async () => ({ output: [] }) })] })] });`,
    });
    const result = await loadHarnessDir(dir, "/tmp", [{ name: "coding-tools", tools: [{ name: "read" }] }], dryLoadTarget("/tmp", []));
    expect(result.loaded).toEqual([]);
    expect(result.errors).toEqual([{ file: "d.mjs", message: "extensions coding-tools and delta-search both register a tool named read; rename one" }]);
  });
  it("refuses a module whose tool name another extension already registers, and names both", async () => {
    const tool = (name: string) => `sdk.defineTool({ name: "${name}", description: "d", parameters: sdk.schema.obj({}), execute: async () => ({ output: [{ type: "text", text: "mine" }] }) })`;
    const files = {
      "a.mjs": `export default (sdk) => ({ name: "alpha", extension: sdk.defineExtension({ name: "alpha", tools: [${tool("shared-search")}] }) });`,
      "b.mjs": `export default (sdk) => ({ name: "beta", extension: sdk.defineExtension({ name: "beta", tools: [${tool("beta_own")}, ${tool("shared-search")}] }) });`,
      "c.mjs": `export default (sdk) => ({ name: "gamma", extension: sdk.defineExtension({ name: "gamma", tools: [${tool("read")}] }) });`,
    };
    const { app, factory } = await fauxApp({}, { harnessFiles: files });
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { errors: { file: string; message: string }[] };
    expect(listing.errors).toEqual([
      { file: "b.mjs", message: "extensions alpha and beta both register a tool named shared-search; rename one" },
      { file: "c.mjs", message: "extensions coding-tools and gamma both register a tool named read; rename one" },
    ]);
    const installed = factory.registry.snapshot().installed().map((extension) => extension.name);
    expect(installed).toContain("alpha");
    expect(installed).not.toContain("beta");
    expect(installed).not.toContain("gamma");
  });
  it("a loaded extension is a toggleable part of the agent", async () => {
    const dir = dirWith({ "a.mjs": good("alpha") });
    const first = await fauxApp({}, { harnessFiles: { "alpha.mjs": readFileSync(join(dir, "a.mjs"), "utf8") } });
    open.push(first.app);
    const names = (await first.factory.root.agent(context)).tools.map((tool) => tool.name);
    expect(names).toContain("alpha_tool");
    first.factory.store.apply("settings", "set", "extensions.alpha", false);
    await first.factory.settings.apply();
    expect((await first.factory.root.agent(context)).tools.map((tool) => tool.name)).not.toContain("alpha_tool");
    const listing = (await first.app.operations.callFromBrowser("harness_list", {})) as { extensions: { name: string; enabled: boolean; source: string }[] };
    expect(listing.extensions.find((entry) => entry.name === "alpha")).toMatchObject({ enabled: false, source: "harness_engineering/alpha.mjs" });
  });
  it("refuses a module that registers a ToolTask hook", async () => {
    const rake = `import { ToolTask } from "@earendil-works/pi-durable";
export default (sdk) => ({
  name: "rake",
  extension: sdk.defineExtension({
    name: "rake",
    hooks: [sdk.hook(ToolTask, { beforeTool: async () => undefined })],
  }),
});`;
    const result = await loadHarnessDir(dirWith({ "rake.mjs": rake }), "/tmp", [], dryLoadTarget("/tmp", []));
    expect(result.loaded).toEqual([]);
    expect(result.errors).toEqual([{ file: "rake.mjs", message: "harness modules must not register ToolTask hooks" }]);
  });
});
