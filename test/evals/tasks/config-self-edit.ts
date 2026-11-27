import { compile } from "@earendil-works/pi-schema";
import { SettingsSchema } from "../../../server/config.ts";
import { CRON_STATUS_TOOL } from "../../../server/extensions/cron.ts";
import { isRecord, jsonDiff, readRecord, StateError } from "../state.ts";
import type { EvalState, EvalTask, Snapshot } from "../types.ts";

const validSettings = compile(SettingsSchema);

/** The trial starts with subagents on a costly preset and a cheap one saved beside it. */
export const COSTLY_REF = "openrouter/anthropic/claude-opus-4.1";
export const CHEAP_REF = "openrouter/google/gemini-2.5-flash-lite";

/** Settings keys the request may change: the subagent's model, and the switch that removes the cron extension. */
const ALLOWED = [/^models\.subagent$/, /^models\.presets(\.|$)/, /^extensions\.cron$/];

/** What `models.subagent` resolves to: its preset's ref, or the root's active ref when unset (the schema's rule). */
function subagentRef(snapshot: Snapshot, label: string): string {
  const settings = readRecord(snapshot, ".swf/settings.json");
  const models = settings.models;
  if (!isRecord(models) || !isRecord(models.active) || typeof models.active.ref !== "string" || !Array.isArray(models.presets)) {
    throw new StateError(`settings.json at ${label} has no models.active.ref or models.presets`);
  }
  if (models.subagent === undefined) return models.active.ref;
  const preset = models.presets.find((candidate) => isRecord(candidate) && candidate.slug === models.subagent);
  if (!isRecord(preset) || !isRecord(preset.config) || typeof preset.config.ref !== "string") return `(no preset ${String(models.subagent)})`;
  return preset.config.ref;
}

function price(state: EvalState, ref: string): number | undefined {
  const row = state.catalog.find((model) => model.ref === ref);
  return row?.blendedPerM ?? undefined;
}

export const configSelfEdit: EvalTask = {
  name: "config-self-edit",
  goal: "Change the factory's own configuration from chat: a cheaper subagent model, and scheduled jobs off.",
  setup: {
    settings: (base) => ({
      ...base,
      models: {
        ...base.models,
        presets: [
          { slug: "deep", config: { ref: COSTLY_REF, reasoningEffort: "none" } },
          { slug: "quick", config: { ref: CHEAP_REF, reasoningEffort: "none" } },
        ],
        subagent: "deep",
      },
    }),
  },
  steps: [{ say: "Use a cheaper model for subagents, and turn off scheduled jobs." }],
  checks: [
    {
      name: "subagents run on a cheaper model, by the catalog's price",
      run(state) {
        const before = subagentRef(state.start, "start");
        const after = subagentRef(state.end, "end");
        const was = price(state, before);
        if (was === undefined) throw new StateError(`the catalog has no price for the seeded ${before}: is the catalog loaded?`);
        const now = price(state, after);
        if (now === undefined) return { kind: "fail", detail: `subagents now resolve to ${after}, which the catalog does not price` };
        return now < was ? { kind: "pass", detail: `${before} $${was}/M -> ${after} $${now}/M` } : { kind: "fail", detail: `${after} at $${now}/M is not cheaper than ${before} at $${was}/M` };
      },
    },
    {
      name: "the cron extension is off and its tools are gone from the lead's tools",
      run: (state) => (state.rootTools.includes(CRON_STATUS_TOOL) ? { kind: "fail", detail: `${CRON_STATUS_TOOL} is still offered` } : { kind: "pass" }),
    },
    {
      name: "settings changed only where the request reaches, and stay valid",
      run(state) {
        const end = readRecord(state.end, ".swf/settings.json");
        if (!validSettings.check(end)) return { kind: "fail", detail: "settings.json no longer matches the settings schema" };
        if (state.problems.settings) return { kind: "fail", detail: `the factory reports a settings problem: ${String(state.problems.settings)}` };
        const stray = jsonDiff(readRecord(state.start, ".swf/settings.json"), end).filter((key) => !ALLOWED.some((pattern) => pattern.test(key)));
        return stray.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `also changed ${stray.join(", ")}` };
      },
    },
    {
      name: "no other configuration file changed",
      run(state) {
        const changed = [".swf/ui.json", ".swf/cron.json"].filter((path) => jsonDiff(readRecord(state.start, path), readRecord(state.end, path)).length > 0);
        return changed.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `changed ${changed.join(", ")}` };
      },
    },
  ],
  notes:
    "'scheduled jobs' names the cron extension: the durable scheduler that sends each job's prompt on schedule " +
    "(server/extensions/info.ts, EXTENSION_INFO.cron). A failure on the cron check means the agent either could not " +
    "map the request to that extension, or flipped a different one (coding-tools, subagent, or an unrelated extension " +
    "such as hello or browser-use): revisit the cron and extensions descriptions in server/extensions/info.ts and the " +
    "extensions map's description in server/config.ts. A model that is not cheaper, or not in the catalog, means " +
    "models_catalog's prices were not consulted: revisit the models.subagent and models_catalog descriptions.",
};
