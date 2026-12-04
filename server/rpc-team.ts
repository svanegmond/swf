import { arr, int, oneOf, opt, str } from "@earendil-works/pi-schema";
import { InboxDoc, LiveDoc, ROOT_CONVERSATION_ID, type ConversationId } from "@earendil-works/pi-durable";
import { parseMentions, STATUS_STATES } from "../shared/team.ts";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";
import { operation, type AgentTask, type Operation } from "./operations.ts";
import { conversationOwner, roster, TeamAgents } from "./team.ts";
import type { InRun } from "./rooms.ts";

export function teamOperations(factory: Factory): Operation[] {
  const { rooms, harness } = factory;
  const access = (task: AgentTask | undefined) => task ? { api: task.api, context: task.context } : { api: harness, context };
  const readerCaller = async (task: AgentTask | undefined): Promise<string> => {
    if (!task) return "operator";
    const owner = await conversationOwner(task.api.conversationId, task.api, rooms.effective.settings, task.context);
    if (!owner) throw new Error("team tools work only in Lead's or a member's own conversation");
    return owner.agent.handle;
  };
  const writerCaller = async (tool: string, task: AgentTask | undefined): Promise<string> => {
    if (!task) return "operator";
    const owner = await conversationOwner(task.api.conversationId, task.api, rooms.effective.settings, task.context);
    if (!owner) throw new Error("team tools work only in Lead's or a member's own conversation");
    if (owner.isBranch) {
      throw new Error(
        `Cannot call ${tool} from a branch of ${owner.agent.name} (conversation #${owner.rootId}): room posts and status belong to ${owner.agent.name}'s main conversation. Read rooms with room_read, and use conversation_send to send your result back to ${owner.agent.name}.`,
      );
    }
    return owner.agent.handle;
  };
  const inRun = (task: AgentTask | undefined): Promise<InRun> => task ? rooms.inRun(task.api, task.context, task.api.conversationId) : Promise.resolve({ hop: 0 });
  return [
    operation({
      name: "team_agents",
      access: "read",
      description: "List Lead and each team member's conversation ID.",
      args: {},
      run: async () => {
        await factory.settings.apply();
        const index = (await harness.snapshot(TeamAgents, context)) ?? {};
        const members = Object.keys(factory.effective.settings.team.members).flatMap((handle) => index[handle] === undefined ? [] : [[handle, index[handle]]]);
        return { lead: factory.root.id, ...Object.fromEntries(members) };
      },
    }),
    operation({
      name: "team_state",
      access: "read", description: "Read the rooms and status lines.", args: {}, replay: "safe",
      run: (_args, task) => { const { api, context } = access(task); return rooms.state(api, context); },
    }),
    operation({
      name: "team_members",
      access: "read", description: "The roster, status, current work and queue of each agent.", args: {}, replay: "safe",
      run: (_args, task) => { const { api, context } = access(task); return rooms.members(api, context); },
    }),
    operation({
      name: "team_send",
      description: "Post to an open room or open one with title and participants (handles; author joins automatically, Lead joins others' rooms only when named). @names in text are mentions and must be participants. On a delivery, room and replyTo default to the waking post (omit replyTo when opening a room). Plain assistant text is never posted.",
      args: { room: opt(str()), title: opt(str()), participants: opt(arr(str())), mentions: opt(arr(str())), replyTo: opt(str()), text: str() },
      run: async (args, task) => {
        const { api, context } = access(task);
        const author = await writerCaller("team_send", task);
        const agents = roster(rooms.effective.settings);
        const mentions = [...new Set([...(args.mentions ?? []), ...parseMentions(args.text, agents)])];
        const run = await inRun(task);
        const opening = args.title !== undefined || args.participants !== undefined;
        const room = args.room ?? (!opening ? run.delivery?.room : undefined);
        const replyTo = args.replyTo ?? (room !== undefined && room === run.delivery?.room ? run.delivery.post : undefined);
        const sent = await rooms.send(api, context, author, { ...args, room, replyTo, mentions, hop: run.hop });
        const stopped = sent.post.stopped ? ` Circuit breaker paused wakes: ${sent.post.stopped}. Operator post in the room resumes.` : "";
        return { ...sent, message: `${sent.opened ? "Opened" : "Posted in"} room ${sent.room} as post ${sent.post.id}.${stopped}` };
      },
    }),
    operation({
      name: "room_list",
      access: "read", description: "List your rooms.", args: {},
      run: async (_args, task) => { const { api, context } = access(task); return rooms.list(api, context, await readerCaller(task)); },
    }),
    operation({
      name: "room_read",
      access: "read", description: "Read a room's posts.",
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
      name: "team_ask", description: "Put a decision to the operator in a room (room is required; does not default from a delivery), with two to five choices.",
      args: { room: str(), question: str(), choices: arr(str(), { minItems: 2, maxItems: 5 }) },
      run: async (args, task) => {
        if (!task) throw new Error("team_ask runs only as an agent's tool call");
        const post = await rooms.ask(task.api, task.context, await writerCaller("team_ask", task), { ...args, hop: (await inRun(task)).hop });
        return `Asked in room ${args.room} as post ${post.id}. The operator's answer arrives as a reply to ${post.id}.`;
      },
    }),
    operation({
      name: "team_answer", description: "Answer a decision in a room as the operator (operator/UI only; agents cannot call this).", args: { room: str(), post: str(), text: str() },
      run: async (args, task) => {
        if (task) throw new Error("team_answer is for the operator");
        return rooms.answer(harness, context, args.room, args.post, args.text);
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
      description:
        "Reset an agent's conversation context (Lead only, or operator). Use this instead of session_new to reset a team member or to reset Lead into idle. Peer resets require the target to be idle with queue 0. For Lead self-reset, pass `next` to continue immediately in the fresh context, or omit `next` to stay idle until woken.",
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
        const targetConv: ConversationId | undefined = targetHandle === "lead" ? ROOT_CONVERSATION_ID : index[targetHandle];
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
        if (caller !== "operator" && (live?.run !== undefined || queued > 0)) {
          throw new Error(
            `cannot reset ${targetHandle}: ${live?.run ? "currently working" : "idle"} with ${queued} queued item(s); wait until idle with queue 0`,
          );
        }
        const target = targetConv === factory.root.id ? factory.root : await harness.conversation(targetConv, context);
        if (!target) throw new Error(`no conversation ${targetConv}`);
        await target.reset(handoff, context);
        return handoff !== undefined
          ? `Reset ${agentInfo.name} (${targetHandle}) with handoff.`
          : `Reset ${agentInfo.name} (${targetHandle}).`;
      },
    }),
  ];
}
