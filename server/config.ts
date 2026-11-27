import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { arr, bool, compile, int, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { atomicWriteJson } from "./fsutil.ts";
import { parseModelRef } from "./models.ts";
import { type Domain } from "../shared/domains.ts";
import { PRESET_SLUG_PATTERN } from "../shared/preset-slug.ts";
import { KNOWN_EFFORTS } from "../shared/reasoning-effort.ts";
import { TOGGLEABLE_EXTENSIONS } from "../shared/tool-presets.ts";
import { AFTER_FAILED_RUN, BAR_LANES, BAR_PIECE_IDS, HOTKEY_ACTION_IDS, SIDEBAR_MODE_IDS } from "../shared/ui-ids.ts";
export { DOMAINS, type Domain } from "../shared/domains.ts";

export { type AfterFailedRun } from "../shared/ui-ids.ts";

// browser-use shells out to Docker; it ships switched off.
const DEFAULT_EXTENSIONS: Record<string, boolean> = { ...Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, true])), "browser-use": false };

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
    active: { ref: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", reasoningEffort: "none" },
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
    runAs: opt(str({ description: "Handle of the agent the job runs as, lead or a team member: each run is queued into that agent's own conversation (after any live turn) and answered there, with its history, model, tools and prompt layers. Absent: each run is a new conversation on the subagent preset, without factory, cron, subagent or team tools, listed in Lead's conversation." })),
  },
  { description: "One cron job's schedule, prompt, and optional precondition." },
);
export const CronSchema = obj(
  { jobs: map(CronJobSchema, { description: "Named cron jobs keyed by job name (letters, digits, - or _)." }) },
  {
    description:
      "Scheduled agent jobs in .swf/cron.json. A job with runAs runs in that agent's own conversation; without it, each run is a new conversation on the subagent preset. The key is a job name or jobs.<name>.<field>; cron_run starts a run now and ignores its precondition.",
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
/** Team accent slots `--slot-1`..`--slot-8`: member N without its own accent takes slot N. None repeats the theme's accent. */
const slots = (...colours: string[]): Record<string, string> => Object.fromEntries(colours.map((colour, index) => [`--slot-${index + 1}`, colour]));

export const DEFAULT_THEME: Theme = {
  description: "Midnight and rose",
  vars: {
    "--bg": "#0d0f14",
    "--bg-panel": "#12151c",
    "--bg-card": "#171b24",
    "--bg-elev": "#1e2330",
    "--fg": "#e6e9f0",
    "--fg-dim": "#8d95a8",
    "--accent": "#f0668c",
    "--accent-fg": "#1a0b12",
    "--accent-soft": "rgba(240, 102, 140, 0.16)",
    "--border": "#232837",
    "--danger": "#ef6a62",
    "--ok": "#5fd08a",
    ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#a3e635", "#e6d85a"),
  },
};
export const EXTRA_THEMES: Record<string, Theme> = {
  ember: {
    description: "The original charcoal and amber",
    vars: {
      "--bg": "#14161a", "--bg-panel": "#1b1e24", "--bg-card": "#20242c", "--bg-elev": "#272c36", "--fg": "#d8dde6", "--fg-dim": "#8a93a3",
      "--accent": "#e0a64a", "--accent-fg": "#1d1405", "--accent-soft": "rgba(224, 166, 74, 0.16)", "--border": "#2d323c", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#a3e635", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#8fa8ff"),
    },
  },
  paper: {
    description: "Light, warm paper",
    vars: {
      "--bg": "#f4f1ea", "--bg-panel": "#fbf9f4", "--bg-card": "#ffffff", "--bg-elev": "#ebe6db", "--fg": "#26231d", "--fg-dim": "#7a7466",
      "--accent": "#c2410c", "--accent-fg": "#ffffff", "--accent-soft": "rgba(194, 65, 12, 0.12)", "--border": "#ddd6c6", "--danger": "#b42318", "--ok": "#2f7d4f",
      ...slots("#0b6bcb", "#a21caf", "#15803d", "#7c3aed", "#4d7c0f", "#0f766e", "#be185d", "#854d0e"),
    },
  },
  tide: {
    description: "Deep water and teal",
    vars: {
      "--bg": "#07141c", "--bg-panel": "#0c1c27", "--bg-card": "#102433", "--bg-elev": "#163044", "--fg": "#d5e6ef", "--fg-dim": "#7f97a8",
      "--accent": "#3ec8c0", "--accent-fg": "#042221", "--accent-soft": "rgba(62, 200, 192, 0.16)", "--border": "#1c3a4a", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#a3e635", "#ff7eb6", "#e6d85a"),
    },
  },
  moss: {
    description: "Dark green and lime",
    vars: {
      "--bg": "#101610", "--bg-panel": "#161e16", "--bg-card": "#1c261c", "--bg-elev": "#243024", "--fg": "#dce6d8", "--fg-dim": "#8a9a84",
      "--accent": "#8fbf4a", "--accent-fg": "#142006", "--accent-soft": "rgba(143, 191, 74, 0.16)", "--border": "#2c3a2c", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#f2b84b", "#8fa8ff", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
  ink: {
    description: "Black and ice",
    vars: {
      "--bg": "#07080b", "--bg-panel": "#0e1014", "--bg-card": "#14171d", "--bg-elev": "#1c2028", "--fg": "#f2f4f8", "--fg-dim": "#8b93a3",
      "--accent": "#7aa2ff", "--accent-fg": "#0b1224", "--accent-soft": "rgba(122, 162, 255, 0.16)", "--border": "#262b36", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#a3e635", "#f2b84b", "#7dd87a", "#c58cff", "#ff8a5c", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
  day: {
    description: "Cool daylight",
    vars: {
      "--bg": "#eef1f5", "--bg-panel": "#f7f8fa", "--bg-card": "#ffffff", "--bg-elev": "#e2e7ee", "--fg": "#1c2430", "--fg-dim": "#5e6b7c",
      "--accent": "#1d4ed8", "--accent-fg": "#ffffff", "--accent-soft": "rgba(29, 78, 216, 0.12)", "--border": "#d3dae4", "--danger": "#b42318", "--ok": "#1f7a45",
      ...slots("#a21caf", "#b45309", "#15803d", "#7c3aed", "#c2410c", "#0f766e", "#be185d", "#854d0e"),
    },
  },
  plum: {
    description: "Dark plum",
    vars: {
      "--bg": "#140f18", "--bg-panel": "#1c1522", "--bg-card": "#241b2c", "--bg-elev": "#2e2338", "--fg": "#efe6f4", "--fg-dim": "#a08eae",
      "--accent": "#d07ad6", "--accent-fg": "#1e0c1f", "--accent-soft": "rgba(208, 122, 214, 0.16)", "--border": "#3a2c46", "--danger": "#ef6a62", "--ok": "#5fd08a",
      ...slots("#5cb8ff", "#f2b84b", "#7dd87a", "#a3e635", "#ff8a5c", "#4fd1c5", "#8fa8ff", "#e6d85a"),
    },
  },
  dune: {
    description: "Warm brown dusk",
    vars: {
      "--bg": "#1c1610", "--bg-panel": "#241c14", "--bg-card": "#2c2218", "--bg-elev": "#362a1e", "--fg": "#f0e6d6", "--fg-dim": "#a89880",
      "--accent": "#e08a4a", "--accent-fg": "#1c1006", "--accent-soft": "rgba(224, 138, 74, 0.16)", "--border": "#3e3226", "--danger": "#e5655f", "--ok": "#6cc47a",
      ...slots("#5cb8ff", "#8fa8ff", "#7dd87a", "#c58cff", "#a3e635", "#4fd1c5", "#ff7eb6", "#e6d85a"),
    },
  },
};

const themeCheck = compile(ThemeSchema);

const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function errorText(errors: readonly { path: string; message: string }[]): string {
  return errors.map((error) => `${error.path || "/"}: ${error.message}`).join("; ");
}

const JOB_NAME = /^[A-Za-z0-9_-]+$/;

function jobNameProblem(name: string): string | undefined {
  return JOB_NAME.test(name) ? undefined : `job name "${name}" must be letters, digits, - or _`;
}

/** Where a cron key points: a bare job name is `jobs.<name>`, and `jobs.<name>.<field>` stays as given. */
export function cronKey(key: string): { path: string; wholeJob: boolean } {
  const segments = (key.startsWith("jobs.") ? key.slice(5) : key).split(".");
  const problem = jobNameProblem(segments[0]!);
  if (problem) throw new Error(problem);
  return { path: `jobs.${segments.join(".")}`, wholeJob: segments.length === 1 };
}

/** Key grammar and cross-field rules the schema cannot state, for hand edits and every config operation alike. Returns an error string, or undefined. */
export function cronProblem(file: CronFile, members: readonly string[]): string | undefined {
  const missingRunAs: string[] = [];
  for (const [name, job] of Object.entries(file.jobs)) {
    const nameProblem = jobNameProblem(name);
    if (nameProblem) return nameProblem;
    const schedules = [job.every, job.at, job.cron].filter((value) => value !== undefined).length;
    if (schedules !== 1) return `job "${name}" needs exactly one of every, at, cron`;
    if (job.at !== undefined && Number.isNaN(Date.parse(job.at))) return `job "${name}": at is not a date`;
    if (job.runAs !== undefined && job.runAs !== "lead" && !members.includes(job.runAs)) missingRunAs.push(`job "${name}": runAs "${job.runAs}" is not on the team (handles: ${["lead", ...members].join(", ")}; omit runAs for a run on the subagent preset)`);
  }
  return missingRunAs.length > 0 ? missingRunAs.join("; ") : undefined;
}

function modelRefProblem(path: string, ref: string): string | undefined {
  try {
    parseModelRef(ref);
    return undefined;
  } catch (error) {
    return `${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Key grammar and cross-field rules the schema cannot state, for hand edits and every config operation alike. Returns an error string, or undefined. */
export function settingsProblem(settings: Settings): string | undefined {
  const refChecks: [string, string][] = [["models.active.ref", settings.models.active.ref]];
  if (settings.models.chat !== undefined) refChecks.push(["models.chat.ref", settings.models.chat.ref]);
  settings.models.presets.forEach((preset, index) => refChecks.push([`models.presets[${index}].config.ref`, preset.config.ref]));
  for (const [path, ref] of refChecks) {
    const problem = modelRefProblem(path, ref);
    if (problem !== undefined) return problem;
  }
  const slugs = settings.models.presets.map((preset) => preset.slug);
  const twice = slugs.find((slug, index) => slugs.indexOf(slug) !== index);
  if (twice !== undefined) return `models.presets: slug "${twice}" is used twice`;
  const subagent = settings.models.subagent;
  if (subagent !== undefined && !slugs.includes(subagent)) return `models.subagent: no preset "${subagent}" (presets: ${slugs.join(", ") || "none"})`;
  const activePreset = settings.models.activePreset;
  if (activePreset !== undefined && !slugs.includes(activePreset)) {
    return `models.activePreset: no preset "${activePreset}" (presets: ${slugs.join(", ") || "none"})`;
  }
  for (const [handle, member] of Object.entries(settings.team.members)) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(handle) || ["lead", "all", "operator"].includes(handle)) return `team.members: invalid handle "${handle}"`;
    if (member.preset !== undefined && !slugs.includes(member.preset)) return `team.members.${handle}.preset: no preset "${member.preset}"`;
  }
  return undefined;
}

function deepMerge<T>(base: T, over: unknown): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return (over === undefined ? base : over) as T;
  // a wrong type stays wrong so validation reports it instead of silently falling back to the default
  if (typeof over !== "object" || over === null || Array.isArray(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over)) {
    if (UNSAFE.has(key)) continue;
    out[key] = key in out && typeof out[key] === "object" && !Array.isArray(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

function getPath(root: Json, key: string | undefined): Json | undefined {
  if (key === undefined || key === "") return root;
  let node: Json | undefined = root;
  for (const part of key.split(".")) {
    if (UNSAFE.has(part) || typeof node !== "object" || node === null) return undefined;
    node = Array.isArray(node) ? node[Number(part)] : (node as Record<string, Json>)[part];
  }
  return node;
}

function setPath(root: Json, key: string, value: Json): Json {
  const parts = key.split(".");
  if (parts.some((part) => part === "" || UNSAFE.has(part))) throw new Error(`bad key "${key}"`);
  const copy = structuredClone(root);
  let node: any = copy;
  for (const part of parts.slice(0, -1)) {
    if (typeof node[part] !== "object" || node[part] === null) node[part] = {};
    node = node[part];
  }
  node[parts[parts.length - 1]!] = value;
  return copy;
}

function deletePath(root: Json, key: string): Json {
  const parts = key.split(".");
  if (parts.some((part) => part === "" || UNSAFE.has(part))) throw new Error(`bad key "${key}"`);
  const copy = structuredClone(root);
  let node: any = copy;
  for (const part of parts.slice(0, -1)) {
    node = node?.[part];
    if (typeof node !== "object" || node === null) return copy;
  }
  if (Array.isArray(node)) node.splice(Number(parts[parts.length - 1]), 1);
  else delete node[parts[parts.length - 1]!];
  return copy;
}

const DOCUMENT_RULES = {
  settings: { check: compile(SettingsSchema), problem: (document: unknown) => settingsProblem(document as Settings) },
  cron: { check: compile(CronSchema), problem: (document: unknown, members: readonly string[]) => cronProblem(document as CronFile, members) },
  ui: { check: compile(UiSchema), problem: () => undefined },
} satisfies Record<Exclude<Domain, "themes">, { check: ReturnType<typeof compile>; problem: (document: unknown, members: readonly string[]) => string | undefined }>;

export type ConfigOp = "get" | "set" | "delete";
export type ConfigResult = { ok: true; value: Json | undefined; file?: string };

/**
 * The one authority for .swf/*.json. Reads validate against the domain schema; writes validate the whole
 * document and replace the file atomically. A file watcher emits `change` for edits made by hand.
 */
type JsonSchema = Record<string, unknown>;
type ExtensionSettingsEntry = { schema: JsonSchema; check: ReturnType<typeof compile> };

export class ConfigStore extends EventEmitter {
  readonly dir: string;
  #snapshots = new Map<string, string>();
  #watcher: FSWatcher | undefined;
  #timer: NodeJS.Timeout | undefined;
  #poll: NodeJS.Timeout | undefined;
  #extensionSettings = new Map<string, ExtensionSettingsEntry>();
  #members: readonly string[] = [];
  /** Last problem found reading a file by hand; cleared once the file is valid again. */
  problems: Partial<Record<Domain, string>> = {};

  constructor(dir: string) {
    super();
    this.dir = dir;
  }

  /** Replaced on each harness_engineering/ load. */
  resetExtensionSettings(): void {
    this.#extensionSettings.clear();
  }

  registerExtensionSettings(name: string, schema: JsonSchema): void {
    this.#extensionSettings.set(name, { schema, check: compile(schema) });
  }

  /** The roster cron jobs may run as: EffectiveSettings sets it from the settings it last applied. */
  setMembers(handles: readonly string[]): void {
    this.#members = handles;
  }

  extensionSettingsSchemas(): ReadonlyMap<string, JsonSchema> {
    return new Map([...this.#extensionSettings.entries()].map(([name, entry]) => [name, entry.schema]));
  }

  #extensionSettingsProblem(value: Settings): string | undefined {
    const bag = value.extensionSettings;
    if (bag === undefined || typeof bag !== "object" || bag === null || Array.isArray(bag)) return undefined;
    for (const [name, entry] of Object.entries(bag)) {
      const registered = this.#extensionSettings.get(name);
      if (registered && !registered.check.check(entry)) return `extensionSettings.${name}: ${errorText(registered.check.errors(entry))}`;
    }
    return undefined;
  }

  /** The one validation of a domain document, on read and on write: schema, then the domain's problem rule. */
  #assertValid(domain: Exclude<Domain, "themes">, document: unknown, label: string): void {
    const rule = DOCUMENT_RULES[domain];
    const problem = rule.check.check(document)
      ? rule.problem(document, this.#members) ?? (domain === "settings" ? this.#extensionSettingsProblem(document as Settings) : undefined)
      : errorText(rule.check.errors(document));
    if (problem) throw new Error(`${label}: ${problem}`);
  }

  file(domain: Exclude<Domain, "themes">): string {
    return join(this.dir, `${domain}.json`);
  }
  themeFile(name: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`theme name "${name}" must be letters, digits, - or _`);
    return join(this.dir, "themes", `${name}.json`);
  }

  #readFile(file: string): unknown | undefined {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Current settings: file over defaults. Throws when the file is unreadable or invalid. */
  settings(): Settings {
    const merged = deepMerge(DEFAULT_SETTINGS, this.#readFile(this.file("settings")));
    this.#assertValid("settings", merged, "settings.json invalid");
    return merged;
  }
  cron(): CronFile {
    const value = this.#readFile(this.file("cron")) ?? DEFAULT_CRON;
    this.#assertValid("cron", value, "cron.json invalid");
    return value as CronFile;
  }
  ui(): UiConfig {
    const merged = deepMerge(DEFAULT_UI, this.#readFile(this.file("ui")));
    this.#assertValid("ui", merged, "ui.json invalid");
    return merged;
  }
  themeNames(): string[] {
    const dir = join(this.dir, "themes");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .sort();
  }
  theme(name: string): Theme | undefined {
    const value = this.#readFile(this.themeFile(name));
    if (value === undefined) return undefined;
    if (!themeCheck.check(value)) throw new Error(`theme ${name} invalid: ${errorText(themeCheck.errors(value))}`);
    return value;
  }
  themes(): Record<string, Theme> {
    const out: Record<string, Theme> = {};
    for (const name of this.themeNames()) {
      try {
        const theme = this.theme(name);
        if (theme) out[name] = theme;
      } catch {
        // an invalid theme file is skipped, never fatal
      }
    }
    return out;
  }

  /** Whole document of a domain, for UIs. */
  document(domain: Domain): Json {
    switch (domain) {
      case "settings":
        return this.settings() as unknown as Json;
      case "cron":
        return this.cron() as unknown as Json;
      case "ui":
        return this.ui() as unknown as Json;
      case "themes":
        return this.themes() as unknown as Json;
    }
  }

  /**
   * The single entry point of the `config_*` operations: validate, then write atomically. A string value the schema
   * rejects is tried once as JSON text ("false", "\"high\"", '{"a":1}'): models often send values that way.
   */
  apply(domain: Domain, op: ConfigOp, key?: string, value?: unknown): ConfigResult {
    // a string that is itself a JSON string literal ("\"ocean\"") is that string, not a name with quotes in it
    if (typeof value === "string" && /^".*"$/s.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed === "string") value = parsed;
      } catch {
        // not JSON: keep the text as given
      }
    }
    try {
      return this.#apply(domain, op, key, value);
    } catch (error) {
      if (op !== "set" || typeof value !== "string") throw error;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw error;
      }
      return this.#apply(domain, op, key, parsed);
    }
  }

  #apply(domain: Domain, op: ConfigOp, key?: string, value?: unknown): ConfigResult {
    if (domain === "themes") return this.#applyTheme(op, key, value);
    if (domain === "cron" && key !== undefined && key !== "") key = cronKey(key).path;
    const current = domain === "cron" && (op === "get" || op === "delete")
      ? (this.#readFile(this.file("cron")) ?? DEFAULT_CRON) as Json
      : this.document(domain);
    if (op === "get") return { ok: true, value: getPath(current, key) };
    let next: Json;
    if (op === "set") {
      if (key === undefined || key === "") {
        if (typeof value !== "object" || value === null) throw new Error("set without a key needs an object value");
        next = value as Json;
      } else {
        next = setPath(current, key, value as Json);
      }
    } else {
      if (key === undefined || key === "") throw new Error("delete needs a key");
      next = deletePath(current, key);
    }
    this.#assertValid(domain, next, "rejected");
    if (domain === "settings") {
      const settings = next as unknown as Settings;
      if (op === "set" && settings.extensionSettings) {
        for (const name of Object.keys(settings.extensionSettings)) {
          if (!this.#extensionSettings.has(name)) {
            throw new Error(`rejected: extensionSettings.${name}: unknown extension or module has no settings schema`);
          }
        }
      }
      const problem = cronProblem(this.cron(), Object.keys(settings.team.members));
      if (problem) throw new Error(`rejected: ${problem}`);
    }
    const file = this.file(domain);
    atomicWriteJson(file, next);
    return { ok: true, value: getPath(next, key), file };
  }

  #applyTheme(op: ConfigOp, key?: string, value?: unknown): ConfigResult {
    if (op === "get") {
      if (key === undefined || key === "") return { ok: true, value: this.themes() as unknown as Json };
      const theme = this.theme(key);
      if (!theme) throw new Error(`no theme "${key}"`);
      return { ok: true, value: theme as unknown as Json };
    }
    if (key === undefined || key === "") throw new Error(`${op} on themes needs a theme name as key`);
    const file = this.themeFile(key);
    if (op === "delete") {
      if (key === "default") throw new Error('the "default" theme cannot be deleted');
      if (this.ui().theme === key) throw new Error(`theme "${key}" is active; activate another first`);
      try {
        unlinkSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`no theme "${key}"`);
        throw error;
      }
      return { ok: true, value: undefined, file };
    }
    if (!themeCheck.check(value)) throw new Error(`rejected: ${errorText(themeCheck.errors(value))}`);
    atomicWriteJson(file, value);
    return { ok: true, value: value as unknown as Json, file };
  }

  /** Create missing files from defaults so every domain has a file on disk. */
  ensureFiles(activeRef?: string): void {
    mkdirSync(join(this.dir, "themes"), { recursive: true });
    const seed = (file: string, value: unknown) => {
      if (!existsSync(file)) atomicWriteJson(file, value);
    };
    seed(
      this.file("settings"),
      activeRef ? { ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models, active: { ...DEFAULT_SETTINGS.models.active, ref: activeRef } } } : DEFAULT_SETTINGS,
    );
    seed(this.file("cron"), DEFAULT_CRON);
    seed(this.file("ui"), DEFAULT_UI);
    seed(this.themeFile("default"), DEFAULT_THEME);
    for (const [name, theme] of Object.entries(EXTRA_THEMES)) seed(this.themeFile(name), theme);
  }

  #fingerprint(): Map<Domain, string> {
    const read = (file: string) => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return "";
      }
    };
    return new Map<Domain, string>([
      ["settings", read(this.file("settings"))],
      ["cron", read(this.file("cron"))],
      ["ui", read(this.file("ui"))],
      ["themes", this.themeNames().map((name) => `${name}:${read(this.themeFile(name))}`).join("\n")],
    ]);
  }

  /** Watch .swf for edits by hand (or by the coding tools) and emit `change` with the domain. */
  start(activeRef?: string): void {
    this.ensureFiles(activeRef);
    for (const [domain, text] of this.#fingerprint()) this.#snapshots.set(domain, text);
    this.#watcher = watch(this.dir, { recursive: true }, () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#scan(), 80);
    });
    // Node's recursive watcher can lose a file after an atomic rename replaced it; a cheap poll is the safety net.
    this.#poll = setInterval(() => this.#scan(), 700);
    this.#poll.unref();
  }

  #scan(): void {
    for (const [domain, text] of this.#fingerprint()) {
      if (this.#snapshots.get(domain) === text) continue;
      this.#snapshots.set(domain, text);
      try {
        this.document(domain);
        delete this.problems[domain];
      } catch (error) {
        this.problems[domain] = (error as Error).message;
      }
      this.emit("change", domain);
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
    clearInterval(this.#poll);
    this.#watcher?.close();
  }
}
