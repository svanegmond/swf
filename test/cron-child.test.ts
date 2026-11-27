import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { LiveDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { CRON_RESULT_KIND } from "../server/extensions/cron.ts";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForResult(factory: Awaited<ReturnType<typeof fauxApp>>["factory"], job: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const entries = (await factory.root.entries({}, 100, undefined, context)).items;
    const hit = entries.find((e) => e.kind === CRON_RESULT_KIND && (e.data as { job?: string }).job === job);
    if (hit) return hit;
    if (Date.now() > deadline) throw new Error(`timeout waiting for cron-result ${job}`);
    await sleep(40);
  }
}

describe("cron child conversations", () => {
  it("runs the model on a task-owned child, admits a second job while the first child is held, and refuses to branch a task-owned child", async () => {
    const { app, faux, factory } = await fauxApp({}, { cronHeartbeatMs: 200 });
    open.push(app);

    let releaseFirst!: (message: AssistantMessage) => void;
    const firstHeld = new Promise<AssistantMessage>((resolve) => {
      releaseFirst = resolve;
    });
    faux.setResponses([() => firstHeld, fauxAssistantMessage("second done")]);

    const old = Date.now() - 2000;
    factory.store.apply("cron", "set", "jobs.alpha", { prompt: "alpha work", every: "1s", anchor: old });
    const first = await waitForResult(factory, "alpha");
    const firstChildId = (first.data as { conversationId: number }).conversationId;
    expect(typeof firstChildId).toBe("number");

    const rootKinds = (await factory.root.entries({}, 100, undefined, context)).items.map((e) => e.kind);
    expect(rootKinds).not.toContain("swf.cron-run");
    expect(rootKinds).toContain(CRON_RESULT_KIND);

    const start = Date.now();
    while (faux.state.callCount < 1) {
      if (Date.now() - start > 8_000) throw new Error("timeout: first child model call did not start");
      await sleep(20);
    }

    factory.store.apply("cron", "set", "jobs.beta", { prompt: "beta work", every: "1s", anchor: Date.now() - 2000 });
    const second = await waitForResult(factory, "beta");
    const secondChildId = (second.data as { conversationId: number }).conversationId;
    expect(secondChildId).not.toBe(firstChildId);

    const firstChild = (await factory.harness.conversation(firstChildId as never, context))!;
    const firstLive = await factory.harness.snapshot(LiveDoc, firstChildId as never, context);
    expect(firstLive?.run !== undefined || (await firstChild.entries({}, 20, undefined, context)).items.some((e) => e.kind === "pi.user")).toBe(true);

    await expect(app.operations.callFromBrowser("conversation_branch", { kind: "aside", conv: firstChildId, content: "side question" }))
      .rejects.toThrow("cannot branch a task-owned conversation");

    const rootUsers = (await factory.root.entries({}, 100, undefined, context)).items.filter((e) => e.kind === "pi.user");
    expect(rootUsers).toHaveLength(0);

    releaseFirst(fauxAssistantMessage("first done"));
    await factory.harness.waitForIdle(context);
  });

  it("a job without runAs runs on the same agent tools as a subagent", async () => {
    const { app, faux, factory } = await fauxApp({}, { cronHeartbeatMs: 200 });
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage("job done"),
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "name a prime" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("seven")]),
      fauxAssistantMessage("The subagent said seven."),
    ]);
    factory.store.apply("cron", "set", "jobs.alpha", { prompt: "alpha work", every: "1s", anchor: Date.now() - 2000 });
    const cronChildId = ((await waitForResult(factory, "alpha")).data as { conversationId: number }).conversationId;
    await factory.harness.waitForIdle(context);
    factory.store.apply("cron", "delete", "jobs.alpha");
    await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    const result = (await factory.root.entries({}, 50, undefined, context)).items.find((e) => e.kind === "pi.tool-result")!;
    const subagentChildId = (result.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const toolsOf = async (id: number) => (await (await factory.harness.conversation(id as never, context))!.agent(context)).tools.map((tool) => tool.name).sort();
    const cronTools = await toolsOf(cronChildId);
    expect(cronTools).toEqual(await toolsOf(subagentChildId));
    expect(cronTools).toContain("pages_list");
  });
});
