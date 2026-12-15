import type { ReasoningEffort } from "./reasoning-effort.ts";

/** A model and the effort it runs at. */
export type ModelConfig = { ref: string; reasoningEffort: ReasoningEffort };
/** One entry of `models.presets`: a named model config. The first preset is the default of a seat that names none. */
export type ModelPreset = { slug: string } & ModelConfig;
export type ModelSettings = { presets: ModelPreset[] };
/** A seat's model fields: `team.lead`, or a member under `team.members`. */
export type SeatModel = { preset?: string; reasoningEffort?: ReasoningEffort; helpers?: string };
/** What a seat runs on: its preset, the effort it runs at (its own override, else the preset's), and its helpers' preset. */
export type ResolvedSeat = { preset: ModelPreset; reasoningEffort: ReasoningEffort; helpers: ModelPreset };

export function findPreset(models: ModelSettings, slug: string): ModelPreset {
  const found = models.presets.find((entry) => entry.slug === slug);
  if (!found) throw new Error(`no preset "${slug}"; presets: ${models.presets.map((entry) => entry.slug).join(", ")}`);
  return found;
}

/**
 * The one resolution of a seat's model: `preset`, else the first preset; `reasoningEffort` overrides the preset's; helpers
 * run on `helpers`, else the seat's own preset at that preset's effort. Config validation guarantees the slugs exist.
 */
export function resolveSeat(models: ModelSettings, seat: SeatModel | undefined): ResolvedSeat {
  const first = models.presets[0];
  if (!first) throw new Error("models.presets is empty; add a preset (the first is the default)");
  const preset = seat?.preset === undefined ? first : findPreset(models, seat.preset);
  return {
    preset,
    reasoningEffort: seat?.reasoningEffort ?? preset.reasoningEffort,
    helpers: seat?.helpers === undefined ? preset : findPreset(models, seat.helpers),
  };
}
