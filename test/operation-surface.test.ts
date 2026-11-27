import { afterEach, describe, expect, it } from "vitest";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { context } from "../server/factory.ts";
import type { App } from "../server/app.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const BUILT_IN = ["factory", "team", "pages", "cron", "subagent"];
const VOLATILE = /^(mtimeMs|bootedAt|requestId|anchor|until|fetchedAt|id|rootId|swfGood|base|rendered|revision|at)$/;

function builtInTools(app: App): { extension: string; tool: ToolRegistration<any> }[] {
  return app.factory.registry
    .snapshot()
    .installed()
    .filter((extension) => BUILT_IN.includes(extension.name))
    .flatMap((extension) => (extension.tools ?? []).map((tool) => ({ extension: extension.name, tool })));
}

function scrub(value: unknown, dir: string): unknown {
  if (typeof value === "string") return value.split(dir).join("<dir>");
  if (Array.isArray(value)) return value.map((item) => scrub(item, dir));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, VOLATILE.test(key) && (item !== null || key === "swfGood") ? `<${typeof item}>` : scrub(item, dir)]));
  }
  return value;
}

const fromText = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

describe("the surface a default app offers the agent and the browser", () => {
  it("offers these tools with these arguments, and these operations to the browser", async () => {
    const { app } = await fauxApp();
    open.push(app);
    const tools = builtInTools(app).map(({ extension, tool }) => ({
      extension,
      name: tool.name,
      replay: tool.replay ?? "unsafe",
      description: tool.description,
      parameters: tool.parameters,
    }));
    const operations = Object.fromEntries(
      app.operations
        .rows()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((row) => [row.name, { extension: row.extension, access: row.access }]),
    );
    await expect(`${JSON.stringify({ tools, operations }, null, 2)}\n`).toMatchFileSnapshot("./snapshots/surface.json");
  });

  it("returns these values for the same calls through a tool and through the browser", async () => {
    const { app, dir } = await fauxApp({}, { files: { "skills/demo/SKILL.md": "---\nname: demo\ndescription: A demo skill\n---\n# Demo skill\n" } });
    open.push(app);
    const tools = new Map(builtInTools(app).map(({ tool }) => [tool.name, tool]));
    const log: Record<string, unknown> = {};
    const record = async (label: string, run: () => unknown) => {
      const key = `${String(Object.keys(log).length + 1).padStart(2, "0")} ${label}`;
      try {
        log[key] = scrub(await run(), dir);
      } catch (error) {
        log[key] = { threw: scrub((error as Error).message, dir) };
      }
    };
    const modelText = async (name: string, args: Record<string, unknown>) => {
      const result = await tools.get(name)!.execute(args, {} as never, context);
      return { isError: result.isError === true, text: (result.output ?? []).map((item) => (item.type === "text" ? item.text : `<${item.type}>`)).join("\n") };
    };
    const tool = (name: string, args: Record<string, unknown>) =>
      record(`tool ${name} ${JSON.stringify(args)}`, async () => {
        const { isError, text } = await modelText(name, args);
        return { ...(isError ? { isError } : {}), model: fromText(text), raw: text === JSON.stringify(fromText(text), null, 2) ? "pretty json" : "text" };
      });
    const rowKeys = (rows: unknown) => (rows as object[]).map((row) => Object.keys(row).join());
    const rpc = (method: string, params?: unknown) => record(`rpc ${method} ${JSON.stringify(params ?? null)}`, () => app.operations.callFromBrowser(method, params));

    await tool("pages_create", { path: "notes/todo", content: "# Todo\n\n- \"a\"\n" });
    await tool("pages_list", {});
    await tool("pages_list", { path: "notes" });
    await tool("pages_mkdir", { path: "empty/dir" });
    await tool("pages_list", { index: true });
    await tool("pages_read", { path: "notes/todo" });
    await tool("pages_update", { path: "notes/todo", content: "- b\n", append: true });
    await tool("pages_create", { path: "notes/todo", content: "again" });
    await rpc("pages_list");
    await rpc("pages_list", { path: "notes" });
    await rpc("pages_read", { path: "notes/todo" });
    await rpc("pages_update", { path: "notes/todo", content: "# Todo\n" });
    await rpc("pages_create", { path: "from-ui", content: "# From UI\n" });
    await rpc("pages_mkdir", { path: "ui-folder" });
    await rpc("pages_delete", { path: "from-ui" });
    await tool("pages_delete", { path: "notes/todo" });
    await tool("pages_read", { path: "notes/todo" });

    await tool("config_set", { domain: "cron", key: "pulse", value: { every: "1h", prompt: "hi", enabled: false } });
    await tool("config_get", { domain: "cron", key: "pulse" });
    await rpc("config_get", { domain: "cron", key: "pulse" });
    await tool("config_get", { domain: "settings", key: "maxTurns" });
    await rpc("config_get", { domain: "settings", key: "maxTurns" });
    await tool("config_set", { domain: "settings", key: "maxTurns", value: 7 });
    await rpc("config_set", { domain: "settings", key: "maxTurns", value: 8 });
    await tool("config_delete", { domain: "settings", key: "maxTurns" });
    await rpc("config_delete", { domain: "ui", key: "title" });
    await tool("config_describe", { domain: "ui", key: "panels" });
    await rpc("config_describe", { domain: "ui", key: "panels" });
    await tool("cron_run", { key: "missing" });
    await rpc("cron_run", {});
    await rpc("cron_status");
    await rpc("cron_history", { job: "pulse", limit: 5 });

    await tool("snippets_set", { name: "tone", text: "Be brief." });
    await tool("snippets_list", {});
    await tool("snippets_get", { name: "tone" });
    await rpc("snippets_get", {});
    await rpc("snippets_set", { name: "tone", text: "Be kind." });
    await rpc("prompt_read");
    await rpc("snippets_delete", { name: "tone" });
    await tool("snippets_delete", { name: "tone" });
    await tool("skills_list", {});
    await tool("skills_read", { name: "demo" });
    await rpc("skills_read", {});

    await tool("inbox_list", {});
    await rpc("inbox_withdraw", {});
    await tool("inbox_withdraw", { id: 999 });
    await rpc("inbox_withdraw", { id: 999 });
    await tool("context_info", {});
    await rpc("context_info");
    await tool("traces_report", {});
    await rpc("traces_report");

    await rpc("prompt_write", { text: "" });
    await rpc("prompt_write", { text: "You are a test factory." });
    await rpc("workspace_write", { path: "notes.txt", content: "hello" });
    await rpc("workspace_read", { path: "notes.txt" });
    await rpc("workspace_read", {});
    await tool("workspace_read", { path: "notes.txt" });
    await tool("workspace_delete", { path: "notes.txt" });
    await rpc("workspace_delete", { path: "notes.txt" });
    await tool("workspace_write", { path: "../escape.txt", content: "x" });
    await tool("prompt_read", {});
    await tool("cron_status", {});
    await tool("factory_status", {});
    await tool("agent_get", {});
    await tool("conversation_branches", {});
    await rpc("workspace_git_status");
    await rpc("harness_list");
    await rpc("agent_get");
    await rpc("entries_list", { conv: "root", query: {}, limit: 5 });
    await rpc("entries_summary", { conv: "root", limit: 5 });
    await rpc("factory_status");
    await record("tool tasks_list {}", async () => rowKeys(JSON.parse((await modelText("tasks_list", {})).text)));
    await record("rpc tasks_list", async () => rowKeys(await app.operations.callFromBrowser("tasks_list", undefined)));
    await tool("cron_run", { key: "pulse" });
    await rpc("cron_run", { key: "pulse" });

    await tool("surface_push", { blocks: [{ kind: "text", text: "hi" }] });
    await rpc("surface_push", { blocks: [{ kind: "text", text: "hi" }], path: "hub/today.surface.json" });
    await rpc("surface_push", { blocks: [{ kind: "fields" }] });
    await rpc("background_status");
    await rpc("background_spawn", { name: "reader" });
    await rpc("subagent_run", { task: "x" });
    await tool("conversation_send", { conv: 1, nonce: "main", answer: "a result" });
    await rpc("conversation_send", { conv: 1, nonce: "main", answer: "a result" });
    await expect(`${JSON.stringify(log, null, 2)}\n`).toMatchFileSnapshot("./snapshots/calls.json");
  });
});
