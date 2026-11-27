import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, ConversationId } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { applyConfig } from "../server/config-ops.ts";
import { CRON_RESULT_KIND, CRON_RUN_KIND, type CronRun } from "../server/extensions/cron.ts";
import { context } from "../server/factory.ts";
import { TeamAgents } from "../server/team.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const app of open.splice(0)) await app.close();
});
const member = { name: "Research", role: "Find reliable sources", preset: "deep" };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function teamApp() {
  const opened = await fauxApp();
  open.push(opened.app);
  await opened.app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: member });
  const research = (await opened.app.factory.harness.snapshot(TeamAgents, context))!.research!;
  return { ...opened, research: (await opened.factory.harness.conversation(research, context))! };
}

async function sentRun(cron: { history(job?: string): Promise<CronRun[]> }, job: string): Promise<CronRun> {
  for (let n = 0; n < 200; n++) {
    const run = (await cron.history(job)).find((entry) => entry.status === "sent");
    if (run) return run;
    await sleep(25);
  }
  throw new Error(`no sent run of ${job}`);
}

const kinds = async (conversation: Conversation) => (await conversation.entries({}, 100, undefined, context)).items.map((entry) => entry.kind);

describe("cron runAs", () => {
  it("a job run as a member is queued into the member's own conversation, sees its history, and is answered there", async () => {
    const { app, faux, factory, research } = await teamApp();
    faux.setResponses([fauxAssistantMessage("noted")]);
    await (await research.submit({ type: "input", content: "The source you read today is SOURCE-MARKER." }, context)).wait(context);
    let request = "";
    faux.setResponses([(transcript) => ((request = JSON.stringify(transcript)), fauxAssistantMessage("swept SOURCE-MARKER"))]);
    await applyConfig(factory, "cron", "set", "sweep", { prompt: "sweep the source you read today", every: "1h", enabled: false, runAs: "research" });
    await app.cron.runNow("sweep");
    const run = await sentRun(app.cron, "sweep");
    expect(run).toMatchObject({ runAs: "research", conversationId: research.id });
    await factory.harness.waitForIdle(context);
    expect(request).toContain("SOURCE-MARKER");
    expect(request).toContain("sweep the source you read today");
    const entries = (await research.entries({ order: "ascending" }, 100, undefined, context)).items;
    expect(entries.find((entry) => entry.kind === CRON_RUN_KIND)?.data).toEqual({ job: "sweep", requestId: run.requestId });
    expect(entries.at(-1)?.kind).toBe("pi.assistant");
    expect(await kinds(factory.root)).not.toContain(CRON_RESULT_KIND);
    expect(await kinds(factory.root)).not.toContain(CRON_RUN_KIND);
  });

  it("a job run as lead lands in Lead's root conversation", async () => {
    const { app, faux, factory } = await teamApp();
    faux.setResponses([fauxAssistantMessage("done")]);
    factory.store.apply("cron", "set", "jobs.pulse", { prompt: "pulse", every: "1h", enabled: false, runAs: "lead" });
    await app.cron.runNow("pulse");
    expect((await sentRun(app.cron, "pulse")).conversationId).toBe(factory.root.id);
    await factory.harness.waitForIdle(context);
    expect(await kinds(factory.root)).toContain(CRON_RUN_KIND);
  });

  it("a job with no runAs runs on a task-owned child on the subagent preset without factory, cron, subagent or team tools", async () => {
    const { app, faux, factory } = await teamApp();
    faux.setResponses([fauxAssistantMessage("done")]);
    factory.store.apply("cron", "set", "jobs.pulse", { prompt: "pulse", every: "1h", enabled: false });
    await app.cron.runNow("pulse");
    const run = await sentRun(app.cron, "pulse");
    expect(run.runAs).toBeUndefined();
    await factory.harness.waitForIdle(context);
    const child = (await factory.harness.conversation(run.conversationId as ConversationId, context))!;
    const agent = await child.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-2" });
    const tools = agent.tools.map((tool) => tool.name);
    const control = ["config_set", "factory_reload", "cron_run", "subagent_run", "background_spawn", "prompt_write", "team_send"];
    expect((await factory.root.agent(context)).tools.map((tool) => tool.name), "Lead holds every control tool, so a renamed one fails here").toEqual(expect.arrayContaining(control));
    expect(tools.filter((name) => control.includes(name))).toEqual([]);
    expect(tools).toContain("pages_list");
    expect(JSON.stringify(agent.instructions)).toContain("you cannot change the factory's configuration");
    expect(await kinds(factory.root)).toContain(CRON_RESULT_KIND);
    expect(await kinds(factory.root)).not.toContain(CRON_RUN_KIND);
  });

  it("a runAs that is not lead or on the last good roster is refused by the tool, the RPC and a hand edit alike", async () => {
    const { app, factory, dir } = await teamApp();
    const deps = { ...factory, cron: app.cron };
    const refusal = 'job "sweep": runAs "ghost" is not on the team (handles: lead, research; omit runAs for a run on the subagent preset)';
    const job = { prompt: "p", every: "1h", runAs: "ghost" };
    await expect(applyConfig(deps, "cron", "set", "sweep", job)).rejects.toThrow(`rejected: ${refusal}`);
    await expect(app.operations.callFromBrowser("config_set", { domain: "cron", key: "sweep", value: job })).rejects.toThrow(`rejected: ${refusal}`);
    const cronFile = join(dir, ".swf", "cron.json");
    writeFileSync(cronFile, JSON.stringify({ jobs: { sweep: job } }));
    expect(() => factory.store.cron()).toThrow(`cron.json invalid: ${refusal}`);
    expect((await app.cron.status()).problem).toBe(`cron.json invalid: ${refusal}`);
    expect(await app.operations.callFromBrowser("config_get", { domain: "cron" })).toMatchObject({ jobs: { sweep: { runAs: "ghost" } } });
    await app.operations.callFromBrowser("config_delete", { domain: "cron", key: "sweep" });
    expect((await app.cron.status()).problem).toBeUndefined();

    writeFileSync(cronFile, JSON.stringify({ jobs: { sweep: { ...job, runAs: "research" } } }));
    expect((await app.cron.status()).problem).toBeUndefined();
    const settingsFile = join(dir, ".swf", "settings.json");
    const good = readFileSync(settingsFile, "utf8");
    const retired = JSON.parse(good);
    delete retired.team.members.research;
    writeFileSync(settingsFile, JSON.stringify(retired));
    await factory.settings.apply();
    expect(factory.settings.lastError).toContain('job "sweep": runAs "research" is not on the team');
    expect((await app.cron.status()).problem).toBeUndefined();
    expect(await app.operations.callFromBrowser("config_get", { domain: "cron" })).toMatchObject({ jobs: { sweep: { runAs: "research" } } });
    writeFileSync(settingsFile, good);
    await expect(app.operations.callFromBrowser("config_delete", { domain: "settings", key: "team.members.research" })).rejects.toThrow('rejected: job "sweep": runAs "research" is not on the team');
    expect(factory.store.settings().team.members.research).toBeDefined();
    expect((await app.cron.status()).problem).toBeUndefined();
    await app.operations.callFromBrowser("config_delete", { domain: "cron", key: "sweep" });
    expect(await app.cron.status()).toMatchObject({ problem: undefined });
  });
});

describe("context_info", () => {
  it("with no conv reports the calling member's own conversation, not Lead's", async () => {
    const { faux, research } = await teamApp();
    await research.configure({ model: { provider: "faux", modelId: "faux-2" } }, context);
    faux.setResponses([fauxAssistantMessage([fauxToolCall("context_info", {})], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
    await (await research.submit({ type: "input", content: "how full is your context?" }, context)).wait(context);
    const text = JSON.stringify((await research.entries({}, 50, undefined, context)).items.filter((entry) => entry.kind === "pi.tool-result").map((entry) => entry.model));
    expect(text).toContain("faux-2");
    expect(text).not.toContain("faux-1");
  });
});
