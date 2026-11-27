import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import type { TaskRow } from "../server/tasks.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("tasks_list", () => {
  it("follows watchTaskGraph and includes the cron scheduler", async () => {
    const { app } = await fauxApp({}, { cronHeartbeatMs: 250 });
    open.push(app);
    const rows = (await app.operations.callFromBrowser("tasks_list", {})) as TaskRow[];
    expect(rows.some((row) => row.kind === "swf.cron")).toBe(true);
  });

  it("lists tool tasks owned by the active generation", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);

    let release!: (message: AssistantMessage) => void;
    const held = new Promise<AssistantMessage>((resolve) => {
      release = resolve;
    });
    faux.setResponses([() => held, () => new Promise<AssistantMessage>(() => {})]);

    const run = await factory.root.submit({ type: "input", content: "run tool" }, context);
    const start = Date.now();
    while (faux.state.callCount < 1) {
      if (Date.now() - start > 8_000) throw new Error("timeout: model call did not start");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    release(fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30" })], { stopReason: "toolUse" }));

    const deadline = Date.now() + 8_000;
    let rows: TaskRow[] = [];
    while (Date.now() < deadline) {
      rows = (await app.operations.callFromBrowser("tasks_list", {})) as TaskRow[];
      if (rows.some((row) => row.kind === "pi.tool" && row.owner != null)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const tool = rows.find((row) => row.kind === "pi.tool");
    const generation = rows.find((row) => row.kind === "pi.generation");
    expect(tool).toBeDefined();
    expect(generation).toBeDefined();
    expect(tool!.owner).toBe(generation!.id);
    await factory.root.abort(context);
    await run.wait(context);
  });

  it("names the conversation a subagent call owns, and that conversation's own live work", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "think" })], { stopReason: "toolUse" }),
      (_context, options) => new Promise<AssistantMessage>((resolve) => options?.signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("partial")), { once: true })),
    ]);
    await factory.root.submit({ type: "input", content: "delegate" }, context);
    const deadline = Date.now() + 8_000;
    let rows: TaskRow[] = [];
    let owner: TaskRow | undefined;
    while (Date.now() < deadline) {
      rows = (await app.operations.callFromBrowser("tasks_list", {})) as TaskRow[];
      owner = rows.find((row) => row.conversations.some((conv) => rows.some((other) => other.conversationId === conv)));
      if (owner) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(owner).toMatchObject({ kind: "pi.tool", conversationId: factory.root.id });
    expect(owner!.conversations).toHaveLength(1);
    expect(owner!.conversations[0]).not.toBe(factory.root.id);
  });
});
