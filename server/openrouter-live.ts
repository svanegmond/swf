import { createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { openRouterCost } from "@earendil-works/pi-ai/providers/openrouter-api";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openrouterImagesApi } from "@earendil-works/pi-ai/api/openrouter-images.lazy";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import type { Model, ModelCost, ModelInputModality } from "@earendil-works/pi-ai";
import type { OpenRouterPricing } from "@earendil-works/pi-ai/providers/openrouter-api";
import { isChatModel } from "../shared/catalog-filter.ts";
import type { CatalogRow } from "../shared/catalog-types.ts";
import { OpenRouterCatalog } from "./openrouter-catalog.ts";
import { wireEntryToCatalogRow } from "./openrouter-capability.ts";
import type { OpenRouterModelsResponse, OpenRouterWireModel } from "./openrouter-wire.ts";

const OPENROUTER_API_PATH = "/api/v1";
const OPENROUTER_DIRECT_URL = `https://openrouter.ai${OPENROUTER_API_PATH}`;
/** Every model OpenRouter lists, not only chat: Browse shows image, video, speech, and other models too. */
const OPENROUTER_MODELS_PATH = "/models?output_modalities=all";
const OPENROUTER_FETCH_TIMEOUT_MS = 15_000;
const SWF_EGRESS_KEY = "SWF_EGRESS_KEY";

// OpenRouter mount discriminated by auth mode — no import from models.ts to avoid cycles.
type OpenRouterMount =
  | { readonly kind: "direct"; readonly apiKey?: string }
  | { readonly kind: "egress"; readonly origin: string; readonly prefix: string; readonly key: string };

type OpenRouterChatApi = "openai-completions" | "anthropic-messages";

const ZERO_COST: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * OpenRouter Anthropic chat ids: pinned (`anthropic/…`) and latest-resolution aliases (`~anthropic/…`).
 * Alias ids must still use the Messages API so pi-ai attaches `cache_control`; a bare `startsWith("anthropic/")`
 * check leaves aliases on openai-completions with no cache breakpoints (full-price input every turn).
 */
export function isOpenRouterAnthropicId(id: string): boolean {
  return id.startsWith("anthropic/") || id.startsWith("~anthropic/");
}

/**
 * What a model accepts as input. pi-ai swaps images for a text placeholder only when the model does not list "image",
 * so a text-only model must not claim it, or an earlier image in the conversation is sent and the provider refuses.
 */
function modelInput(row: Pick<CatalogRow, "inputModalities">): ModelInputModality[] {
  return row.inputModalities.includes("image") ? ["text", "image"] : ["text"];
}

/** Slug fallback: trim and use id when name is absent or blank. */
export function displayName(entry: Pick<OpenRouterWireModel, "id" | "name">): string {
  const trimmed = typeof entry.name === "string" ? entry.name.trim() : "";
  return trimmed.length > 0 ? trimmed : entry.id;
}

/** Parse and filter the wire response body. Throws on unexpected shape. */
export function parseModelsJson(body: unknown): OpenRouterModelsResponse {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { data?: unknown }).data)) {
    throw new Error("OpenRouter /models response has no data array");
  }
  const data = ((body as { data: unknown[] }).data).filter(
    (entry): entry is OpenRouterWireModel =>
      typeof entry === "object" &&
      entry !== null &&
      "id" in entry &&
      typeof (entry as { id: unknown }).id === "string",
  );
  return { data };
}

/**
 * Map the chat entries of the wire to pi-ai chat Model records. What counts as chat and as reasoning is decided once, by the catalog row.
 * Anthropic models speak the Messages API, whose client appends /v1/messages, so their base drops the trailing /v1.
 */
export function mapWireChatToPiModels(
  entries: readonly OpenRouterWireModel[],
  baseUrl: string = OPENROUTER_DIRECT_URL,
): readonly Model<OpenRouterChatApi>[] {
  return entries.flatMap((entry): Model<OpenRouterChatApi>[] => {
    const row = wireEntryToCatalogRow(entry);
    if (!isChatModel(row)) return [];
    const anthropic = isOpenRouterAnthropicId(entry.id);
    const api: OpenRouterChatApi = anthropic ? "anthropic-messages" : "openai-completions";
    const contextWindow = entry.top_provider?.context_length ?? entry.context_length ?? 128_000;
    const maxTokens = entry.top_provider?.max_completion_tokens ?? 8_192;
    const cost: ModelCost = entry.pricing ? openRouterCost(entry.pricing as OpenRouterPricing) : ZERO_COST;
    // A reasoning setting is sent only to models that list the efforts they accept; the rest get no reasoning field.
    const reasoning = row.reasoning.supported;
    // Reasoning off becomes effort "none" only where the model accepts it (a mandatory-reasoning row never lists none); otherwise no reasoning field is sent.
    const thinkingLevelMap = reasoning && !row.reasoning.supportedEfforts.includes("none") ? { off: null } : undefined;
    return [{
      type: "chat",
      id: entry.id,
      name: displayName(entry),
      provider: "openrouter",
      api,
      baseUrl: api === "anthropic-messages" ? baseUrl.replace(/\/v1$/, "") : baseUrl,
      input: modelInput(row),
      cost,
      reasoning,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      // Keep 1h Anthropic cache when PI_CACHE_RETENTION=long (server/index.ts); Messages API applies cache_control.
      ...(anthropic ? { compat: { supportsLongCacheRetention: true } } : {}),
      contextWindow,
      maxTokens,
    } satisfies Model<OpenRouterChatApi>];
  });
}

const mountBaseUrl = (mount: OpenRouterMount) => (mount.kind === "egress" ? `${mount.origin.replace(/\/+$/, "")}${mount.prefix}${OPENROUTER_API_PATH}` : OPENROUTER_DIRECT_URL);

/** The raw GET /models body. /models is public; the key is sent when the mount has one (the egress router needs it). */
async function fetchModelsBody(mount: OpenRouterMount, fetchImpl: typeof globalThis.fetch): Promise<unknown> {
  const key = mount.kind === "egress" ? mount.key : mount.apiKey;
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers["authorization"] = `Bearer ${key}`;
  const response = await fetchImpl(`${mountBaseUrl(mount)}${OPENROUTER_MODELS_PATH}`, {
    headers,
    signal: AbortSignal.timeout(OPENROUTER_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`OpenRouter /models request failed: ${response.status}`);
  return (await response.json()) as unknown;
}

export interface LiveOpenRouterDeps {
  readonly fetch?: typeof globalThis.fetch;
  /** Disk cache for the raw /models body. Omitted means memory only. */
  readonly cacheFile?: string;
  /** Called after a background catalog refresh, so the caller can republish pi-ai's model list. */
  readonly onUpdate?: () => void;
}

export function openRouterCatalog(mount: OpenRouterMount, deps: LiveOpenRouterDeps = {}): OpenRouterCatalog {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  return new OpenRouterCatalog({
    fetchBody: () => fetchModelsBody(mount, fetchImpl),
    parse: (body) => parseModelsJson(body).data,
    cacheFile: deps.cacheFile,
    onUpdate: deps.onUpdate,
  });
}

/**
 * Build a live OpenRouter provider. Chat models come from the catalog (GET /models, cached) on refresh; the
 * static chat baseline is intentionally empty. Image and classifier API implementations
 * are copied from the stock openrouter shell.
 */
export function buildLiveOpenRouterProvider(mount: OpenRouterMount, catalog: OpenRouterCatalog = openRouterCatalog(mount)) {
  const shellAuth = openrouterProvider().auth;
  const directKey = mount.kind === "direct" ? mount.apiKey : undefined;
  const auth =
    mount.kind === "egress"
      ? {
          apiKey: {
            name: "OpenRouter egress key",
            resolve: async ({ signal }: { signal: AbortSignal }) => {
              signal.throwIfAborted();
              return { auth: { apiKey: mount.key }, source: SWF_EGRESS_KEY };
            },
          },
        }
      : directKey
        ? {
            ...shellAuth,
            apiKey: {
              name: "SWF_INFERENCE_API_KEY",
              resolve: async ({ signal }: { signal: AbortSignal }) => {
                signal.throwIfAborted();
                return { auth: { apiKey: directKey }, source: "SWF_INFERENCE_API_KEY" };
              },
            },
          }
        : shellAuth;
  return createProvider({
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: mountBaseUrl(mount),
    auth,
    models: [],
    fetchModels: async () => mapWireChatToPiModels((await catalog.ensure()).wire, mountBaseUrl(mount)),
    api: {
      "anthropic-messages": anthropicMessagesApi(),
      "openai-completions": openAICompletionsApi(),
    },
    images: { "openrouter-images": openrouterImagesApi() },
    classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
  });
}

/** Register a live OpenRouter provider and return its catalog. Both direct and egress use this path. Idempotent. */
export function registerOpenRouter(models: MutableModels, mount: OpenRouterMount, deps?: LiveOpenRouterDeps): OpenRouterCatalog {
  const catalog = openRouterCatalog(mount, deps);
  catalog.load();
  models.setProvider(buildLiveOpenRouterProvider(mount, catalog) as never);
  return catalog;
}
