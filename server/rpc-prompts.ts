import { bool, opt, str } from "@earendil-works/pi-schema";
import type { Factory } from "./factory.ts";
import { operation, seatOf, type AgentTask, type Operation } from "./operations.ts";
import type { PromptsService } from "./prompts.ts";
import { conversationOwner } from "./team.ts";

export function promptsOperations(prompts: PromptsService, factory: Factory): Operation[] {
  async function handle(explicit: string | undefined, task: AgentTask | undefined, allowBranch = false): Promise<string> {
    const owner = task && (await conversationOwner(seatOf(task), task.api, factory.effective.settings, task.context));
    const agent = owner && (allowBranch || !owner.isBranch) ? owner.agent : undefined;
    if (agent && agent.handle !== "lead") {
      if (explicit && explicit !== agent.handle) throw new Error(`agent ${agent.handle} cannot manage prompts for ${explicit}`);
      return agent.handle;
    }
    if (explicit) return explicit;
    if (!task) return "lead";
    if (!agent) throw new Error("handle is required outside a team agent's conversation");
    return agent.handle;
  }
  return [
    operation({
      name: "prompts_list",
      description: "List an agent's prompt layers. Default is inventory only (names, kinds, paths, char estimates). Pass detail: true for rendered text and raw templates; sizes: true adds tool sizes and request totals.",
      args: { handle: opt(str()), detail: opt(bool()), sizes: opt(bool()) },
      run: async (args, task) => prompts.list(await handle(args.handle, task, true), args.detail === true, args.sizes === true),
    }),
    operation({ name: "prompts_set", description: "Set an editable agent prompt layer. Changes apply on the next request.", args: { handle: opt(str()), name: str(), text: str() }, run: async (args, task) => prompts.set(await handle(args.handle, task, false), args.name, args.text) }),
    operation({ name: "prompts_reset", description: "Reset an editable prompt layer to its shipped text; a charter (system) has none.", args: { handle: opt(str()), name: str() }, run: async (args, task) => prompts.reset(await handle(args.handle, task, false), args.name) }),
  ];
}
