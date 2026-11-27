import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc, type Conversation, type ConversationId } from "@earendil-works/pi-durable";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DELIVERY_ENTRY, parseMentions, POST_ENTRY, type PostData, type TeamState } from "../shared/team.ts";
import { context } from "../server/factory.ts";
import { TeamAgents } from "../server/team.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const app of open.splice(0)) await app.close();
});

const research = { name: "Research", role: "Find reliable sources" };
const editor = { name: "Editor", role: "Edit drafts" };

type Reply = (input: string, signal: AbortSignal | undefined) => AssistantMessage | Promise<AssistantMessage>;

/** One faux model for every agent: routes each request by the agent's own identity section and the newest input. */
function team(replies: Record<string, Reply>): FauxResponseFactory[] {
  const route: FauxResponseFactory = (request, options) => {
    const handle = /You are [^(`]+\(`([\w-]+)`\)/.exec(JSON.stringify(request.messages))?.[1] ?? "lead";
    const last = request.messages.at(-1);
    if (last?.role === "toolResult") return fauxAssistantMessage("");
    const content = last?.role === "user" ? last.content : "";
    const input = typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("");
    return (replies[handle] ?? (() => fauxAssistantMessage("")))(input, options?.signal);
  };
  return Array.from({ length: 60 }, () => route);
}

async function posts(conversation: Conversation): Promise<PostData[]> {
  const page = await conversation.entries({ order: "ascending" }, 200, undefined, context);
  return page.items.filter((entry) => entry.kind === POST_ENTRY).map((entry) => entry.data as PostData);
}

async function deliveries(conversation: Conversation): Promise<string[]> {
  const page = await conversation.entries({ order: "ascending" }, 200, undefined, context);
  return page.items.filter((entry) => entry.kind === DELIVERY_ENTRY).map((entry) => JSON.stringify(entry.model));
}

async function teamApp(options: { dir?: string; sqlite?: boolean; responses?: FauxResponseFactory[] } = {}) {
  const made = await fauxApp({ team: { operator: "Sam", members: { research, editor } } }, options);
  open.push(made.app);
  const { factory, app } = made;
  const state = () => app.operations.callFromBrowser("team_state", {}) as Promise<TeamState>;
  const index = (await factory.harness.snapshot(TeamAgents, context))!;
  const conv = async (id: number) => (await factory.harness.conversation(id as ConversationId, context))!;
  const room = async (id: string) => conv((await state()).rooms[id]!.conv);
  const agents = { lead: factory.root, research: await conv(index.research!), editor: await conv(index.editor!) };
  const settle = async () => {
    await factory.harness.waitForIdle(context);
    // The cron scheduler sleeps until its next fire and never clears; deliveries and other work must.
    for (let n = 0; n < 50 && (await factory.harness.inspect(context)).tasks.some((task) => task.record.kind !== "swf.cron"); n++) await new Promise((resolve) => setTimeout(resolve, 20));
    await factory.harness.waitForIdle(context);
  };
  return { ...made, state, room, agents, settle };
}

describe("rooms", () => {
  it("prompt tools read and write only the calling agent's prompt", async () => {
    const { app, faux, agents, paths } = await teamApp();
    const leadFile = paths.promptFile;
    const memberFile = join(paths.swfDir, "agents", "research", "SYSTEM_PROMPT.md");
    const editorFile = join(paths.swfDir, "agents", "editor", "SYSTEM_PROMPT.md");
    const leadBefore = readFileSync(leadFile);
    faux.setResponses(team({
      research: () => fauxAssistantMessage([fauxToolCall("prompt_write", { text: "RESEARCH PROMPT" }), fauxToolCall("prompt_read", {})], { stopReason: "toolUse" }),
      lead: () => fauxAssistantMessage([fauxToolCall("prompt_write", { text: "LEAD PROMPT" }), fauxToolCall("prompt_read", {})], { stopReason: "toolUse" }),
    }));
    await (await agents.research.submit({ type: "input", content: "update your prompt" }, context)).wait(context);
    expect(readFileSync(memberFile, "utf8")).toBe("RESEARCH PROMPT");
    expect(readFileSync(leadFile)).toEqual(leadBefore);
    expect(readFileSync(editorFile, "utf8")).not.toBe("RESEARCH PROMPT");
    await (await agents.lead.submit({ type: "input", content: "update prompt" }, context)).wait(context);
    expect(readFileSync(leadFile, "utf8")).toBe("LEAD PROMPT");
    expect(readFileSync(memberFile, "utf8")).toBe("RESEARCH PROMPT");

    faux.setResponses(team({ research: () => fauxAssistantMessage([fauxToolCall("prompt_read", {})], { stopReason: "toolUse" }) }));
    await (await agents.research.submit({ type: "input", content: "read your prompt" }, context)).wait(context);
    const last = await agents.research.entries({ order: "descending" }, 20, undefined, context);
    const readResult = last.items.flatMap((entry) => entry.model ?? []).findLast((message) => message.role === "toolResult" && "toolName" in message && message.toolName === "prompt_read");
    expect(JSON.stringify(readResult)).toContain("RESEARCH PROMPT");
    faux.setResponses(team({ research: () => fauxAssistantMessage([fauxToolCall("prompt_write", { text: "ATTACK", path: "../editor/SYSTEM_PROMPT.md" })], { stopReason: "toolUse" }) }));
    await (await agents.research.submit({ type: "input", content: "try a path" }, context)).wait(context);
    expect(readFileSync(memberFile, "utf8")).toBe("RESEARCH PROMPT");
    expect(readFileSync(editorFile, "utf8")).not.toBe("ATTACK");
  });
  it("opens one Team room with everyone, idempotently, and new members join it", async () => {
    const { app, state } = await teamApp();
    const first = await state();
    expect(Object.keys(first.rooms)).toEqual(["team"]);
    expect(first.rooms.team).toMatchObject({ title: "Team", participants: ["lead", "research", "editor"], open: true });
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research.role", value: "Find sources" });
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.critic", value: { name: "Critic", role: "Push back" } });
    const after = await state();
    expect(Object.keys(after.rooms)).toEqual(["team"]);
    expect(after.rooms.team!.conv).toBe(first.rooms.team!.conv);
    expect(after.rooms.team!.participants).toEqual(["lead", "research", "editor", "critic"]);
  });

  it("keeps room tools and rooms out of a factory with no members", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    await expect(app.operations.callFromBrowser("team_state", {})).rejects.toThrow("extension team is disabled");
    expect((await factory.root.agent(context)).tools.map((tool) => tool.name).filter((name) => name.startsWith("team_") || name.startsWith("room_"))).toEqual([]);
    await app.operations.callFromBrowser("config_set", { domain: "settings", key: "team.members.research", value: research });
    expect((await factory.root.agent(context)).tools.map((tool) => tool.name).filter((name) => name.startsWith("team_") || name.startsWith("room_"))).toEqual(["team_agents", "team_state", "team_members", "team_send", "room_list", "room_read", "room_rename", "room_close", "team_ask", "team_answer", "team_status"]);
  });

  it("the operator's post without mentions reaches every participant exactly like @all; an explicit @all does the same", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses(team({ lead: () => fauxAssistantMessage("lead here"), research: () => fauxAssistantMessage("research here"), editor: () => fauxAssistantMessage("editor here") }));
    await app.operations.callFromBrowser("team_send", { room: "team", text: "Morning, everyone." });
    await settle();
    for (const agent of Object.values(agents)) {
      const delivered = await deliveries(agent);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toContain("From Sam in Team [room team, post p1] (mentions all)\\nMorning, everyone.");
    }
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@all status?" });
    await settle();
    for (const agent of Object.values(agents)) {
      const delivered = await deliveries(agent);
      expect(delivered).toHaveLength(2);
      expect(delivered[1]).toContain("From Sam in Team [room team, post p2] (mentions all)\\n@all status?");
    }
    expect((await posts(await room("team"))).map((post) => post.author)).toEqual(["operator", "operator"]);
  });

  it("an agent's post without mentions or an explicit replyTo wakes no agent", async () => {
    const { agents, room, settle } = await teamApp({
      responses: team({ research: () => fauxAssistantMessage([fauxToolCall("team_send", { room: "team", text: "Logging progress." })], { stopReason: "toolUse" }) }),
    });
    await (await agents.research.submit({ type: "input", content: "note progress" }, context)).wait(context);
    await settle();
    expect(await deliveries(agents.lead)).toHaveLength(0);
    expect(await deliveries(agents.editor)).toHaveLength(0);
    expect((await posts(await room("team"))).map(({ author, mentions }) => ({ author, mentions }))).toEqual([{ author: "research", mentions: [] }]);
  });

  it("delivers a mention to the agent, but plain turn text does not post to the room", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses(team({ lead: () => fauxAssistantMessage("lead chatter"), research: () => fauxAssistantMessage("Here are three sources."), editor: () => fauxAssistantMessage("") }));
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@Research which sources?" });
    await settle();
    expect((await posts(await room("team"))).map(({ author, text }) => ({ author, text }))).toEqual([
      { author: "operator", text: "@Research which sources?" },
    ]);
    expect(await deliveries(agents.research)).toHaveLength(1);
    expect(await deliveries(agents.editor)).toHaveLength(0);
    expect(await deliveries(agents.lead)).toHaveLength(0);
  });

  it("posts a mentioned agent's tool reply exactly once", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses(team({
      lead: () => fauxAssistantMessage("lead chatter"),
      research: () => fauxAssistantMessage([fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "Three sources." })], { stopReason: "toolUse" }),
      editor: () => fauxAssistantMessage(""),
    }));
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@Research which sources?" });
    await settle();
    expect((await posts(await room("team"))).map(({ id, author, replyTo, text }) => ({ id, author, replyTo, text }))).toEqual([
      { id: "p1", author: "operator", replyTo: undefined, text: "@Research which sources?" },
      { id: "p2", author: "research", replyTo: "p1", text: "Three sources." },
    ]);
    expect(await deliveries(agents.research)).toHaveLength(1);
  });

  describe("room replies are explicit tool posts", () => {
    const ask = async (responses: FauxResponseFactory[] | AssistantMessage[]) => {
      const made = await teamApp();
      await made.faux.setResponses(responses);
      await made.app.operations.callFromBrowser("team_send", { room: "team", text: "@Editor write the brief" });
      await made.settle();
      return (await posts(await made.room("team"))).map(({ id, author, mentions, replyTo, text }) => ({ id, author, mentions, replyTo, text }));
    };
    const asked = { id: "p1", author: "operator", mentions: ["editor"], replyTo: undefined, text: "@Editor write the brief" };

    it("keeps the post made by team_send as the room reply", async () => {
      const timeline = await ask([
        fauxAssistantMessage([{ type: "text", text: "" }, fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "Brief complete: pages/editor/brief.md" })], { stopReason: "toolUse" }),
        fauxAssistantMessage(""),
      ]);
      expect(timeline).toEqual([asked, { id: "p2", author: "editor", mentions: [], replyTo: "p1", text: "Brief complete: pages/editor/brief.md" }]);
    });

    it("allows multiple explicit replies to the same post", async () => {
      const { app, faux, room, settle } = await teamApp();
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "First reply." }),
          fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "Second reply." }),
        ], { stopReason: "toolUse" }),
        fauxAssistantMessage(""),
        ...team({}),
      ]);
      await app.operations.callFromBrowser("team_send", { room: "team", text: "@Research answer once" });
      await settle();
      expect((await posts(await room("team"))).map(({ author, replyTo, text }) => ({ author, replyTo, text }))).toEqual([
        { author: "operator", replyTo: undefined, text: "@Research answer once" },
        { author: "research", replyTo: "p1", text: "First reply." },
        { author: "research", replyTo: "p1", text: "Second reply." },
      ]);
    });

    it("keeps a team_ask decision as its own explicit room post", async () => {
      const timeline = await ask([
        fauxAssistantMessage([{ type: "text", text: "" }, fauxToolCall("team_ask", { room: "team", question: "Which angle?", choices: ["Trade", "Security"] })], { stopReason: "toolUse" }),
        fauxAssistantMessage(""),
      ]);
      expect(timeline).toEqual([asked, { id: "p2", author: "editor", mentions: [], replyTo: undefined, text: "Which angle?\n1. Trade\n2. Security" }]);
    });
  });

  it("keeps reply attribution and deduplicates the target author when also mentioned", async () => {
    const { app, room, agents, settle } = await teamApp({
      responses: team({
        research: (input) => {
          const replyTo = /post (p\d+)/.exec(input)?.[1];
          return fauxAssistantMessage([
            fauxToolCall("team_send", {
              room: "team",
              mentions: ["editor"],
              ...(replyTo === undefined ? {} : { replyTo }),
              text: input.includes("(reply to you)") ? "handoff" : "FYI",
            }),
          ], { stopReason: "toolUse" });
        },
        editor: () => fauxAssistantMessage(""),
        lead: () => fauxAssistantMessage(""),
      }),
    });
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@research start" });
    await settle();
    const timeline = await posts(await room("team"));
    expect(timeline.map(({ author, replyTo }) => ({ author, replyTo }))).toEqual([
      { author: "operator", replyTo: undefined },
      { author: "research", replyTo: "p1" },
    ]);
    expect(await deliveries(agents.editor)).toHaveLength(1);
    expect(await deliveries(agents.lead)).toHaveLength(0);
  });

  describe("a chain of agents waking each other stops at hop 8", () => {
    const send = (room: string, to: string): Reply => () => fauxAssistantMessage([fauxToolCall("team_send", { room, mentions: [to], text: "next" })], { stopReason: "toolUse" });
    const hops = (timeline: PostData[]) => timeline.map(({ author, hop }) => `${author}:${hop}`);
    const deliveredFrom = async (agents: Conversation[], ids: string[]) =>
      (await Promise.all(agents.map(deliveries))).flat().filter((text) => ids.some((id) => text.includes(`post ${id}]`) || text.includes(`post ${id},`)));

    it("two agents passing posts back with team_send post up to hop 8, the last wakes nobody, and an operator post starts over at 0", async () => {
      const { app, room, agents, settle } = await teamApp({ responses: team({ research: send("team", "editor"), editor: send("team", "research") }) });
      await app.operations.callFromBrowser("team_send", { room: "team", text: "@research count with editor" });
      await settle();
      const chain = await posts(await room("team"));
      expect(hops(chain)).toEqual(["operator:0", "research:1", "editor:2", "research:3", "editor:4", "research:5", "editor:6", "research:7", "editor:8"]);
      expect(await deliveries(agents.research)).toHaveLength(4);
      expect(await deliveries(agents.editor)).toHaveLength(4);
      expect(await deliveredFrom(Object.values(agents), ["p9"])).toEqual([]);
      const results = (await agents.editor.entries({ order: "descending" }, 100, undefined, context)).items.filter((entry) => entry.kind === "pi.tool-result");
      expect(JSON.stringify(results[0]?.model)).toContain("Posted in room team as post p9. This chain reached 8 hops, so the post wakes nobody until the operator posts in the room.");

      await app.operations.callFromBrowser("team_send", { room: "team", text: "@research again" });
      await settle();
      expect(hops((await posts(await room("team"))).slice(9))).toEqual(["operator:0", "research:1", "editor:2", "research:3", "editor:4", "research:5", "editor:6", "research:7", "editor:8"]);
    });

    it("counts each branch of an @all post on its own", async () => {
      const { app, room, agents, settle } = await teamApp({ responses: team({ research: send("r1", "editor"), editor: send("r1", "research"), lead: () => fauxAssistantMessage("") }) });
      await app.operations.callFromBrowser("team_send", { title: "Count", participants: ["research", "editor"], text: "@all count" });
      await settle();
      const chain = await posts(await room("r1"));
      expect(chain.map((post) => post.hop).sort((a, b) => a - b)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
      expect(await deliveries(agents.research)).toHaveLength(8);
      expect(await deliveries(agents.editor)).toHaveLength(8);
      expect(await deliveredFrom(Object.values(agents), chain.filter((post) => post.hop === 8).map((post) => post.id))).toEqual([]);
    });
  });

  it("an agent opens a room with team_send; the author joins, Lead only when named, and a failed answer posts nothing", async () => {
    const { faux, state, room, agents, settle } = await teamApp();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("team_send", { title: "Summit brief", participants: ["editor"], mentions: ["editor"], text: "Draft the brief." })], { stopReason: "toolUse" }),
      ...team({ research: () => fauxAssistantMessage("sent"), lead: () => fauxAssistantMessage(""), editor: () => fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }) }),
    ]);
    await (await agents.research.submit({ type: "input", content: "open a room" }, context)).wait(context);
    await settle();
    const summit = (await state()).rooms.r1!;
    expect(summit).toMatchObject({ title: "Summit brief", participants: ["research", "editor"], open: true });
    expect((await posts(await room("r1"))).map((post) => post.author)).toEqual(["research"]);
    expect((await deliveries(agents.editor)).some((text) => text.includes("From Research in Summit brief [room r1, post p1] (mentions you)"))).toBe(true);
    expect((await deliveries(agents.lead)).some((text) => text.includes("Summit brief"))).toBe(false);
  });

  it("an operator-opened room includes only the named participants, so Lead stays out unless named", async () => {
    const { app, state } = await teamApp();
    await app.operations.callFromBrowser("team_send", { title: "Alice and Bob", participants: ["research", "editor"], text: "@research @editor start" });
    expect((await state()).rooms.r1).toMatchObject({ title: "Alice and Bob", participants: ["research", "editor"], open: true });
    await app.operations.callFromBrowser("team_send", { title: "With Lead", participants: ["lead", "research"], text: "@lead @research look" });
    expect((await state()).rooms.r2).toMatchObject({ title: "With Lead", participants: ["lead", "research"], open: true });
  });

  it("an explicit reply can target an older post and wakes that post's author", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("team_send", { room: "team", text: "Earlier note." })], { stopReason: "toolUse" }),
      ...team({ editor: () => fauxAssistantMessage([fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "Reply to the earlier note." })], { stopReason: "toolUse" }) }),
    ]);
    await (await agents.research.submit({ type: "input", content: "Post a note." }, context)).wait(context);
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@Editor handle this new request." });
    await settle();
    const timeline = await posts(await room("team"));
    expect(timeline.map(({ author, replyTo, text }) => ({ author, replyTo, text }))).toEqual([
      { author: "research", replyTo: undefined, text: "Earlier note." },
      { author: "operator", replyTo: undefined, text: "@Editor handle this new request." },
      { author: "editor", replyTo: "p1", text: "Reply to the earlier note." },
    ]);
    expect((await deliveries(agents.research)).filter((delivery) => delivery.includes("post p3, reply to p1"))).toHaveLength(1);
  });

  it("lets the operator reply through team_send; a bare reply from the operator notifies only the target author", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses([fauxAssistantMessage([fauxToolCall("team_send", { room: "team", text: "Please review this." })], { stopReason: "toolUse" }), ...team({})]);
    await (await agents.editor.submit({ type: "input", content: "post a note" }, context)).wait(context);
    const { post } = await app.operations.callFromBrowser("team_send", { room: "team", replyTo: "p1", text: "Reviewed." }) as { post: PostData };
    await settle();
    expect(post).toMatchObject({ author: "operator", replyTo: "p1", text: "Reviewed.", mentions: [] });
    const editorDelivered = await deliveries(agents.editor);
    expect(editorDelivered.some((delivery) => delivery.includes(`post ${post.id}, reply to p1] (reply to you)`))).toBe(true);
    const researchDelivered = await deliveries(agents.research);
    expect(researchDelivered.some((delivery) => delivery.includes(`post ${post.id}`))).toBe(false);
    expect((await posts(await room("team"))).at(-1)).toMatchObject({ id: post.id, replyTo: "p1" });
  });

  it("resolves reply targets only in the destination room", async () => {
    const { app } = await teamApp();
    await app.operations.callFromBrowser("team_send", { title: "Side", participants: ["research"], text: "A local p1" });
    await expect(app.operations.callFromBrowser("team_send", { room: "team", replyTo: "p1", text: "not in Team" })).rejects.toThrow(/no post "p1" in room team/);
  });

  it("a closed room rejects posts from the operator and from agents", async () => {
    const { app, faux, agents } = await teamApp();
    await app.operations.callFromBrowser("team_send", { title: "Side", participants: ["research"], text: "a task" });
    await app.operations.callFromBrowser("room_close", { room: "r1", summary: "Done for today." });
    await expect(app.operations.callFromBrowser("team_send", { room: "r1", text: "anyone?" })).rejects.toThrow(/closed/);
    faux.setResponses([fauxAssistantMessage([fauxToolCall("team_send", { room: "r1", text: "hello" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
    await (await agents.research.submit({ type: "input", content: "post" }, context)).wait(context);
    const page = await agents.research.entries({ order: "ascending" }, 50, undefined, context);
    expect(JSON.stringify(page.items.filter((entry) => entry.kind === "pi.tool-result"))).toMatch(/room r1 is closed/);
  });

  it("the Team room cannot be closed", async () => {
    const { app, state } = await teamApp();
    await expect(app.operations.callFromBrowser("room_close", { room: "team", summary: "Done." })).rejects.toThrow(/Team room stays open/);
    expect((await state()).rooms.team!.open).toBe(true);
  });

  it("closing a room drops its posts still queued for a busy participant", async () => {
    const busy: Reply = (_input, signal) =>
      new Promise<AssistantMessage>((resolve) => signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("", { stopReason: "aborted" })), { once: true }));
    const { app, factory, faux, agents } = await teamApp({ responses: team({ research: busy }) });
    void agents.research.submit({ type: "input", content: "long task" }, context);
    for (let n = 0; n < 100 && faux.state.callCount === 0; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    await app.operations.callFromBrowser("team_send", { title: "Game", participants: ["research"], text: "@research your move" });
    const inbox = async () => (await factory.harness.snapshot(InboxDoc, agents.research.id, context))?.items.length ?? 0;
    for (let n = 0; n < 100 && (await inbox()) === 0; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await inbox()).toBe(1);
    await app.operations.callFromBrowser("room_close", { room: "r1", summary: "Game over." });
    expect(await inbox()).toBe(0);
  });

  it("an agent's explicit mention resolves a member's name in any case", async () => {
    const { faux, agents, room } = await teamApp();
    faux.setResponses([fauxAssistantMessage([fauxToolCall("team_send", { room: "team", mentions: ["Editor"], text: "your turn" })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
    await (await agents.research.submit({ type: "input", content: "post" }, context)).wait(context);
    expect((await posts(await room("team"))).at(-1)).toMatchObject({ author: "research", mentions: ["editor"] });
  });

  it("team_status, team_members, room_read and room_rename share the records the browser is pushed", async () => {
    const { app, faux, agents, state, settle } = await teamApp({ responses: team({}) });
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    open.push({ close: async () => client.close() });
    await app.operations.callFromBrowser("team_send", { room: "team", text: "first" });
    await settle();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("team_status", { state: "waiting", text: "on Editor's draft" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("room_rename", { room: "team", title: "Everyone" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("room_read", { room: "team" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("team_members", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
      ...team({}),
    ]);
    await (await agents.research.submit({ type: "input", content: "use your tools" }, context)).wait(context);
    const results = (await agents.research.entries({ order: "ascending" }, 100, undefined, context)).items.filter((entry) => entry.kind === "pi.tool-result").map((entry) => JSON.stringify(entry.model));
    expect(results[2]).toContain("team \\\"Everyone\\\" open");
    expect(results[2]).toContain("p1 Sam → all\\nfirst");
    expect(results[3]).toContain("research Research: Find reliable sources.\\n  status: waiting · on Editor's draft");
    expect((await state()).status.research).toMatchObject({ state: "waiting", text: "on Editor's draft" });
    await client.until(() => client.pushes.some((push) => push.topic === "team" && push.data.rooms.team?.title === "Everyone" && push.data.status.research?.state === "waiting"), 5000, "team push");
  });

  it("team_ask puts a decision to the operator and wakes no agent; the pick reaches the asker once as an addressed reply", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("team_ask", { room: "team", question: "Which angle?", choices: ["Trade", "Security"] })], { stopReason: "toolUse" }),
      ...team({ lead: (input) => fauxAssistantMessage(input.includes("Security") ? "Security it is." : ""), research: () => fauxAssistantMessage(""), editor: () => fauxAssistantMessage("") }),
    ]);
    await (await agents.lead.submit({ type: "input", content: "ask the operator" }, context)).wait(context);
    await settle();
    const [decision] = await posts(await room("team"));
    expect(decision).toMatchObject({ id: "p1", author: "lead", mentions: [], decision: { question: "Which angle?", choices: ["Trade", "Security"] } });
    expect(await deliveries(agents.editor)).toEqual([]);

    await app.operations.callFromBrowser("team_send", { room: "team", replyTo: "p1", text: "A note, not the decision answer." });
    await settle();
    expect((await posts(await room("team"))).find((post) => post.id === "p1")).toMatchObject({ decision: { question: "Which angle?" } });
    await app.operations.callFromBrowser("team_answer", { room: "team", post: "p1", text: "Security" });
    await settle();
    await expect(app.operations.callFromBrowser("team_answer", { room: "team", post: "p1", text: "Trade" })).rejects.toThrow(/already answered/);
    await expect(app.operations.callFromBrowser("team_answer", { room: "team", post: "p2", text: "Trade" })).rejects.toThrow(/not a decision/);
    const timeline = await posts(await room("team"));
    expect(timeline.slice(1).map(({ id, author, mentions, replyTo, text, decisionAnswer }) => ({ id, author, mentions, replyTo, text, decisionAnswer }))).toEqual([
      { id: "p2", author: "operator", mentions: [], replyTo: "p1", text: "A note, not the decision answer.", decisionAnswer: undefined },
      { id: "p3", author: "operator", mentions: ["lead"], replyTo: "p1", text: "Security", decisionAnswer: true },
    ]);
    const toLead = (await deliveries(agents.lead)).filter((text) => text.includes("post p3"));
    expect(toLead).toHaveLength(1);
    expect(toLead[0]).toContain("From Sam in Team [room team, post p3, reply to p1] (mentions you)\\nSecurity");
  });

  it("takes free text as a decision's answer, and refuses a decision outside the asker's rooms or with too few choices", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses(team({}));
    await app.operations.callFromBrowser("team_send", { title: "Side", participants: ["research"], text: "just us" });
    await settle();
    const ask = async (args: { room: string; question: string; choices: string[] }) => {
      faux.setResponses([fauxAssistantMessage([fauxToolCall("team_ask", args)], { stopReason: "toolUse" }), ...team({})]);
      await (await agents.editor.submit({ type: "input", content: "ask" }, context)).wait(context);
      await settle();
      return JSON.stringify((await agents.editor.entries({ order: "descending" }, 100, undefined, context)).items.find((entry) => entry.kind === "pi.tool-result")?.model);
    };
    expect(await ask({ room: "team", question: "Go?", choices: ["Yes"] })).toContain("expected at least 2 items");
    expect(await ask({ room: "r1", question: "Go?", choices: ["Yes", "No"] })).toContain("you are not in room r1");
    expect(await ask({ room: "team", question: "Which angle?", choices: ["Trade", "Security"] })).toContain("Asked in room team as post p1");
    await app.operations.callFromBrowser("team_answer", { room: "team", post: "p1", text: "Lead with energy, because it is cheaper." });
    await settle();
    expect((await posts(await room("team"))).find((post) => post.replyTo === "p1")).toMatchObject({ author: "operator", mentions: ["editor"], text: "Lead with energy, because it is cheaper." });
  });

  it("rejects a mention of an agent outside the room", async () => {
    const { app } = await teamApp();
    await app.operations.callFromBrowser("team_send", { title: "Side", participants: ["research"], text: "just us" });
    await expect(app.operations.callFromBrowser("team_send", { room: "r1", text: "@editor look" })).rejects.toThrow(/editor is not in room r1/);
  });

  it("parses @handle, @Name and @all from operator text and leaves other @words alone", () => {
    const agents = [{ handle: "lead", name: "Lead" }, { handle: "research", name: "Research" }, { handle: "fact-check", name: "Checker" }];
    expect(parseMentions("@Research, @fact-check and @all: mail sam@example.com, ask @operator or @nobody. @checker", agents)).toEqual(["research", "fact-check", "all"]);
    expect(parseMentions("no mentions here", agents)).toEqual([]);
  });

  it("parses @ in an agent's team_send text the same way as the operator", async () => {
    const { agents, room, settle } = await teamApp({
      responses: team({ research: () => fauxAssistantMessage([fauxToolCall("team_send", { room: "team", text: "@Editor please draft" })], { stopReason: "toolUse" }) }),
    });
    await (await agents.research.submit({ type: "input", content: "ping editor" }, context)).wait(context);
    await settle();
    expect((await posts(await room("team"))).at(-1)).toMatchObject({ author: "research", mentions: ["editor"], text: "@Editor please draft" });
    expect(await deliveries(agents.editor)).toHaveLength(1);
  });

  it("defaults room and replyTo from the waking delivery when the agent omits them", async () => {
    const { app, faux, room, agents, settle } = await teamApp();
    faux.setResponses(team({
      research: () => fauxAssistantMessage([fauxToolCall("team_send", { text: "Three sources." })], { stopReason: "toolUse" }),
    }));
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@Research which sources?" });
    await settle();
    expect((await posts(await room("team"))).map(({ author, replyTo, text }) => ({ author, replyTo, text }))).toEqual([
      { author: "operator", replyTo: undefined, text: "@Research which sources?" },
      { author: "research", replyTo: "p1", text: "Three sources." },
    ]);
    expect(await deliveries(agents.research)).toHaveLength(1);
  });

  it("puts missed room posts into the next delivery for that participant", async () => {
    const { app, agents, settle } = await teamApp();
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@research note this fruit: Apple" });
    await settle();
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@editor side note Bob would miss" });
    await settle();
    await app.operations.callFromBrowser("team_send", { room: "team", text: "@research what fruit was that" });
    await settle();
    const toResearch = await deliveries(agents.research);
    expect(toResearch).toHaveLength(2);
    expect(toResearch[0]).not.toContain("While you were away");
    expect(toResearch[1]).toContain("While you were away in team:");
    expect(toResearch[1]).toContain("side note Bob would miss");
    expect(toResearch[1]).toContain("what fruit was that");
    const toEditor = await deliveries(agents.editor);
    expect(toEditor).toHaveLength(1);
    expect(toEditor[0]).toContain("While you were away in team:");
    expect(toEditor[0]).toContain("note this fruit: Apple");
  });

  it("replays an in-flight delivery once across restart without posting the agent's plain text", async () => {
    const busy: Reply = (_input, signal) =>
      new Promise<AssistantMessage>((resolve) => signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("", { stopReason: "aborted" })), { once: true }));
    const ask: Reply = () => fauxAssistantMessage([fauxToolCall("team_send", { room: "team", replyTo: "p1", mentions: ["research"], text: "still there?" })], { stopReason: "toolUse" });
    const first = await teamApp({ sqlite: true, responses: team({ research: busy, lead: () => fauxAssistantMessage(""), editor: ask }) });
    void first.agents.research.submit({ type: "input", content: "long task" }, context);
    for (let n = 0; n < 100 && first.faux.state.callCount === 0; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    await first.app.operations.callFromBrowser("team_send", { room: "team", text: "@editor ask research" });
    for (let n = 0; n < 100 && ((await first.factory.harness.snapshot(InboxDoc, first.agents.research.id, context))?.items.length ?? 0) === 0; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    await first.app.close();
    open.splice(open.indexOf(first.app), 1);
    const second = await teamApp({ dir: first.dir, sqlite: true, responses: team({ research: () => fauxAssistantMessage("Still here."), lead: () => fauxAssistantMessage(""), editor: () => fauxAssistantMessage("") }) });
    for (let n = 0; n < 100 && (await posts(await second.room("team"))).length < 2; n++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await posts(await second.room("team"))).map(({ author, text, replyTo, hop }) => ({ author, text, replyTo, hop }))).toEqual([
      { author: "operator", text: "@editor ask research", replyTo: undefined, hop: 0 },
      { author: "editor", text: "still there?", replyTo: "p1", hop: 1 },
    ]);
    const editorDeliveries = await deliveries(second.agents.editor);
    expect(editorDeliveries.filter((delivery) => delivery.includes("post p1]")).length).toBe(1);
    expect(editorDeliveries.filter((delivery) => delivery.includes("post p2,")).length).toBe(0);
    expect(await deliveries(second.agents.research)).toHaveLength(1);
  });

  it("allows room reads on a member branch, preserves member identity, and refuses room/status writes with lineage guidance", async () => {
    const { app, factory, faux, agents, settle } = await teamApp();
    faux.setResponses(team({ lead: () => fauxAssistantMessage(""), research: () => fauxAssistantMessage("ready"), editor: () => fauxAssistantMessage("") }));
    await app.operations.callFromBrowser("team_send", { room: "team", text: "Room context for branches." });
    await settle();
    await (await agents.research.submit({ type: "input", content: "first prompt" }, context)).wait(context);
    const firstUser = (await agents.research.entries({ order: "ascending" }, 20, undefined, context)).items.find((entry) => entry.kind === "pi.user")!;

    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall("room_list", {}),
          fauxToolCall("room_read", { room: "team" }),
          fauxToolCall("team_send", { room: "team", text: "from branch" }),
          fauxToolCall("team_status", { state: "working", text: "branching" }),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("inspected"),
    ]);
    const { conv } = await app.operations.callFromBrowser("conversation_branch", {
      kind: "edit",
      conv: agents.research.id,
      prompt: firstUser.id,
      content: "check room from branch",
    }) as { conv: ConversationId };
    await settle();

    const branch = (await factory.harness.conversation(conv, context))!;
    const entries = (await branch.entries({ order: "ascending" }, 50, undefined, context)).items;
    const system = JSON.stringify(entries.filter((entry) => entry.kind === "pi.system").map((entry) => entry.model));
    expect(system).toContain("You are Research (`research`)");
    expect(system).toContain("You are on an `edit` branch");

    const byTool = Object.fromEntries(
      entries
        .filter((entry) => entry.kind === "pi.tool-result")
        .map((entry) => {
          const msg = entry.model?.[0] as { toolName?: string } | undefined;
          return [msg?.toolName ?? "", JSON.stringify(entry.model)];
        }),
    );
    expect(byTool.room_list).toContain('team \\"Team\\" open');
    expect(byTool.room_read).toContain("Room context for branches.");
    expect(byTool.team_send).toContain(`Cannot call team_send from a branch of Research (conversation #${agents.research.id})`);
    expect(byTool.team_send).toContain("conversation_send");
    expect(byTool.team_status).toContain(`Cannot call team_status from a branch of Research (conversation #${agents.research.id})`);
  });
});
