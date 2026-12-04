import {
  AssistantEntry,
  type ConversationId,
  defineDoc,
  defineTask,
  type EntryId,
  LiveDoc,
} from "@earendil-works/pi-durable";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { bool, opt, str } from "@earendil-works/pi-schema";
import { registerAgentRoot, spawnAnchorOnLead } from "../agent-roots.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import { textOf } from "../message-text.ts";
import { agentTask, operation, type AgentTask, type Operation } from "../operations.ts";

/** More than this many running at once is cost and noise, not help. */
export const MAX_BACKGROUND_AGENTS = 6;
/** The kind of the entry that carries a finished answer back into the main conversation. The UI renders it as a card. */
export const AGENT_REPORT_KIND = "swf.agent-report";

type Subagent = {
  conversationId: ConversationId;
  /** Answers already reported to the main agent: several messages can end in one answer, reported once. */
  reported: EntryId[];
};
/** The main conversation's map from subagent names to their conversations. A fork starts without subagents. */
const Subagents = defineDoc<{ agents: Record<string, Subagent> }>({
  checkpointWhen: () => false,
  kind: "app.subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ agents: {} }),
});

/**
 * A subagent's conversation is owned by an anchor: a background task that finishes at once. A background task is a
 * boundary, so the main agent's Esc and idle waits stop there, while `abort({ background: true })` still reaches past it.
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

type ReporterInput = { name: string; conversationId: ConversationId; message: string; followUp: boolean };
type ReporterState = { phase: "deliver" } | { phase: "report"; report?: string };
/**
 * Delivers one message to a subagent and posts its answer back to the main agent as a follow-up. A background task, so the
 * main agent's Esc and idle waits leave it alone. Request ids make a restart send the message and the report once.
 */
const Reporter = defineTask<ReporterInput, ReporterState, null>({
  name: "swf.subagent-reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (reporter, runtime, taskContext) => {
      const { name, conversationId, message, followUp } = reporter.input;
      const subagent = (await runtime.conversation(conversationId, taskContext))!;
      const request = { type: "input", content: message, whenBusy: followUp ? "followUp" : "steer" } as const;
      const settled = await (await subagent.submit({ ...request, requestId: `subagent:${reporter.id}` }, taskContext)).wait(taskContext);
      // One commit decides the report and records the answer as delivered, so a restart does not decide again.
      await runtime.commit(async (tx) => {
        const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        const next = (report?: string) => ({ status: "running", checkpoint: { phase: "report", report } }) as const;
        if (settled.status === "unanswered") return next(settled.reason === "aborted" ? undefined : `[subagent ${name} failed (${at}): ${settled.reason}]`);
        if (settled.type !== "input") return next();
        const agent = (await tx.doc(Subagents, runtime.conversationId)).agents[name]!;
        if (agent.reported.includes(settled.answer)) return next();
        agent.reported.push(settled.answer);
        const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0] as AssistantMessage;
        return next(`[subagent ${name} answered (${at}), no reply needed] ${textOf(answer)}`);
      }, taskContext);
    },
    report: async (reporter, runtime, taskContext) => {
      const report = reporter.state.checkpoint.report;
      if (report !== undefined) {
        const main = (await runtime.conversation(runtime.conversationId, taskContext))!;
        const name = reporter.input.name;
        await main.submit(
          { type: "input", content: report, whenBusy: "followUp", requestId: `subagent-report:${reporter.id}`, entry: { kind: AGENT_REPORT_KIND, data: { name } } },
          taskContext,
        );
      }
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext);
    },
  },
  abort: (_reporter, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
});

export const backgroundTasks = [Anchor, Reporter];

export const PRESET_ARG = { description: "Model preset slug. Omit for models.subagent, or your own model when that is unset." };

/** None of these is marked replay-safe: rerunning a stop after a crash could stop newer work. */
export function backgroundOperations(effective: EffectiveSettings): Operation[] {
  const name = str({ description: "The subagent's name" });
  const message = str({ description: "What to tell it, with all the context it needs" });
  const background = { ownership: { kind: "conversation" }, background: true } as const;
  const subagents = async ({ api, context }: AgentTask) => (await api.snapshot(Subagents, api.conversationId, context))?.agents ?? {};
  const named = async (task: AgentTask, wanted: string) => {
    const all = await subagents(task);
    if (!Object.hasOwn(all, wanted)) throw new Error(`no subagent named ${wanted}`);
    return all[wanted]!;
  };
  /** The UI shows the subagent's transcript under the call through these details. */
  const show = ({ api, context }: AgentTask, shown: string, conversationId: ConversationId) => api.details({ name: shown, conversationId }, context);
  return [
    operation({
      name: "background_spawn",
      description:
        "Start a named subagent that works in the background while you keep talking to the user, and give it its first message. " +
        "The name is how the operator finds it in Conversations, so make it say what it does. " +
        "Each answer comes back to you as a queued follow-up message, after your current turn; you do not need to wait or poll. It persists: message it again with background_send. " +
        "Stopping your own run does not stop it; use background_stop. " +
        `At most ${MAX_BACKGROUND_AGENTS} exist per conversation. Use subagent_run instead when you need the answer now.`,
      args: { name, message, preset: opt(str(PRESET_ARG)) },
      run: async (args, caller) => {
        const task = agentTask(caller, "background_spawn");
        const { api, context } = task;
        const instructions = `You are the background subagent "${args.name}" of the factory. Do each delegated task with the tools you have and return a concise final answer. You cannot delegate further and you cannot change the factory's configuration.`;
        const conversationId = await api.commit(async (tx) => {
          const state = await tx.doc(Subagents, api.conversationId);
          if (Object.hasOwn(state.agents, args.name)) throw new Error(`${args.name} already exists; use background_send`);
          if (Object.keys(state.agents).length >= MAX_BACKGROUND_AGENTS) throw new Error(`already ${MAX_BACKGROUND_AGENTS} subagents; reuse one with background_send`);
          const spawn = await spawnAnchorOnLead(tx, api.conversationId, api.callId);
          const anchor = await tx.createTask(Anchor, null, background);
          const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
          await effective.configureChild(tx, child.id, api.registry, instructions, args.preset);
          await registerAgentRoot(tx, child.id, api.conversationId, api.callId, args.name, spawn);
          state.agents[args.name] = { conversationId: child.id, reported: [] };
          await tx.createTask(Reporter, { name: args.name, conversationId: child.id, message: args.message, followUp: false }, background);
          return child.id;
        }, context);
        await show(task, args.name, conversationId);
        return `Started ${args.name}.`;
      },
    }),
    operation({
      name: "background_send",
      description: "Send a background subagent another message. It steers the work in progress; followUp: true queues it after the current answer instead.",
      args: { name, message, followUp: opt(bool()) },
      run: async (args, caller) => {
        const task = agentTask(caller, "background_send");
        const { conversationId } = await named(task, args.name);
        await task.api.commit((tx) => tx.createTask(Reporter, { name: args.name, conversationId, message: args.message, followUp: args.followUp === true }, background), task.context);
        await show(task, args.name, conversationId);
        return `Sent to ${args.name}.`;
      },
    }),
    operation({
      name: "background_stop",
      description: "Abort a background subagent's current answer and tools and drop its queued messages. It stays usable.",
      args: { name },
      run: async (args, caller) => {
        const task = agentTask(caller, "background_stop");
        const { conversationId } = await named(task, args.name);
        await (await task.api.conversation(conversationId, task.context))!.abort(task.context);
        await show(task, args.name, conversationId);
        return `Stopped ${args.name}.`;
      },
    }),
    operation({
      name: "background_status",
      description: "Report whether a background subagent is working or idle; every one of them when name is omitted.",
      args: { name: opt(name) },
      run: async (args, caller) => {
        const task = agentTask(caller, "background_status");
        const all = args.name === undefined ? await subagents(task) : { [args.name]: await named(task, args.name) };
        const lines: string[] = [];
        for (const [each, { conversationId }] of Object.entries(all)) {
          const busy = (await task.api.snapshot(LiveDoc, conversationId, task.context))?.run !== undefined;
          lines.push(`${each}: ${busy ? "working" : "idle"}`);
        }
        return lines.length === 0 ? "No subagents." : lines.join("\n");
      },
    }),
  ];
}
