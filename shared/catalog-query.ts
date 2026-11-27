import { filterCatalog, isChatModel, modelMaker } from "./catalog-filter.ts";
import { DEFAULT_CATALOG_FILTER, type CatalogFilterState, type CatalogRow, type CatalogSort } from "./catalog-types.ts";
import type { ExpenseTier } from "./expense-tier.ts";

/** Default page size when a filtered query omits limit. */
export const AGENT_CATALOG_DEFAULT_LIMIT = 128;
export const AGENT_CATALOG_MAX_LIMIT = 500;

export type CatalogQueryInput = {
  summary?: boolean;
  context_wrecker?: boolean;
  search?: string;
  priceTier?: ExpenseTier | "all";
  inputModalities?: readonly string[];
  outputModalities?: readonly string[];
  toolsOnly?: boolean;
  reasoningOnly?: boolean;
  provider?: string;
  maker?: string;
  sort?: CatalogSort;
  limit?: number;
  offset?: number;
  refs?: readonly string[];
};

export type CatalogFacetIndex = {
  total: number;
  chat: number;
  providers: { id: string; count: number }[];
  makers: { id: string; count: number }[];
  expenseTier: { id: string; count: number }[];
  inputModalities: { id: string; count: number }[];
  outputModalities: { id: string; count: number }[];
  tools: number;
  reasoning: number;
};

export type CatalogQueryRows = {
  models: CatalogRow[];
  total: number;
  truncated: boolean;
};

function countBy(rows: readonly CatalogRow[], key: (row: CatalogRow) => string): { id: string; count: number }[] {
  const tallies = new Map<string, number>();
  for (const row of rows) tallies.set(key(row), (tallies.get(key(row)) ?? 0) + 1);
  return [...tallies.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

function modalityCounts(rows: readonly CatalogRow[], pick: (row: CatalogRow) => readonly string[]): { id: string; count: number }[] {
  const tallies = new Map<string, number>();
  for (const row of rows) for (const mod of pick(row)) tallies.set(mod, (tallies.get(mod) ?? 0) + 1);
  return [...tallies.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => Number(b.id === "text") - Number(a.id === "text") || b.count - a.count || a.id.localeCompare(b.id));
}

/** Global facet histograms over the same row universe as `context_wrecker: true` (unfiltered catalogRows). */
export function buildCatalogFacetIndex(rows: readonly CatalogRow[]): CatalogFacetIndex {
  let chat = 0;
  let tools = 0;
  let reasoning = 0;
  for (const row of rows) {
    if (isChatModel(row)) chat++;
    if (row.tools) tools++;
    if (row.reasoning.supported) reasoning++;
  }
  return {
    total: rows.length,
    chat,
    providers: countBy(rows, (row) => row.provider),
    makers: countBy(rows, (row) => modelMaker(row)),
    expenseTier: countBy(rows, (row) => row.expenseTier ?? "unknown"),
    inputModalities: modalityCounts(rows, (row) => row.inputModalities),
    outputModalities: modalityCounts(rows, (row) => row.outputModalities),
    tools,
    reasoning,
  };
}

function agentFilterState(input: CatalogQueryInput): CatalogFilterState {
  return {
    search: input.search ?? DEFAULT_CATALOG_FILTER.search,
    priceTier: input.priceTier ?? DEFAULT_CATALOG_FILTER.priceTier,
    inputModalities: input.inputModalities ? [...input.inputModalities] : DEFAULT_CATALOG_FILTER.inputModalities,
    outputModalities: input.outputModalities ? [...input.outputModalities] : DEFAULT_CATALOG_FILTER.outputModalities,
    toolsOnly: input.toolsOnly ?? DEFAULT_CATALOG_FILTER.toolsOnly,
    reasoningOnly: input.reasoningOnly ?? DEFAULT_CATALOG_FILTER.reasoningOnly,
    provider: input.provider ?? DEFAULT_CATALOG_FILTER.provider,
    maker: input.maker ?? DEFAULT_CATALOG_FILTER.maker,
    sort: input.sort ?? DEFAULT_CATALOG_FILTER.sort,
  };
}

/** True when the RPC should return bounded rows instead of the index or full matrix. */
export function isFilteredCatalogQuery(input: CatalogQueryInput): boolean {
  return (
    (input.refs?.length ?? 0) > 0 ||
    input.search !== undefined ||
    input.priceTier !== undefined ||
    input.inputModalities !== undefined ||
    input.outputModalities !== undefined ||
    input.toolsOnly !== undefined ||
    input.reasoningOnly !== undefined ||
    input.provider !== undefined ||
    input.maker !== undefined ||
    input.sort !== undefined ||
    input.limit !== undefined ||
    input.offset !== undefined
  );
}

/** Bounded rows: shared filterCatalog semantics, optional refs lookup, paging. */
export function queryCatalogRows(rows: readonly CatalogRow[], input: CatalogQueryInput): CatalogQueryRows {
  if (input.refs?.length) {
    const byRef = new Map(rows.map((row) => [row.ref, row]));
    const seen = new Set<string>();
    const matched: CatalogRow[] = [];
    for (const ref of input.refs) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const row = byRef.get(ref);
      if (row) matched.push(row);
    }
    const models = matched.slice(0, AGENT_CATALOG_MAX_LIMIT);
    return { models, total: matched.length, truncated: matched.length > models.length };
  }
  const filtered = filterCatalog([...rows], agentFilterState(input));
  const total = filtered.length;
  const limit = Math.min(Math.max(1, input.limit ?? AGENT_CATALOG_DEFAULT_LIMIT), AGENT_CATALOG_MAX_LIMIT);
  const offset = Math.max(0, input.offset ?? 0);
  const models = filtered.slice(offset, offset + limit);
  return { models, total, truncated: offset + models.length < total };
}