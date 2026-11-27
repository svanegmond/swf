import type { CatalogFilterState, CatalogRow, CatalogSort } from "./catalog-types.ts";
import type { ReasoningEffort } from "./reasoning-effort.ts";

const SORTS: Record<CatalogSort, (a: CatalogRow, b: CatalogRow) => number> = {
  name: (a, b) => a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref),
  "price-asc": (a, b) => (a.blendedPerM ?? Infinity) - (b.blendedPerM ?? Infinity),
  "context-desc": (a, b) => (b.contextLength ?? 0) - (a.contextLength ?? 0),
  newest: (a, b) => (b.created ?? 0) - (a.created ?? 0),
};

/** Whether the model can run as a chat agent (it writes text). Image, video, speech, embedding, and similar models cannot. */
export function isChatModel(row: CatalogRow): boolean {
  return row.outputModalities.includes("text");
}

/** Direct providers whose models are made by someone other than the provider's name. */
const MAKER_OF_PROVIDER: Record<string, string> = { "openai-codex": "openai" };

/**
 * Who makes the model, the same vendor however it is served: `z-ai` for `openrouter/z-ai/...`, `openai` for Codex.
 * Not the route; `row.provider` is that.
 */
export function modelMaker(row: CatalogRow): string {
  if (row.provider === "openrouter") return row.id.replace(/^~/, "").split("/")[0]!;
  return MAKER_OF_PROVIDER[row.provider] ?? row.provider;
}

/** How many rows `filterCatalog` keeps with `change` applied on top of `state`: the count a filter pill would give. */
export function facetCount(rows: CatalogRow[], state: CatalogFilterState, change: Partial<CatalogFilterState>): number {
  return filterCatalog(rows, { ...state, ...change }).length;
}

/** Single client and server definition for Browse models filtering. */
export function filterCatalog(rows: CatalogRow[], state: CatalogFilterState): CatalogRow[] {
  const needle = state.search.trim().toLowerCase();
  const has = (have: string[], wanted: string[]) => wanted.every((mod) => have.includes(mod));
  return rows
    .filter(
      (row) =>
        (!needle || `${row.ref} ${row.name} ${row.provider} ${row.id}`.toLowerCase().includes(needle)) &&
        (state.priceTier === "all" || row.expenseTier === state.priceTier) &&
        has(row.inputModalities, state.inputModalities) &&
        has(row.outputModalities, state.outputModalities) &&
        (!state.toolsOnly || row.tools) &&
        (!state.reasoningOnly || row.reasoning.supported) &&
        (state.provider === "all" || row.provider === state.provider) &&
        (state.maker === "all" || modelMaker(row) === state.maker),
    )
    .sort(SORTS[state.sort]);
}

/** Efforts a reasoning picker may offer for a ref. A mandatory-reasoning model never offers none. */
export function allowedEfforts(row: CatalogRow | undefined): ReasoningEffort[] {
  if (!row?.reasoning.supported) return [];
  const efforts = row.reasoning.supportedEfforts;
  return row.reasoning.mandatory ? efforts.filter((effort) => effort !== "none") : efforts;
}

/** The stored effort when the ref allows it, else the ref's default, else its first allowed effort. */
export function coerceEffort(effort: ReasoningEffort, row: CatalogRow | undefined): ReasoningEffort {
  const allowed = allowedEfforts(row);
  if (allowed.length === 0) return "none";
  if (allowed.includes(effort)) return effort;
  const fallback = row?.reasoning.defaultEffort;
  return fallback && allowed.includes(fallback) ? fallback : allowed[0]!;
}
