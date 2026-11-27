import { existsSync, readFileSync } from "node:fs";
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
import type { SnippetsService } from "./snippets.ts";
import type { HarnessLoad } from "./harness-dir.ts";
import { atomicWrite } from "./fsutil.ts";
import { composePrompt, workspaceBase } from "./extensions/factory.ts";
import type { Factory } from "./factory.ts";
import { operation, type Operation } from "./operations.ts";
import { agentPromptFile, conversationAgent, conversationOwner } from "./team.ts";

export function settingsOperations(factory: Factory, snippets: SnippetsService, harnessDir: () => HarnessLoad): Operation[] {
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
        if (args.refresh) await factory.catalog?.refresh().catch(() => {});
        await factory.models.refresh();
        factory.rebuildCompactionOverrides();
        const snapshot = factory.catalog?.snapshot();
        const all = catalogRows(factory.models.getModels(), snapshot?.index ?? new Map());
        const meta = {
          providers: factory.providers,
          fetchedAt: snapshot?.fetchedAt ?? null,
          stale: snapshot?.stale ?? false,
          error: snapshot?.error ?? null,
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
    operation({
      name: "prompt_read",
      access: "read",
      description: "Read your own SYSTEM_PROMPT.md body. Pass include: [\"base\"] and/or [\"rendered\"] for the install base or the full composed prompt.",
      args: { include: opt(arr(oneOf(["base", "rendered"] as const))) },
      run: async (args, task) => {
        const agent = task ? (await conversationOwner(task.api.conversationId, task.api, factory.effective.settings, task.context))?.agent : undefined;
        if (task && !agent) throw new Error("prompt tools work only in Lead's or a member's own conversation");
        const promptFile = agentPromptFile(agent, factory.effective.store, factory.paths.promptFile);
        const text = existsSync(promptFile) ? readFileSync(promptFile, "utf8") : "";
        const want = new Set(args.include ?? []);
        const result: { text: string; base?: string; rendered?: string } = { text };
        if (want.has("base")) result.base = workspaceBase(factory.paths.workspace);
        if (want.has("rendered")) {
          result.rendered = composePrompt(result.base ?? workspaceBase(factory.paths.workspace), factory.effective, promptFile, snippets, factory.paths.workspace, agent);
        }
        return result;
      },
    }),
    operation({
      name: "prompt_write",
      description: "Replace your own SYSTEM_PROMPT.md. The next request uses the new text.",
      args: { text: str() },
      run: async (args, task) => {
        if (args.text.trim() === "") throw new Error("prompt text is empty");
        const agent = task ? await conversationAgent(task.api.conversationId, task.api, factory.effective.settings, task.context) : undefined;
        if (task && !agent) throw new Error("prompt tools work only in Lead's or a member's own conversation");
        const promptFile = agentPromptFile(agent, factory.effective.store, factory.paths.promptFile);
        atomicWrite(promptFile, args.text);
        return { ok: true };
      },
    }),
  ];
}