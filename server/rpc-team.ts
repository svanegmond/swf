import { arr, int, oneOf, opt, str } from "@earendil-works/pi-schema";
import { InboxDoc, LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import { parseMentions, STATUS_STATES } from "../shared/team.ts";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";
import { operation, seatOf, type AgentTask, type Operation } from "./operations.ts";
import { contextTokens } from "./context.ts";
import { conversationOwner, roster, TeamAgents } from "./team.ts";
import type { InRun } from "./rooms.ts";

/** Who is calling: the operator from the browser, else the agent whose own conversation (or branch of it) runs the tool. */
function callers(factory: Factory) {
  const { rooms } = factory;
  const readerCaller = async (task: AgentTask | undefined): Promise<string> => {
    if (!task) return "operator";
    const owner = await conversationOwner(seatOf(task), task.api, rooms.effective.settings, task.context);
    // A conversation that is no one's seat (a cron run's child, whose shell may read) reads as the operator does.
    return owner ? owner.agent.handle : "operator";
  };
  const writerCaller = async (tool: string, task: AgentTask | undefined): Promise<string> => {
    if (!task) return "operator";
    const owner = await conversationOwner(seatOf(task), task.api, rooms.effective.settings, task.context);
    if (!owner) throw new Error("team tools work only in Lead's or a member's own conversation");
    if (task.seat !== undefined) {
      throw new Error(
        `Cannot call ${tool} from helper conversation #${task.api.conversationId}: a helper never speaks for ${owner.agent.name}. Return your result as your answer; ${owner.agent.name} posts it.`,
      );
    }
    if (owner.isBranch) {
      throw new Error(
        `Cannot call ${tool} from a branch of ${owner.agent.name} (conversation #${owner.rootId}): room posts and status belong to ${owner.agent.name}'s main conversation. Read rooms with room_read, and send your result back to ${owner.agent.name} with conversation_send (in bash: swf call conversation_send answer='...').`,
      );
    }
    return owner.agent.handle;
  };
  const inRun = (task: AgentTask | undefined): Promise<InRun> => task ? rooms.inRun(task.api, task.context, task.api.conversationId) : Promise.resolve({ hop: 0 });
  return { readerCaller, writerCaller, inRun };
}

/** What a busy or queued seat reads when Lead asks it to free its context (text from Policy, p463). `next` is Lead's note for the fresh context. */
const closeOutRequest = (next?: string) =>
  `Lead asks you to free context at your next good stopping point: reset with a handoff, or compact with context_compact and say what to keep. No reply needed.${next === undefined ? "" : ` Lead's note for the fresh context: ${next}`}`;

/** What an agent puts to the operator in its own conversation, and the operator's side of it. On with an empty roster: the factory extension carries them. */
export function operatorOperations(factory: Factory): Operation[] {
  const { rooms, harness } = factory;
  const { writerCaller } = callers(factory);
  const access = (task: AgentTask | undefined) => task ? { api: task.api, context: task.context } : { api: harness, context };
  const conversation = async (id: ConversationId) => {
    const found = id === factory.root.id ? factory.root : await harness.conversation(id, context);
    if (!found) throw new Error(`no conversation ${id}`);
    return found;
  };
  return [
    operation({
      name: "team_state",
      description: "Read the rooms, status lines, and what waits on the operator (open decisions and unseen notes).", args: {}, replay: "safe",
      run: (_args, task) => { const { api, context } = access(task); return rooms.state(api, context); },
    }),
    operation({
      name: "team_ask", description: "Put a decision to the operator, with two to five choices. It waits in the operator's queue, and the answer arrives in this conversation as your next input.",
      args: { question: str(), choices: arr(str(), { minItems: 2, maxItems: 5 }) },
      run: async (args, task) => {
        if (!task) throw new Error("team_ask runs only as an agent's tool call");
        const item = await rooms.ask(task.api, task.context, await writerCaller("team_ask", task), task.api.conversationId, args);
        return `Asked the operator as item ${item.id}. The answer arrives in this conversation.`;
      },
    }),
    operation({
      name: "team_answer", description: "Answer an agent's decision as the operator. The answer becomes that agent's next input (operator/UI only; agents cannot call this).", args: { item: str(), text: str() },
      run: async (args, task) => {
        if (task) throw new Error("team_answer is for the operator");
        const item = await rooms.answer(harness, context, conversation, args.item, args.text);
        return { ...item, message: `Answered decision ${item.id}; ${rooms.name(item.agent)} has the answer.` };
      },
    }),
    operation({
      name: "team_seen", description: "Mark an agent's notes to the operator as seen. The UI calls this when the operator opens that agent's conversation (operator/UI only; agents cannot call this).", args: { agent: str() },
      run: async (args, task) => {
        if (task) throw new Error("team_seen is for the operator");
        return { closed: await rooms.seen(harness, context, args.agent) };
      },
    }),
  ];
}

export function teamOperations(factory: Factory): Operation[] {
  const { rooms, harness } = factory;
  const { readerCaller, writerCaller, inRun } = callers(factory);
  const access = (task: AgentTask | undefined) => task ? { api: task.api, context: task.context } : { api: harness, context };
  return [
    operation({
      name: "team_agents",
      description: "List Lead and each team member's conversation ID.",
      args: {},
      run: async () => {
        await factory.settings.apply();
        const index = (await harness.snapshot(TeamAgents, context)) ?? {};
        const members = Object.keys(factory.effective.settings.team.members).flatMap((handle) => index[handle] === undefined ? [] : [[handle, index[handle]]]);
        return { lead: index.lead, ...Object.fromEntries(members) };
      },
    }),
    operation({
      name: "team_members",
      description: "The roster, status, current work and queue of each agent.", args: {}, replay: "safe",
      run: (_args, task) => { const { api, context } = access(task); return rooms.members(api, context); },
    }),
    operation({
      name: "team_send",
      description: "Post to an open room, or open one with title and participants (handles; you join automatically, Lead joins others' rooms only when named). A room needs at least two agents, you included; the operator does not count. @names in text are mentions and must be participants. On a delivery, room and replyTo default to the waking post (omit replyTo when opening a room). With no room and only @operator mentioned, it leaves the operator a note instead. Plain assistant text is never posted.",
      args: { room: opt(str()), title: opt(str()), participants: opt(arr(str())), mentions: opt(arr(str())), replyTo: opt(str()), text: str() },
      run: async (args, task) => {
        const { api, context } = access(task);
        const author = await writerCaller("team_send", task);
        const agents = roster(rooms.effective.settings);
        const mentions = [...new Set([...(args.mentions ?? []), ...parseMentions(args.text, agents)])];
        const opening = args.title !== undefined || args.participants !== undefined;
        if (task && args.room === undefined && !opening && toOperatorAlone(args.text, mentions)) {
          const note = await rooms.note(api, context, author, task.api.conversationId, args.text);
          return { note, message: `Left the operator note ${note.id}.` };
        }
        const run = await inRun(task);
        const room = args.room ?? (!opening ? run.delivery?.room : undefined);
        const replyTo = args.replyTo ?? (room !== undefined && room === run.delivery?.room ? run.delivery.post : undefined);
        const sent = await rooms.send(api, context, author, { ...args, room, replyTo, mentions, hop: run.hop });
        const paused = sent.paused ? " Team is paused; post recorded without waking agents." : "";
        return { ...sent, message: `${sent.opened ? "Opened" : "Posted in"} room ${sent.room} as post ${sent.post.id}.${paused}` };
      },
    }),
    operation({
      name: "room_list",
      description: "List your rooms.", args: {},
      run: async (_args, task) => { const { api, context } = access(task); return rooms.list(api, context, await readerCaller(task)); },
    }),
    operation({
      name: "team_posts",
      replay: "safe",
      description: "Posts in your rooms since a time (default 7 days), oldest first, as rows without text: room, id, author, mentions, replyTo, time.",
      args: { since: opt(str({ description: "ISO date or time, such as 2026-12-03." })) },
      run: async (args, task) => {
        const { api, context } = access(task);
        const since = args.since === undefined ? Date.now() - 7 * 24 * 3_600_000 : Date.parse(args.since);
        if (Number.isNaN(since)) throw new Error(`team_posts: since is not a date: ${JSON.stringify(args.since)}`);
        return { since, posts: await rooms.postRows(api, context, await readerCaller(task), since) };
      },
    }),
    operation({
      name: "room_read",
      description: "Read a room's posts, oldest first. Without after, the newest limit posts (default 20, at most 100); with after (a post id), the posts that follow it. A page with more posts ends with (more after <id>). Only for posts older than the delivery catch-up.",
      args: { room: str(), after: opt(str()), limit: opt(int({ minimum: 1, maximum: 100 })) },
      run: async (args, task) => { const { api, context } = access(task); await readerCaller(task); return rooms.read(api, context, args.room, args.after, args.limit); },
    }),
    operation({
      name: "room_rename", description: "Rename a room.", args: { room: str(), title: str() },
      run: async (args, task) => { const { api, context } = access(task); await rooms.rename(api, context, await writerCaller("room_rename", task), args.room, args.title); return { ok: true }; },
    }),
    operation({
      name: "room_close", description: "Close a room with a summary and drop its posts still queued for participants. The Team room cannot be closed.", args: { room: str(), summary: str() },
      run: async (args, task) => {
        const { api, context } = access(task);
        await rooms.close(api, context, await writerCaller("room_close", task), args.room, args.summary);
        for (const { conv, id } of await rooms.queuedDeliveries(api, context, args.room)) await harness.abortSubmission(id, context, conv);
        return { ok: true };
      },
    }),
    operation({
      name: "team_status", description: "Set your one-line status: state and short text.", args: { state: oneOf(STATUS_STATES), text: str() }, replay: "safe",
      run: async (args, task) => {
        if (!task) throw new Error("team_status runs only as an agent's tool call");
        await rooms.setStatus(task.api, task.context, await writerCaller("team_status", task), args);
        return "Status set.";
      },
    }),
    operation({
      name: "team_reset",
      destructive: true,
      description:
        "Reset a team member's or Lead's conversation (Lead or operator). An idle member with queue 0 is reset at once; a working or queued member is asked to free its context itself (reset with a handoff, or compact). Lead resets itself bare here, or with session_new(handoff=..., idle=true) alone in its turn; pass `next` to continue at once, omit it to stay idle.",
      args: {
        handle: str({ description: "Agent handle to reset (`lead` or a team member handle)." }),
        next: opt(str({ description: "Optional handoff prompt for the fresh context." })),
      },
      run: async (args, task) => {
        const caller = task ? await writerCaller("team_reset", task) : "operator";
        if (caller !== "lead" && caller !== "operator") {
          throw new Error("only Lead (or the operator) may call team_reset");
        }
        await factory.settings.apply();
        const agents = roster(rooms.effective.settings);
        const targetHandle = args.handle.trim().toLowerCase();
        const agentInfo = agents.find((a) => a.handle === targetHandle);
        if (!agentInfo) {
          throw new Error(`not on the team: ${args.handle}; handles are ${agents.map((a) => a.handle).join(", ")}`);
        }
        const index = (await harness.snapshot(TeamAgents, context)) ?? {};
        const targetConv: ConversationId | undefined = index[targetHandle];
        if (targetConv === undefined) throw new Error(`no conversation for ${targetHandle}`);
        const handoff = args.next?.trim() || undefined;

        if (task && caller === targetHandle) {
          if (handoff !== undefined) {
            task.control({ handoff });
            return `Resetting ${agentInfo.name} (${targetHandle}) with handoff.`;
          }
          await factory.root.reset(undefined, context);
          return `Reset ${agentInfo.name} (${targetHandle}); staying idle until woken.`;
        }

        const live = await harness.snapshot(LiveDoc, targetConv, context);
        const queued = (await harness.snapshot(InboxDoc, targetConv, context))?.items.length ?? 0;
        const target = targetConv === factory.root.id ? factory.root : await harness.conversation(targetConv, context);
        if (!target) throw new Error(`no conversation ${targetConv}`);
        if (live?.run !== undefined || queued > 0) {
          await target.submit({ type: "input", content: closeOutRequest(handoff), whenBusy: "followUp" }, context);
          return `${agentInfo.name} (${targetHandle}) is ${live?.run ? "working" : "idle"} with ${queued} queued item(s): asked it to free its context (reset with a handoff or compact), no reply needed.`;
        }
        const tokens = await contextTokens(target);
        await target.reset(handoff, context);
        return `Reset ${agentInfo.name} (${targetHandle})${handoff !== undefined ? " with handoff" : ""}; its context was ${Math.round(tokens / 1000)}k tokens, and the fresh one starts from its charter and pad.`;
      },
    }),
  ];
}

/** A post for the operator alone: `@operator` (named or written) and no agent mentioned. */
function toOperatorAlone(text: string, mentions: readonly string[]): boolean {
  const named = mentions.filter((mention) => mention.replace(/^@/, "").toLowerCase() !== "operator");
  const operator = mentions.length > named.length || /(?<![\w@])@operator\b/i.test(text);
  return operator && named.length === 0;
}
