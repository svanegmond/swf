import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const ping = `export default (sdk) => {
  sdk.host.operation({ name: "echo_ping", description: "Answer.", args: {}, run: () => "pong" });
  return { name: "echo", extension: sdk.defineExtension({ name: "echo" }) };
};`;

const repo = join(import.meta.dirname, "..");
const modules = Object.fromEntries(
  ["integrations/_container.mjs", "integrations/browser-use.mjs", "integrations/prometheus.mjs"].map((file) => [basename(file), readFileSync(join(repo, file), "utf8")]),
);

describe("the operation table of a booted factory", () => {
  it("classifies every built-in row as read or write", async () => {
    const { app } = await fauxApp();
    open.push(app);
    const access = Object.fromEntries(app.operations.rows().sort((a, b) => a.name.localeCompare(b.name)).map((row) => [row.name, row.access]));
    expect(access).toMatchFileSnapshot("./snapshots/access.json");
  });

  it("names every row noun_verb and gives it one tool, in the extension that owns the row", async () => {
    const { app, factory } = await fauxApp({}, { harnessFiles: { "echo.mjs": ping } });
    open.push(app);
    const rows = app.operations.rows();
    expect(rows.length).toBeGreaterThan(50);
    expect(rows).toContainEqual({ name: "echo_ping", extension: "echo", access: "write" });
    const installed = factory.registry.snapshot().installed();
    const problems = rows.flatMap(({ name, extension }) => {
      const holders = installed.filter((each) => (each.tools ?? []).some((tool) => tool.name === name)).map((each) => each.name);
      return [
        ...(/^[a-z]+(_[a-z]+)+$/.test(name) ? [] : [`${name} is not noun_verb`]),
        ...(holders.length === 1 && holders[0] === extension ? [] : [`${name} belongs to ${extension}, and its tool is in [${holders.join()}]`]),
      ];
    });
    expect(problems).toEqual([]);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: { name: "Research", role: "Research" } });
    const offered = new Set((await factory.root.agent(context)).tools.map((tool) => tool.name));
    expect(rows.filter(({ name }) => !offered.has(name))).toEqual([]);
  });

  it("is every tool swf defines, the bundled modules' included: only pi's coding tools are not rows", async () => {
    const { app, factory } = await fauxApp({ extensions: { "browser-use": true } }, { harnessFiles: modules });
    open.push(app);
    expect(app.operations.rows()).toEqual(expect.arrayContaining([
      { name: "browser_open", extension: "browser-use", access: "write" },
      { name: "prom_query", extension: "prometheus", access: "write" },
      { name: "prom_alerts", extension: "prometheus", access: "write" },
    ]));
    await expect(app.operations.callFromBrowser("browser_open", { url: "file:///etc/passwd" })).rejects.toThrow(/^URL must be http or https$/);
    const rows = new Set(app.operations.rows().map((row) => row.name));
    const outside = factory.registry
      .snapshot()
      .installed()
      .filter((extension) => (extension.tools ?? []).some((tool) => !rows.has(tool.name)))
      .map((extension) => extension.name);
    expect(outside).toEqual(["coding-tools"]);
  });

  it("answers the browser for every row: none is an unknown method, and each refuses an argument it does not take", async () => {
    const { app } = await fauxApp({}, { harnessFiles: { "echo.mjs": ping } });
    open.push(app);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: { name: "Research", role: "Research" } });
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    const rows = app.operations.rows();
    expect(rows.length).toBeGreaterThan(50);
    const answers = await Promise.all(
      rows.map(async ({ name }) => ({ name, answer: await client.rpc(name, { no_such_argument: 1 }).then(() => "ran", (error: Error) => error.message) })),
    );
    client.close();
    const refusedByItsOwnCheck = ({ name, answer }: { name: string; answer: string }) => answer === `${name}: no_such_argument: unknown field` || new RegExp(`^${name} needs [\\w.]+$`).test(answer);
    expect(answers.filter((each) => !refusedByItsOwnCheck(each))).toEqual([]);
    await expect(app.operations.callFromBrowser("echo_ping", {})).resolves.toBe("pong");
  });
});
