import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

function held() {
  let release!: (message: AssistantMessage) => void;
  const promise = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  return { respond: () => promise, release };
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > 8_000) throw new Error(`timeout: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("whenBusy steer", () => {
  it("queues a steer in the inbox while the conversation is busy", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const run = held();
    faux.setResponses([run.respond, fauxAssistantMessage("second answer")]);
    const STEER = "STEER-WHILE-BUSY-MARK";
    try {
      await factory.root.submit({ type: "input", content: "start run" }, context);
      await until(() => faux.state.callCount >= 1, "model run started");
      await factory.root.submit({ type: "input", content: STEER, whenBusy: "steer" }, context);
      const list = await app.operations.callFromBrowser("inbox_list", {}) as { id: number; mode: string; text: string }[];
      await until(async () => (await app.operations.callFromBrowser("inbox_list", {}) as typeof list).length === 1, "steer queued");
      const queued = await app.operations.callFromBrowser("inbox_list", {}) as typeof list;
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({ mode: "steer", text: STEER });
      run.release(fauxAssistantMessage("first answer"));
      await factory.harness.waitForIdle(context);
      expect(faux.state.callCount).toBe(2);
    } finally {
      run.release(fauxAssistantMessage("cleanup"));
    }
  });
});