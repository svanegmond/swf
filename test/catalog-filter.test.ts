import { describe, expect, it } from "vitest";
import type { CatalogRow } from "../shared/catalog-types.ts";
import { allowedEfforts, coerceEffort, facetCount, filterCatalog, isChatModel } from "../shared/catalog-filter.ts";
import { DEFAULT_CATALOG_FILTER } from "../shared/catalog-types.ts";

const plain = { supported: false, mandatory: false, supportedEfforts: [], defaultEffort: null };

const price = (prompt: number, completion: number) => ({ prompt, completion, cacheRead: null, webSearch: null, longPrompt: null });

const row = (partial: Partial<CatalogRow> & Pick<CatalogRow, "ref" | "name">): CatalogRow => ({
  provider: "openrouter",
  id: partial.ref.replace("openrouter/", ""),
  aliasTarget: null,
  description: null,
  created: null,
  knowledgeCutoff: null,
  expiresAt: null,
  contextLength: 1_000_000,
  maxCompletionTokens: 8192,
  pricing: price(2e-6, 8e-6),
  expenseTier: "standard",
  inputModalities: ["text", "image"],
  outputModalities: ["text"],
  tools: true,
  moderated: false,
  huggingFaceId: null,
  parameters: [],
  parameterDefaults: {},
  blendedPerM: 3.5,
  agenticScore: null,
  reasoning: { supported: true, mandatory: false, supportedEfforts: ["none", "low", "high", "max"], defaultEffort: "high" },
  ...partial,
});

describe("catalog filter", () => {
  it("filters by expense tier and reasoning toggle", () => {
    const rows = [
      row({ ref: "openrouter/a/free", name: "Free", expenseTier: "free", pricing: price(0, 0), blendedPerM: 0, reasoning: plain }),
      row({ ref: "openrouter/a/sonnet", name: "Sonnet", reasoning: { supported: true, mandatory: false, supportedEfforts: ["low", "high"], defaultEffort: "high" } }),
      row({ ref: "openrouter/a/plain", name: "Plain", reasoning: plain }),
    ];
    const onlyReasoning = filterCatalog(rows, { ...DEFAULT_CATALOG_FILTER, reasoningOnly: true, toolsOnly: false });
    expect(onlyReasoning.map((r) => r.ref)).toEqual(["openrouter/a/sonnet"]);
    expect(filterCatalog(rows, { ...DEFAULT_CATALOG_FILTER, priceTier: "free", toolsOnly: false }).map((r) => r.ref)).toEqual(["openrouter/a/free"]);
  });

  it("counts what a filter pill would give with the other filters, so a hidden model is never a silent zero", () => {
    const rows = [
      row({ ref: "openrouter/g/omni", name: "Omni", outputModalities: ["text", "video"], tools: false }),
      row({ ref: "openrouter/g/veo", name: "Veo", outputModalities: ["video"], tools: false }),
      row({ ref: "openrouter/o/chat", name: "Chat" }),
    ];
    expect(rows.map(isChatModel)).toEqual([true, false, true]);
    expect(facetCount(rows, DEFAULT_CATALOG_FILTER, { outputModalities: ["video"] })).toBe(2);
    expect(facetCount(rows, DEFAULT_CATALOG_FILTER, { toolsOnly: true })).toBe(1);
    // With text out and Tools on, no video model passes, and the Video pill says so.
    expect(facetCount(rows, { ...DEFAULT_CATALOG_FILTER, outputModalities: ["text"], toolsOnly: true }, { outputModalities: ["text", "video"] })).toBe(0);
  });

  it("sorts newest by the listing time, not the id", () => {
    const rows = [row({ ref: "openrouter/z/old", name: "Old", created: 100 }), row({ ref: "openrouter/a/new", name: "New", created: 200 })];
    expect(filterCatalog(rows, { ...DEFAULT_CATALOG_FILTER, sort: "newest" }).map((r) => r.name)).toEqual(["New", "Old"]);
  });

  it("hides none when reasoning is mandatory and coerces a stored none to the default", () => {
    const mandatory = row({ ref: "openrouter/r1", name: "R1", reasoning: { supported: true, mandatory: true, supportedEfforts: ["low", "high", "max"], defaultEffort: "high" } });
    expect(allowedEfforts(mandatory)).toEqual(["low", "high", "max"]);
    expect(coerceEffort("none", mandatory)).toBe("high");
    expect(coerceEffort("max", row({ ref: "openrouter/p", name: "P", reasoning: plain }))).toBe("none");
  });
});
