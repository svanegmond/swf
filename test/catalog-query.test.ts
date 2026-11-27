import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCatalogIndex, catalogRows, wireEntryToCatalogRow } from "../server/openrouter-capability.ts";
import {
  AGENT_CATALOG_DEFAULT_LIMIT,
  AGENT_CATALOG_MAX_LIMIT,
  buildCatalogFacetIndex,
  queryCatalogRows,
} from "../shared/catalog-query.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const BYTE_BUDGET = 32 * 1024;

function fixtureCatalogRows() {
  const wire = JSON.parse(readFileSync(join(root, "test/fixtures/openrouter-models.json"), "utf8")).data;
  const index = buildCatalogIndex(wire.map(wireEntryToCatalogRow));
  const chatList = wire
    .filter((e: { architecture?: { output_modalities?: string[] } }) => (e.architecture?.output_modalities ?? ["text"]).includes("text"))
    .map((e: { id: string; name?: string; context_length?: number }) => ({
      provider: "openrouter",
      id: e.id,
      name: e.name ?? e.id,
      contextWindow: e.context_length ?? 128_000,
      maxTokens: 16_000,
      input: ["text"],
      reasoning: false,
    }));
  return { all: catalogRows(chatList, index), wireCount: wire.length };
}

describe("catalog query", () => {
  it("default index stays bounded on the OpenRouter fixture", () => {
    const { all } = fixtureCatalogRows();
    const index = buildCatalogFacetIndex(all);
    const payload = {
      index,
      providers: [{ provider: "openrouter", source: "key" }],
      fetchedAt: null,
      stale: false,
      error: null,
    };
    expect(index.total).toBe(all.length);
    expect(index.chat).toBeGreaterThan(0);
    expect(payload).not.toHaveProperty("models");
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(BYTE_BUDGET);
  });

  it("filters widen results when constraints relax", () => {
    const { all } = fixtureCatalogRows();
    const tight = queryCatalogRows(all, { toolsOnly: true, limit: 500 });
    const wide = queryCatalogRows(all, { limit: 500 });
    expect(wide.models.length).toBeGreaterThan(tight.models.length);
    expect(wide.models.length).toBeLessThanOrEqual(500);
    expect(tight.models.length).toBeLessThanOrEqual(tight.total);
  });

  it("defaults a filtered query to 128 rows", () => {
    const { all } = fixtureCatalogRows();
    expect(all.length).toBeGreaterThan(AGENT_CATALOG_DEFAULT_LIMIT);
    const page = queryCatalogRows(all, { search: "" });
    expect(page.models).toHaveLength(AGENT_CATALOG_DEFAULT_LIMIT);
    expect(page.truncated).toBe(true);
    expect(page.total).toBeGreaterThan(AGENT_CATALOG_DEFAULT_LIMIT);
  });

  it("returns each ref once and caps the list", () => {
    const { all } = fixtureCatalogRows();
    const [first, second] = all;
    const duped = queryCatalogRows(all, { refs: [first!.ref, first!.ref, second!.ref] });
    expect(duped.models.map((row) => row.ref)).toEqual([first!.ref, second!.ref]);
    expect(duped.truncated).toBe(false);
    const many = Array.from({ length: AGENT_CATALOG_MAX_LIMIT + 1 }, (_, index) => ({ ...first!, ref: `synth/${index}` }));
    const capped = queryCatalogRows(many, { refs: many.map((row) => row.ref) });
    expect(capped.models).toHaveLength(AGENT_CATALOG_MAX_LIMIT);
    expect(capped.total).toBe(many.length);
    expect(capped.truncated).toBe(true);
  });

  it("full matrix matches prior kitchen-sink entry count on the fixture", () => {
    const { all, wireCount } = fixtureCatalogRows();
    expect(all.length).toBe(wireCount);
    expect(Buffer.byteLength(JSON.stringify({ models: all }))).toBeGreaterThan(BYTE_BUDGET - 10_000);
    expect(Buffer.byteLength(JSON.stringify({ models: all }))).toBeLessThanOrEqual(286_000);
  });
});