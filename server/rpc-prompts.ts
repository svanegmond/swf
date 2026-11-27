import { bool, opt, str } from "@earendil-works/pi-schema";
import type { Factory } from "./factory.ts";
import { operation, type AgentTask, type Operation } from "./operations.ts";
import type { PromptsService } from "./prompts.ts";
import { conversationAgent, conversationOwner } from "./team.ts";

export function promptsOperations(prompts: PromptsService, factory: Factory): Operation[] {
  async function handle(explicit: string | undefined, task: AgentTask | undefined, allowBranch = false): Promise<string> {
    if (explicit) return explicit;
    if (!task) return "lead";
    const own = allowBranch
      ? (await conversationOwner(task.api.conversationId, task.api, factory.effective.settings, task.context))?.agent
      : await conversationAgent(task.api.conversationId, task.api, factory.effective.settings, task.context);
    if (!own) throw new Error("handle is required outside a team agent's conversation");
    return own.handle;
  }
  return [
    operation({
      name: "prompts_list",
      access: "read",
      description: "List an agent's prompt layers. Default is inventory only (names, kinds, paths, char estimates). Pass detail: true for rendered text and raw templates.",
      args: { handle: opt(str()), detail: opt(bool()) },
      run: async (args, task) => prompts.list(await handle(args.handle, task, true), args.detail === true),
    }),
    operation({ name: "prompts_set", description: "Set an editable agent prompt layer. Changes apply on the next request.", args: { handle: opt(str()), name: str(), text: str() }, run: async (args, task) => prompts.set(await handle(args.handle, task), args.name, args.text) }),
    operation({ name: "prompts_reset", description: "Reset an editable agent prompt layer to its shipped text.", args: { handle: opt(str()), name: str() }, run: async (args, task) => prompts.reset(await handle(args.handle, task), args.name) }),
  ];
}
