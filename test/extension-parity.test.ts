import { afterEach, expect, it } from "vitest";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";
import { context } from "../server/factory.ts";
import { TeamAgents } from "../server/team.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

it("refuses a disabled extension over the browser connection and permits it after re-enabling", async () => {
  const { app } = await fauxApp({}, { harnessFiles: { "echo.mjs": `export default (sdk) => {
    sdk.host.operation({ name: "echo_ping", description: "Answer.", args: {}, run: () => "pong" });
    return { name: "echo", extension: sdk.defineExtension({ name: "echo" }) };
  };` } });
  open.push(app);
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  try {
    expect(await client.rpc("echo_ping", {})).toBe("pong");
    await client.rpc("config_set", { domain: "settings", key: "extensions.echo", value: false });
    await expect(client.rpc("echo_ping", {})).rejects.toThrow(/disabled/i);
    await client.rpc("config_set", { domain: "settings", key: "extensions.echo", value: true });
    expect(await client.rpc("echo_ping", {})).toBe("pong");
  } finally {
    client.close();
  }
});

it("applies factory extension switches equally to Lead and members", async () => {
  const { app, factory } = await fauxApp({ team: { members: { scout: { name: "Scout", role: "Scouts" } } } });
  open.push(app);
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  try {
    const id = (await factory.harness.snapshot(TeamAgents, context))!.scout!;
    const scout = (await factory.harness.conversation(id, context))!;
    await expect(client.rpc("config_set", { domain: "settings", key: "team.members.scout.extensions.pages", value: true })).rejects.toThrow();
    for (const on of [false, true]) {
      await client.rpc("config_set", { domain: "settings", key: "extensions.pages", value: on });
      const listing = await client.rpc("harness_list", {}) as { extensions: { name: string; enabled: boolean }[] };
      expect(listing.extensions.find((extension) => extension.name === "pages")?.enabled).toBe(on);
      for (const conversation of [factory.root, scout]) {
        const agent = await conversation.agent(context);
        expect(agent.extensions.some((extension) => extension.name === "pages")).toBe(on);
        expect(agent.tools.some((tool) => tool.name === "pages_read")).toBe(on);
      }
      // Simulate a stale field reaching memory despite schema validation.
      Object.assign(factory.effective.settings.team.members.scout!, { extensions: { pages: !on } });
      for (const handle of ["lead", "scout"]) {
        const agent = factory.effective.agent(handle, factory.registry.snapshot());
        expect(agent.extensions.some((extension) => extension.name === "pages")).toBe(on);
      }
    }
  } finally {
    client.close();
  }
});

it("gates cron status and manual runs with the extension switch", async () => {
  const { app } = await fauxApp();
  open.push(app);
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  try {
    await client.rpc("config_set", { domain: "cron", key: "pulse", value: { every: "1h", prompt: "hi", enabled: false } });
    expect(await client.rpc("cron_status", {})).toHaveProperty("jobs");
    await client.rpc("config_set", { domain: "settings", key: "extensions.cron", value: false });
    await expect(client.rpc("cron_status", {})).rejects.toThrow(/extension cron is disabled/);
    await expect(client.rpc("cron_run", { key: "pulse" })).rejects.toThrow(/extension cron is disabled/);
    await client.rpc("config_set", { domain: "settings", key: "extensions.cron", value: true });
    expect(await client.rpc("cron_status", {})).toHaveProperty("jobs");
    expect(await client.rpc("cron_run", { key: "pulse" })).toMatchObject({ ok: true, value: { job: "pulse" } });
  } finally {
    client.close();
  }
});

it("the pages prompt gives the absolute directory only while its extension is on", async () => {
  const off = await fauxApp({ extensions: { pages: false } });
  open.push(off.app);
  const offLayers = await off.app.operations.callFromBrowser("prompts_list", { detail: true }) as { layers: { name: string; renderedText: string }[] };
  expect(offLayers.layers.map((layer) => layer.name)).not.toContain("pages");
  expect(offLayers.layers.map((layer) => layer.renderedText).join("\n")).not.toContain("pages_");
  const on = await fauxApp({});
  open.push(on.app);
  const onLayers = await on.app.operations.callFromBrowser("prompts_list", { detail: true }) as { layers: { name: string; renderedText: string }[] };
  const pagesPrompt = onLayers.layers.find((layer) => layer.name === "pages")?.renderedText;
  expect(pagesPrompt).toContain("pages_*");
  expect(pagesPrompt).toContain(JSON.stringify(on.factory.paths.pagesDir));
});
