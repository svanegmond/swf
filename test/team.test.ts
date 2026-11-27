import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentPromptLayers, PromptLayerMutation } from "../shared/protocol.ts";
import { context } from "../server/factory.ts";
import { fill } from "../server/prompt-text.ts";
import { TeamAgents } from "../server/team.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const app of open.splice(0)) await app.close();
});
const member = { name: "Research", role: "Find reliable sources", preset: "deep" };

async function systemText(conversation: Conversation): Promise<string> {
  const page = await conversation.entries({ order: "ascending" }, 100, undefined, context);
  return JSON.stringify(page.items.filter((entry) => entry.kind === "pi.system").map((entry) => entry.model));
}

describe("team roster projection", () => {
  it("defaults to no members and no team prompt sections", async () => {
    const { app, factory, faux } = await fauxApp();
    open.push(app);
    expect(factory.store.settings().team).toEqual({ members: {} });
    faux.setResponses([fauxAssistantMessage("hello")]);
    await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(await systemText(factory.root)).not.toContain("How this team talks");
    const layers = await app.operations.callFromBrowser("prompts_list", {}) as AgentPromptLayers;
    expect(layers.layers.map((layer) => layer.name)).not.toContain("team");
  });

  it("creates an ownerless member with its preset and factory extensions; Lead stays on the active model", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "extensions.pages", value: false });
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: member });
    const index = await factory.harness.snapshot(TeamAgents, context);
    const id = index!.research!;
    const conversation = (await factory.harness.conversation(id, context))!;
    const agent = await conversation.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect(agent.thinkingLevel).toBe("high");
    expect(agent.extensions.map((extension) => extension.name)).toEqual(expect.arrayContaining(["factory", "team"]));
    expect(agent.tools.map((tool) => tool.name)).not.toContain("pages_read");
    expect(agent.tools.map((tool) => tool.name)).toContain("bash");
    expect((await factory.root.agent(context)).thinkingLevel).toBe("off");
    expect((await factory.root.agent(context)).tools.map((tool) => tool.name)).not.toContain("pages_read");
    expect((await factory.harness.commit((tx) => tx.conversation(id), context))?.owner).toBeUndefined();
    const file = join(dir, ".swf", "agents", "research", "SYSTEM_PROMPT.md");
    expect(readFileSync(file, "utf8")).toContain("pages/{{handle}}/");
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research.preset", value: "light" });
    expect((await conversation.agent(context)).model).toEqual({ provider: "faux", modelId: "faux-2" });
    await app.operations.callFromBrowser("config_delete", { domain: "settings", key: "team.members.research.preset" });
    expect((await conversation.agent(context)).model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect((await conversation.agent(context)).thinkingLevel).toBe("off");
  });

  it("retiring and re-adding the same handle resumes its conversation and prompt across a factory restart", async () => {
    const first = await fauxApp({}, { sqlite: true });
    open.push(first.app);
    await first.app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: member });
    const id = (await first.factory.harness.snapshot(TeamAgents, context))!.research!;
    const conversation = (await first.factory.harness.conversation(id, context))!;
    await conversation.submit({ type: "write", entry: { kind: "test.note", data: { text: "remember this" } } }, context);
    const file = join(first.dir, ".swf", "agents", "research", "SYSTEM_PROMPT.md");
    writeFileSync(file, "MY OWN LANE");
    await first.app.operations.callFromBrowser("config_delete", { domain: "settings", key: "team.members.research" });
    expect((await first.factory.harness.snapshot(TeamAgents, context))!.research).toBe(id);
    expect((await conversation.entries({}, 20, undefined, context)).items.some((entry) => entry.kind === "test.note")).toBe(true);
    await first.app.close();
    open.pop();
    const second = await fauxApp({}, { dir: first.dir, sqlite: true });
    open.push(second.app);
    await second.app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: member });
    expect((await second.factory.harness.snapshot(TeamAgents, context))!.research).toBe(id);
    expect(readFileSync(file, "utf8")).toBe("MY OWN LANE");
    const resumed = (await second.factory.harness.conversation(id, context))!;
    expect((await resumed.entries({}, 20, undefined, context)).items.some((entry) => entry.kind === "test.note")).toBe(true);
  });

  it.each(["lead", "all", "operator", "Research", "a/b", "a.b", "a".repeat(25)])("rejects invalid handle %s without changing settings", async (handle) => {
    const { app, factory } = await fauxApp();
    open.push(app);
    await expect(app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members", value: { [handle]: member } })).rejects.toThrow(/handle/);
    expect(factory.store.settings().team.members).toEqual({});
  });

  it("rejects missing presets, invalid accents and multiline roles, including invalid hand edits", async () => {
    const { app, factory, paths } = await fauxApp();
    open.push(app);
    for (const change of [{ preset: "missing" }, { accent: "red" }, { role: "one\ntwo" }, { name: "" }, { extensions: { pages: true } }]) {
      await expect(app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: { ...member, ...change } })).rejects.toThrow(/rejected/);
    }
    const settings = factory.store.settings();
    writeFileSync(join(paths.swfDir, "settings.json"), JSON.stringify({ ...settings, team: { members: { research: { ...member, preset: "missing" } } } }));
    await factory.settings.apply();
    expect(factory.settings.lastError).toContain("no preset");
    expect(await factory.harness.snapshot(TeamAgents, context)).toBeUndefined();
  });
});

describe("team read path for the browser", () => {
  const research = { name: "Research", role: "Find reliable sources" };

  it("team_agents maps Lead and each listed member to its conversation; a retired member leaves the map", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    await expect(app.operations.callFromBrowser("team_agents", {})).rejects.toThrow("extension team is disabled");
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: research });
    const id = (await factory.harness.snapshot(TeamAgents, context))!.research!;
    expect(id).not.toBe(factory.root.id);
    expect(await app.operations.callFromBrowser("team_agents", {})).toEqual({ lead: factory.root.id, research: id });
    await app.operations.callFromBrowser("config_delete", { domain: "settings", key: "team.members.research" });
    await expect(app.operations.callFromBrowser("team_agents", {})).rejects.toThrow("extension team is disabled");
  });

  it("Stop and clear queue on a member withdraws its queue and stops its run while Lead keeps running", async () => {
    const { app, faux } = await fauxApp();
    open.push(app);
    const streaming: FauxResponseFactory = (_context, options) =>
      new Promise<AssistantMessage>((resolve) => options?.signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("partial")), { once: true }));
    faux.setResponses([streaming, streaming]);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: research });
    const { research: id } = (await app.operations.callFromBrowser("team_agents", {})) as Record<string, number>;
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    open.push({ close: async () => client.close() });
    client.watch();
    client.watch(id);
    await client.until(() => client.root !== undefined && client.views.has(id!), 10_000, "both watched");
    client.send({ t: "submit", content: "lead work" });
    await client.until(() => faux.state.callCount === 1, 10_000, "lead streaming");
    client.send({ t: "submit", conv: id, content: "member work" });
    await client.until(() => faux.state.callCount === 2, 10_000, "member streaming");
    client.send({ t: "submit", conv: id, content: "queued for the member" });
    const member = () => client.views.get(id!)!.docs;
    await client.until(() => (member()["pi.inbox"]?.items?.length ?? 0) === 1, 10_000, "member queue");
    client.send({ t: "abort", conv: id });
    await client.until(() => member()["pi.live"]?.run === undefined, 10_000, "member stopped");
    expect(member()["pi.inbox"]?.items ?? []).toEqual([]);
    expect(client.root!.docs["pi.live"]?.run).toBeDefined();
  });
});

describe("agent prompt layers", () => {
  it("fills only known placeholders", () => {
    expect(fill("{{name}} {{ name }} {{unknown}} {{constructor}}", { name: "Research" })).toBe("Research Research {{unknown}} {{constructor}}");
  });

  it("renders each member's own prompt and identity, live file overrides, reset and Lead-only sections", async () => {
    const { app, factory, faux, paths } = await fauxApp({ team: { operator: "Sam", members: { research: member } } }, { files: { "SYSTEM_PROMPT.md": "WORKSPACE-ONLY RULE" } });
    open.push(app);
    const id = (await factory.harness.snapshot(TeamAgents, context))!.research!;
    const conversation = (await factory.harness.conversation(id, context))!;
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three"), fauxAssistantMessage("four")]);
    await (await conversation.submit({ type: "input", content: "hi" }, context)).wait(context);
    const initial = await systemText(conversation);
    expect(initial).toContain("You are Research");
    expect(initial).toContain("research");
    expect(initial).toContain("Sam");
    expect(initial).toContain("How this team talks");
    expect(initial).not.toContain("WORKSPACE-ONLY RULE");
    expect(initial).not.toContain("You lead the team");
    await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(await systemText(factory.root)).toContain("You lead the team");
    expect(await systemText(factory.root)).toContain("WORKSPACE-ONLY RULE");
    const layers = await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers;
    const team = layers.layers.find((layer) => layer.name === "team")!;
    expect(team.overridden).toBe(false);
    expect(team.rawTemplate).toContain("{{handle}}");
    expect(team.renderedText).toContain("You are `research`");
    expect(layers.layers.find((layer) => layer.name === "system")!.sourcePath).toBe(join(paths.swfDir, "agents", "research", "SYSTEM_PROMPT.md"));
    const override = await app.operations.callFromBrowser("prompts_set", { handle: "research", name: "team", text: "OVERRIDE {{name}} @{{handle}} {{unknown}}" }) as PromptLayerMutation;
    expect(override).toMatchObject({ handle: "research", name: "team", layer: { name: "team", overridden: true, renderedChars: "OVERRIDE Research @research {{unknown}}".length } });
    const afterSet = await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers;
    expect(afterSet.layers.find((layer) => layer.name === "team")).toMatchObject({ overridden: true, renderedText: "OVERRIDE Research @research {{unknown}}" });
    const file = join(paths.swfDir, "prompts", "team.md");
    writeFileSync(file, "HAND EDIT {{name}} @{{handle}}");
    await (await conversation.submit({ type: "input", content: "again" }, context)).wait(context);
    expect(await systemText(conversation)).toContain("HAND EDIT Research @research");
    const reset = await app.operations.callFromBrowser("prompts_reset", { handle: "research", name: "team" }) as PromptLayerMutation;
    expect(existsSync(file)).toBe(false);
    expect(reset.layer).toMatchObject({ name: "team", overridden: false, templateChars: team.rawTemplate.length });
    const afterReset = await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers;
    expect(afterReset.layers.find((layer) => layer.name === "team")).toEqual(team);
    await (await conversation.submit({ type: "input", content: "again" }, context)).wait(context);
    const entries = await conversation.entries({ order: "ascending" }, 100, undefined, context);
    expect(JSON.stringify(entries.items.filter((entry) => entry.kind === "pi.system").at(-1))).toContain("Your team (team tools)");
    await expect(app.operations.callFromBrowser("prompts_set", { handle: "research", name: "../escape", text: "bad" })).rejects.toThrow(/read-only/);
    await expect(app.operations.callFromBrowser("prompts_reset", { name: "base" })).rejects.toThrow(/read-only/);
  });

  it("agent tools and RPCs share overrides, and system edits stay scoped to the selected member", async () => {
    const { app, factory, faux, paths } = await fauxApp({ team: { members: { research: member } } });
    open.push(app);
    const id = (await factory.harness.snapshot(TeamAgents, context))!.research!;
    const conversation = (await factory.harness.conversation(id, context))!;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("prompts_set", { name: "conversation", text: "Speak as {{name}} @{{handle}}" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    await (await conversation.submit({ type: "input", content: "edit your conversation layer" }, context)).wait(context);
    const layers = await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers;
    expect(layers.layers.find((layer) => layer.name === "conversation")).toMatchObject({ overridden: true, rawTemplate: "Speak as {{name}} @{{handle}}", renderedText: "Speak as Research @research" });
    await app.operations.callFromBrowser("prompts_set", { handle: "research", name: "system", text: "MEMBER EDIT" });
    expect(readFileSync(paths.promptFile, "utf8")).not.toContain("MEMBER EDIT");
    expect((await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers).layers.find((layer) => layer.name === "system")!.renderedText).toBe("MEMBER EDIT");
    await app.operations.callFromBrowser("prompts_reset", { handle: "research", name: "system" });
    expect((await app.operations.callFromBrowser("prompts_list", { handle: "research", detail: true }) as AgentPromptLayers).layers.find((layer) => layer.name === "system")!.renderedText).toContain("You are a member of");
  });

  it("a rename restates only the one-line identity section on the member's next request", async () => {
    const { app, factory, faux } = await fauxApp({ team: { members: { research: member } } });
    open.push(app);
    const conversation = (await factory.harness.conversation((await factory.harness.snapshot(TeamAgents, context))!.research!, context))!;
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await (await conversation.submit({ type: "input", content: "hi" }, context)).wait(context);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research.name", value: "Scout" });
    await (await conversation.submit({ type: "input", content: "who are you?" }, context)).wait(context);
    const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
    const update = entries.at(-2)!;
    expect(update.kind).toBe("pi.system");
    expect(update.model?.[0]).toHaveProperty("sections", { identity: "<identity>\nYou are Scout (`research`). The team's agents by name: `lead` Lead, `research` Scout. To answer in a room, call `team_send` with your reply and the exact `replyTo` post id; plain assistant text is not posted.\n\n</identity>" });
  });
});
