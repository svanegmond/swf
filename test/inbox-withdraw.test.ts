import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { assistantText } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const QUEUED = "ASIDE-QUEUED-MARK";
const ROOT_QUEUED = "ROOT-QUEUED-MARK";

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

describe("inbox_withdraw on a fork or aside", () => {
  it("withdraws a follow-up queued in an aside so it never reaches the agent", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const rootRun = held();
    const asideRun = held();
    faux.setResponses([rootRun.respond, asideRun.respond, fauxAssistantMessage("should-not-run")]);

    try {
      await factory.root.submit({ type: "input", content: "main task" }, context);
      await until(() => faux.state.callCount >= 1, "root model call started");

      const { conv } = (await app.operations.callFromBrowser("conversation_branch", { kind: "aside", content: "side question" })) as { conv: number };
      await until(() => faux.state.callCount >= 2, "aside model call started");

      const aside = (await factory.harness.conversation(conv as never, context))!;
      await aside.submit({ type: "input", content: QUEUED, whenBusy: "followUp" }, context);
      const inbox = async () => (await factory.harness.snapshot(InboxDoc, conv as never, context))?.items ?? [];
      await until(async () => (await inbox()).length === 1, "follow-up queued in the aside");
      const [queued] = await inbox();

      // Lead's own queued input is not the aside's to withdraw, even by id.
      await factory.root.submit({ type: "input", content: ROOT_QUEUED, whenBusy: "followUp" }, context);
      const rootInbox = async () => (await factory.harness.snapshot(InboxDoc, factory.root.id, context))?.items ?? [];
      await until(async () => (await rootInbox()).length === 1, "follow-up queued in Lead");
      const [rootQueued] = await rootInbox();
      await expect(app.operations.callFromBrowser("inbox_withdraw", { id: rootQueued!.id, conv })).rejects.toThrow(/no queued message/);
      expect(await rootInbox()).toHaveLength(1);
      expect(await app.operations.callFromBrowser("inbox_withdraw", { id: rootQueued!.id })).toMatchObject({ result: "aborted" });

      const withdrawn = await app.operations.callFromBrowser("inbox_withdraw", { id: queued!.id, conv });
      expect(withdrawn).toMatchObject({ id: queued!.id, result: "aborted" });
      expect(await inbox()).toEqual([]);

      asideRun.release(fauxAssistantMessage("aside-answer"));
      rootRun.release(fauxAssistantMessage("root-answer"));
      await factory.harness.waitForIdle(context);

      const entries = (await aside.entries({ order: "ascending" }, 50, undefined, context)).items;
      const users = entries.filter((entry) => entry.kind === "pi.user").map((entry) => String(entry.model?.[0]?.content ?? ""));
      const answers = entries.filter((entry) => entry.kind === "pi.assistant").map(assistantText);
      expect(users.some((text) => text.includes(QUEUED))).toBe(false);
      expect(answers.join(" ")).not.toMatch(/should-not-run/);
      const rootUsers = (await factory.root.entries({ order: "ascending" }, 50, undefined, context)).items.filter((entry) => entry.kind === "pi.user");
      expect(JSON.stringify(rootUsers)).not.toContain(ROOT_QUEUED);
      expect(faux.state.callCount).toBe(2);
    } finally {
      rootRun.release(fauxAssistantMessage("root-cleanup"));
      asideRun.release(fauxAssistantMessage("aside-cleanup"));
    }
  });
});
