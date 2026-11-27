import { describe, expect, it } from "vitest";
import type { CatalogRow } from "../shared/catalog-types.ts";
import { filterCatalog, modelMaker } from "../shared/catalog-filter.ts";
import { DEFAULT_CATALOG_FILTER } from "../shared/catalog-types.ts";

const plain = { supported: false, mandatory: false, supportedEfforts: [], defaultEffort: null };

const row = (partial: Pick<CatalogRow, "provider" | "id" | "name">): CatalogRow => ({
  ref: `${partial.provider}/${partial.id}`,
  aliasTarget: null,
  description: null,
  created: null,
  knowledgeCutoff: null,
  expiresAt: null,
  contextLength: 1_000_000,
  maxCompletionTokens: 8192,
  pricing: null,
  expenseTier: "standard",
  blendedPerM: null,
  inputModalities: ["text"],
  outputModalities: ["text"],
  tools: true,
  reasoning: plain,
  moderated: false,
  huggingFaceId: null,
  parameters: [],
  parameterDefaults: {},
  agenticScore: null,
  ...partial,
} as CatalogRow);

describe("maker is the vendor, route is the provider", () => {
  const glmOverRouter = row({ provider: "openrouter", id: "z-ai/glm-4.6", name: "GLM 4.6" });
  const claudeOverRouter = row({ provider: "openrouter", id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5" });
  const claudeDirect = row({ provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" });
  const gptDirect = row({ provider: "openai-codex", id: "gpt-5", name: "GPT-5" });
  const gptOverRouter = row({ provider: "openrouter", id: "openai/gpt-5", name: "GPT-5" });
  const rows = [glmOverRouter, claudeOverRouter, claudeDirect, gptDirect, gptOverRouter];

  it("names the OpenRouter vendor, not the route", () => {
    expect(modelMaker(glmOverRouter)).toBe("z-ai");
    expect(modelMaker(claudeOverRouter)).toBe("anthropic");
  });

  it("gives the same vendor the same maker however it is served", () => {
    expect(modelMaker(gptDirect)).toBe(modelMaker(gptOverRouter));
    expect(modelMaker(claudeDirect)).toBe(modelMaker(claudeOverRouter));
  });

  it("filters by maker across routes", () => {
    const makers = (maker: string) => filterCatalog(rows, { ...DEFAULT_CATALOG_FILTER, maker }).map((r) => r.ref).sort();
    expect(makers("anthropic")).toEqual([claudeDirect.ref, claudeOverRouter.ref].sort());
    expect(makers("openai")).toEqual([gptDirect.ref, gptOverRouter.ref].sort());
    expect(makers("z-ai")).toEqual([glmOverRouter.ref]);
  });

  it("filters by route independently of maker", () => {
    const routed = (provider: string) => filterCatalog(rows, { ...DEFAULT_CATALOG_FILTER, provider }).map((r) => r.ref).sort();
    expect(routed("openrouter")).toEqual([glmOverRouter.ref, claudeOverRouter.ref, gptOverRouter.ref].sort());
    expect(routed("anthropic")).toEqual([claudeDirect.ref]);
  });
});
