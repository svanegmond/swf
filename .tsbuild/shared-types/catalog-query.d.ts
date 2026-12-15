import { type CatalogRow, type CatalogSort } from "./catalog-types.ts";
import type { ExpenseTier } from "./expense-tier.ts";
export declare const AGENT_CATALOG_MAX_LIMIT = 500;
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
type CatalogFacetIndex = {
    total: number;
    chat: number;
    providers: {
        id: string;
        count: number;
    }[];
    makers: {
        id: string;
        count: number;
    }[];
    expenseTier: {
        id: string;
        count: number;
    }[];
    inputModalities: {
        id: string;
        count: number;
    }[];
    outputModalities: {
        id: string;
        count: number;
    }[];
    tools: number;
    reasoning: number;
};
type CatalogQueryRows = {
    models: CatalogRow[];
    total: number;
    truncated: boolean;
};
/** Global facet histograms over the same row universe as `context_wrecker: true` (unfiltered catalogRows). */
export declare function buildCatalogFacetIndex(rows: readonly CatalogRow[]): CatalogFacetIndex;
/** True when the RPC should return bounded rows instead of the index or full matrix. */
export declare function isFilteredCatalogQuery(input: CatalogQueryInput): boolean;
/** Bounded rows: shared filterCatalog semantics, optional refs lookup, paging. */
export declare function queryCatalogRows(rows: readonly CatalogRow[], input: CatalogQueryInput): CatalogQueryRows;
export {};
