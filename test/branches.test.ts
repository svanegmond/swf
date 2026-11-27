import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import { LiveDoc, type Conversation } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "../server/app.ts";
import { context, type Factory } from "../server/factory.ts";
import { BRANCH_SEND_KIND, chipPlacements, parseBranchesPush, type BranchArgs, type BranchNode, type BranchResult, type ChipGroup, type ChipPlacements, type BranchTree, type RootNode, type SendArgs, type SendReceipt } from "../shared/branches.ts";
import { BRANCHES_TOPIC } from "../shared/protocol.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

type Faux = Awaited<ReturnType<typeof fauxApp>>["faux"];
type Release = (message: AssistantMessage) => void;

async function entriesOf(conv: Conversation) {
  const items = [];
  let cursor = undefined;
  for (;;) {
    const page = await conv.entries({ order: "ascending" }, 100, cursor, context);
    items.push(...page.items);
    if (page.next === undefined) return items;
    cursor = page.next;
  }
}

function usersOf(items: readonly { kind: string; id: unknown; model?: readonly { content?: unknown }[] }[]) {
  return items
    .filter((entry) => entry.kind === "pi.user")
    .map((entry) => ({ id: entry.id as number, text: String(entry.model?.[0]?.content ?? "") }));
}

async function priorId(conv: Conversation, entryId: number): Promise<number | undefined> {
  const around = await conv.entries({ maxEntryId: entryId as never, order: "descending" }, 2, undefined, context);
  const prior = around.items[1];
  return prior === undefined ? undefined : (prior.id as number);
}

async function conversation(factory: Factory, id: number): Promise<Conversation> {
  return (await factory.harness.conversation(id as never, context))!;
}

function branch(app: App, args: BranchArgs) {
  return app.operations.callFromBrowser("conversation_branch", args) as Promise<BranchResult>;
}

function editPrompt(app: App, prompt: number, content: string, conv?: number) {
  return branch(app, { kind: "edit", prompt, content, ...(conv === undefined ? {} : { conv }) });
}

function aside(app: App, content: string) {
  return branch(app, { kind: "aside", content });
}

function branches(app: App) {
  return app.operations.callFromBrowser("conversation_branches", {}) as Promise<BranchTree>;
}

async function placements(app: App, conv: number): Promise<ChipPlacements> {
  return chipPlacements(await branches(app), conv);
}

function send(app: App, args: SendArgs) {
  return app.operations.callFromBrowser("conversation_send", args) as Promise<SendReceipt>;
}

async function sendEntries(conv: Conversation) {
  return (await entriesOf(conv)).filter((entry) => entry.kind === BRANCH_SEND_KIND);
}

function idsIn(node: RootNode | BranchNode): number[] {
  return [node.conversationId, ...node.children.flatMap(idsIn)];
}

function groupAt(placed: ChipPlacements, entryId: number): ChipGroup {
  const group = placed[entryId];
  expect(group, `chip group on entry ${entryId}`).toBeDefined();
  return group!;
}

async function holdRoot(factory: Factory, faux: Faux, content: string, after: (() => AssistantMessage)[] = []) {
  let release!: Release;
  const held = new Promise<AssistantMessage>((resolve) => {
    release = resolve;
  });
  const callsBefore = faux.state.callCount;
  faux.setResponses([() => held, ...after]);
  const submission = await factory.root.submit({ type: "input", content }, context);
  const start = Date.now();
  while (faux.state.callCount <= callsBefore) {
    if (Date.now() - start > 8_000) throw new Error("timeout: held model call started");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { submission, release };
}

async function twoPrompts(factory: Factory, faux: Faux, extra: AssistantMessage[] = []) {
  faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second"), ...extra]);
  await (await factory.root.submit({ type: "input", content: "prompt one" }, context)).wait(context);
  await (await factory.root.submit({ type: "input", content: "prompt two" }, context)).wait(context);
  return usersOf(await entriesOf(factory.root));
}

it("tells an edit branch its source and anchor, but omits branch instructions on Lead and in a subagent", async () => {
  const { app, faux, factory } = await fauxApp();
  open.push(app);
  const [, second] = await twoPrompts(factory, faux);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("subagent_run", { task: "Name a prime" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("Seven"),
    fauxAssistantMessage("Done"),
  ]);
  const { conv } = await editPrompt(app, second!.id, "Revised prompt");
  const edit = await conversation(factory, conv);
  await edit.waitForIdle(context);

  const sections = async (target: Conversation) => getCurrentSystemMessage((await target.context(context)).messages)?.sections;
  const editSections = await sections(edit);
  expect(editSections?.branch).toContain(`You are on an \`edit\` branch of conversation ${factory.root.id}, anchored at entry ${second!.id}.`);
  expect(editSections?.branch).toContain("Send results to the source only through `conversation_send`.");
  expect(editSections?.branch).toContain("`pages/budget-2025-names.md` next to `pages/budget.md`");
  expect(editSections?.branch).not.toContain("side question");
  expect((await sections(factory.root))?.branch).toBeUndefined();

  const toolResult = (await entriesOf(edit)).find((entry) => entry.kind === "pi.tool-result")?.model?.[0];
  const result = toolResult as { details?: { conversationId: number } } | undefined;
  const child = await conversation(factory, result!.details!.conversationId);
  const childSections = await sections(child);
  expect(childSections?.factory).toBeDefined();
  expect(childSections?.branch).toBeUndefined();
});

describe("chip placements", () => {
  it("shows a branch's own group on its edited prompt, not the group it belongs to", () => {
    const node = (conversationId: number, source: number, anchor: number, children: BranchNode[] = []): BranchNode =>
      ({ conversationId, kind: "edit", source, anchor, prompt: conversationId * 10, label: `branch ${conversationId}`, anchorLabel: `entry ${anchor}`, children });
    const tree: BranchTree = { roots: [{ conversationId: 1, kind: "root", label: "Lead", children: [node(2, 1, 10, [node(3, 2, 20)])] }] };
    expect(chipPlacements(tree, 2)).toEqual({
      20: { anchor: 20, variants: [{ conversationId: 2, label: "entry 20" }, { conversationId: 3, label: "branch 3" }] },
    });
  });

  it("places an aside on the opening user turn in both transcripts", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const { submission, release } = await holdRoot(factory, faux, "do the long job", [() => fauxAssistantMessage("aside answer")]);
    try {
      const opening = usersOf(await entriesOf(factory.root))[0]!;
      const { conv: childId } = await aside(app, "what is 2+2");
      const child = await conversation(factory, childId);
      await child.waitForIdle(context);
      expect(usersOf(await entriesOf(child)).map((entry) => entry.text)).toEqual(["do the long job", "what is 2+2"]);
      const rootPlaced = await placements(app, factory.root.id as number);
      const childPlaced = await placements(app, childId);
      const rootGroup = groupAt(rootPlaced, opening.id);
      expect(groupAt(childPlaced, opening.id)).toEqual(rootGroup);
      expect(rootGroup.variants.map((variant) => variant.conversationId)).toEqual([factory.root.id as number, childId]);
      expect(rootGroup.variants.map((variant) => variant.label)).toEqual(["do the long job", "what is 2+2"]);
      expect(Object.keys(childPlaced).map(Number)).toEqual([opening.id]);
    } finally {
      release(fauxAssistantMessage("parent answer"));
    }
    await submission.wait(context);
  });

  it("places an edit on the edited turn, not the entry before it", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const [first, second] = await twoPrompts(factory, faux, [fauxAssistantMessage("edited")]);
    const prior = await priorId(factory.root, second!.id);
    const { conv: childId } = await editPrompt(app, second!.id, "prompt two revised");
    const childRecord = await factory.harness.commit((tx) => tx.conversation(childId as never), context);
    expect(childRecord?.parent?.at).toBe(prior);
    const childUsers = usersOf(await entriesOf(await conversation(factory, childId)));
    expect(childUsers.map((entry) => entry.text)).toEqual(["prompt one", "prompt two revised"]);
    const rootPlaced = await placements(app, factory.root.id as number);
    const childPlaced = await placements(app, childId);
    expect(rootPlaced[first!.id]).toBeUndefined();
    expect(childPlaced[childUsers[0]!.id]).toBeUndefined();
    const rootGroup = groupAt(rootPlaced, second!.id);
    const revised = childUsers[1]!;
    expect(groupAt(childPlaced, revised.id)).toEqual(rootGroup);
    expect(rootGroup.variants.map((variant) => variant.label)).toEqual(["prompt two", "prompt two revised"]);
    expect(rootGroup.anchor).toBe(second!.id);
    await factory.harness.waitForIdle(context);
  });

  it("lists sibling branches of one turn as one group", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("a"), fauxAssistantMessage("b")]))[1]!;
    const childA = (await editPrompt(app, second.id, "prompt two a")).conv;
    const childB = (await editPrompt(app, second.id, "prompt two b")).conv;
    const group = groupAt(await placements(app, factory.root.id as number), second.id);
    expect(group.variants.map((variant) => variant.conversationId)).toEqual([factory.root.id as number, childA, childB]);
    expect(group.variants.map((variant) => variant.label)).toEqual(["prompt two", "prompt two a", "prompt two b"]);
    const revisedA = usersOf(await entriesOf(await conversation(factory, childA))).find((entry) => entry.text === "prompt two a")!;
    const onA = groupAt(await placements(app, childA), revisedA.id);
    expect(onA.variants.map((variant) => variant.conversationId)).toEqual(group.variants.map((variant) => variant.conversationId));
    await factory.harness.waitForIdle(context);
  });

  it("nests a first-turn edit with no durable parent under its source", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([fauxAssistantMessage("only"), fauxAssistantMessage("revised")]);
    await (await factory.root.submit({ type: "input", content: "only prompt" }, context)).wait(context);
    const opening = usersOf(await entriesOf(factory.root))[0]!;
    expect(await priorId(factory.root, opening.id)).toBeUndefined();
    const childId = (await editPrompt(app, opening.id, "only prompt revised")).conv;
    const childRecord = await factory.harness.commit((tx) => tx.conversation(childId as never), context);
    expect(childRecord?.parent).toBeUndefined();
    const revised = usersOf(await entriesOf(await conversation(factory, childId)))[0]!;
    expect(revised.text).toBe("only prompt revised");
    const rootId = factory.root.id as number;
    const rootGroup = groupAt(await placements(app, rootId), opening.id);
    expect(groupAt(await placements(app, childId), revised.id)).toEqual(rootGroup);
    expect(rootGroup.variants.map((variant) => variant.conversationId)).toEqual([rootId, childId]);
    const tree = await branches(app);
    expect(tree.roots[0].children).toMatchObject([{ conversationId: childId, kind: "edit", source: rootId, prompt: revised.id }]);
    await factory.harness.waitForIdle(context);
  });

  it("keeps chips for branches made from a team member outside Lead's tree", async () => {
    const { app, faux, factory } = await fauxApp({ team: { members: { research: { name: "Research", role: "Research" } } } });
    open.push(app);
    const { research } = await app.operations.callFromBrowser("team_agents", {}) as { research: number };
    const source = await conversation(factory, research);
    faux.setResponses([fauxAssistantMessage("opening"), fauxAssistantMessage("second"), fauxAssistantMessage("edited")]);
    for (const prompt of ["member opening", "member prompt"]) {
      await (await source.submit({ type: "input", content: prompt }, context)).wait(context);
    }
    const anchor = usersOf(await entriesOf(source))[1]!.id;
    const watcher = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await watcher.connect();
    open.push(watcher);
    const { conv } = await editPrompt(app, anchor, "member edit", research);
    await factory.harness.waitForIdle(context);

    const projected = await branches(app);
    expect(projected.roots).toMatchObject([
      { conversationId: factory.root.id, label: "Lead", handle: "lead", children: [] },
      { conversationId: research, label: "Research", handle: "research", children: [{ conversationId: conv }] },
    ]);
    const group = groupAt(chipPlacements(projected, research), anchor);
    expect(group.variants).toEqual([{ conversationId: research, label: "member prompt" }, { conversationId: conv, label: "member edit" }]);
    const prompt = usersOf(await entriesOf(await conversation(factory, conv)))[1]!.id;
    expect(groupAt(await placements(app, conv), prompt)).toEqual(group);
    await watcher.until(() => watcher.pushes.some((push) => {
      if (push.topic !== BRANCHES_TOPIC) return false;
      const tree = parseBranchesPush(push.data);
      return tree !== undefined && chipPlacements(tree, research)[anchor]?.variants[1].label === "member edit";
    }), 10_000, "member chip from branches push");
  });

  it("groups an edit of an edit on its own source", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("revised"), fauxAssistantMessage("again")]))[1]!;
    const childId = (await editPrompt(app, second.id, "prompt two revised")).conv;
    await factory.harness.waitForIdle(context);
    const revised = usersOf(await entriesOf(await conversation(factory, childId))).find((entry) => entry.text === "prompt two revised")!;
    const grandchildId = (await editPrompt(app, revised.id, "prompt two again", childId)).conv;
    await factory.harness.waitForIdle(context);
    const rootGroup = groupAt(await placements(app, factory.root.id as number), second.id);
    expect(rootGroup.variants.map((variant) => variant.conversationId)).toEqual([factory.root.id as number, childId]);
    const again = usersOf(await entriesOf(await conversation(factory, grandchildId))).find((entry) => entry.text === "prompt two again")!;
    const grandchildGroup = groupAt(await placements(app, grandchildId), again.id);
    expect(grandchildGroup.variants.map((variant) => variant.conversationId)).toEqual([childId, grandchildId]);
  });
});

describe("conversation_branches tree", () => {
  it("returns the factory root alone when nothing has branched", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const rootId = factory.root.id as number;
    expect(await branches(app)).toEqual({
      roots: [{ conversationId: rootId, kind: "root", label: "Lead", handle: "lead", children: [] }],
    });
  });

  it("lists sibling edits under the root", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("a"), fauxAssistantMessage("b")]))[1]!;
    const childA = (await editPrompt(app, second.id, "prompt two a")).conv;
    const childB = (await editPrompt(app, second.id, "prompt two b")).conv;
    await factory.harness.waitForIdle(context);
    const tree = await branches(app);
    const rootId = factory.root.id as number;
    expect(tree.roots.map((root) => root.conversationId)).toEqual([rootId]);
    const [lead] = tree.roots;
    expect(lead.label).toBe("Lead");
    expect(lead.children.map((child) => child.conversationId)).toEqual([childA, childB]);
    for (const child of lead.children) {
      expect(child).toMatchObject({ kind: "edit", source: rootId, anchor: second.id, anchorLabel: "prompt two", children: [] });
    }
    expect(lead.children.map((child) => child.label)).toEqual(["prompt two a", "prompt two b"]);
  });

  it("nests an aside under the conversation that stayed busy", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const { submission, release } = await holdRoot(factory, faux, "do the long job", [() => fauxAssistantMessage("aside answer")]);
    try {
      const opening = usersOf(await entriesOf(factory.root))[0]!;
      const childId = (await aside(app, "what is 2+2")).conv;
      await (await conversation(factory, childId)).waitForIdle(context);
      const tree = await branches(app);
      const rootId = factory.root.id as number;
      expect(tree.roots).toMatchObject([{
        conversationId: rootId,
        label: "Lead",
        kind: "root",
        children: [{ conversationId: childId, source: rootId, anchor: opening.id, label: "what is 2+2", kind: "aside", children: [] }],
      }]);
    } finally {
      release(fauxAssistantMessage("parent answer"));
    }
    await submission.wait(context);
  });

  it("nests an edit of an edit under its parent", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("revised"), fauxAssistantMessage("again")]))[1]!;
    const childId = (await editPrompt(app, second.id, "prompt two revised")).conv;
    await factory.harness.waitForIdle(context);
    const revised = usersOf(await entriesOf(await conversation(factory, childId))).find((entry) => entry.text === "prompt two revised")!;
    const grandchildId = (await editPrompt(app, revised.id, "prompt two again", childId)).conv;
    await factory.harness.waitForIdle(context);
    const tree = await branches(app);
    expect(tree.roots.flatMap(idsIn)).toEqual([factory.root.id as number, childId, grandchildId]);
    const childNode = tree.roots[0].children[0]!;
    expect(childNode).toMatchObject({ kind: "edit", label: "prompt two revised" });
    expect(childNode.children).toMatchObject([{ conversationId: grandchildId, source: childId, anchor: revised.id, kind: "edit", label: "prompt two again", children: [] }]);
  });
});

describe("conversation_branch", () => {
  it("forks before a past user prompt and continues on the branch without the old future", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const [first] = await twoPrompts(factory, faux, [fauxAssistantMessage("edited answer")]);
    const result = await editPrompt(app, first!.id, "prompt one revised");
    expect(result.conv).not.toBe(factory.root.id as number);
    await factory.harness.waitForIdle(context);
    const entries = await entriesOf(await conversation(factory, result.conv));
    expect(usersOf(entries).map((entry) => entry.text)).toEqual(["prompt one revised"]);
    expect(entries.at(-1)?.model?.[0]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "edited answer" }], stopReason: "stop" });
    expect(usersOf(await entriesOf(factory.root)).map((entry) => entry.text)).toEqual(["prompt one", "prompt two"]);
  });

  it("names the conversation an edit's prompt is missing from, and refuses a prompt that is not the user's", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    await twoPrompts(factory, faux, [fauxAssistantMessage("other answer")]);
    const answer = (await entriesOf(factory.root)).find((entry) => entry.kind === "pi.assistant")!;
    const other = await factory.harness.commit((tx) => tx.createConversation({ ownership: { kind: "ownerless" } }), context);
    const elsewhere = (await (await (await conversation(factory, other.id)).submit({ type: "input", content: "other prompt" }, context)).wait(context)).entry!;
    await expect(editPrompt(app, elsewhere, "elsewhere")).rejects.toThrow(`entry ${elsewhere} is not in conversation ${factory.root.id}`);
    await expect(editPrompt(app, answer.id as number, "not a prompt")).rejects.toThrow(`entry ${answer.id} is not a user prompt`);
    expect(await branches(app)).toEqual({ roots: [{ conversationId: factory.root.id, kind: "root", label: "Lead", handle: "lead", children: [] }] });
  });

  it("edits a running prompt without stopping or draining its source", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const { submission, release } = await holdRoot(factory, faux, "keep working", [() => fauxAssistantMessage("branch done"), () => fauxAssistantMessage("queue done")]);
    try {
      const live = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
      const queued = await factory.root.submit({ type: "input", content: "queued on source", whenBusy: "followUp" }, context);
      const { conv } = await editPrompt(app, live!.run!.first!, "new direction");
      await (await conversation(factory, conv)).waitForIdle(context);
      expect((await factory.harness.snapshot(LiveDoc, factory.root.id, context))?.run?.taskId).toBe(live!.run!.taskId);
      expect((await queued.status(context)).status).toBe("queued");
      release(fauxAssistantMessage("source done"));
      expect((await submission.wait(context)).status).toBe("done");
      expect((await queued.wait(context)).status).toBe("done");
    } finally {
      release(fauxAssistantMessage("source cleanup"));
    }
  });
});

describe("aside branches", () => {
  it("forks at the open turn and leaves that run going", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const { submission, release } = await holdRoot(factory, faux, "do the long job", [() => fauxAssistantMessage("aside answer")]);
    try {
      const parentBefore = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
      expect(parentBefore?.run?.taskId).toBeDefined();
      const result = await aside(app, "what is 2+2");
      expect(result.conv).not.toBe(factory.root.id as number);
      const target = await conversation(factory, result.conv);
      expect((await factory.harness.commit((tx) => tx.conversation(target.id), context))?.parent).toEqual({ conversationId: factory.root.id, at: parentBefore!.run!.first });
      await target.waitForIdle(context);
      expect((await factory.harness.snapshot(LiveDoc, factory.root.id, context))?.run?.taskId).toBe(parentBefore!.run!.taskId);
      const branchEntries = await entriesOf(target);
      expect(usersOf(branchEntries).map((entry) => entry.text)).toEqual(["do the long job", "what is 2+2"]);
      expect(JSON.stringify(branchEntries)).toContain("aside answer");
      const branchSection = getCurrentSystemMessage((await target.context(context)).messages)?.sections?.branch;
      expect(branchSection).toContain(`You are on an \`aside\` branch of conversation ${factory.root.id}, anchored at entry ${parentBefore!.run!.first}.`);
      expect(branchSection).toContain(`Conversation ${factory.root.id} is still handling the last request before your side question; do not carry it out. Answer only the side question.`);
    } finally {
      release(fauxAssistantMessage("parent answer"));
    }
    expect((await submission.wait(context)).status).toBe("done");
    await factory.root.waitForIdle(context);
    const rootEntries = await entriesOf(factory.root);
    expect(usersOf(rootEntries).map((entry) => entry.text)).toEqual(["do the long job"]);
    expect(JSON.stringify(rootEntries)).toContain("parent answer");
    expect(JSON.stringify(rootEntries)).not.toContain("aside answer");
  });

  it("refuses an idle conversation and an empty aside", async () => {
    const { app } = await fauxApp();
    open.push(app);
    await expect(aside(app, "hello")).rejects.toThrow(/no live run/);
    await expect(aside(app, "  ")).rejects.toThrow(/content is empty/);
  });
});

describe("conversation_send", () => {
  it("queues one frozen input and returns the same submission after delivery", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const { submission, release } = await holdRoot(factory, faux, "keep working", [
      () => fauxAssistantMessage("branch answer"),
      () => fauxAssistantMessage("original run finished"),
      () => fauxAssistantMessage("source follow-up answer"),
    ]);
    try {
      const { conv } = await editPrompt(app, (await submission.status(context)).entry!, "branch prompt");
      await (await conversation(factory, conv)).waitForIdle(context);
      const args = { conv, nonce: "one-send", answer: "**Edited answer**", note: "Please adopt it." };
      const [queued, duplicate] = await Promise.all([send(app, args), send(app, args)]);
      expect(queued).toEqual({ source: factory.root.id, submission: expect.any(Number), state: "queued" });
      expect(duplicate).toEqual(queued);
      expect(await sendEntries(factory.root)).toEqual([]);
      release(fauxAssistantMessage(fauxToolCall("factory_status", {}), { stopReason: "toolUse" }));
      const original = await submission.wait(context);
      await factory.root.waitForIdle(context);
      expect(await send(app, { ...args, answer: "do not send this" })).toEqual({ ...queued, state: "delivered" });
      const entries = await entriesOf(factory.root);
      const cards = entries.filter((entry) => entry.kind === BRANCH_SEND_KIND);
      expect(cards).toMatchObject([
        { data: { branch: conv }, model: [{ role: "user", content: "**Note:** Please adopt it.\n\n**Edited answer**" }] },
      ]);
      expect(cards[0]!.id).toBeGreaterThan(original.answer!);
      expect(entries.at(-1)?.model?.[0]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "source follow-up answer" }] });
    } finally {
      release(fauxAssistantMessage("cleanup"));
    }
  });

  it("reports withdrawn when Stop drops the queued input without placing a card", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const browser = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    open.unshift(browser);
    await browser.connect();
    browser.watch();
    const { submission, release } = await holdRoot(factory, faux, "keep working", [() => fauxAssistantMessage("branch answer")]);
    try {
      const { conv } = await editPrompt(app, (await submission.status(context)).entry!, "branch prompt");
      const args = { conv, nonce: "withdrawn", answer: "do not place" };
      const queued = await browser.rpc<SendReceipt>("conversation_send", args);
      expect(queued).toEqual({ source: factory.root.id, submission: expect.any(Number), state: "queued" });
      await browser.until(() => browser.root?.docs["pi.inbox"]?.items.length === 1, 5_000, "queued input");
      browser.send({ t: "abort", conv: factory.root.id });
      await browser.until(() => browser.root?.docs["pi.inbox"]?.items.length === 0, 5_000, "Stop dropped the queued input");
      release(fauxAssistantMessage("cancelled"));
      await browser.until(() => browser.idle, 5_000, "source stopped");
      expect(await browser.rpc<SendReceipt>("conversation_send", args)).toEqual({ ...queued, state: "withdrawn" });
      expect(await sendEntries(factory.root)).toEqual([]);
    } finally {
      release(fauxAssistantMessage("cleanup"));
    }
  });

  it("delivers the branch agent's own send, made without conv, to its source", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const [first] = await twoPrompts(factory, faux, [
      fauxAssistantMessage([fauxToolCall("conversation_send", { answer: "agent result" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
      fauxAssistantMessage("done"),
    ]);
    const { conv } = await editPrompt(app, first!.id, "work on a branch");
    await factory.harness.waitForIdle(context);
    expect(await sendEntries(factory.root)).toMatchObject([{ data: { branch: conv }, model: [{ content: "agent result" }] }]);
  });

  it("delivers from a nested branch to its immediate source only", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const [first] = await twoPrompts(factory, faux, [fauxAssistantMessage("parent branch answer"), fauxAssistantMessage("nested answer"), fauxAssistantMessage("source reply")]);
    const parent = await conversation(factory, (await editPrompt(app, first!.id, "parent branch")).conv);
    await parent.waitForIdle(context);
    const prompt = usersOf(await entriesOf(parent))[0]!;
    const { conv } = await editPrompt(app, prompt.id, "nested branch", parent.id);
    await (await conversation(factory, conv)).waitForIdle(context);
    expect(await send(app, { conv, nonce: "nested", answer: "use this result" })).toEqual({ source: parent.id, submission: expect.any(Number), state: "delivered" });
    await parent.waitForIdle(context);
    expect(await sendEntries(parent)).toMatchObject([{ data: { branch: conv }, model: [{ content: "use this result" }] }]);
    expect(await sendEntries(factory.root)).toEqual([]);
  });

  it("refuses Lead, an unregistered fork, and a blank answer", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const [first] = await twoPrompts(factory, faux, [fauxAssistantMessage("branch answer")]);
    const fork = await factory.harness.commit(async (tx) => {
      const at = await tx.latestEntryId(factory.root.id);
      return tx.forkConversation(factory.root.id, at!, { ownership: { kind: "ownerless" } });
    }, context);
    const { conv } = await editPrompt(app, first!.id, "registered branch");
    const args = { nonce: "refused", answer: "a result" };
    await expect(send(app, { ...args, conv: factory.root.id })).rejects.toThrow(`conversation ${factory.root.id} is not a branch`);
    await expect(send(app, { ...args, conv: fork.id })).rejects.toThrow(`conversation ${fork.id} is not a branch`);
    await expect(send(app, { ...args, conv, answer: " \r\n\t" })).rejects.toThrow(/conversation_send: answer/);
    expect(await sendEntries(factory.root)).toEqual([]);
  });
});

describe("swf.branches durability", () => {
  it("keeps chips and the tree across a restart", async () => {
    const first = await fauxApp({}, { sqlite: true });
    const second = (await twoPrompts(first.factory, first.faux, [fauxAssistantMessage("edited")]))[1]!;
    const childId = (await editPrompt(first.app, second.id, "prompt two revised")).conv;
    await first.factory.harness.waitForIdle(context);
    const before = await branches(first.app);
    const beforeChips = chipPlacements(before, childId);
    expect(before.roots[0].children.map((child) => child.conversationId)).toEqual([childId]);
    expect(Object.keys(beforeChips)).toHaveLength(1);
    await first.app.close();

    const reopened = await fauxApp({}, { dir: first.dir, sqlite: true });
    open.push(reopened.app);
    const after = await branches(reopened.app);
    expect(after).toEqual(before);
    expect(chipPlacements(after, childId)).toEqual(beforeChips);
  });

  it("leaves the facts in place across a session reset", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("edited")]))[1]!;
    const childId = (await editPrompt(app, second.id, "prompt two revised")).conv;
    await factory.harness.waitForIdle(context);
    await app.operations.callFromBrowser("session_new", {});
    expect((await branches(app)).roots[0].children).toMatchObject([{ conversationId: childId, kind: "edit", label: "prompt two revised" }]);
  });

  it("parses a push node by node and refuses one malformed nested node", () => {
    const leaf = { conversationId: 3, kind: "edit", anchor: 20, source: 2, prompt: 30, label: "nested", anchorLabel: "edited", children: [] };
    const push = (nested: object) => ({ roots: [{ conversationId: 1, kind: "root", label: "Lead", children: [{ ...leaf, conversationId: 2, source: 1, children: [nested] }] }] });
    expect(parseBranchesPush(push(leaf))).toEqual(push(leaf));
    expect(parseBranchesPush(push({ ...leaf, kind: "fork" }))).toBeUndefined();
    expect(parseBranchesPush(push({ ...leaf, extra: true }))).toBeUndefined();
  });

  it("pushes a new branch to a browser that made no call", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const caller = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    const watcher = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    open.push(caller, watcher);
    await caller.connect();
    await watcher.connect();
    const second = (await twoPrompts(factory, faux, [fauxAssistantMessage("edited")]))[1]!;
    const { conv } = await caller.rpc<BranchResult>("conversation_branch", { kind: "edit", prompt: second.id, content: "prompt two revised" });
    await watcher.until(() => watcher.pushes.some((push) => push.topic === BRANCHES_TOPIC), 10_000, "branches push with the new branch");
    await factory.harness.waitForIdle(context);
    const pushes = watcher.pushes.filter((push) => push.topic === BRANCHES_TOPIC);
    expect(pushes).toHaveLength(1);
    const tree = parseBranchesPush(pushes[0]!.data);
    const prompt = usersOf(await entriesOf(await conversation(factory, conv))).find((entry) => entry.text === "prompt two revised")!;
    expect(tree?.roots[0].children).toMatchObject([{ conversationId: conv, label: "prompt two revised", prompt: prompt.id }]);
  });
});
