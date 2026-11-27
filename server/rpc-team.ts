import { arr, int, oneOf, opt, str } from "@earendil-works/pi-schema";
import { HOP_LIMIT, parseMentions, STATUS_STATES } from "../shared/team.ts";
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
      description: "Post to an open room or open one with title and participants. Lead is in a new room only when named. @names in text are mentions. On a delivery, room and replyTo default to the waking post. Plain assistant text is never posted.",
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
        const stopped = sent.post.hop >= HOP_LIMIT ? ` This chain reached ${HOP_LIMIT} hops, so the post wakes nobody until the operator posts in the room.` : "";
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
      name: "team_ask", description: "Put a decision to the operator in a room, with two to five choices.",
      args: { room: str(), question: str(), choices: arr(str(), { minItems: 2, maxItems: 5 }) },
      run: async (args, task) => {
        if (!task) throw new Error("team_ask runs only as an agent's tool call");
        const post = await rooms.ask(task.api, task.context, await writerCaller("team_ask", task), { ...args, hop: (await inRun(task)).hop });
        return `Asked in room ${args.room} as post ${post.id}. The operator's answer arrives as a reply to ${post.id}.`;
      },
    }),
    operation({
      name: "team_answer", description: "Answer a decision in a room as the operator.", args: { room: str(), post: str(), text: str() },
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
  ];
}
