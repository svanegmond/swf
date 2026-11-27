import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  buildCompactionOverrides,
  compactionSettings,
  createCompactionOverrideState,
  fitCompaction,
  mergeCompactionPolicy,
  type CatalogModel,
} from "../server/compaction-fit.ts";

const basePolicy = DEFAULT_COMPACTION_POLICY;

describe("fitCompaction", () => {
  it("fits 16k to hand literals (quarter / room for keep+margin)", () => {
    // W=16k → quarter=4k, margin=2k → gap after reserve+keep = 6k background
    expect(fitCompaction(basePolicy, 16_000)).toEqual({
      enabled: true,
      reserveTokens: 4_000,
      keepRecentTokens: 4_000,
      backgroundTokens: 6_000,
    });
  });

  it.each([16_000, 32_000, 40_000, 64_000] as const)("small window %i stays coherent", (w) => {
    const fitted = fitCompaction(basePolicy, w);
    const quarter = Math.floor(w / 4);
    expect(fitted.reserveTokens).toBeLessThanOrEqual(quarter);
    expect(fitted.keepRecentTokens).toBeLessThanOrEqual(quarter);
    expect(fitted.reserveTokens).toBeLessThanOrEqual(basePolicy.reserveTokens);
    expect(fitted.keepRecentTokens).toBeLessThanOrEqual(basePolicy.keepRecentTokens);
    expect(fitted.backgroundTokens).toBeLessThanOrEqual(basePolicy.backgroundTokens);
    const gap = w - fitted.reserveTokens - fitted.backgroundTokens;
    expect(gap).toBeGreaterThanOrEqual(fitted.keepRecentTokens + Math.floor(w / 8));
  });
});

describe("buildCompactionOverrides", () => {
  it("is not one-size-fits-all: small windows get entries, large do not", () => {
    const models: CatalogModel[] = [
      { provider: "p", id: "small", contextWindow: 16_000 },
      { provider: "p", id: "large", contextWindow: 200_000 },
      { provider: "p", id: "missing" },
    ];
    const map = buildCompactionOverrides(models, basePolicy);
    expect(map["p/small"]).toBeDefined();
    expect(map["p/large"]).toBeUndefined();
    expect(map["p/missing"]).toBeUndefined();
  });
});

describe("compactionSettings", () => {
  it("rebuilds overrides when the base changed before the read", () => {
    const state = createCompactionOverrideState();
    const models: CatalogModel[] = [{ provider: "p", id: "small", contextWindow: 16_000 }];
    state.rebuild(models, basePolicy);
    const next = { ...basePolicy, reserveTokens: 1_000, keepRecentTokens: 1_000, backgroundTokens: 1_000 };
    let rebuilt = 0;
    const got = compactionSettings(state, next, () => {
      rebuilt += 1;
      state.rebuild(models, next);
    });
    expect(rebuilt).toBe(1);
    expect(mergeCompactionPolicy(got, { provider: "p", modelId: "small" })).toEqual(fitCompaction(next, 16_000));
  });
});