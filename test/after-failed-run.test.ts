import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import type { AfterFailedRun } from "../server/config.ts";
import { context } from "../server/factory.ts";
import { assistantText } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const QUEUED = "AFTER-FAIL-QUEUED-MARK";
const toolTurn = (command: string) =>
  fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" });

async function waitForModelCall(faux: { state: { callCount: number } }) {
  const start = Date.now();
  while (faux.state.callCount < 1) {
    if (Date.now() - start > 8_000) throw new Error("timeout: model call did not start");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const modelError = () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" });

async function failBusyRunWithQueuedFollowUp(policy: AfterFailedRun, failure: { turn: () => AssistantMessage; reason: string } = { turn: () => toolTurn("echo turn-one"), reason: "turn_limit" }) {
  const { app, faux, factory } = await fauxApp({ afterFailedRun: policy, maxTurns: 1 });
  open.push(app);

  let release!: (message: AssistantMessage) => void;
  const held = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  faux.setResponses([() => held, fauxAssistantMessage("queued-answer")]);

  const first = await factory.root.submit({ type: "input", content: "start run" }, context);
  await waitForModelCall(faux);
  await factory.root.submit({ type: "input", content: QUEUED, whenBusy: "followUp" }, context);
  release(failure.turn());
  const settled = await first.wait(context);
  expect(settled.status).toBe("unanswered");
  expect(settled.reason).toBe(failure.reason);

  await factory.harness.waitForIdle(context);
  const live = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
  const inbox = await factory.harness.snapshot(InboxDoc, factory.root.id, context);
  const items = (await factory.root.entries({ order: "ascending" }, 50, undefined, context)).items;
  const users = items.filter((entry) => entry.kind === "pi.user").map((entry) => String(entry.model?.[0]?.content ?? ""));
  const assistants = items.filter((entry) => entry.kind === "pi.assistant").map(assistantText);

  return { live, inbox, users, assistants, faux };
}

describe("afterFailedRun", () => {
  it("rejects invalid settings values", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    const file = join(dir, ".swf", "settings.json");
    const settings = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...settings, afterFailedRun: "panic" }));
    await factory.settings.apply();
    expect(factory.settings.lastError).toMatch(/invalid/);
    expect(factory.effective.settings.afterFailedRun).toBe("keep");
  });

  it("continue runs queued follow-ups after a turn-limit failure", async () => {
    const { live, users, assistants, faux } = await failBusyRunWithQueuedFollowUp("continue");
    expect(live?.run).toBeUndefined();
    expect(users.some((text) => text.includes(QUEUED))).toBe(true);
    expect(assistants.join(" ")).toMatch(/queued-answer/);
    expect(faux.state.callCount).toBe(2);
  });

  it("withdraw drops queued follow-ups after a turn-limit failure", async () => {
    const { live, inbox, users, assistants, faux } = await failBusyRunWithQueuedFollowUp("withdraw");
    expect(live?.runFailure?.reason).toBe("turn_limit");
    expect(users.some((text) => text.includes(QUEUED))).toBe(false);
    expect(assistants.join(" ")).not.toMatch(/queued-answer/);
    expect(inbox?.items).toEqual([]);
    expect(faux.state.callCount).toBe(1);
  });

  it("withdraw drops queued follow-ups after a model error", async () => {
    const { live, inbox, users, assistants, faux } = await failBusyRunWithQueuedFollowUp("withdraw", { turn: modelError, reason: "model_error" });
    expect(live?.runFailure?.reason).toBe("model_error");
    expect(users.some((text) => text.includes(QUEUED))).toBe(false);
    expect(assistants.join(" ")).not.toMatch(/queued-answer/);
    expect(inbox?.items).toEqual([]);
    expect(faux.state.callCount).toBe(1);
  });

  it("continue runs queued follow-ups after a model error", async () => {
    const { live, users, assistants, faux } = await failBusyRunWithQueuedFollowUp("continue", { turn: modelError, reason: "model_error" });
    expect(live?.run).toBeUndefined();
    expect(users.some((text) => text.includes(QUEUED))).toBe(true);
    expect(assistants.join(" ")).toMatch(/queued-answer/);
    expect(faux.state.callCount).toBe(2);
  });

  it("keep leaves queued follow-ups in the inbox", async () => {
    const { live, inbox, users, assistants, faux } = await failBusyRunWithQueuedFollowUp("keep");
    expect(live?.runFailure?.reason).toBe("turn_limit");
    expect(users.some((text) => text.includes(QUEUED))).toBe(false);
    expect(assistants.join(" ")).not.toMatch(/queued-answer/);
    expect(JSON.stringify(inbox?.items ?? [])).toContain(QUEUED);
    expect(faux.state.callCount).toBe(1);
  });
});
