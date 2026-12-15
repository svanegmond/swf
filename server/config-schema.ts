import { arr, bool, int, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { AFTER_FAILED_RUN } from "../shared/after-failed-run.ts";
import { QUEUE_MODES } from "../shared/queue-modes.ts";
import { MARK_MAX_PILLS, MARK_MAX_TEXT, MARK_TONES } from "../shared/bar-marks.ts";
import { PRESET_SLUG_PATTERN } from "../shared/preset-slug.ts";
import { KNOWN_EFFORTS } from "../shared/reasoning-effort.ts";
import { TOGGLEABLE_EXTENSIONS } from "../shared/tool-presets.ts";
import { THEME_IDS } from "../shared/themes.ts";
import { TYPEFACE_IDS } from "../shared/typefaces.ts";
import { BAR_LANES, BAR_PIECE_IDS, HOTKEY_ACTION_IDS, SIDEBAR_MODE_IDS } from "../shared/ui-ids.ts";
import { DEFAULT_OPENROUTER_MODEL } from "./models.ts";

// browser-use shells out to Docker and ships off. It is not a tool preset.
const DEFAULT_EXTENSIONS: Record<string, boolean> = {
  ...Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, true])),
  "browser-use": false,
};

const EFFORT_DESCRIPTION = "Reasoning effort: none, minimal, low, medium, high, xhigh, or max.";

/** A seat's model fields, the same for Lead (`team.lead`) and each member. */
function seatModelFields(who: string) {
  return {
    preset: opt(str({ pattern: PRESET_SLUG_PATTERN.source, description: `Preset slug from models.presets ${who} runs on. Unset uses the first preset.` })),
    reasoningEffort: opt(oneOf(KNOWN_EFFORTS, { description: `Reasoning effort ${who} runs at, overriding the preset's. Unset uses the preset's.` })),
    helpers: opt(str({ pattern: PRESET_SLUG_PATTERN.source, description: `Preset slug ${who}'s helpers run on unless helper_start names another. Unset uses ${who}'s preset.` })),
  };
}

export const SettingsSchema = obj(
  {
    models: obj(
      {
        presets: arr(
          obj(
            {
              slug: str({ pattern: PRESET_SLUG_PATTERN.source, description: "Stable kebab-case preset name." }),
              ref: str({ description: "Provider/model ref, e.g. openrouter/anthropic/claude-sonnet-4.5." }),
              reasoningEffort: oneOf(KNOWN_EFFORTS, { description: EFFORT_DESCRIPTION }),
            },
            { description: "One named model config." },
          ),
          { minItems: 1, description: "Named model configs, in order; the first is the default of a seat that names none. Seats (team.lead, team.members.<handle>) choose one by slug." },
        ),
      },
      { description: "The model presets seats run on." },
    ),
    team: obj({
      operator: opt(str({ minLength: 1, description: 'Operator display name. Defaults to "Operator".' })),
      lead: opt(obj(seatModelFields("Lead"), { description: "Lead's seat: the model it runs on and its helpers'. Cron jobs without runAs run as Lead's helpers." })),
      paused: opt(bool({ description: "When true, suppresses new agent room wakes (posts stay recorded for catch-up on a later wake after unpause) and pauses scheduled cron admissions while letting in-flight runs finish cleanly (maintenance drain)." })),
      members: map(obj({
        name: str({ minLength: 1, description: "Member display name." }),
        role: str({ minLength: 1, pattern: "^[^\\r\\n]+$", description: "Member's one-line job title and lane." }),
        accent: opt(str({ pattern: "^#[0-9a-fA-F]{6}$", description: "Member accent as #rrggbb. Unset uses the theme slot in roster order." })),
        ...seatModelFields("the member"),
      }, { description: "One long-lived member's settings. Deleting its handle retires it without deleting its conversation." }), { description: "Members keyed by stable handle matching ^[a-z][a-z0-9-]{0,23}$, excluding lead, all and operator. Key order is roster order." }),
      circuitBreaker: opt(obj({
        pairMaxPosts: opt(int({ minimum: 0, description: "Max agent posts between the same two agents in pairWindowMinutes; the next one is refused back to its author. 0 means no limit. Defaults to 16." })),
        pairWindowMinutes: opt(int({ minimum: 1, description: "Rolling window in minutes for the pairwise ping-pong check. Defaults to 5." })),
        roomMaxPosts: opt(int({ minimum: 0, description: "Max agent posts in one room in roomWindowMinutes; the next one is refused back to its author. 0 means no limit. Defaults to 40." })),
        roomWindowMinutes: opt(int({ minimum: 1, description: "Rolling window in minutes for the room-wide burst check. Defaults to 10." })),
      }, { description: "Room circuit breaker: an agent post over a limit is refused back to its author with the reason, and is not posted. Counts restart when the operator posts." })),
      andon: opt(obj({
        enabled: opt(bool({ description: "False turns the andon off. Defaults to on while the roster has a member." })),
        everySeconds: opt(int({ minimum: 60, description: "Seconds between passes. Defaults to 1800." })),
        workingMinutes: opt(int({ minimum: 1, description: "Minutes a seat's status may say working with no live task and an empty queue before it trips STALE_WORKING. Defaults to 20." })),
        toolCallMinutes: opt(int({ minimum: 1, description: "Minutes one tool call may run before it trips LONG_TOOL_CALL. Defaults to 10." })),
        queueMinutes: opt(int({ minimum: 1, description: "Minutes a seat may have queued inputs and no run before it trips IDLE_WITH_QUEUE. Defaults to 5." })),
        contextTokens: opt(int({ minimum: 1, description: "Context tokens (as context_info counts them) a seat may hold before it trips CONTEXT_OVER_BUDGET. Defaults to 150000." })),
        followMinutes: opt(int({ minimum: 1, description: "Minutes followMain may stand skipped, refused or failed (the followed checkout is not following origin/main) before it trips FOLLOW_MAIN_STUCK. Defaults to 10." })),
        coldRewrites: opt(int({ minimum: 1, description: "Cold cache rewrites (over 20k tokens written, under 20% read back) a seat may cause in the last hour before it trips CACHE_REWRITE. Defaults to 3. Read from the entries table." })),
        padChars: opt(int({ minimum: 1, description: "Characters a seat's pages/<handle>/pad.md may hold before it trips PAD_OVER_SIZE (the seat is asked to trim it). Defaults to 4000, the limit member.md states." })),
        checks: opt(arr(str({ minLength: 1, description: "A shell command run in the working directory (30 s limit)." }), { description: "The factory's own checks. Each prints `andon: green`, or `andon: tripped (N clues)` then `- KIND | subject | detail | next: step` lines, each of which may end with `| seat: handle` (who gets it; Lead when that seat is not on the roster), `| after: Nm` (how long the condition must stand first) and `| idle: seat` or `| idle: all` (only while that seat, or every seat, is idle). Other output trips ANDON_BLIND." })),
      }, { description: "The andon: a check of the team that runs no model while green. Each pass reads status lines, live tasks, queues and context sizes, the factory database and followMain, runs the factory's checks, and posts each seat's clues to that seat in the Team room when its set changes (Lead gets the clues that name no seat). Last pass: .swf/andon.json and factory_status." })),
    }, { description: "The factory's roster beside Lead, who uses the root conversation. Defaults to an empty roster." }),
    tools: obj(
      {
        loaded: arr(str({ minLength: 1, description: "A tool name, or * for every tool." }), { description: "The tools every agent is declared up front, the same list for all of them; * declares every tool. Any other tool stays callable from a shell: `swf ops` lists it and `swf call <name> key=value` runs it. A factory with coding-tools off has no shell and declares every tool. Read when the factory starts, so a change takes a restart." }),
        remove: arr(str({ minLength: 1, description: "A tool name." }), { description: "Tools no agent gets, not even through `swf call`: the operator's own, and the duplicates of the file tools." }),
      },
      { description: "Which tools an agent is declared on every request (the tool list is paid for each time), and which it never gets." },
    ),
    maxTurns: opt(int({ minimum: 1, description: "Opt-in limit on agent turns per run before the harness stops the loop. Unset means no limit: a run ends when it answers, and a seat in a loop is bounded by the andon context budget and the room circuit breaker." })),
    cwd: opt(str({ pattern: "^/", description: "Absolute directory the agent's relative paths and shell commands start in. Unset means the workspace (SWF_ROOT)." })),
    extensions: map(bool(), { description: `Per harness extension, true enables it and false removes its tools (factory is always on). Cron is the scheduled-job capability; an empty cron.json jobs list does not disable it. Set settings.extensions.cron to false to disable that capability. Known names: ${Object.keys(DEFAULT_EXTENSIONS).join(", ")}.` }),
    skillsDir: str({ description: "Directory of installed skills: <name>/SKILL.md with name and description in YAML frontmatter, read in place. Point it at where the library installs (~/.agents/skills), not at the catalog checkout, so seats see only what is installed. A leading ~/ is the home directory." }),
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
    followMain: opt(
      obj(
        {
          remote: opt(str({ minLength: 1, description: "Git remote to follow. Defaults to origin." })),
          branch: opt(str({ minLength: 1, description: "Branch to follow; the checkout must be on it. Defaults to main." })),
          everySeconds: opt(int({ minimum: 15, description: "Seconds between fetches. Defaults to 60." })),
          quietSeconds: opt(int({ minimum: 0, description: "Seconds the remote branch must stay still before the pull, so merges close together cost one restart. Defaults to 120." })),
        },
        {
          description:
            "When set, the server keeps its own checkout on the remote branch (the program tree when that is a git checkout, else the workspace repo, which restarts only for harness_engineering/): it fetches, fast-forwards once the branch has stayed still, runs the factory_reload check and restarts. It leaves alone a checkout on another branch, with changes to tracked files, or with commits the remote lacks; a refused check resets to the previous commit. Last result: .swf/follow-main.json and factory_status.",
        },
      ),
    ),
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
    presets: [{ slug: "default", ref: `openrouter/${DEFAULT_OPENROUTER_MODEL}`, reasoningEffort: "none" }],
  },
  team: { members: {} },
  tools: {
    loaded: ["read", "write", "edit", "bash", "pages_list", "pages_read", "pages_create", "pages_update", "team_send", "team_status", "team_ask", "room_read", "session_new", "context_info", "helper_start", "helper_send", "helper_stop", "prompts_set", "team_members"],
    remove: ["team_answer", "team_seen", "workspace_list", "workspace_read", "workspace_write", "workspace_delete", "workspace_upload", "workspace_git_status", "workspace_git_diff"],
  },
  extensions: DEFAULT_EXTENSIONS,
  skillsDir: "~/.agents/skills",
  pinnedSkills: [],
  snippets: {},
  compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
  afterFailedRun: "keep",
};

export const CronJobSchema = obj(
  {
    prompt: opt(str({ minLength: 1, description: "Text submitted to the agent when the job fires; may use {{NOW}}, {{SLOT}}, {{SINCE}}, {{JOB}}, {{PRECONDITION}}, and {{NAME}} from vars (exactly one of prompt, operation required)." })),
    operation: opt(str({ minLength: 1, description: "Name of an operation the scheduler calls directly when the job fires, with no model turn and no conversation (exactly one of prompt, operation required). Extension switches follow Lead's. A failing call is a failed run and the schedule goes on. After a crash a fire may repeat, so an operation should be safe to run twice." })),
    args: opt(map(unknown(), { description: "Arguments for operation, an object (defaults to none). Only with operation." })),
    every: opt(str({ description: "Relative interval of at least 1s such as 30s, 5m, 2h or 1d (exactly one schedule field required)." })),
    at: opt(str({ description: "One-shot: fires once at an ISO-8601 time, then the job is deleted after a successful scheduled run; a failed, skipped or manual run keeps it (exactly one schedule field required)." })),
    cron: opt(str({ description: "Standard five-field cron expression (exactly one schedule field required)." })),
    enabled: opt(bool({ description: "When false, the job stays on disk but does not schedule (defaults to true)." })),
    anchor: opt(num({ description: "Epoch ms when the job was created; anchors relative every intervals (set automatically on create)." })),
    precondition: opt(str({ minLength: 1, description: "Shell command run in the workspace before each fire; exit 0 sends the prompt (stdout becomes {{PRECONDITION}}), any other exit skips the run." })),
    vars: opt(map(str(), { description: "Values for {{NAME}} placeholders in the prompt besides the built-in placeholders." })),
    runAs: opt(str({ description: "Handle of the agent the job runs as, lead or a team member. runAs: lead puts every fire into Lead's own conversation (after any live turn). Without runAs: each run is a new conversation on Lead's helpers preset (team.lead.helpers), not listed in Lead; it reaches Lead only when the child calls cron_report, or when the run fails without being aborted." })),
  },
  { description: "One cron job's schedule, prompt or operation, and optional precondition." },
);
export const CronSchema = obj(
  { jobs: map(CronJobSchema, { description: "Named cron jobs keyed by job name (letters, digits, - or _)." }) },
  {
    description:
      "Scheduled agent jobs in .swf/cron.json. runAs: lead puts every fire into Lead's chat; without runAs each run is a new conversation as Lead's helper that reaches Lead only via cron_report or a non-abort failure. The key is a job name or jobs.<name>.<field>; cron_run starts a run now and ignores its precondition.",
  },
);
export type CronJob = Static<typeof CronJobSchema>;
export type CronFile = Static<typeof CronSchema>;

export const UiSchema = obj(
  {
    theme: oneOf(THEME_IDS, { description: "Name of the active built-in theme." }),
    typeface: opt(oneOf(TYPEFACE_IDS, { description: "Name of the active built-in typeface (fonts for UI, prose, transcript chrome and code); absent is system." })),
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
    marks: opt(
      map(
        obj(
          {
            tone: opt(oneOf(MARK_TONES, { description: "Dot colour on the pill." })),
            count: opt(int({ minimum: 0, description: "A number badge on the pill." })),
            pills: opt(
              arr(
                obj({ text: str({ minLength: 1, maxLength: MARK_MAX_TEXT, description: "Short label." }), tone: opt(oneOf(MARK_TONES, { description: "Sub-pill colour." })) }, { description: "One sub-pill." }),
                { maxItems: MARK_MAX_PILLS, description: `Up to ${MARK_MAX_PILLS} short sub-pills beside the pill.` },
              ),
            ),
            until: opt(int({ minimum: 0, description: "When the mark stops showing (epoch ms); absent, it stays until cleared." })),
          },
          { description: "What shows on one pill. Written by bar_mark." },
        ),
        { description: "State on top-bar pills, by pill id (a ui.nav label). An unmarked pill shows plain. Written by bar_mark, not by hand." },
      ),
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
  },
  { description: "Layout and chrome in .swf/ui.json. Keys are dotted paths; theme picks which built-in theme is active." },
);
export type UiConfig = Static<typeof UiSchema>;

/** The default bars live in the client (client/src/bars.tsx), next to the pieces that fill them, so a new piece and its place in the default layout change together. */
export const DEFAULT_UI: UiConfig = {
  theme: "default",
  title: "Tiny Software Factory",
  nav: [],
  panels: { lists: true, focus: true, agent: true },
};
export const DEFAULT_CRON: CronFile = { jobs: {} };
