import {
  AssistantEntry,
  type ConversationId,
  defineDoc,
  defineExtension,
  defineTask,
  type EntryId,
  type Extension,
  LiveDoc,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { bool, opt, str } from "@earendil-works/pi-schema";
import { registerAgentRoot, spawnAnchorOnLead } from "../agent-roots.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import { textOf } from "../message-text.ts";
import { agentTask, operation, seatOf, type AgentTask, type Operations } from "../operations.ts";
import { conversationOwner } from "../team.ts";

/** More than this many live at once is cost and noise, not help. */
const MAX_HELPERS = 6;
/** The kind of the entry that carries a finished answer back into the caller's conversation. The UI renders it as a card. */
const AGENT_REPORT_KIND = "swf.agent-report";

type Helper = {
  conversationId: ConversationId;
  /** Answers already reported to the caller: several messages can end in one answer, reported once. */
  reported: EntryId[];
  /** When it was last started, sent a message, or answered; the longest-idle helper is ended first at the cap. */
  lastActive?: number;
};
/** The caller's map from helper names to their conversations. A fork starts without helpers. */
const Helpers = defineDoc<{ agents: Record<string, Helper> }>({
  checkpointWhen: () => false,
  kind: "app.subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ agents: {} }),
});

/**
 * A helper's conversation is owned by an anchor: a background task that finishes at once. A background task is a
 * boundary, so the caller's Esc and idle waits stop there, while `abort({ background: true })` still reaches past it.
 */
const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "swf.subagent-anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_anchor, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext),
  },
  abort: (_anchor, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
});

/** `waiter`: the tool call waiting for this answer (`wait: true`); while it lives, the answer is its result and is not queued. */
type ReporterInput = { name: string; conversationId: ConversationId; message: string; followUp: boolean; waiter?: TaskId };
type ReporterState = { phase: "deliver" } | { phase: "report"; report?: string };
/**
 * Delivers one message to a helper and hands its answer back: as the waiting call's result, or as a queued follow-up in
 * the caller's conversation. A background task, so the caller's Esc and idle waits leave it alone. Request ids make a
 * restart send the message and the report once.
 */
const Reporter = defineTask<ReporterInput, ReporterState, string | null>({
  name: "swf.subagent-reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (reporter, runtime, taskContext) => {
      const { name, conversationId, message, followUp } = reporter.input;
      const helper = (await runtime.conversation(conversationId, taskContext))!;
      const request = { type: "input", content: message, whenBusy: followUp ? "followUp" : "steer" } as const;
      const settled = await (await helper.submit({ ...request, requestId: `subagent:${reporter.id}` }, taskContext)).wait(taskContext);
      // One commit decides the report and records the answer as delivered, so a restart does not decide again.
      await runtime.commit(async (tx) => {
        const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        const next = (report?: string) => ({ status: "running", checkpoint: { phase: "report", report } }) as const;
        if (settled.status === "unanswered") return next(settled.reason === "aborted" ? undefined : `[helper ${name} failed (${at}): ${settled.reason}]`);
        if (settled.type !== "input") return next();
        const agent = (await tx.doc(Helpers, runtime.conversationId)).agents[name];
        if (agent === undefined || agent.reported.includes(settled.answer)) return next();
        agent.reported.push(settled.answer);
        agent.lastActive = Date.now();
        const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0] as AssistantMessage;
        return next(reporter.input.waiter === undefined ? `[helper ${name} answered (${at}), no reply needed] ${textOf(answer)}` : textOf(answer));
      }, taskContext);
    },
    report: async (reporter, runtime, taskContext) => {
      const report = reporter.state.checkpoint.report;
      const { name, waiter } = reporter.input;
      let handed = false;
      if (waiter !== undefined) {
        // The waiting call takes the answer only while it is still live; a stopped caller gets it queued instead.
        await runtime.commit(async (tx) => {
          const call = await tx.task(waiter);
          if (call === undefined || call.state.status === "terminal") return undefined;
          handed = true;
          return { status: "terminal", outcome: { status: "completed", result: report ?? null } };
        }, taskContext);
      }
      if (handed) return;
      if (report !== undefined) {
        const main = (await runtime.conversation(runtime.conversationId, taskContext))!;
        const content = waiter === undefined ? report : `[helper ${name} answered after your wait stopped, no reply needed] ${report}`;
        await main.submit(
          { type: "input", content, whenBusy: "followUp", requestId: `subagent-report:${reporter.id}`, entry: { kind: AGENT_REPORT_KIND, data: { name } } },
          taskContext,
        );
      }
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext);
    },
  },
  abort: (_reporter, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
});

const PRESET_ARG = { description: "Model preset slug. Omit for your seat's helpers preset, or your own model when none is set." };

const background = { ownership: { kind: "conversation" }, background: true } as const;

/** helper_start and helper_send create tasks under the caller's own tool call, which a shell call has none of. */
function inToolCall(caller: AgentTask | undefined, name: string): AgentTask {
  const task = agentTask(caller, name);
  if (task.shell) throw new Error(`${name} runs only as the agent's own tool call, not from a shell`);
  return task;
}

/** helper_start, helper_send and helper_stop: named helpers that answer only their caller, in the background or awaited. */
export function createSubagentExtension(effective: EffectiveSettings, operations: Operations): Extension {
  const helpers = async ({ api, context }: AgentTask) => (await api.snapshot(Helpers, api.conversationId, context))?.agents ?? {};
  const named = async (task: AgentTask, wanted: string) => {
    const all = await helpers(task);
    if (!Object.hasOwn(all, wanted)) throw new Error(`no helper named ${wanted}`);
    return all[wanted]!;
  };
  const working = async ({ api, context }: AgentTask, conversationId: ConversationId) => (await api.snapshot(LiveDoc, conversationId, context))?.run !== undefined;
  /** The UI shows the helper's transcript under the call through these details. */
  const show = ({ api, context }: AgentTask, shown: string, conversationId: ConversationId) => api.details({ name: shown, conversationId }, context);
  /** Abort a helper's work, drop its queued messages, and free its name. */
  const end = async (task: AgentTask, name: string, conversationId: ConversationId) => {
    await (await task.api.conversation(conversationId, task.context))?.abort(task.context);
    await task.api.commit(async (tx) => {
      const state = await tx.doc(Helpers, task.api.conversationId);
      if (state.agents[name]?.conversationId === conversationId) delete state.agents[name];
    }, task.context);
  };
  /** Wait for a Reporter created with this call as its waiter; its result is the answer. */
  const answer = async (task: AgentTask, name: string, reporter: TaskId): Promise<string> => {
    const settled = await task.api.waitForTask<string | null>(reporter as TaskId<string | null>, task.context);
    const outcome = settled.state.outcome;
    if (outcome.status !== "completed") throw new Error(`helper ${name}: ${outcome.status}`);
    return outcome.result ?? `${name} gave no answer.`;
  };
  const name = str({ description: "The helper's name" });
  const message = str({ description: "What to tell it, with all the context it needs" });
  const wait = opt(bool({ description: "Return its answer as this call's result" }));

  const start = operation({
    name: "helper_start",
    description:
      "Start a named helper on a task: a fresh agent that answers only you, without factory, cron, helper or team tools. " +
      "By default it works in the background and its answer arrives later as a queued message; with wait: true the answer is this call's result, and several waiting calls in one turn run at the same time. " +
      `At most ${MAX_HELPERS} live per conversation; a seventh ends the longest-idle one.`,
    args: {
      name: str({ description: "Short name saying what it does; it labels the helper in the operator's Conversations" }),
      task: str({ description: "What to do, with all the context it needs: it sees none of your conversation" }),
      wait,
      preset: opt(str(PRESET_ARG)),
    },
    run: async (args, caller) => {
      const task = inToolCall(caller, "helper_start");
      const { api, context } = task;
      const all = await helpers(task);
      if (Object.hasOwn(all, args.name)) throw new Error(`${args.name} is live; use helper_send or helper_stop`);
      let ended: string | undefined;
      if (Object.keys(all).length >= MAX_HELPERS) {
        const idle: [string, Helper][] = [];
        for (const entry of Object.entries(all)) if (!(await working(task, entry[1].conversationId))) idle.push(entry);
        if (idle.length === 0) throw new Error(`${MAX_HELPERS} helpers working (${Object.keys(all).join(", ")}); helper_stop one or wait`);
        idle.sort((a, b) => (a[1].lastActive ?? 0) - (b[1].lastActive ?? 0));
        ended = idle[0]![0];
        await end(task, ended, idle[0]![1].conversationId);
      }
      const owner = await conversationOwner(seatOf(task), api, effective.settings, context);
      if (owner === undefined) throw new Error("helper_start: this conversation belongs to no seat (Lead or a member), so it has no helpers preset");
      const instructions = `You are the helper "${args.name}" of the factory. Do each task with the tools you have and return a concise final answer. You cannot start helpers and you cannot change the factory's configuration.`;
      const { conversationId, reporter } = await api.commit(async (tx) => {
        const state = await tx.doc(Helpers, api.conversationId);
        if (Object.hasOwn(state.agents, args.name)) throw new Error(`${args.name} is live; use helper_send or helper_stop`);
        if (Object.keys(state.agents).length >= MAX_HELPERS) throw new Error(`${MAX_HELPERS} helpers live; helper_stop one`);
        const spawn = await spawnAnchorOnLead(tx, api.conversationId, api.callId);
        const anchor = await tx.createTask(Anchor, null, background);
        const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
        await effective.configureChild(tx, child.id, api.registry, instructions, owner.agent.handle, args.preset);
        await registerAgentRoot(tx, child.id, api.conversationId, api.callId, args.name, spawn);
        state.agents[args.name] = { conversationId: child.id, reported: [], lastActive: api.now() };
        const input: ReporterInput = { name: args.name, conversationId: child.id, message: args.task, followUp: false, ...(args.wait ? { waiter: api.taskId } : {}) };
        const reporter = await tx.createTask(Reporter, input, background);
        return { conversationId: child.id, reporter };
      }, context);
      await show(task, args.name, conversationId);
      const note = ended === undefined ? "" : `; ended idle ${ended}`;
      if (!args.wait) return `Started ${args.name}${note}.`;
      const text = await answer(task, args.name, reporter);
      return ended === undefined ? text : `[ended idle ${ended}]\n${text}`;
    },
  });
  const send = operation({
    name: "helper_send",
    description: "Send a live helper another message. While it works the message steers it; followUp: true queues it after the current answer. wait: true returns its next answer as this call's result.",
    args: { name, message, followUp: opt(bool()), wait },
    run: async (args, caller) => {
      const task = inToolCall(caller, "helper_send");
      const { conversationId } = await named(task, args.name);
      const reporter = await task.api.commit(async (tx) => {
        const state = await tx.doc(Helpers, task.api.conversationId);
        const helper = state.agents[args.name];
        if (helper !== undefined) helper.lastActive = task.api.now();
        const input: ReporterInput = { name: args.name, conversationId, message: args.message, followUp: args.followUp === true, ...(args.wait ? { waiter: task.api.taskId } : {}) };
        return tx.createTask(Reporter, input, background);
      }, task.context);
      await show(task, args.name, conversationId);
      return args.wait ? answer(task, args.name, reporter) : `Sent to ${args.name}.`;
    },
  });
  const stop = operation({
    name: "helper_stop",
    destructive: true,
    description: "End a helper: abort its work, drop its queued messages, and free its name.",
    args: { name },
    run: async (args, caller) => {
      const task = agentTask(caller, "helper_stop");
      const { conversationId } = await named(task, args.name);
      await end(task, args.name, conversationId);
      await show(task, args.name, conversationId);
      return `Ended ${args.name}.`;
    },
  });
  return defineExtension({ name: "subagent", tasks: [Anchor, Reporter], tools: operations.add("subagent", [start, send, stop]) });
}
