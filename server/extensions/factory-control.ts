import type { ConversationId } from "@earendil-works/pi-durable";
import { context as bgContext, type Factory } from "../factory.ts";
import { usageReport } from "../traces.ts";
import { reloadOperation } from "./reload.ts";
import { getSkillsLibrary } from "../skills.ts";
import type { SnippetsService } from "../snippets.ts";
import type { TasksService } from "../tasks.ts";
import { num, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { operation, type Operation, type Operations } from "../operations.ts";
import type { AgentSurfacePush, FocusPushSelection } from "../../shared/protocol.ts";
import { surfaceOperation } from "./agent-surface.ts";
import type { PagesService } from "../pages.ts";
import type { PromptsService } from "../prompts.ts";
import { conversationOwner } from "../team.ts";
import { DOMAINS, type ConfigStore } from "../config.ts";
import { applyConfig, CONFIG_KEY } from "../config-ops.ts";
import type { ContextService } from "../context.ts";
import type { SettingsWatcher } from "../settings-watcher.ts";

export type ControlDeps = {
  store: ConfigStore;
  settings: SettingsWatcher;
  context: ContextService;
  operations: Operations;
  factory: Factory;
  exit: (code: number) => void;
  snippets: SnippetsService;
  tasks: TasksService;
  pushSurface: (data: AgentSurfacePush) => void;
  pushFocus: (selection: FocusPushSelection) => void;
  pages: PagesService;
  prompts: PromptsService;
};

export function factoryControlOperations(deps: ControlDeps): Operation[] {
  const domain = oneOf(DOMAINS, { description: "settings, cron, themes or ui: .swf/settings.json, cron.json, themes/<name>.json, ui.json" });
  const key = opt(CONFIG_KEY);
  const written = (args: { key?: string }, result: { value?: unknown }) => ({ ok: true, key: args.key, value: result.value });
  const skills = () => getSkillsLibrary(deps.factory.effective.settings.skillsDir);
  const conv = opt(num({ description: "Conversation id (a fork, aside or team member); defaults to the calling conversation, or root in the browser" }));
  return [
    operation({
      name: "config_get",
      access: "read",
      description: "Read one key of the factory's configuration, or the whole document when key is omitted.",
      args: { domain, key },
      run: async (args) => (await applyConfig(deps, args.domain, "get", args.key)).value ?? null,
    }),
    operation({
      name: "config_set",
      description: "Write one key of the factory's configuration. To disable scheduled-job capability, set settings.extensions.cron to false; this is separate from the cron.json jobs list. The change is validated, written atomically, and applied before this call returns.",
      args: { domain, key, value: opt(unknown({ description: "JSON value: a real boolean/number/object, e.g. false, 3, \"high\", {...}" })) },
      run: async (args) => written(args, await applyConfig(deps, args.domain, "set", args.key, args.value)),
    }),
    operation({
      name: "config_delete",
      description: "Remove one key from the factory's configuration. The change is applied before this call returns.",
      args: { domain, key },
      run: async (args) => written(args, await applyConfig(deps, args.domain, "delete", args.key)),
    }),
    operation({
      name: "config_describe",
      access: "read",
      description: "List a configuration domain's keys with their types and meanings. key filters by prefix.",
      args: { domain, key },
      run: async (args) => (await applyConfig(deps, args.domain, "describe", args.key)).value,
    }),
    operation({
      name: "tasks_list",
      access: "read",
      description: "List the factory's live durable tasks: the cron scheduler, running model runs and tool calls, subagents, and compactions. Shows status, owner, what each waits on and when sleepers wake.",
      replay: "safe",
      args: {},
      run: () => deps.tasks.list(),
    }),
    operation({
      name: "inbox_list",
      access: "read",
      description: "List the messages queued for a conversation: steers and follow-ups waiting for its current run.",
      args: { conv },
      run: (args, task) => deps.tasks.inbox(args.conv ?? task?.api.conversationId ?? deps.factory.root.id),
    }),
    operation({
      name: "inbox_withdraw",
      description: "Withdraw a queued message by its id, from the conversation it is queued in, before it is placed.",
      args: { id: num(), conv },
      run: (args, task) => deps.tasks.withdraw(args.id, args.conv ?? task?.api.conversationId ?? deps.factory.root.id),
    }),
    operation({
      name: "snippets_list",
      access: "read",
      description: "List prompt snippets: inline sections in the agent's SYSTEM_PROMPT.md and files in .swf/snippets/, the same union compose uses.",
      args: { handle: opt(str({ description: "Team agent handle; defaults to Lead in the browser" })) },
      run: async (args, task) => {
        let handle = args.handle;
        if (!handle) {
          if (task && typeof task.api.snapshot === "function") {
            const own = await conversationOwner(task.api.conversationId, task.api, deps.factory.effective.settings, task.context);
            if (!own) throw new Error("handle is required outside a team agent's conversation");
            handle = own.agent.handle;
          } else handle = "lead";
        }
        return deps.prompts.listSnippets(handle);
      },
    }),
    operation({ name: "snippets_get", access: "read", description: "Read one prompt snippet file.", args: { name: str() }, run: (args) => deps.snippets.get(args.name) }),
    operation({
      name: "snippets_set",
      description: "Create or replace a prompt snippet: a named piece of system prompt. Switch one on or off with config_set settings snippets.<name>. A change applies from the next request.",
      args: { name: str(), text: str() },
      run: (args) => deps.snippets.set(args.name, args.text),
    }),
    operation({ name: "snippets_delete", description: "Delete a prompt snippet file.", args: { name: str() }, run: (args) => deps.snippets.delete(args.name) }),
    operation({
      name: "skills_list",
      access: "read",
      description: "List the skills library (settings skillsDir, <name>/SKILL.md): name, description and token estimate of each. Pin one into the system prompt with config_set settings pinnedSkills; the human invokes one by typing /name in the composer.",
      args: {},
      run: () => skills().list(),
    }),
    operation({ name: "skills_read", access: "read", description: "Read one skill's SKILL.md from the skills library, frontmatter included.", args: { name: str() }, run: (args) => skills().read(args.name) }),
    operation({
      name: "traces_report",
      access: "read",
      description: "Report this session's usage and cost per model and per tool (tokens in/out, cache reads and writes, cache hit rate, dollars), straight from the harness's usage accounting.",
      args: {},
      run: () => usageReport(deps.factory),
    }),
    operation({
      name: "context_info",
      access: "read",
      description: "Report context usage: tokens in context, the model's context window, percent, compaction thresholds.",
      args: { conv },
      run: (args, task) => deps.context.info(args.conv ?? task?.api.conversationId),
    }),
    operation({
      name: "context_compact",
      description: "Start a manual compaction. The summary is placed at the next turn boundary.",
      args: { instructions: opt(str({ description: "What the summary should preserve" })), conv },
      run: (args, task) => deps.context.compact(args.instructions, args.conv ?? task?.api.conversationId),
    }),
    reloadOperation({
      sentinelFile: deps.factory.paths.reloadSentinel,
      buildErrorLog: deps.factory.paths.buildErrorLog,
      exit: deps.exit,
      harness: { workspace: deps.factory.paths.workspace, operations: deps.operations, installed: () => deps.factory.registry.snapshot().installed() },
    }),
    operation({
      name: "session_new",
      description:
        "Start a new session: the model's context is reset and your run continues in the fresh context, starting from your handoff note. Write the note for yourself: what you are doing, what is done, what to do next. Page contents, settings and files are not affected. Agent calls always reset the calling conversation (conv is browser-only; Lead uses team_reset to reset a team member or to reset itself into idle without a handoff).",
      args: { handoff: opt(str({ description: "What the fresh context needs to know to carry on. You must give one." })), conv },
      run: async (args, task) => {
        // a reset queued from inside a run ends that run; only the handoff control continues it in the fresh context
        if (!task) {
          const targetId = (args.conv as ConversationId | undefined) ?? deps.factory.root.id;
          const target = targetId === deps.factory.root.id ? deps.factory.root : await deps.factory.harness.conversation(targetId, bgContext);
          if (!target) throw new Error(`no conversation ${targetId}`);
          await target.reset(args.handoff, bgContext);
        } else if (args.conv !== undefined && args.conv !== task.api.conversationId) {
          throw new Error("session_new resets only your own conversation; Lead uses team_reset to reset a team member");
        } else if (args.handoff === undefined) throw new Error("session_new needs handoff");
        else task.control({ handoff: args.handoff });
        return { ok: true };
      },
    }),
    surfaceOperation({ push: deps.pushSurface, pages: deps.pages, pushFocus: deps.pushFocus }),
  ];
}
