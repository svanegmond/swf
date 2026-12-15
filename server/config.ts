import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { atomicWriteJson, readJsonFile } from "./fsutil.ts";
import { parseModelRef } from "./models.ts";
import { scheduleProblem } from "../shared/schedule.ts";
import { type Domain } from "../shared/domains.ts";
import { memberHandleProblem } from "../shared/team.ts";
import {
  CronSchema,
  DEFAULT_CRON,
  DEFAULT_SETTINGS,
  DEFAULT_UI,
  SettingsSchema,
  UiSchema,
  type CronFile,
  type Settings,
  type UiConfig,
} from "./config-schema.ts";

export { DOMAINS, type Domain } from "../shared/domains.ts";
export { type AfterFailedRun } from "../shared/after-failed-run.ts";
export {
  CronJobSchema,
  CronSchema,
  DEFAULT_SETTINGS,
  SettingsSchema,
  UiSchema,
  type CronFile,
  type CronJob,
  type Settings,
  type UiConfig,
} from "./config-schema.ts";

const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function errorText(errors: readonly { path: string; message: string }[]): string {
  return errors.map((error) => `${error.path || "/"}: ${error.message}`).join("; ");
}

const SAFE_NAME = /^[A-Za-z0-9_-]+$/;

function nameProblem(kind: string, name: string): string | undefined {
  return SAFE_NAME.test(name) ? undefined : `${kind} name "${name}" must be letters, digits, - or _`;
}

/** Where a cron key points: a bare job name is `jobs.<name>`, and `jobs.<name>.<field>` stays as given. */
function cronKey(key: string): { path: string; wholeJob: boolean } {
  const segments = (key.startsWith("jobs.") ? key.slice(5) : key).split(".");
  const problem = nameProblem("job", segments[0]!);
  if (problem) throw new Error(problem);
  return { path: `jobs.${segments.join(".")}`, wholeJob: segments.length === 1 };
}

/** Key grammar and cross-field rules the schema cannot state, for hand edits and every config operation alike. Returns an error string, or undefined. */
export function cronProblem(file: CronFile, members: readonly string[]): string | undefined {
  const missingRunAs: string[] = [];
  for (const [name, job] of Object.entries(file.jobs)) {
    const problem = nameProblem("job", name);
    if (problem) return problem;
    if ((job.prompt === undefined) === (job.operation === undefined)) return `job "${name}": needs exactly one of prompt, operation`;
    if (job.operation === undefined && job.args !== undefined) return `job "${name}": args needs operation`;
    if (job.operation !== undefined && (job.runAs !== undefined || job.vars !== undefined)) return `job "${name}": an operation job takes no runAs or vars`;
    const scheduleIssue = scheduleProblem(job);
    if (scheduleIssue) return `job "${name}": ${scheduleIssue}`;
    if (job.runAs !== undefined && job.runAs !== "lead" && !members.includes(job.runAs)) missingRunAs.push(`job "${name}": runAs "${job.runAs}" is not on the team (handles: ${["lead", ...members].join(", ")}; omit runAs for a run as Lead's helper)`);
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

/** Keys removed with the move to presets and seats, each with the fix. No migration: an install still using one fails loudly. */
const REMOVED_MODEL_KEYS: Record<string, string> = {
  active: "make it a preset in models.presets and set team.lead.preset to its slug (the first preset is the default)",
  chat: "Lead's model is team.lead.preset",
  activePreset: "set team.lead.preset",
  subagent: "set helpers (a preset slug) on team.lead and each member in team.members",
};

/** The removed keys, checked before the schema so the error names the fix instead of an unknown property. */
function removedKeyProblem(document: unknown): string | undefined {
  const models = isPlainObject(document) ? document.models : undefined;
  if (!isPlainObject(models)) return undefined;
  for (const [key, fix] of Object.entries(REMOVED_MODEL_KEYS)) if (Object.hasOwn(models, key)) return `models.${key} was removed: ${fix}`;
  const presets = Array.isArray(models.presets) ? models.presets : [];
  const nested = presets.findIndex((preset) => isPlainObject(preset) && Object.hasOwn(preset, "config"));
  if (nested >= 0) return `models.presets[${nested}].config was removed: presets are flat, move config.ref and config.reasoningEffort up into models.presets[${nested}]`;
  return undefined;
}

/** Key grammar and cross-field rules the schema cannot state, for hand edits and every config operation alike. Returns an error string, or undefined. */
function settingsProblem(settings: Settings): string | undefined {
  for (const [index, preset] of settings.models.presets.entries()) {
    const problem = modelRefProblem(`models.presets[${index}].ref`, preset.ref);
    if (problem !== undefined) return problem;
  }
  const slugs = settings.models.presets.map((preset) => preset.slug);
  const twice = slugs.find((slug, index) => slugs.indexOf(slug) !== index);
  if (twice !== undefined) return `models.presets: slug "${twice}" is used twice`;
  for (const handle of Object.keys(settings.team.members)) {
    const problem = memberHandleProblem(handle);
    if (problem !== undefined) return `team.members: invalid handle "${handle}": ${problem}`;
  }
  const missing = new Map<string, string[]>();
  for (const [path, seat] of [["team.lead", settings.team.lead], ...Object.entries(settings.team.members).map(([handle, member]) => [`team.members.${handle}`, member] as const)] as const) {
    for (const field of ["preset", "helpers"] as const) {
      const slug = seat?.[field];
      if (slug !== undefined && !slugs.includes(slug)) missing.set(slug, [...(missing.get(slug) ?? []), `${path}.${field}`]);
    }
  }
  if (missing.size === 0) return undefined;
  const named = [...missing].map(([slug, paths]) => `no preset "${slug}" (named by ${paths.join(", ")})`).join("; ");
  return `${named}; presets: ${slugs.join(", ")}. Point those seats at another preset in the same write, or keep the preset`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge<T>(base: T, over: unknown): T {
  // a wrong type stays wrong so validation reports it instead of silently falling back to the default
  if (!isPlainObject(base) || !isPlainObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (UNSAFE.has(key)) continue;
    out[key] = Object.hasOwn(out, key) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

function splitKey(key: string): string[] {
  const parts = key.split(".");
  if (parts.some((part) => part === "" || UNSAFE.has(part))) throw new Error(`bad key "${key}"`);
  return parts;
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
  const parts = splitKey(key);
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
  const parts = splitKey(key);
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
} satisfies Record<Domain, { check: ReturnType<typeof compile>; problem: (document: unknown, members: readonly string[]) => string | undefined }>;

type ConfigOp = "get" | "set" | "delete";
type ConfigResult = { ok: true; value: Json | undefined; file?: string };

/**
 * The one authority for .swf/*.json. Reads validate against the domain schema; writes validate the whole
 * document and replace the file atomically. A file watcher emits `change` for edits made by hand.
 */
type JsonSchema = Record<string, unknown>;
type ExtensionSettingsEntry = { schema: JsonSchema; check: ReturnType<typeof compile>; problem?: (value: unknown) => string | undefined };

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

  /** `problem` is a rule the schema cannot state (across rows); it runs on every save and read, after the schema. */
  registerExtensionSettings(name: string, schema: JsonSchema, problem?: (value: unknown) => string | undefined): void {
    this.#extensionSettings.set(name, { schema, check: compile(schema), problem });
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
    if (bag === undefined) return undefined;
    for (const [name, entry] of Object.entries(bag)) {
      const registered = this.#extensionSettings.get(name);
      if (!registered) continue;
      const problem = registered.check.check(entry) ? registered.problem?.(entry) : errorText(registered.check.errors(entry));
      if (problem) return `extensionSettings.${name}: ${problem}`;
    }
    return undefined;
  }

  /** The one validation of a domain document, on read and on write: schema, then the domain's problem rule. */
  #assertValid(domain: Domain, document: unknown, label: string): void {
    const rule = DOCUMENT_RULES[domain];
    const problem = (domain === "settings" ? removedKeyProblem(document) : undefined) ?? (rule.check.check(document)
      ? rule.problem(document, this.#members) ?? (domain === "settings" ? this.#extensionSettingsProblem(document as Settings) : undefined)
      : errorText(rule.check.errors(document)));
    if (problem) throw new Error(`${label}: ${problem}`);
  }

  file(domain: Domain): string {
    return join(this.dir, `${domain}.json`);
  }

  #merged<T>(domain: "settings" | "ui", defaults: T): T {
    const merged = deepMerge(defaults, readJsonFile(this.file(domain)));
    this.#assertValid(domain, merged, `${domain}.json invalid`);
    return merged;
  }

  /** Current settings: file over defaults. Throws when the file is unreadable or invalid. */
  settings(): Settings {
    return this.#merged("settings", DEFAULT_SETTINGS);
  }
  cron(): CronFile {
    const value = readJsonFile(this.file("cron")) ?? DEFAULT_CRON;
    this.#assertValid("cron", value, "cron.json invalid");
    return value as CronFile;
  }
  ui(): UiConfig {
    return this.#merged("ui", DEFAULT_UI);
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
    let cronWholeJob = false;
    if (domain === "cron" && key !== undefined && key !== "") {
      const mapped = cronKey(key);
      key = mapped.path;
      cronWholeJob = mapped.wholeJob;
    }
    const current = domain === "cron" && (op === "get" || op === "delete")
      ? (readJsonFile(this.file("cron")) ?? DEFAULT_CRON) as Json
      : this.document(domain);
    if (op === "get") return { ok: true, value: getPath(current, key) };
    let next: Json;
    if (op === "set") {
      if (key === undefined || key === "") {
        if (typeof value !== "object" || value === null) throw new Error("set without a key needs an object value");
        next = value as Json;
      } else {
        let payload = value;
        if (domain === "cron" && cronWholeJob && isPlainObject(value)) {
          payload = { ...value, anchor: value.anchor ?? Date.now() };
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

  /** Create missing files from defaults so every domain has a file on disk. */
  ensureFiles(defaultRef?: string): void {
    mkdirSync(this.dir, { recursive: true });
    const seed = (file: string, value: unknown) => {
      if (!existsSync(file)) atomicWriteJson(file, value);
    };
    seed(
      this.file("settings"),
      defaultRef ? { ...DEFAULT_SETTINGS, models: { presets: [{ ...DEFAULT_SETTINGS.models.presets[0]!, ref: defaultRef }] } } : DEFAULT_SETTINGS,
    );
    seed(this.file("cron"), DEFAULT_CRON);
    seed(this.file("ui"), DEFAULT_UI);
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
    ]);
  }

  /** Watch .swf for edits by hand (or by the coding tools) and emit `change` with the domain. */
  start(defaultRef?: string): void {
    this.ensureFiles(defaultRef);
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
