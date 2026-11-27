import { AssistantEntry, defineExtension, type Extension } from "@earendil-works/pi-durable";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { opt, str } from "@earendil-works/pi-schema";
import type { EffectiveSettings } from "../effective-settings.ts";
import { textOf } from "../message-text.ts";
import { registerAgentRoot, spawnAnchorOnLead } from "../agent-roots.ts";
import { agentTask, operation, type Operations } from "../operations.ts";
import { backgroundOperations, backgroundTasks, PRESET_ARG } from "./background.ts";

const SUBAGENT_INSTRUCTIONS =
  "You are a subagent of the factory. Do the delegated task with the tools you have and return a concise final answer. " +
  "You cannot delegate further and you cannot change the factory's configuration.";

export function createSubagentExtension(effective: EffectiveSettings, operations: Operations): Extension {
  const run = operation({
    name: "subagent_run",
    description:
      "Delegate an independent task to a subagent and wait for its answer. For independent tasks, call subagent_run once per task in the same assistant response to run them concurrently; use background_spawn when work should continue while you keep talking. " +
      "The start of task becomes the subagent's label in the operator's Conversations, so lead with a short title. " +
      "For long files, read the rest with the read tool's offset argument when a result is truncated. preset names a model preset (models.presets in settings); omit it for models.subagent, or your own model when that is unset.",
    args: {
      task: str({ description: "What the subagent should do, with all the context it needs" }),
      preset: opt(str(PRESET_ARG)),
    },
    replay: "safe",
    run: async (args, caller) => {
      const { api, context } = agentTask(caller, "subagent_run");
      const child = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing !== undefined) return existing.id;
        const anchor = await spawnAnchorOnLead(tx, api.conversationId, api.callId);
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        await effective.configureChild(tx, created.id, api.registry, SUBAGENT_INSTRUCTIONS, args.preset);
        await registerAgentRoot(tx, created.id, api.conversationId, api.callId, args.task, anchor);
        return created.id;
      }, context);
      await api.details({ conversationId: child as number }, context);
      const handle = (await api.conversation(child, context))!;
      const request = { type: "input", content: args.task, requestId: `subagent:${api.taskId}` } as const;
      const settled = await (await handle.submit(request, context)).wait(context);
      if (settled.status !== "done" || settled.type !== "input") {
        throw new Error(`Subagent failed: ${settled.status}${settled.reason ? ` (${settled.reason})` : ""}`);
      }
      const answer = (await api.commit((tx) => tx.entry(AssistantEntry, settled.answer), context))?.model?.[0] as AssistantMessage | undefined;
      return textOf(answer);
    },
  });
  return defineExtension({ name: "subagent", tasks: backgroundTasks, tools: operations.add("subagent", [...backgroundOperations(effective), run]) });
}
