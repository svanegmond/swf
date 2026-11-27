import type { ReasoningEffort } from "./reasoning-effort.ts";

/** `models.active` and each preset's `config` in settings.json. */
export type ModelConfig = { ref: string; reasoningEffort: ReasoningEffort };
export type ModelPreset = { slug: string; config: ModelConfig };
export type ModelSettings = {
  active: ModelConfig;
  chat?: ModelConfig;
  /** When set, Lead is running that preset; when unset, Lead is on the chat baseline (even if the config matches a preset). */
  activePreset?: string;
  presets: ModelPreset[];
  subagent?: string;
};

/** The model config Lead's chat is meant to run on; presets switch `active` without changing this. */
export function chatModel(models: ModelSettings): ModelConfig {
  return models.chat ?? models.active;
}

export function sameModelConfig(a: ModelConfig, b: ModelConfig): boolean {
  return a.ref === b.ref && a.reasoningEffort === b.reasoningEffort;
}

export type PresetMatch = { preset: ModelPreset; effortDiffers: boolean };

/**
 * The preset the active config corresponds to. Nothing records which preset was applied, so it is derived: a preset
 * on the same ref, preferring one whose effort also matches. `effortDiffers` marks an unsaved effort change.
 */
/** The preset Lead chose when `activePreset` is set; effort may differ from the saved preset config. */
export function appliedPreset(models: ModelSettings): PresetMatch | null {
  const slug = models.activePreset;
  if (slug === undefined) return null;
  const preset = models.presets.find((entry) => entry.slug === slug);
  if (!preset) return null;
  return { preset, effortDiffers: !sameModelConfig(models.active, preset.config) };
}

export function matchPreset(active: ModelConfig, presets: readonly ModelPreset[]): PresetMatch | null {
  const sameRef = presets.filter((preset) => preset.config.ref === active.ref);
  const exact = sameRef.find((preset) => preset.config.reasoningEffort === active.reasoningEffort);
  if (exact) return { preset: exact, effortDiffers: false };
  return sameRef[0] ? { preset: sameRef[0], effortDiffers: true } : null;
}
