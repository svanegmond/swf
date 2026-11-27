import type { CompactionPolicy, CompactionSettings, ModelRef } from "@earendil-works/pi-durable";
import type { Settings } from "./config.ts";

export type CatalogModel = { provider: string; id: string; contextWindow?: number };

/** Merge harness-wide compaction with `modelOverrides` for `model` (durable `compactionPolicy` semantics). */
export function mergeCompactionPolicy(
  compaction: CompactionPolicy & Pick<CompactionSettings, "modelOverrides">,
  model: ModelRef,
): CompactionPolicy {
  const { modelOverrides, ...policy } = compaction;
  const override = modelOverrides?.[`${model.provider}/${model.modelId}`];
  return {
    enabled: override?.enabled ?? policy.enabled,
    reserveTokens: override?.reserveTokens ?? policy.reserveTokens,
    keepRecentTokens: override?.keepRecentTokens ?? policy.keepRecentTokens,
    backgroundTokens: override?.backgroundTokens ?? policy.backgroundTokens,
  };
}

/**
 * Shrink absolute compaction thresholds until they fit `contextWindow`. Returns `base` unchanged when already
 * coherent (same reference for large windows with default-sized bases).
 */
export function fitCompaction(base: CompactionPolicy, contextWindow: number): CompactionPolicy {
  const w = Math.floor(contextWindow);
  if (!Number.isFinite(w) || w <= 0) return base;

  const quarter = Math.floor(w / 4);
  const reserve = Math.min(base.reserveTokens, quarter);
  const keep = Math.min(base.keepRecentTokens, quarter);
  const postCompactionFloor = keep;
  const margin = Math.floor(w / 8);
  const gapWithoutBackground = w - reserve - postCompactionFloor - margin;

  let background = base.backgroundTokens;
  if (background > 0) {
    if (gapWithoutBackground <= 0) {
      background = 0;
    } else {
      background = Math.min(background, gapWithoutBackground);
    }
  }

  if (reserve === base.reserveTokens && keep === base.keepRecentTokens && background === base.backgroundTokens) {
    return base;
  }

  return {
    enabled: base.enabled,
    reserveTokens: reserve,
    keepRecentTokens: keep,
    backgroundTokens: background,
  };
}

export function buildCompactionOverrides(
  models: Iterable<CatalogModel>,
  base: CompactionPolicy,
): Readonly<Record<string, Partial<CompactionPolicy>>> {
  const overrides: Record<string, Partial<CompactionPolicy>> = {};
  for (const model of models) {
    const w = model.contextWindow;
    if (w === undefined || !Number.isFinite(w) || w <= 0) continue;
    const fitted = fitCompaction(base, w);
    if (fitted === base) continue;
    const key = `${model.provider}/${model.id}`;
    const partial: Partial<CompactionPolicy> = {};
    if (fitted.reserveTokens !== base.reserveTokens) partial.reserveTokens = fitted.reserveTokens;
    if (fitted.keepRecentTokens !== base.keepRecentTokens) partial.keepRecentTokens = fitted.keepRecentTokens;
    if (fitted.backgroundTokens !== base.backgroundTokens) partial.backgroundTokens = fitted.backgroundTokens;
    overrides[key] = partial;
  }
  return overrides;
}

export function compactionBaseKey(base: Settings["compaction"]): string {
  return `${base.enabled}|${base.reserveTokens}|${base.keepRecentTokens}|${base.backgroundTokens}`;
}

export type CompactionOverrideState = {
  rebuild(models: Iterable<CatalogModel>, base: Settings["compaction"]): void;
  settings(base: Settings["compaction"]): CompactionPolicy & Pick<CompactionSettings, "modelOverrides">;
  needsRebuild(base: Settings["compaction"]): boolean;
};

/** Cached `modelOverrides` map; rebuild explicitly or when the harness base compaction fields change. */
export function createCompactionOverrideState(): CompactionOverrideState {
  let baseKey = "";
  let overrides: Readonly<Record<string, Partial<CompactionPolicy>>> = {};

  return {
    rebuild(models, base) {
      baseKey = compactionBaseKey(base);
      overrides = buildCompactionOverrides(models, base);
    },
    needsRebuild(base) {
      return compactionBaseKey(base) !== baseKey;
    },
    settings(base) {
      return { ...base, modelOverrides: overrides };
    },
  };
}

/** Settings the harness and context_info read: rebuild overrides when the compaction base has changed. */
export function compactionSettings(
  state: CompactionOverrideState,
  base: Settings["compaction"],
  rebuild: () => void,
): ReturnType<CompactionOverrideState["settings"]> {
  if (state.needsRebuild(base)) rebuild();
  return state.settings(base);
}