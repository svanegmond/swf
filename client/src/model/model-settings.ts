import type { CatalogRow } from "../../../shared/catalog-types.ts";
import { coerceEffort } from "../../../shared/catalog-filter.ts";
import { chatModel, type ModelConfig, type ModelPreset, type ModelSettings } from "../../../shared/model-config.ts";
import { arrayMove } from "@dnd-kit/sortable";
import { useMemo } from "react";
import { store, useConfig } from "../store.ts";
import { useCatalog } from "./catalog.ts";

/**
 * `settings.models` as the UI shows and writes it, or undefined before the first config push. A config on a model the
 * catalog says takes no reasoning setting reads as `none`, so no stale effort is shown, matched, or written back.
 */
export function useModelSettings(): ModelSettings | undefined {
  const models = useConfig<{ models: ModelSettings }>("settings")?.models;
  const { byRef } = useCatalog();
  return useMemo(() => {
    if (!models) return undefined;
    const effective = (config: ModelConfig): ModelConfig => {
      const row = byRef.get(config.ref);
      return row && !row.reasoning.supported && config.reasoningEffort !== "none" ? { ...config, reasoningEffort: "none" } : config;
    };
    return { ...models, active: effective(models.active), presets: models.presets.map((preset) => ({ ...preset, config: effective(preset.config) })) };
  }, [models, byRef]);
}

/** Every write replaces `models` whole, so the server's preset cross-checks see one consistent document. */
function write(models: ModelSettings): Promise<unknown> {
  return store.rpc("config_set", { domain: "settings", key: "models", value: models });
}

/** Point the chat model at `config` and make it active. */
export function setChatModel(models: ModelSettings, config: ModelConfig): Promise<unknown> {
  const { activePreset: _preset, ...rest } = models;
  return write({ ...rest, chat: config, active: config });
}

/** Change only the running config (for example a preset); keeps `chat` on the standard chat model. */
export function applyPresetToActive(models: ModelSettings, preset: ModelPreset): Promise<unknown> {
  return write({ ...models, chat: chatModel(models), active: preset.config, activePreset: preset.slug });
}

/** Same config edit while staying on the current preset or chat mode. */
export function applyActiveConfig(models: ModelSettings, config: ModelConfig): Promise<unknown> {
  return write({ ...models, active: config });
}

export function restoreChatModel(models: ModelSettings): Promise<unknown> {
  const config = chatModel(models);
  const { activePreset: _preset, ...rest } = models;
  return write({ ...rest, chat: config, active: config });
}

/** Point the active config at `row`, keeping its effort when the model allows it. */
export function applyModel(models: ModelSettings, row: CatalogRow | undefined, ref: string): Promise<unknown> {
  const config = { ref, reasoningEffort: coerceEffort(models.active.reasoningEffort, row) };
  return setChatModel(models, config);
}

/** Point an existing preset at `ref`. Returns whether its effort had to change for the new model. */
export async function savePresetModel(models: ModelSettings, slug: string, row: CatalogRow | undefined, ref: string): Promise<{ effortReset: string | null }> {
  const current = models.presets.find((preset) => preset.slug === slug);
  if (!current) throw new Error(`no preset ${slug}`);
  const reasoningEffort = coerceEffort(current.config.reasoningEffort, row);
  await write({ ...models, presets: models.presets.map((preset) => (preset.slug === slug ? { slug, config: { ref, reasoningEffort } } : preset)) });
  return { effortReset: reasoningEffort === current.config.reasoningEffort ? null : reasoningEffort };
}

/** A new preset on `ref` at the model's default effort (none when it does not reason). */
export function createPreset(models: ModelSettings, slug: string, row: CatalogRow | undefined, ref: string): Promise<unknown> {
  const reasoningEffort = coerceEffort(row?.reasoning.defaultEffort ?? "none", row);
  return write({ ...models, presets: [...models.presets, { slug, config: { ref, reasoningEffort } }] });
}

export function setPresetEffort(models: ModelSettings, slug: string, reasoningEffort: string): Promise<unknown> {
  return write({ ...models, presets: models.presets.map((preset) => (preset.slug === slug ? { slug, config: { ...preset.config, reasoningEffort } } : preset)) });
}

export function renamePreset(models: ModelSettings, from: string, to: string): Promise<unknown> {
  return write({
    ...models,
    presets: models.presets.map((preset) => (preset.slug === from ? { ...preset, slug: to } : preset)),
    ...(models.subagent === from ? { subagent: to } : {}),
    ...(models.activePreset === from ? { activePreset: to } : {}),
  });
}

export function duplicatePreset(models: ModelSettings, source: ModelPreset, slug: string): Promise<unknown> {
  const at = models.presets.indexOf(source) + 1;
  return write({ ...models, presets: [...models.presets.slice(0, at), { slug, config: { ...source.config } }, ...models.presets.slice(at)] });
}

/** Move a preset to `to`'s position; the composer chip lists presets in this order. */
export function movePreset(models: ModelSettings, from: string, to: string): Promise<unknown> {
  const slugs = models.presets.map((preset) => preset.slug);
  const presets = arrayMove(models.presets, slugs.indexOf(from), slugs.indexOf(to));
  return write({ ...models, presets });
}

export function deletePreset(models: ModelSettings, slug: string): Promise<unknown> {
  const next = { ...models, presets: models.presets.filter((preset) => preset.slug !== slug) };
  if (models.activePreset === slug) {
    const { activePreset: _drop, ...rest } = next;
    return write(rest);
  }
  return write(next);
}

/** `undefined` means subagents run on the chat config. */
export function setSubagent(models: ModelSettings, slug: string | undefined): Promise<unknown> {
  const { subagent: _old, ...rest } = models;
  return write(slug === undefined ? rest : { ...rest, subagent: slug });
}
