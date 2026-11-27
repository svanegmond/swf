import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it } from "vitest";
import type { App } from "../server/app.ts";
import { context } from "../server/factory.ts";
import type { BranchTree } from "../shared/branches.ts";
import { AgentRoots } from "../server/agent-roots.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

async function branches(app: App, showArchived?: boolean) {
  return app.operations.callFromBrowser("conversation_branches", showArchived === undefined ? {} : { showArchived }) as Promise<BranchTree>;
}

it("lists a subagent conversation as its own root with the task title", async () => {
  const { app, faux, factory } = await fauxApp();
  open.push(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("subagent_run", { task: "Name a prime" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("7919"),
    fauxAssistantMessage("Done"),
  ]);
  await (await factory.root.submit({ type: "input", content: "Find a big prime" }, context)).wait(context);
  const tree = await branches(app);
  expect(tree.roots[0]?.label).toBe("Lead");
  const agent = tree.roots.find((root) => root.label === "Name a prime");
  expect(agent).toMatchObject({
    kind: "root",
    spawnParentId: factory.root.id,
    spawnAnchorLabel: "Find a big prime",
  });
});

it("archives and unarchives helper roots and branches, reporting hasArchived when hidden", async () => {
  const { app, faux, factory } = await fauxApp();
  open.push(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("subagent_run", { task: "Scan egress" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("ok"),
    fauxAssistantMessage("Done"),
    fauxAssistantMessage("branched"),
  ]);
  await (await factory.root.submit({ type: "input", content: "Delegate scan" }, context)).wait(context);
  const agent = (await branches(app)).roots.find((root) => root.label === "Scan egress");
  expect(agent).toBeDefined();
  await app.operations.callFromBrowser("conversation_archive", { conv: agent!.conversationId });
  const hidden = await branches(app);
  expect(hidden.hasArchived).toBe(true);
  expect(hidden.roots.some((root) => root.label === "Scan egress")).toBe(false);
  const shown = await branches(app, true);
  expect(shown.roots.find((root) => root.label === "Scan egress")?.archived).toBe(true);
  await app.operations.callFromBrowser("conversation_archive", { conv: agent!.conversationId, archived: false });
  expect((await branches(app)).roots.some((root) => root.label === "Scan egress")).toBe(true);

  const page = await factory.root.entries({ order: "ascending" }, 20, undefined, context);
  const userEntry = page.items.find((entry) => entry.kind === "pi.user")!;
  const branched = await app.operations.callFromBrowser("conversation_branch", { kind: "edit", prompt: userEntry.id, content: "Try again" }) as { conv: number };
  await factory.harness.waitForIdle(context);
  expect((await branches(app)).roots[0]?.children.map((child) => child.conversationId)).toEqual([branched.conv]);
  await app.operations.callFromBrowser("conversation_archive", { conv: branched.conv });
  const afterBranchArchive = await branches(app);
  expect(afterBranchArchive.hasArchived).toBe(true);
  expect(afterBranchArchive.roots[0]?.children).toEqual([]);
  expect((await branches(app, true)).roots[0]?.children[0]).toMatchObject({ conversationId: branched.conv, archived: true });
});

it("backfills a task-owned conversation that predates the agent-roots doc", async () => {
  const { app, faux, factory } = await fauxApp();
  open.push(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("subagent_run", { task: "Stale row" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("ok"),
    fauxAssistantMessage("Done"),
  ]);
  await (await factory.root.submit({ type: "input", content: "Run stale" }, context)).wait(context);
  const before = await branches(app);
  const agent = before.roots.find((root) => root.label === "Stale row");
  expect(agent).toBeDefined();
  await factory.harness.commit(async (tx) => {
    delete (await tx.doc(AgentRoots))[String(agent!.conversationId)];
  }, context);
  const again = (await branches(app)).roots.find((root) => root.conversationId === agent!.conversationId);
  expect(again).toMatchObject({ spawnParentId: factory.root.id });
  expect(again?.spawnAnchorLabel).toBeUndefined();
});

it("lists a background helper under the name its parent gave it, with the spawn anchor", async () => {
  const { app, faux, factory } = await fauxApp();
  open.push(app);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("background_spawn", { name: "rps-a", message: "You are player A in a 3-round game" })], { stopReason: "toolUse" }),
    ...Array.from({ length: 6 }, () => fauxAssistantMessage("ok")),
  ]);
  await (await factory.root.submit({ type: "input", content: "Play rock paper scissors" }, context)).wait(context);
  const helper = (await branches(app)).roots.find((root) => root.label === "rps-a");
  expect(helper).toMatchObject({ kind: "root", spawnParentId: factory.root.id, spawnAnchorLabel: "Play rock paper scissors" });
  expect(helper?.spawnEntryId).toBeDefined();
});