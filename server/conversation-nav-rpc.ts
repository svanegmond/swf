import { InboxDoc, LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import { bool, int, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import type { BranchArgs } from "../shared/branches.ts";
import { isEmptySubmitWire, parseSubmitWireContent } from "../shared/protocol.ts";
import type { RunFacts } from "../shared/board-status.ts";
import { context, type Factory } from "./factory.ts";
import type { BranchService } from "./branches.ts";
import { operation, seatOf, type Operation } from "./operations.ts";
import { conversationOwner } from "./team.ts";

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
        "List the source's entries with entries_list { conv, order: \"ascending\" } for oldest first; the default order is newest first.",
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
      name: "conversation_rewrite",
      description:
        "Replace a user prompt in a seat's mainline and continue from the replacement. Stops the run, withdraws its queue, and keeps the old conversation as an archived edit branch (`previous`). " +
        "`conv` (default Lead) must be a seat mainline, not yours; only Lead or the operator may call; `prompt` is a pi.user entry id in it. Returns { conv: the seat's new conversation, previous, handle }.",
      destructive: true,
      args: {
        conv: opt(int({ minimum: 1, description: "Seat mainline; default Lead" })),
        prompt: int({ minimum: 1, description: "pi.user entry id to replace" }),
        content: unknown({ description: "Replacement input: a string, {text, attachments?: string[]}, or parts [{type:\"text\",text} | {type:\"image\",data,mimeType}]" }),
      },
      run: async (args, task) => {
        const conv = (args.conv === undefined ? factory.root.id : args.conv) as ConversationId;
        if (task !== undefined) {
          const owner = await conversationOwner(seatOf(task), task.api, factory.effective.settings, task.context);
          if (task.seat !== undefined || owner?.agent.handle !== "lead" || owner.isBranch) throw new Error("only Lead's own conversation (or the operator) may call conversation_rewrite");
          if (task.api.conversationId === conv) throw new Error("a conversation cannot rewrite itself: its run would be stopped by the rewrite");
        }
        const parsed = branchArgs({ kind: "edit", prompt: args.prompt, content: args.content });
        if (parsed.kind !== "edit") throw new Error("unreachable");
        return branches.rewrite({ conv, prompt: parsed.prompt, content: parsed.content }, async (swap) => {
          if (swap.handle === "lead") factory.adoptLead((await factory.harness.conversation(swap.conv as ConversationId, context))!);
          // the fork carries the config of the cutoff; the replacement must run on the seat's current one
          await factory.settings.apply();
        });
      },
    }),
    operation({
      name: "conversation_branches",
      description:
        "Report the conversation tree: Lead and each team member root, then each helper conversation as its own root (labeled with its helper name, with the conversation that spawned it), each with its branches.",
      args: {
        showArchived: opt(bool({ description: "Include archived branches and helper roots in the tree." })),
      },
      run: (args) => branches.tree(args.showArchived === true),
    }),
    operation({
      name: "conversation_run",
      replay: "safe",
      description: "A conversation's run: whether it is busy, why its last run stopped, and how many inputs queue behind it.",
      args: { conv: opt(int({ minimum: 1, description: "Conversation id; defaults to the calling conversation (Lead for browser calls)." })) },
      run: async (args, task): Promise<RunFacts & { conv: number }> => {
        const conv = args.conv === undefined ? task?.api.conversationId ?? factory.root.id : args.conv as ConversationId;
        if (conv !== factory.root.id && !(await factory.harness.conversation(conv, context))) throw new Error(`no conversation ${conv}`);
        const [live, inbox] = await Promise.all([factory.harness.snapshot(LiveDoc, conv, context), factory.harness.snapshot(InboxDoc, conv, context)]);
        return {
          conv: conv as number,
          busy: live?.run !== undefined,
          ...(live?.runFailure === undefined ? {} : { failure: { reason: live.runFailure.reason } }),
          queued: inbox?.items.length ?? 0,
        };
      },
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
