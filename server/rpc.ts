import { arr, bool, lit, num, opt, str, union, unknown } from "@earendil-works/pi-schema";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";
import { summarizeEntries } from "./entries-summary.ts";
import { operation, type Operation } from "./operations.ts";
import { CODE_ROOT } from "./paths.ts";
import { swfGoodLag } from "./swf-good.ts";
import { readAndon } from "./andon.ts";
import { readFollowMain } from "./follow-main.ts";

const conv = union([num(), lit("root")], { description: "Conversation id, or \"root\"" });

export function coreOperations(factory: Factory): Operation[] {
  const conversation = async (id: number | "root") => {
    const found = id === "root" ? factory.root : await factory.harness.conversation(id as never, context);
    if (!found) throw new Error(`no conversation ${id}`);
    return found;
  };
  const resolveConv = (id: number | "root" | undefined, taskConv: number | undefined) =>
    id ?? (taskConv as number | undefined) ?? "root";
  return [
    operation({
      name: "entries_list",
      description: "Page through a conversation's transcript entries, as the transcript view loads earlier ones.",
      args: {
        conv: opt(conv),
        minEntryId: opt(num({ description: "Inclusive oldest entry id" })),
        maxEntryId: opt(num({ description: "Inclusive newest entry id" })),
        order: opt(union([lit("ascending"), lit("descending")], { description: "Default descending (newest first)" })),
        limit: opt(num({ description: "Page size; default 50, at most 200" })),
        cursor: opt(unknown({ description: "The next value of the previous page" })),
      },
      run: async (args, task) => {
        const handle = await conversation(resolveConv(args.conv, task?.api.conversationId as number | undefined));
        const query = {
          ...(args.minEntryId !== undefined ? { minEntryId: args.minEntryId } : {}),
          ...(args.maxEntryId !== undefined ? { maxEntryId: args.maxEntryId } : {}),
          ...(args.order !== undefined ? { order: args.order } : {}),
        };
        return handle.entries(query as never, Math.min(args.limit ?? 50, 200), args.cursor as never, context);
      },
    }),
    operation({
      name: "entries_summary",
      description:
        "Compact one-line-per-entry timeline for a conversation (id, at, kind, role, toolName, isError, bytes, preview, childConvId/taskId). " +
        "Filters: kinds, toolName, errorsOnly, search, minEntryId, maxEntryId, order, limit (default 50). " +
        "Default conv is the calling conversation, or root. For one full entry use entries_list with minEntryId=maxEntryId=id and limit 1.",
      args: {
        conv: opt(conv),
        kinds: opt(arr(str({ description: "Entry kind, such as pi.tool-result" }), { description: "Keep only these kinds" })),
        toolName: opt(str({ description: "Keep only rows whose toolName equals this" })),
        errorsOnly: opt(bool({ description: "Keep only tool results with isError" })),
        search: opt(str({ description: "Case-insensitive substring match on the entry's whole text (message text, full tool-call arguments, a room post as `id author: text`), kind, role or tool name; not limited to the preview" })),
        minEntryId: opt(num({ description: "Inclusive oldest entry id" })),
        maxEntryId: opt(num({ description: "Inclusive newest entry id" })),
        order: opt(union([lit("ascending"), lit("descending")], { description: "Scan order; default descending (newest first)" })),
        limit: opt(num({ description: "Max rows to return; default 50, at most 200" })),
        cursor: opt(unknown({ description: "The next value of the previous page" })),
      },
      run: async (args, task) => {
        const handle = await conversation(resolveConv(args.conv, task?.api.conversationId as number | undefined));
        return summarizeEntries(
          (query, limit, cursor) => handle.entries(query, limit, cursor, context),
          args,
        );
      },
    }),
    operation({
      name: "agent_get",
      description: "Report a conversation's resolved agent: model, thinking level, extensions, and every tool grouped by extension. Root unless conv names another.",
      args: { conv: opt(conv) },
      run: async (args) => {
        const agent = await (await conversation(args.conv ?? "root")).agent(context);
        const offered = new Set(agent.tools.map((tool) => tool.name));
        return {
          model: agent.model ?? null,
          thinkingLevel: agent.thinkingLevel,
          maxTurns: agent.maxTurns ?? null,
          cwd: agent.cwd ?? null,
          extensions: agent.extensions.map((extension) => ({
            name: extension.name,
            tools: (extension.tools ?? []).map((tool) => tool.name).filter((name) => offered.has(name)),
            toolInfo: (extension.tools ?? []).filter((tool) => offered.has(tool.name)).map((tool) => ({ name: tool.name, description: tool.description })),
          })),
          tools: agent.tools.map((tool) => tool.name),
        };
      },
    }),
    operation({
      name: "factory_status",
      description:
        "Report the running factory: root conversation id, boot time, configured providers, configuration problems, " +
        "running source revision, recent harness fault reports, and how far the code is ahead of the last known-good commit.",
      args: {},
      run: () => ({
        rootId: factory.root.id,
        bootedAt: factory.bootedAt,
        providers: factory.providers,
        settingsError: factory.settings.lastError ?? factory.store.problems.settings,
        problems: factory.store.problems,
        swfGood: swfGoodLag(CODE_ROOT) ?? null,
        revision: factory.revision,
        recentReports: factory.recentReports.list(),
        followMain: factory.effective.settings.followMain ? readFollowMain(factory.paths.followMainState) : null,
        andon: readAndon(factory.paths.andonState),
      }),
    }),
  ];
}
