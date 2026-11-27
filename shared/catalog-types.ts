import type { ExpenseTier } from "./expense-tier.ts";
import type { ReasoningEffort } from "./reasoning-effort.ts";

export type CatalogPricing = {
  /** $ per prompt token (wire units). */
  prompt: number;
  /** $ per completion token. */
  completion: number;
  /** $ per cached prompt token read, when the model caches. */
  cacheRead: number | null;
  /** $ per web search request, when the model offers it. */
  webSearch: number | null;
  /** Prompt and completion $ per token once a prompt exceeds `aboveTokens`. */
  longPrompt: { aboveTokens: number; prompt: number; completion: number } | null;
};

export type CatalogReasoningCapability = {
  supported: boolean;
  mandatory: boolean;
  /** Effort slugs the wire lists, sorted by `sortEfforts`. Empty when the wire lists none. */
  supportedEfforts: ReasoningEffort[];
  defaultEffort: ReasoningEffort | null;
};

export type CatalogRow = {
  ref: string;
  provider: string;
  id: string;
  name: string;
  /** For a `~` alias, the ref it points at. */
  aliasTarget: string | null;
  description: string | null;
  /** Unix seconds the provider listed the model, when known. */
  created: number | null;
  /** ISO date of the training-data cutoff, when listed. */
  knowledgeCutoff: string | null;
  /** ISO date the provider retires the model, when announced. */
  expiresAt: string | null;
  contextLength: number | null;
  maxCompletionTokens: number | null;
  pricing: CatalogPricing | null;
  expenseTier: ExpenseTier | null;
  inputModalities: string[];
  outputModalities: string[];
  tools: boolean;
  reasoning: CatalogReasoningCapability;
  /** OpenRouter moderates prompts to this model. */
  moderated: boolean;
  /** Hugging Face repo id; present means open weights. */
  huggingFaceId: string | null;
  /** Request parameters the model accepts (wire `supported_parameters`). */
  parameters: string[];
  /** Non-null wire `default_parameters`. */
  parameterDefaults: Record<string, number | string | boolean>;
  /** $/M blended for sorting. */
  blendedPerM: number | null;
  /** Artificial Analysis agentic index from OpenRouter; for a `~` alias, its target's. Null when unscored. */
  agenticScore: number | null;
};

export type CatalogSort = "name" | "price-asc" | "context-desc" | "newest";

export const CATALOG_SORTS: { id: CatalogSort; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "price-asc", label: "Price" },
  { id: "context-desc", label: "Context" },
  { id: "newest", label: "Newest" },
];

export type CatalogFilterState = {
  search: string;
  priceTier: ExpenseTier | "all";
  inputModalities: string[];
  outputModalities: string[];
  toolsOnly: boolean;
  reasoningOnly: boolean;
  provider: string;
  maker: string;
  sort: CatalogSort;
};

export const DEFAULT_CATALOG_FILTER: CatalogFilterState = {
  search: "",
  priceTier: "all",
  inputModalities: ["text"],
  outputModalities: [],
  toolsOnly: false,
  reasoningOnly: false,
  provider: "all",
  maker: "all",
  sort: "name",
};
