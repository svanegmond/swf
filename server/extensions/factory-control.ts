import { LiveDoc } from "@earendil-works/pi-durable";
import { context, type Factory } from "../factory.ts";
import { sinceMs, usageReport } from "../traces.ts";
import { reloadOperation } from "./reload.ts";
import { getSkillsLibrary } from "../skills.ts";
import type { SnippetsService } from "../snippets.ts";
import type { TasksService } from "../tasks.ts";
import { arr, bool, int, num, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import { operation, seatOf, type Operation, type Operations } from "../operations.ts";
import { MARK_MAX_PILLS, MARK_MAX_TEXT, MARK_TONES, markIsLive, type BarMark } from "../../shared/bar-marks.ts";
import type { AgentSurfacePush, FocusPushSelection } from "../../shared/protocol.ts";
import { surfaceOperation } from "./agent-surface.ts";
import type { PagesService } from "../pages.ts";
import type { PromptsService } from "../prompts.ts";
import { conversationOwner } from "../team.ts";
import { DOMAINS, type ConfigStore } from "../config.ts";
import { applyConfig, CONFIG_KEY } from "../config-ops.ts";
import type { ContextService } from "../context.ts";
import type { SettingsWatcher } from "../settings-watcher.ts";

type ControlDeps = {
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

function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(job: () => Promise<T>): Promise<T> {
      const result = tail.then(job);
      tail = result.catch(() => undefined);
      return result;
    },
  };
}

export function factoryControlOperations(deps: ControlDeps): Operation[] {
  const domain = oneOf(DOMAINS, { description: "settings, cron, or ui: .swf/settings.json, cron.json, ui.json" });
  const key = opt(CONFIG_KEY);
  const written = (args: { key?: string }, result: { value?: unknown }) => ({ ok: true, key: args.key, value: result.value });
  const skills = () => getSkillsLibrary(deps.factory.effective.settings.skillsDir);
  const conv = opt(num({ description: "Conversation id (a fork, aside or team member); defaults to the calling conversation, or root in the browser" }));
  // bar_mark reads marks, then writes them all back: one at a time, or concurrent calls lose each other's marks
  const markWrites = serial();
  return [
    operation({
      name: "config_get",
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
      name: "bar_mark",
      description: `Mark a top-bar pill (id: its ui.nav label): tone dot, count badge, up to ${MARK_MAX_PILLS} sub-pills. None given clears it; ttlSeconds expires it.`,
      args: {
        id: str({ minLength: 1 }),
        tone: opt(oneOf(MARK_TONES)),
        count: opt(int({ minimum: 0 })),
        pills: opt(arr(obj({ text: str({ minLength: 1, maxLength: MARK_MAX_TEXT }), tone: opt(oneOf(MARK_TONES)) }), { maxItems: MARK_MAX_PILLS })),
        ttlSeconds: opt(int({ minimum: 1 })),
      },
      run: (args) => markWrites.run(async () => {
        const mark: BarMark = {
          ...(args.tone !== undefined ? { tone: args.tone } : {}),
          ...(args.count !== undefined ? { count: args.count } : {}),
          ...(args.pills !== undefined && args.pills.length > 0 ? { pills: args.pills } : {}),
          ...(args.ttlSeconds !== undefined ? { until: Date.now() + args.ttlSeconds * 1000 } : {}),
        };
        const now = Date.now();
        const marks = ((await applyConfig(deps, "ui", "get", "marks")).value ?? {}) as Record<string, BarMark>;
        const nav = ((await applyConfig(deps, "ui", "get", "nav")).value ?? []) as { label: string }[];
        // a stale mark (its pill gone from ui.nav) can still be cleared; a new one needs a pill to show on
        if (!nav.some((item) => item.label === args.id) && !(args.id in marks)) {
          throw new Error(`no top-bar pill "${args.id}": id is a ui.nav label (${nav.map((item) => item.label).join(", ") || "none configured"})`);
        }
        // expired marks go with every write, so a dead writer's mark does not outlive the next one
        const next = Object.fromEntries(Object.entries(marks).filter(([id, each]) => id !== args.id && markIsLive(each, now)));
        const shown = markIsLive(mark, now);
        if (shown) next[args.id] = mark;
        if (Object.keys(next).length > 0) await applyConfig(deps, "ui", "set", "marks", next);
        else if (Object.keys(marks).length > 0) await applyConfig(deps, "ui", "delete", "marks");
        return { ok: true, id: args.id, mark: shown ? mark : null };
      }),
    }),
    operation({
      name: "config_delete",
      destructive: true,
      description: "Remove one key from the factory's configuration. The change is applied before this call returns.",
      args: { domain, key },
      run: async (args) => written(args, await applyConfig(deps, args.domain, "delete", args.key)),
    }),
    operation({
      name: "config_describe",
      description: "List a configuration domain's keys with their types and meanings. key filters by prefix.",
      args: { domain, key },
      run: async (args) => (await applyConfig(deps, args.domain, "describe", args.key)).value,
    }),
    operation({
      name: "tasks_list",
      description: "List the factory's live durable tasks: the cron scheduler, running model runs and tool calls, subagents, and compactions. Shows status, owner, what each waits on and when sleepers wake.",
      replay: "safe",
      args: {},
      run: () => deps.tasks.list(),
    }),
    operation({
      name: "inbox_list",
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
      description: "List prompt snippets: inline sections in the agent's SYSTEM_PROMPT.md and files in .swf/snippets/, the same union compose uses.",
      args: { handle: opt(str({ description: "Team agent handle; defaults to Lead in the browser" })) },
      run: async (args, task) => {
        let handle = args.handle;
        if (!handle) {
          if (task && typeof task.api.snapshot === "function") {
            const own = await conversationOwner(seatOf(task), task.api, deps.factory.effective.settings, task.context);
            if (!own) throw new Error("handle is required outside a team agent's conversation");
            handle = own.agent.handle;
          } else handle = "lead";
        }
        return deps.prompts.listSnippets(handle);
      },
    }),
    operation({ name: "snippets_get", description: "Read one prompt snippet file.", args: { name: str() }, run: (args) => deps.snippets.get(args.name) }),
    operation({
      name: "snippets_set",
      description: "Create or replace a prompt snippet: a named piece of system prompt. Switch one on or off with config_set settings snippets.<name>. A change applies from the next request.",
      args: { name: str(), text: str() },
      run: (args) => deps.snippets.set(args.name, args.text),
    }),
    operation({ name: "snippets_delete", description: "Delete a prompt snippet file.", args: { name: str() }, run: (args) => deps.snippets.delete(args.name) }),
    operation({
      name: "skills_list",
      description: "List the skills library: name, when to use it, and size. Check it before unfamiliar work. Pin one (full text, every request) with config_set settings pinnedSkills; the human types /name.",
      args: {},
      run: () => skills().list(),
    }),
    operation({ name: "skills_read", description: "Read one skill's SKILL.md from the skills library, frontmatter included.", args: { name: str() }, run: (args) => skills().read(args.name) }),
    operation({
      name: "operations_list",
      description: "List every operation (each is an agent tool and a browser method by the same name): name, extension, whether its extension is on, and description. With name, one operation and its argument schema.",
      args: { name: opt(str({ description: "One operation's name" })) },
      run: (args) => deps.operations.describe(args.name),
    }),
    operation({
      name: "traces_report",
      description: "Report usage and cost per model and per tool (tokens in/out, cache reads and writes, cache hit rate, dollars), from the harness's usage accounting: the whole factory, unless conv or since narrows it.",
      args: {
        conv: opt(num({ description: "Only this conversation and the conversations it owns (subagents, helpers)" })),
        since: opt(union([num(), str()], { description: "Only spend at or after this time: epoch milliseconds or an ISO 8601 date" })),
      },
      run: (args) => usageReport(deps.factory, { ...(args.conv !== undefined ? { conv: args.conv } : {}), ...(args.since !== undefined ? { since: sinceMs(args.since) } : {}) }),
    }),
    operation({
      name: "context_info",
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
      destructive: true,
      description:
        "Start a new session: the model's context is reset and starts from your non-blank handoff note. By default your run continues immediately in the fresh context; set idle true (alone in its turn) to stay idle until the next message without an extra LLM turn. Write the note for yourself: what you are doing, what is done, what to do next. Page contents, settings and files are not affected. It resets the calling conversation only; Lead uses team_reset to reset a team member or Lead bare.",
      args: {
        handoff: opt(str({ description: "What the fresh context needs to know to carry on. You must give one." })),
        idle: opt(bool({ description: "When true (alone in its turn), reset the session and seed the handoff without triggering an immediate follow-up LLM turn; the conversation stays idle until the next real message." })),
      },
      run: async (args, task) => {
        // An admin call has no conversation of its own: it resets Lead, as team_reset does for Lead bare.
        if (!task) {
          if (args.handoff !== undefined && !args.handoff.trim()) throw new Error("handoff must not be blank");
          await deps.factory.root.reset(args.handoff?.trim() || undefined, context);
          return { ok: true, reset: "lead" };
        }
        // handoff resets context atomically at the tool boundary; terminate: true ends the run cleanly without a follow-up turn
        if (args.handoff === undefined) {
          throw new Error("session_new needs handoff");
        } else if (!args.handoff.trim()) {
          throw new Error("handoff must not be blank");
        } else if (args.idle) {
          const slots = (await task.api.snapshot(LiveDoc, task.api.conversationId, task.context))?.tools?.length ?? 1;
          if (slots > 1) throw new Error("session_new with idle: true must be the sole tool call of its turn");
          task.control({ handoff: args.handoff, terminate: true });
        } else {
          task.control({ handoff: args.handoff });
        }
        return { ok: true };
      },
    }),
    surfaceOperation({ push: deps.pushSurface, pages: deps.pages, pushFocus: deps.pushFocus }),
  ];
}
