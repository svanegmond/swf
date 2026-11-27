import { isChatModel } from "../shared/catalog-filter.ts";
import { blendedPerMillion, expenseTierFromPricing } from "../shared/expense-tier.ts";
import { sortEfforts } from "../shared/reasoning-effort.ts";
import type { CatalogPricing, CatalogReasoningCapability, CatalogRow } from "../shared/catalog-types.ts";
import type { OpenRouterWireModel } from "./openrouter-wire.ts";

/** A wire list field, tolerating a malformed entry so one bad model cannot empty the catalog. */
function strings(value: unknown, fallback: string[] = []): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : fallback;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A model takes a reasoning setting only when the wire lists the efforts it accepts; otherwise it has none. */
function parseReasoning(entry: OpenRouterWireModel): CatalogReasoningCapability {
  const wire = entry.reasoning;
  const mandatory = wire?.mandatory === true;
  const efforts = sortEfforts(strings(wire?.supported_efforts)).filter((effort) => !mandatory || effort !== "none");
  if (efforts.length === 0) return { supported: false, mandatory: false, supportedEfforts: [], defaultEffort: null };
  const wireDefault = text(wire?.default_effort);
  return { supported: true, mandatory, supportedEfforts: efforts, defaultEffort: wireDefault && efforts.includes(wireDefault) ? wireDefault : null };
}

/** A wire price string as $; negative means "varies" (router models), which is no price. */
function price(value: unknown): number | null {
  const parsed = Number(value);
  return typeof value === "string" && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function pricingOf(entry: OpenRouterWireModel): CatalogPricing | null {
  const wire = entry.pricing;
  const prompt = price(wire?.prompt);
  const completion = price(wire?.completion);
  if (prompt === null || completion === null) return null;
  // Video, speech, and image generators list 0/0 when OpenRouter bills them per item: unknown, not free.
  const writesText = strings(entry.architecture?.output_modalities, ["text"]).includes("text");
  if (!writesText && prompt === 0 && completion === 0) return null;
  const overrides = Array.isArray(wire?.overrides) ? (wire.overrides as Record<string, unknown>[]) : [];
  const long = overrides.find((override) => typeof override?.min_prompt_tokens === "number");
  const longPrompt = long && price(long.prompt) !== null && price(long.completion) !== null
    ? { aboveTokens: long.min_prompt_tokens as number, prompt: price(long.prompt)!, completion: price(long.completion)! }
    : null;
  return { prompt, completion, cacheRead: price(wire?.input_cache_read), webSearch: price(wire?.web_search), longPrompt };
}

function priced(pricing: CatalogPricing | null): Pick<CatalogRow, "pricing" | "expenseTier" | "blendedPerM"> {
  if (!pricing) return { pricing: null, expenseTier: null, blendedPerM: null };
  return { pricing, expenseTier: expenseTierFromPricing(pricing.prompt, pricing.completion), blendedPerM: blendedPerMillion(pricing.prompt, pricing.completion) };
}

function defaults(value: unknown): Record<string, number | string | boolean> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) => ["number", "string", "boolean"].includes(typeof item))) as Record<string, number | string | boolean>;
}

const agenticIndex = (entry: OpenRouterWireModel | undefined) => entry?.benchmarks?.artificial_analysis?.agentic_index ?? null;

/** `aliasTarget` is the wire entry a `~` alias points at, whose score the alias shows. */
export function wireEntryToCatalogRow(entry: OpenRouterWireModel, aliasTarget?: OpenRouterWireModel): CatalogRow {
  const params = strings(entry.supported_parameters);
  const targetSlug = text(entry.alias_target?.slug);
  return {
    ref: `openrouter/${entry.id}`,
    provider: "openrouter",
    id: entry.id,
    name: text(entry.name) ?? entry.id,
    aliasTarget: targetSlug ? `openrouter/${targetSlug}` : null,
    description: text(entry.description),
    created: typeof entry.created === "number" ? entry.created : null,
    knowledgeCutoff: text(entry.knowledge_cutoff),
    expiresAt: text(entry.expiration_date),
    contextLength: (entry.top_provider?.context_length ?? entry.context_length) || null,
    maxCompletionTokens: entry.top_provider?.max_completion_tokens ?? null,
    ...priced(pricingOf(entry)),
    inputModalities: strings(entry.architecture?.input_modalities, ["text"]),
    outputModalities: strings(entry.architecture?.output_modalities, ["text"]),
    tools: params.includes("tools"),
    reasoning: parseReasoning(entry),
    moderated: entry.top_provider?.is_moderated === true,
    huggingFaceId: text(entry.hugging_face_id),
    parameters: params,
    parameterDefaults: defaults(entry.default_parameters),
    agenticScore: agenticIndex(entry) ?? agenticIndex(aliasTarget),
  };
}

/** Capability index keyed by ref, derived from the raw /models wire. */
export function buildCatalogIndex(entries: readonly OpenRouterWireModel[]): ReadonlyMap<string, CatalogRow> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const target = (entry: OpenRouterWireModel) => (entry.alias_target?.slug ? byId.get(entry.alias_target.slug) : undefined);
  return new Map(entries.map((entry) => [`openrouter/${entry.id}`, wireEntryToCatalogRow(entry, target(entry))] as const));
}

export type PiModelSummary = {
  provider: string;
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  /** $ per million tokens, as pi-ai reports cost. */
  cost?: { input: number; output: number; cacheRead?: number } | null;
  reasoning?: boolean;
  input?: readonly string[];
};

/** The harness's own levels, offered for a reasoning model whose provider lists no efforts. */
const HARNESS_EFFORTS = ["none", "low", "high", "max"];

/** A row for a model the OpenRouter index does not cover (Anthropic, OpenAI, Codex direct): what pi-ai knows, nothing guessed. */
export function catalogRowFromPiModel(model: PiModelSummary): CatalogRow {
  const pricing = model.cost
    ? { prompt: model.cost.input / 1_000_000, completion: model.cost.output / 1_000_000, cacheRead: model.cost.cacheRead ? model.cost.cacheRead / 1_000_000 : null, webSearch: null, longPrompt: null }
    : null;
  return {
    ref: `${model.provider}/${model.id}`,
    provider: model.provider,
    id: model.id,
    name: model.name,
    aliasTarget: null,
    description: null,
    created: null,
    knowledgeCutoff: null,
    expiresAt: null,
    contextLength: model.contextWindow ?? null,
    maxCompletionTokens: model.maxTokens ?? null,
    ...priced(pricing),
    inputModalities: [...(model.input ?? ["text"])],
    outputModalities: ["text"],
    tools: true,
    reasoning: model.reasoning
      ? { supported: true, mandatory: false, supportedEfforts: HARNESS_EFFORTS, defaultEffort: null }
      : { supported: false, mandatory: false, supportedEfforts: [], defaultEffort: null },
    moderated: false,
    huggingFaceId: null,
    parameters: [],
    parameterDefaults: {},
    agenticScore: null,
  };
}

/**
 * Every chat model pi-ai knows, enriched from the index where OpenRouter lists it, plus OpenRouter's non-chat models
 * (image, video, speech, ...), which Browse shows but only extension fields can pick.
 */
export function catalogRows(models: readonly PiModelSummary[], index: ReadonlyMap<string, CatalogRow>): CatalogRow[] {
  const chat = models.map((model) => index.get(`${model.provider}/${model.id}`) ?? catalogRowFromPiModel(model));
  return [...chat, ...[...index.values()].filter((row) => !isChatModel(row))]
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref));
}
