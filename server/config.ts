import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { atomicWriteJson } from "./fsutil.ts";
import { parseModelRef } from "./models.ts";
import { type Domain } from "../shared/domains.ts";
import {
  CronSchema,
  DEFAULT_CRON,
  DEFAULT_SETTINGS,
  DEFAULT_UI,
  SettingsSchema,
  ThemeSchema,
  UiSchema,
  type CronFile,
  type Settings,
  type Theme,
  type UiConfig,
} from "./config-schema.ts";
import { DEFAULT_THEME, EXTRA_THEMES } from "./themes.ts";

export { DOMAINS, type Domain } from "../shared/domains.ts";
export { type AfterFailedRun } from "../shared/ui-ids.ts";
export {
  QUEUE_MODES,
  CronJobSchema,
  CronSchema,
  DEFAULT_CRON,
  DEFAULT_EXTENSIONS,
  DEFAULT_SETTINGS,
  DEFAULT_UI,
  SettingsSchema,
  ThemeSchema,
  UiSchema,
  type CronFile,
  type CronJob,
  type Settings,
  type Theme,
  type UiConfig,
} from "./config-schema.ts";
export { DEFAULT_THEME, EXTRA_THEMES } from "./themes.ts";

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
    let cronWholeJob = false;
    if (domain === "cron" && key !== undefined && key !== "") {
      const mapped = cronKey(key);
      key = mapped.path;
      cronWholeJob = mapped.wholeJob;
    }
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
        let payload = value;
        if (domain === "cron" && cronWholeJob && typeof value === "object" && value !== null && !Array.isArray(value)) {
          const job = value as Record<string, unknown>;
          payload = { ...job, anchor: job.anchor ?? Date.now() };
        }
        next = setPath(current, key, payload as Json);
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
