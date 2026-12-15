import type { CatalogRow } from "../../../shared/catalog-types.ts";
import { coerceEffort } from "../../../shared/catalog-filter.ts";
import type { ModelPreset, ModelSettings, SeatModel } from "../../../shared/model-config.ts";
import { arrayMove } from "@dnd-kit/sortable";
import { useMemo } from "react";
import { store, useConfig } from "../store.ts";
import { useCatalog } from "./catalog.ts";

/** The config key of Lead's seat; a member's seat is `team.members.<handle>`. */
const LEAD_SEAT = "team.lead";
const memberSeat = (handle: string) => `team.members.${handle}`;

/**
 * `settings.models` as the UI shows and writes it, or undefined before the first config push. A preset on a model the
 * catalog says takes no reasoning setting reads as `none`, so no stale effort is shown, matched, or written back.
 */
export function useModelSettings(): ModelSettings | undefined {
  const models = useConfig("settings")?.models;
  const { byRef } = useCatalog();
  return useMemo(() => {
    if (!models) return undefined;
    const effective = (preset: ModelPreset): ModelPreset => {
      const row = byRef.get(preset.ref);
      return row && !row.reasoning.supported && preset.reasoningEffort !== "none" ? { ...preset, reasoningEffort: "none" } : preset;
    };
    return { presets: models.presets.map(effective) };
  }, [models, byRef]);
}

/** Every preset write replaces `presets` whole, so the server's seat cross-checks see one consistent document. */
function write(models: ModelSettings): Promise<unknown> {
  return store.rpc("config_set", { domain: "settings", key: "models", value: models });
}

/** The config key of the seat an agent runs on: Lead's, or its member entry. */
export function seatKeyOf(agent: { handle: string; member: unknown }): string {
  return agent.member ? memberSeat(agent.handle) : LEAD_SEAT;
}

/**
 * Write a seat's model fields in one `config_set` of the whole seat, so a member keeps its name and role. A field
 * patched to undefined is removed: an unset preset is the first preset, an unset effort the preset's, unset helpers the seat's preset.
 */
function writeSeat(key: string, seat: object | undefined, patch: SeatModel): Promise<unknown> {
  const next: Record<string, unknown> = { ...seat, ...patch };
  for (const field of Object.keys(patch) as (keyof SeatModel)[]) if (patch[field] === undefined) delete next[field];
  return store.rpc("config_set", { domain: "settings", key, value: next });
}

/** Put a seat on a preset at that preset's own effort. */
export function setSeatPreset(key: string, seat: object | undefined, slug: string | undefined): Promise<unknown> {
  return writeSeat(key, seat, { preset: slug, reasoningEffort: undefined });
}

/** Override a seat's effort; picking the preset's own effort clears the override. */
export function setSeatEffort(key: string, seat: object | undefined, preset: ModelPreset, reasoningEffort: string): Promise<unknown> {
  return writeSeat(key, seat, { reasoningEffort: reasoningEffort === preset.reasoningEffort ? undefined : reasoningEffort });
}

export function setSeatHelpers(key: string, seat: object | undefined, slug: string | undefined): Promise<unknown> {
  return writeSeat(key, seat, { helpers: slug });
}

/**
 * Save to <preset>: the seat's overriding effort becomes the preset's, and the override is cleared. Two `config_set`s,
 * not one: `models` and the seat are separate config keys and the operation writes one key at a time. The preset goes
 * first, so a failure between them leaves the seat's override equal to the preset's new effort: it runs the same, and
 * Reset or another Save clears the leftover.
 */
export async function saveEffortToPreset(models: ModelSettings, key: string, seat: object | undefined, preset: ModelPreset, reasoningEffort: string): Promise<void> {
  await setPresetEffort(models, preset.slug, reasoningEffort);
  await writeSeat(key, seat, { reasoningEffort: undefined });
}

/** Whether a seat names `slug` as its preset or its helpers' preset. Deleting such a preset is refused. */
export function presetInUse(team: { lead?: SeatModel; members: Record<string, SeatModel> } | undefined, slug: string): boolean {
  return [team?.lead, ...Object.values(team?.members ?? {})].some((seat) => seat?.preset === slug || seat?.helpers === slug);
}

/** Point an existing preset at `ref`. Returns whether its effort had to change for the new model. */
export async function savePresetModel(models: ModelSettings, slug: string, row: CatalogRow | undefined, ref: string): Promise<{ effortReset: string | null }> {
  const current = models.presets.find((preset) => preset.slug === slug);
  if (!current) throw new Error(`no preset ${slug}`);
  const reasoningEffort = coerceEffort(current.reasoningEffort, row);
  await write({ ...models, presets: models.presets.map((preset) => (preset.slug === slug ? { slug, ref, reasoningEffort } : preset)) });
  return { effortReset: reasoningEffort === current.reasoningEffort ? null : reasoningEffort };
}

/** A new preset on `ref` at the model's default effort (none when it does not reason). */
export function createPreset(models: ModelSettings, slug: string, row: CatalogRow | undefined, ref: string): Promise<unknown> {
  const reasoningEffort = coerceEffort(row?.reasoning.defaultEffort ?? "none", row);
  return write({ ...models, presets: [...models.presets, { slug, ref, reasoningEffort }] });
}

export function setPresetEffort(models: ModelSettings, slug: string, reasoningEffort: string): Promise<unknown> {
  return write({ ...models, presets: models.presets.map((preset) => (preset.slug === slug ? { ...preset, reasoningEffort } : preset)) });
}

export function renamePreset(models: ModelSettings, from: string, to: string): Promise<unknown> {
  return write({ ...models, presets: models.presets.map((preset) => (preset.slug === from ? { ...preset, slug: to } : preset)) });
}

export function duplicatePreset(models: ModelSettings, source: ModelPreset, slug: string): Promise<unknown> {
  const at = models.presets.indexOf(source) + 1;
  return write({ ...models, presets: [...models.presets.slice(0, at), { ...source, slug }, ...models.presets.slice(at)] });
}

/** Move a preset to `to`'s position; the composer chip lists presets in this order. */
export function movePreset(models: ModelSettings, from: string, to: string): Promise<unknown> {
  const slugs = models.presets.map((preset) => preset.slug);
  const presets = arrayMove(models.presets, slugs.indexOf(from), slugs.indexOf(to));
  return write({ ...models, presets });
}

/** The server refuses the write while a seat names the preset; the panel disables Delete for those. */
export function deletePreset(models: ModelSettings, slug: string): Promise<unknown> {
  return write({ ...models, presets: models.presets.filter((preset) => preset.slug !== slug) });
}
