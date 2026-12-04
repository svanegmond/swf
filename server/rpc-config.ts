import { arr, bool, int, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  AGENT_CATALOG_MAX_LIMIT,
  buildCatalogFacetIndex,
  isFilteredCatalogQuery,
  queryCatalogRows,
  type CatalogQueryInput,
} from "../shared/catalog-query.ts";
import { CATALOG_SORTS } from "../shared/catalog-types.ts";
import { EXPENSE_TIERS } from "../shared/expense-tier.ts";
import { catalogRows } from "./openrouter-capability.ts";
import { EXTENSION_INFO } from "./extensions/info.ts";
import type { HarnessLoad } from "./harness-dir.ts";
import type { Factory } from "./factory.ts";
import { operation, type Operation } from "./operations.ts";

export function settingsOperations(factory: Factory, harnessDir: () => HarnessLoad): Operation[] {
  return [
    operation({
      name: "harness_list",
      access: "read",
      description: "List every installed extension: what it is for, where it comes from, whether it is on, its tools, and the harness_engineering/ modules that failed to load.",
      args: {},
      run: async () => {
        const dir = harnessDir();
        const entries = factory.registry.snapshot().installed().map((extension) => {
          const fromDir = dir.loaded.find((entry) => entry.name === extension.name);
          const info = fromDir ?? EXTENSION_INFO[extension.name] ?? { title: extension.name, description: "A harness extension." };
          return {
            name: extension.name,
            title: info.title,
            description: info.description,
            source: fromDir ? `harness_engineering/${fromDir.file}` : "built in",
            locked: extension.name === "factory" || extension.name === "team",
            enabled: factory.effective.extensionOn(extension.name),
            tools: (extension.tools ?? []).map((tool) => tool.name),
          };
        });
        return { extensions: entries, errors: dir.errors, directory: "harness_engineering/" };
      },
    }),
    operation({
      name: "models_catalog",
      access: "read",
      description:
        "Chat models with capabilities and prices. Prefer summary true or no arguments: compact facet histograms, no models array. Narrow with search, refs, or filters plus limit and offset. context_wrecker true is the uncapped matrix dump (avoid unless you truly need every row). refresh true waits for a fresh OpenRouter fetch.",
      args: {
        refresh: opt(bool({ description: "Wait for a fresh OpenRouter catalog fetch" })),
        summary: opt(bool({ description: "Compact overview: facet histograms (providers, makers, tiers, modalities). Default when no filters are set — call this first." })),
        context_wrecker: opt(bool({ description: "Uncapped dump of every catalog row (very large JSON, blows context). Last resort; use summary and filters instead." })),
        search: opt(str({ description: "Substring match on ref, name, provider, or id" })),
        priceTier: opt(oneOf([...EXPENSE_TIERS, "all"] as const, { description: "Expense tier from shared pricing bands, or all" })),
        inputModalities: opt(arr(str(), { description: "Row must support every listed input modality, e.g. text, image" })),
        outputModalities: opt(arr(str(), { description: "Row must support every listed output modality" })),
        toolsOnly: opt(bool({ description: "Only models that accept tool calls" })),
        reasoningOnly: opt(bool({ description: "Only models with reasoning effort support" })),
        provider: opt(str({ description: "Route provider id, or all when omitted" })),
        maker: opt(str({ description: "Model vendor slug (openrouter id prefix), or all when omitted" })),
        sort: opt(oneOf(CATALOG_SORTS.map((row) => row.id), { description: "Sort order for filtered results" })),
        limit: opt(int({ minimum: 1, maximum: AGENT_CATALOG_MAX_LIMIT, description: "Max rows for a filtered query (default 128)" })),
        offset: opt(int({ minimum: 0, description: "Skip rows when paging a filtered query" })),
        refs: opt(arr(str(), { description: "Return rows for these refs only; other filter fields are ignored" })),
      },
      run: async (args) => {
        let refreshError: string | null = null;
        if (args.refresh && factory.catalog) {
          try {
            await factory.catalog.refresh();
          } catch (error) {
            refreshError = error instanceof Error ? error.message : String(error);
          }
        }
        await factory.models.refresh();
        factory.rebuildCompactionOverrides();
        const snapshot = factory.catalog?.snapshot();
        const all = catalogRows(factory.models.getModels(), snapshot?.index ?? new Map());
        const meta = {
          providers: factory.providers,
          fetchedAt: snapshot?.fetchedAt ?? null,
          stale: snapshot?.stale ?? false,
          error: snapshot?.error ?? refreshError,
        };
        const query = args as CatalogQueryInput & { refresh?: boolean };
        if (query.context_wrecker === true) {
          return { models: all, ...meta };
        }
        if (isFilteredCatalogQuery(query)) {
          const { models, total, truncated } = queryCatalogRows(all, query);
          return { models, total, truncated, ...meta };
        }
        return { index: buildCatalogFacetIndex(all), ...meta };
      },
    }),
  ];
}