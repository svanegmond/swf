import type { ReasoningEffort } from "./reasoning-effort.ts";
/** A model and the effort it runs at. */
export type ModelConfig = {
    ref: string;
    reasoningEffort: ReasoningEffort;
};
/** One entry of `models.presets`: a named model config. The first preset is the default of a seat that names none. */
export type ModelPreset = {
    slug: string;
} & ModelConfig;
export type ModelSettings = {
    presets: ModelPreset[];
};
/** A seat's model fields: `team.lead`, or a member under `team.members`. */
export type SeatModel = {
    preset?: string;
    reasoningEffort?: ReasoningEffort;
    helpers?: string;
};
/** What a seat runs on: its preset, the effort it runs at (its own override, else the preset's), and its helpers' preset. */
export type ResolvedSeat = {
    preset: ModelPreset;
    reasoningEffort: ReasoningEffort;
    helpers: ModelPreset;
};
export declare function findPreset(models: ModelSettings, slug: string): ModelPreset;
/**
 * The one resolution of a seat's model: `preset`, else the first preset; `reasoningEffort` overrides the preset's; helpers
 * run on `helpers`, else the seat's own preset at that preset's effort. Config validation guarantees the slugs exist.
 */
export declare function resolveSeat(models: ModelSettings, seat: SeatModel | undefined): ResolvedSeat;
