import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { activeConversationId, conversationRun, runningConversationIds } from "../client/src/run-state.ts";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

type Source = Parameters<typeof conversationRun>[0];

function source(docs: Record<number, Record<string, unknown>>, over: Partial<Source> = {}): Source {
  return {
    connected: true,
    rootId: 1,
    activeId: 0,
    convs: Object.fromEntries(Object.entries(docs).map(([id, doc]) => [id, { items: [], docs: doc }])),
    ...over,
  };
}

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

/** Live docs captured from a real faux run: one while the model call is held, one after a turn-limit failure. */
async function realLiveDocs() {
  const { app, faux, factory } = await fauxApp({ maxTurns: 1 });
  open.push(app);
  let release!: (message: AssistantMessage) => void;
  const held = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  faux.setResponses([() => held]);
  const run = await factory.root.submit({ type: "input", content: "go" }, context);
  while (faux.state.callCount < 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const working = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
  release(fauxAssistantMessage([fauxToolCall("bash", { command: "echo hi" })], { stopReason: "toolUse" }));
  await run.wait(context);
  await factory.harness.waitForIdle(context);
  const stopped = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
  return { working, stopped };
}

describe("run state", () => {
  it("names the run state from real live docs", async () => {
    const { working, stopped } = await realLiveDocs();
    expect(working?.run).toBeDefined();
    expect(stopped?.run).toBeUndefined();
    expect(stopped?.runFailure?.reason).toBe("turn_limit");
    const state = (live: unknown, connected = true) => conversationRun(source({ 1: { "pi.live": live } }, { connected })).state;
    expect(state(working, false)).toBe("offline");
    expect(state(undefined)).toBe("idle");
    expect(state(working)).toBe("working");
    expect(state(stopped)).toBe("stopped");
    expect(conversationRun(source({ 1: { "pi.live": stopped } })).failure).toEqual(stopped?.runFailure);
  });

  it("names retrying and compacting from a busy run", async () => {
    const { working } = await realLiveDocs();
    const retrying: LiveState = { ...working, generation: { attempt: 2, retry: { at: 1, error: "overloaded" } } };
    const compacting = { ...working, compactions: [{}] };
    expect(conversationRun(source({ 1: { "pi.live": retrying } })).state).toBe("retrying");
    expect(conversationRun(source({ 1: { "pi.live": compacting } })).state).toBe("compacting");
  });

  it("counts the submissions queued for the next boundary", () => {
    expect(conversationRun(source({ 1: {} })).queued).toBe(0);
    expect(conversationRun(source({ 1: { "pi.inbox": { items: [{}, {}] } } })).queued).toBe(2);
  });

  it("follows the active conversation and falls back to root", async () => {
    const { working } = await realLiveDocs();
    expect(activeConversationId({ rootId: 1, activeId: 0 })).toBe(1);
    const app = source({ 1: {}, 7: { "pi.live": { ...working, compactions: [{}] } } }, { activeId: 7 });
    const run = conversationRun(app);
    expect(run).toMatchObject({ conversationId: 7, busy: true, compacting: true, state: "compacting" });
    expect(conversationRun(app, 1)).toMatchObject({ conversationId: 1, busy: false, compacting: false, state: "idle" });
  });

  it("scopes Compact and the context numbers to a fork, not root", async () => {
    const { working } = await realLiveDocs();
    const app = source({ 1: { "pi.live": working }, 7: { "pi.live": { compactions: [{}] } } }, { activeId: 7 });
    const run = conversationRun(app);
    expect(run.conversationId).toBe(7);
    expect(run.compacting).toBe(true);
    expect(conversationRun(app, app.rootId).compacting).toBe(false);
  });

  it("counts conversations whose live doc has a run", async () => {
    const { working, stopped } = await realLiveDocs();
    expect(runningConversationIds({})).toEqual([]);
    expect(runningConversationIds({
      4: { docs: {} },
      7: { docs: { "pi.live": stopped } },
      2: { docs: { "pi.live": working } },
      9: { docs: { "pi.live": working } },
    })).toEqual([2, 9]);
  });
});
