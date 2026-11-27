export type CacheCounters = { input: number; cacheRead?: number; cacheWrite?: number };

/** Share of prompt tokens served from the provider's cache: read / (input + read + write). Undefined before any prompt token. */
export function cacheHitRatio(usage: CacheCounters): number | undefined {
  const read = usage.cacheRead ?? 0;
  const total = usage.input + read + (usage.cacheWrite ?? 0);
  return total > 0 ? read / total : undefined;
}
