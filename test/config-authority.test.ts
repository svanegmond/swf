import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { LiveDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "../server/factory.ts";
import { Rooms } from "../server/rooms.ts";
import { TeamAgents } from "../server/team.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const settingsOf = (dir: string) => JSON.parse(readFileSync(join(dir, ".swf", "settings.json"), "utf8"));

describe("config_set", () => {
  it("propagates browser settings to Lead, a roster member and a new task child", async () => {
    const { app, faux, factory, dir } = await fauxApp({ team: { members: { research: { name: "Research", role: "Research" } } } });
    open.push(app);
    const settings = settingsOf(dir);
    settings.models.active = { ref: "faux/faux-2", reasoningEffort: "low" };
    settings.models.subagent = "deep";
    await app.operations.callFromBrowser("config_set", { domain: "settings", value: settings });
    const id = (await factory.harness.snapshot(TeamAgents, context))!.research!;
    const member = (await factory.harness.conversation(id, context))!;
    for (const conversation of [factory.root, member]) {
      const agent = await conversation.agent(context);
      expect(agent.model).toEqual({ provider: "faux", modelId: "faux-2" });
      expect(agent.thinkingLevel).toBe("low");
    }
    faux.setResponses([call("subagent_run", { task: "name a prime" }), fauxAssistantMessage("seven"), fauxAssistantMessage("done")]);
    await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    const entries = await factory.root.entries({}, 50, undefined, context);
    const result = entries.items.find((entry) => entry.kind === "pi.tool-result")!;
    const childId = (result.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const childAgent = await child.agent(context);
    expect(childAgent.model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect(childAgent.thinkingLevel).toBe("high");
  });

  it("rejects a malformed model without changing prior settings or the browser extension gate", async () => {
    const { app, factory, faux, dir } = await fauxApp({ team: { members: { research: { name: "Research", role: "Research" } } } });
    open.push(app);
    const before = settingsOf(dir);
    const id = (await factory.harness.snapshot(TeamAgents, context))!.research!;
    const member = (await factory.harness.conversation(id, context))!;
    for (const conversation of [factory.root, member]) {
      expect((await conversation.agent(context)).tools.map((tool) => tool.name)).toContain("pages_list");
    }
    expect(await app.operations.callFromBrowser("pages_list", {})).toBeDefined();
    const invalid = structuredClone(before);
    invalid.models.active.ref = "bad-model";
    invalid.extensions.pages = false;
    await expect(app.operations.callFromBrowser("config_set", { domain: "settings", value: invalid })).rejects.toThrow(/rejected.*model/i);
    expect(await app.operations.callFromBrowser("pages_list", {})).toBeDefined();
    expect(factory.effective.settings).toEqual(before);
    expect(settingsOf(dir)).toEqual(before);
    expect((await factory.root.agent(context)).model).toEqual({ provider: "faux", modelId: "faux-1" });
    await app.operations.callFromBrowser("config_set", { domain: "settings", value: before });
    expect(await app.operations.callFromBrowser("pages_list", {})).toBeDefined();

    const syncRoom = Rooms.prototype.syncTeamRoom;
    const roomFailure = vi.spyOn(Rooms.prototype, "syncTeamRoom").mockImplementation(async function (this: Rooms, tx, settings) {
      await syncRoom.call(this, tx, settings);
      throw new Error("room storage unavailable");
    });
    try {
      const valid = structuredClone(before);
      valid.extensions.pages = false;
      valid.models.active.ref = "faux/faux-2";
      valid.team.members.critic = { name: "Critic", role: "Review" };
      await expect(app.operations.callFromBrowser("config_set", { domain: "settings", value: valid })).rejects.toThrow(/rejected.*room storage unavailable/);
      expect(existsSync(join(factory.store.dir, "agents", "critic", "SYSTEM_PROMPT.md"))).toBe(false);
      expect(settingsOf(dir)).toEqual(before);
      expect(factory.effective.settings).toEqual(before);
      expect(await app.operations.callFromBrowser("pages_list", {})).toBeDefined();
      expect(await app.operations.callFromBrowser("team_agents", {})).toEqual({ lead: factory.root.id, research: id });
      expect(await app.operations.callFromBrowser("team_state", {})).toMatchObject({ rooms: { team: { participants: ["lead", "research"] } } });
      for (const conversation of [factory.root, member]) {
        const agent = await conversation.agent(context);
        expect(agent.extensions.map((extension) => extension.name)).toContain("pages");
        expect(agent.model).toEqual({ provider: "faux", modelId: "faux-1" });
        expect(agent.tools.map((tool) => tool.name)).toContain("pages_list");
      }
    } finally {
      roomFailure.mockRestore();
    }
    faux.setResponses([call("subagent_run", { task: "name a prime" }), fauxAssistantMessage("seven"), fauxAssistantMessage("done")]);
    await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    const entries = await factory.root.entries({}, 50, undefined, context);
    const result = entries.items.find((entry) => entry.kind === "pi.tool-result")!;
    const childId = (result.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    expect((await child.agent(context)).tools.map((tool) => tool.name)).toContain("pages_list");
  });

  it("round-trips: the agent changes active reasoning and the file, watcher and resolved agent all agree", async () => {
    const { app, faux, factory, dir } = await fauxApp();
    open.push(app);
    faux.setResponses([call("config_set", { domain: "settings", key: "models.active.reasoningEffort", value: "high" }), fauxAssistantMessage("ok")]);
    await (await factory.root.submit({ type: "input", content: "go" }, context)).wait(context);
    expect(settingsOf(dir).models.active.reasoningEffort).toBe("high");
    expect((await factory.root.agent(context)).thinkingLevel).toBe("high");
  });
  it("accepts JSON-encoded string values, the way models often send them", async () => {
    const { app, faux, factory, dir } = await fauxApp();
    open.push(app);
    faux.setResponses([
      call("config_set", { domain: "settings", key: "extensions.coding-tools", value: "false" }),
      fauxAssistantMessage("ok"),
    ]);
    await (await factory.root.submit({ type: "input", content: "go" }, context)).wait(context);
    expect(settingsOf(dir).extensions["coding-tools"]).toBe(false);
    const names = (await factory.root.agent(context)).tools.map((tool) => tool.name);
    expect(names).not.toContain("bash");
    expect(names).toContain("config_set");
  });
  it("rejects invalid values with the validation error and leaves the file alone", async () => {
    const { app, faux, factory, dir } = await fauxApp();
    open.push(app);
    faux.setResponses([call("config_set", { domain: "settings", key: "models.active.reasoningEffort", value: "Turbo!" }), fauxAssistantMessage("saw error")]);
    await (await factory.root.submit({ type: "input", content: "go" }, context)).wait(context);
    expect(settingsOf(dir).models.active.reasoningEffort).toBe("none");
    const page = await factory.root.entries({}, 20, undefined, context);
    const result = page.items.find((e) => e.kind === "pi.tool-result")!.model![0] as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/rejected/);
  });
});

describe("settings watcher", () => {
  it("a hand edit of settings.json reaches the root agent", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    const file = join(dir, ".swf", "settings.json");
    const settings = settingsOf(dir);
    settings.models.active = { ref: "faux/faux-2", reasoningEffort: "low" };
    settings.maxTurns = 7;
    writeFileSync(file, JSON.stringify(settings));
    await factory.settings.apply();
    const agent = await factory.root.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-2" });
    expect(agent.thinkingLevel).toBe("low");
    expect(agent.maxTurns).toBe(7);
  });
  it("an invalid hand edit is not applied and the last good config stays", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    writeFileSync(join(dir, ".swf", "settings.json"), '{"models": 3}');
    await factory.settings.apply();
    expect(factory.settings.lastError).toMatch(/invalid/);
    expect((await factory.root.agent(context)).model).toEqual({ provider: "faux", modelId: "faux-1" });
  });
  it("a cwd hand edit reaches the root agent and removing it clears the cwd", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    const project = mkdtempSync(join(tmpdir(), "swf-cwd-"));
    const file = join(dir, ".swf", "settings.json");
    writeFileSync(file, JSON.stringify({ ...settingsOf(dir), cwd: project }));
    await factory.settings.apply();
    expect((await factory.root.agent(context)).cwd).toBe(project);
    const { cwd: _removed, ...rest } = settingsOf(dir);
    writeFileSync(file, JSON.stringify(rest));
    await factory.settings.apply();
    expect((await factory.root.agent(context)).cwd).toBeFalsy();
  });
  it("a relative cwd is rejected and the last good config stays", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    writeFileSync(join(dir, ".swf", "settings.json"), JSON.stringify({ ...settingsOf(dir), cwd: "relative/project" }));
    await factory.settings.apply();
    expect(factory.settings.lastError).toMatch(/invalid/);
    expect((await factory.root.agent(context)).cwd).toBeFalsy();
  });
});

describe("prompt", () => {
  it("editing SYSTEM_PROMPT.md puts a pi.system entry before the next request and snippets can be switched off", async () => {
    const { app, faux, factory, paths } = await fauxApp();
    open.push(app);
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);
    await (await factory.root.submit({ type: "input", content: "a" }, context)).wait(context);
    const systemCount = async () => (await factory.root.entries({}, 100, undefined, context)).items.filter((e) => e.kind === "pi.system").length;
    const first = await systemCount();
    writeFileSync(paths.promptFile, "You are a CHANGED factory.\n\n<!-- section: extra -->\nEXTRA SNIPPET\n");
    await (await factory.root.submit({ type: "input", content: "b" }, context)).wait(context);
    expect(await systemCount()).toBe(first + 1);
    app.factory.store.apply("settings", "set", "snippets.extra", false);
    await factory.settings.apply();
    await (await factory.root.submit({ type: "input", content: "c" }, context)).wait(context);
    expect(await systemCount()).toBe(first + 2);
  });
});

describe("context service", () => {
  it("reports tokens and the model's context window", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([fauxAssistantMessage("hello")]);
    await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    const info = await (app.operations.callFromBrowser("context_info", {}) as Promise<{ tokens: number; contextWindow: number; model: unknown }>);
    expect(info.tokens).toBeGreaterThan(0);
    expect(info.contextWindow).toBe(128_000);
    expect(info.model).toEqual({ provider: "faux", modelId: "faux-1" });
  });

  it("acts on the conversation it is given, not on root", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const fork = await factory.harness.createConversation({ ownership: { kind: "ownerless" } }, context);
    faux.setResponses([fauxAssistantMessage("root answer"), fauxAssistantMessage("fork answer ".repeat(50))]);
    await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    await (await fork.submit({ type: "input", content: "hello there" }, context)).wait(context);
    const rootInfo = await (app.operations.callFromBrowser("context_info", {}) as Promise<{ tokens: number }>);
    const forkInfo = await (app.operations.callFromBrowser("context_info", { conv: fork.id }) as Promise<{ tokens: number }>);
    expect(forkInfo.tokens).not.toBe(rootInfo.tokens);
    await expect(app.operations.callFromBrowser("context_info", { conv: 9999 })).rejects.toThrow(/no conversation 9999/);

    const { taskId } = (await app.operations.callFromBrowser("context_compact", { conv: fork.id })) as { taskId: number };
    const failureOf = async (id: number) => (await factory.harness.snapshot(LiveDoc, id as never, context))?.compactionFailure?.taskId;
    await vi.waitFor(async () => expect(await failureOf(fork.id as number)).toBe(taskId));
    expect(await failureOf(factory.root.id as number)).toBeUndefined();
  });
});
