import type { CatalogFilterState, CatalogRow } from "./catalog-types.ts";
import type { ReasoningEffort } from "./reasoning-effort.ts";
/** Whether the model can run as a chat agent (it writes text). Image, video, speech, embedding, and similar models cannot. */
export declare function isChatModel(row: CatalogRow): boolean;
/**
 * Who makes the model, the same vendor however it is served: `z-ai` for `openrouter/z-ai/...`, `openai` for Codex.
 * Not the route; `row.provider` is that.
 */
export declare function modelMaker(row: CatalogRow): string;
/** How many rows `filterCatalog` keeps with `change` applied on top of `state`: the count a filter pill would give. */
export declare function facetCount(rows: CatalogRow[], state: CatalogFilterState, change: Partial<CatalogFilterState>): number;
/** Single client and server definition for Browse models filtering. */
export declare function filterCatalog(rows: CatalogRow[], state: CatalogFilterState): CatalogRow[];
/** Efforts a reasoning picker may offer for a ref. A mandatory-reasoning model never offers none. */
export declare function allowedEfforts(row: CatalogRow | undefined): ReasoningEffort[];
/** The stored effort when the ref allows it, else the ref's default, else its first allowed effort. */
export declare function coerceEffort(effort: ReasoningEffort, row: CatalogRow | undefined): ReasoningEffort;
