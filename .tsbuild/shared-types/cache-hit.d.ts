type CacheCounters = {
    input: number;
    cacheRead?: number;
    cacheWrite?: number;
};
/** Share of prompt tokens served from the provider's cache: read / (input + read + write). Undefined before any prompt token. */
export declare function cacheHitRatio(usage: CacheCounters): number | undefined;
export {};
