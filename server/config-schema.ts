import { arr, bool, int, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { PRESET_SLUG_PATTERN } from "../shared/preset-slug.ts";
import { KNOWN_EFFORTS } from "../shared/reasoning-effort.ts";
import { TOGGLEABLE_EXTENSIONS } from "../shared/tool-presets.ts";
import { AFTER_FAILED_RUN, BAR_LANES, BAR_PIECE_IDS, HOTKEY_ACTION_IDS, SIDEBAR_MODE_IDS } from "../shared/ui-ids.ts";
import { DEFAULT_OPENROUTER_MODEL } from "./models.ts";

// Browser use shells out to Docker, so it starts disabled.
export const DEFAULT_EXTENSIONS: Record<string, boolean> = {
  ...Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, true])),
  "browser-use": false,
};

function modelConfigSchema(description: string) {
  return obj(
    {
      ref: str({ description: "Provider/model ref, e.g. openrouter/anthropic/claude-sonnet-4.5." }),
      reasoningEffort: oneOf(KNOWN_EFFORTS, {
        description: "Reasoning effort: none, minimal, low, medium, high, xhigh, or max.",
      }),
    },
    { description },
  );
}

export const QUEUE_MODES = ["all", "one-at-a-time"] as const;

export const SettingsSchema = obj(
  {
    models: obj(
      {
        active: modelConfigSchema("The root agent's model config."),
        chat: opt(modelConfigSchema("Lead's chat model when a preset is applied to active. Unset means the same as active.")),
        activePreset: opt(
          str({
            pattern: PRESET_SLUG_PATTERN.source,
            description: "Preset slug applied to active. Unset means the chat baseline, not a preset.",
          }),
        ),
        presets: arr(
          obj(
            {
              slug: str({ pattern: PRESET_SLUG_PATTERN.source, description: "Stable kebab-case preset name." }),
              config: modelConfigSchema("Model config applied when the preset is chosen."),
            },
            { description: "One named model preset." },
          ),
          { description: "Saved model configs, chosen by slug." },
        ),
        subagent: opt(
          str({
            pattern: PRESET_SLUG_PATTERN.source,
            description: "Preset slug subagents and background agents run on unless a call names another. Unset means the root's active config.",
          }),
        ),
      },
      { description: "The root agent's active model config, saved presets, and the subagent default." },
    ),
    team: obj({
      operator: opt(str({ minLength: 1, description: 'Operator display name. Defaults to "Operator".' })),
      members: map(obj({
        name: str({ minLength: 1, description: "Member display name." }),
        role: str({ minLength: 1, pattern: "^[^\\r\\n]+$", description: "Member's one-line job title and lane." }),
        accent: opt(str({ pattern: "^#[0-9a-fA-F]{6}$", description: "Member accent as #rrggbb. Unset uses the theme slot in roster order." })),
        preset: opt(str({ pattern: PRESET_SLUG_PATTERN.source, description: "Model preset slug from models.presets. Unset uses models.active." })),
      }, { description: "One long-lived member's settings. Deleting its handle retires it without deleting its conversation." }), { description: "Members keyed by stable handle matching ^[a-z][a-z0-9-]{0,23}$, excluding lead, all and operator. Key order is roster order." }),
      circuitBreaker: opt(obj({
        pairMaxPosts: opt(int({ minimum: 2, description: "Max agent posts between the same two agents in pairWindowMinutes before pausing wakes. Defaults to 8." })),
        pairWindowMinutes: opt(int({ minimum: 1, description: "Rolling window in minutes for the pairwise ping-pong check. Defaults to 5." })),
        roomMaxPosts: opt(int({ minimum: 2, description: "Max agent posts in one room in roomWindowMinutes before pausing wakes. Defaults to 25." })),
        roomWindowMinutes: opt(int({ minimum: 1, description: "Rolling window in minutes for the room-wide burst check. Defaults to 10." })),
      }, { description: "Room circuit breaker limits that pause agent-to-agent wakes on ping-pong loops or burst storms until the operator posts." })),
    }, { description: "The factory's roster beside Lead, who uses the root conversation. Defaults to an empty roster." }),
    maxTurns: int({ minimum: 1, description: "Maximum agent turns per run before the harness stops the loop." }),
    cwd: opt(str({ pattern: "^/", description: "Absolute directory the agent's relative paths and shell commands start in. Unset means the workspace (SWF_ROOT)." })),
    extensions: map(bool(), { description: `Per harness extension, true enables it and false removes its tools (factory is always on). Cron is the scheduled-job capability; an empty cron.json jobs list does not disable it. Set settings.extensions.cron to false to disable that capability. Known names: ${Object.keys(DEFAULT_EXTENSIONS).join(", ")}.` }),
    skillsDir: str({ description: "Directory of the skills library: <name>/SKILL.md with name and description in YAML frontmatter, read in place. A leading ~/ is the home directory." }),
    pinnedSkills: arr(str({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$", description: "A skill name from skillsDir." }), { description: "Skills whose full text joins the system prompt on every request, in name order. A name with no installed skill is skipped." }),
    snippets: map(bool(), { description: "Per prompt snippet file in .swf/snippets/, true merges it into the system prompt." }),
    compaction: obj(
      {
        enabled: bool({ description: "Whether automatic context compaction runs when usage crosses the reserve threshold." }),
        reserveTokens: int({ minimum: 1, description: "Tokens kept free at the top of the window before compaction triggers." }),
        keepRecentTokens: int({ minimum: 1, description: "Recent transcript tokens preserved verbatim in a compaction summary." }),
        backgroundTokens: int({ minimum: 0, description: "Lead below the reserve where background compaction may start early (0 disables)." }),
      },
      { description: "Automatic summarization when context fills." },
    ),
    afterFailedRun: oneOf(AFTER_FAILED_RUN, { description: "Queued follow-ups after a failed run: keep, continue, or withdraw." }),
    followUpMode: opt(oneOf(QUEUE_MODES, { description: 'How queued follow-up submissions drain at turn start: "all" (default, drains every queued item together in arrival order) or "one-at-a-time".' })),
    extensionSettings: opt(
      map(unknown(), {
        description:
          "Per harness extension, optional settings validated against that extension's declared schema when loaded; keys for extensions that are off or removed are kept but not validated.",
      }),
    ),
  },
  {
    description:
      "Harness settings in .swf/settings.json. Keys are dotted paths as config_set takes them.",
  },
);
export type Settings = Static<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  models: {
    // Local default: Nemotron 3 Ultra free on OpenRouter.
    active: { ref: `openrouter/${DEFAULT_OPENROUTER_MODEL}`, reasoningEffort: "none" },
    presets: [],
  },
  team: { members: {} },
  maxTurns: 60,
  extensions: DEFAULT_EXTENSIONS,
  skillsDir: "~/src/skills/skills",
  pinnedSkills: [],
  snippets: {},
  compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
  afterFailedRun: "keep",
};

export const CronJobSchema = obj(
  {
    prompt: str({ minLength: 1, description: "Text submitted to the agent when the job fires; may use {{NOW}}, {{SLOT}}, {{SINCE}}, {{JOB}}, {{PRECONDITION}}, and {{NAME}} from vars." }),
    every: opt(str({ pattern: "^[0-9]+(s|m|h|d)$", description: "Relative interval such as 5m or 1h (exactly one schedule field required)." })),
    at: opt(str({ description: "One-shot or first fire at an ISO-8601 time (exactly one schedule field required)." })),
    cron: opt(str({ description: "Standard five-field cron expression (exactly one schedule field required)." })),
    enabled: opt(bool({ description: "When false, the job stays on disk but does not schedule (defaults to true)." })),
    anchor: opt(num({ description: "Epoch ms when the job was created; anchors relative every intervals (set automatically on create)." })),
    precondition: opt(str({ minLength: 1, description: "Shell command run in the workspace before each fire; exit 0 sends the prompt (stdout becomes {{PRECONDITION}}), any other exit skips the run." })),
    vars: opt(map(str(), { description: "Values for {{NAME}} placeholders in the prompt besides the built-in placeholders." })),
    runAs: opt(str({ description: "Handle of the agent the job runs as, lead or a team member. runAs: lead puts every fire into Lead's own conversation (after any live turn). Without runAs: each run is a new conversation on the subagent preset, not listed in Lead; it reaches Lead only when the child calls cron_report, or when the run fails without being aborted." })),
  },
  { description: "One cron job's schedule, prompt, and optional precondition." },
);
export const CronSchema = obj(
  { jobs: map(CronJobSchema, { description: "Named cron jobs keyed by job name (letters, digits, - or _)." }) },
  {
    description:
      "Scheduled agent jobs in .swf/cron.json. runAs: lead puts every fire into Lead's chat; without runAs each run is a new subagent conversation that reaches Lead only via cron_report or a non-abort failure. The key is a job name or jobs.<name>.<field>; cron_run starts a run now and ignores its precondition.",
  },
);
export type CronJob = Static<typeof CronJobSchema>;
export type CronFile = Static<typeof CronSchema>;

export const ThemeSchema = obj(
  {
    vars: map(str(), { description: "CSS custom properties such as --bg and --accent for the active theme." }),
    description: opt(str({ description: "Short human label for this theme in the Settings picker." })),
  },
  { description: "One theme under .swf/themes/<name>.json. Activate it with ui.json theme set to the file name (without .json)." },
);
export type Theme = Static<typeof ThemeSchema>;

export const UiSchema = obj(
  {
    theme: str({ minLength: 1, description: "Name of the active theme file in .swf/themes/ (without .json)." }),
    title: str({ description: "Factory title shown in the top bar." }),
    nav: arr(
      obj(
        {
          label: str({ minLength: 1, description: "Button label in the top bar." }),
          page: str({
            minLength: 1,
            description:
              "Workspace-relative path opened when the shortcut is clicked (usually pages/…).",
          }),
        },
        { description: "One top-bar shortcut to a workspace file." },
      ),
      { description: "Top-bar file shortcuts (array of {label, page})." },
    ),
    panels: obj(
      {
        lists: bool({ description: "Show the left lists panel." }),
        focus: bool({ description: "Show the center focus panel." }),
        agent: bool({ description: "Show the agent panel." }),
      },
      { description: "Which layout panels are visible." },
    ),
    bars: opt(
      obj(
        Object.fromEntries(BAR_LANES.map((lane) => [lane, opt(arr(oneOf(BAR_PIECE_IDS), { description: `Ordered piece ids for the ${lane} bar.` }))])),
        {
          description: "What sits in each bar lane, in order; absent lanes use client defaults.",
        },
      ),
    ),
    hotkeys: opt(
      obj(Object.fromEntries(HOTKEY_ACTION_IDS.map((id) => [id, opt(str({ description: `Key combo for ${id}, e.g. "[". Absent: the client default.` }))])), {
        description: "Rebound keys by action id; absent actions use client defaults.",
      }),
    ),
    showCronRuns: opt(bool({ description: "When true, show cron runs skipped by a failed precondition in the transcript (one line per streak)." })),
    sidebar: opt(
      obj(
        {
          modes: opt(arr(oneOf(SIDEBAR_MODE_IDS), { minItems: 1, description: "Sidebar modes offered in the heading picker (subset of pages, files, changed)." })),
          default: opt(oneOf(SIDEBAR_MODE_IDS, { description: "Sidebar mode selected when the UI loads." })),
        },
        { description: "Left sidebar heading picker configuration." },
      ),
    ),
    cast: opt(arr(str(), { description: "Pinned in the top bar." })),
  },
  { description: "Layout and chrome in .swf/ui.json. Keys are dotted paths; theme picks which .swf/themes/<name>.json file is active." },
);
export type UiConfig = Static<typeof UiSchema>;

/** The default bars live in the client (client/src/bars.tsx), next to the pieces that fill them, so a new piece and its place in the default layout change together. */
export const DEFAULT_UI: UiConfig = {
  theme: "default",
  title: "Tiny Software Factory",
  nav: [],
  panels: { lists: true, focus: true, agent: true },
  cast: ["conversation-graph"],
};
export const DEFAULT_CRON: CronFile = { jobs: {} };
