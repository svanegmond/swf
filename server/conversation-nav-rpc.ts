import type { ConversationId } from "@earendil-works/pi-durable";
import { bool, int, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import type { BranchArgs } from "../shared/branches.ts";
import { isEmptySubmitWire, parseSubmitWireContent } from "../shared/protocol.ts";
import type { Factory } from "./factory.ts";
import type { BranchService } from "./branches.ts";
import { operation, type Operation } from "./operations.ts";

function branchArgs({ kind, prompt, content: raw }: { kind: BranchArgs["kind"]; prompt?: number; content: unknown }): BranchArgs {
  const content = parseSubmitWireContent(raw);
  if (content === undefined || isEmptySubmitWire(content)) throw new Error("content is empty or invalid");
  if (kind === "edit") {
    if (prompt === undefined) throw new Error("edit needs prompt");
    return { kind, prompt, content };
  }
  if (prompt !== undefined) throw new Error("aside: omit prompt");
  return { kind, content };
}

export function conversationNavOperations(factory: Factory, branches: BranchService): Operation[] {
  return [
    operation({
      name: "conversation_branch",
      description:
        "Start a new conversation to edit a prompt or ask a side question during a live run. The source keeps running. " +
        "For edit, `prompt` is the id of a user prompt (kind pi.user) in the source conversation. Entry ids are global across the factory. " +
        "List the source's entries with entries_list { conv, query: { order: \"ascending\" }, limit } for oldest first; the default order is descending, newest first.",
      args: {
        kind: oneOf(["edit", "aside"], { description: "edit forks before a prompt; aside forks at the live run's start" }),
        conv: opt(int({ minimum: 1, description: "Source conversation id; defaults to the calling conversation (Lead for browser calls)" })),
        prompt: opt(int({ minimum: 1, description: "For edit: the id of a user prompt entry in the source conversation" })),
        content: unknown({ description: "Opening input: text or text with image attachments" }),
      },
      run: (args, task) => {
        const source = args.conv === undefined ? task?.api.conversationId ?? factory.root.id : args.conv as ConversationId;
        return branches.branch(branchArgs(args), source);
      },
    }),
    operation({
      name: "conversation_branches",
      access: "read",
      description:
        "Report the conversation tree: Lead and each team member root, then each helper conversation as its own root (labeled with its background_spawn name or the start of its subagent_run task, with the conversation that spawned it), each with its branches.",
      args: {
        showArchived: opt(bool({ description: "Include archived branches and helper roots in the tree." })),
      },
      run: (args) => branches.tree(args.showArchived === true),
    }),
    operation({
      name: "conversation_archive",
      description: "Archive or unarchive a branch or helper root conversation so it hides from default conversation lists until Show archived.",
      replay: "safe",
      args: {
        conv: int({ minimum: 1, description: "Branch or helper root conversation id." }),
        archived: opt(bool({ description: "True to archive (default), false to unarchive." })),
      },
      run: (args) => branches.archive(args.conv as ConversationId, args.archived ?? true),
    }),
    operation({
      name: "conversation_send",
      description: "Send your result to the branch's immediate source. Supply the exact answer text. The input waits if the source is busy.",
      replay: "safe",
      args: {
        conv: opt(int({ minimum: 1, description: "Branch conversation id. An agent's call defaults to its own conversation; browser calls must pass it." })),
        nonce: opt(str({ pattern: "^[A-Za-z0-9_-]{1,128}$", description: "Reuse to read the same send's receipt without sending again. Required for browser calls; tools default to their invocation id." })),
        answer: str({ pattern: "\\S", description: "Answer text to send; must not be blank" }),
        note: opt(str({ description: "Note to include above the answer" })),
      },
      run: (args, task) => {
        const nonce = args.nonce ?? (task && `~${task.api.taskId}`);
        if (nonce === undefined) throw new Error("conversation_send needs nonce");
        const conv = args.conv === undefined ? task?.api.conversationId ?? factory.root.id : args.conv as ConversationId;
        return branches.send({ ...args, conv, nonce });
      },
    }),
  ];
}
