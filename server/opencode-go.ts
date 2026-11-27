import type { Model, ModelCost, ModelInputModality, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { withOpenCodeSessionHeader } from "@earendil-works/pi-ai/providers/opencode-headers";

const FETCH_TIMEOUT_MS = 15_000;

type OpenCodeGoApi = "openai-completions" | "openai-responses";

/**
 * The wire protocols this factory can reach through the router, keyed by the name the live /models lists under `api`.
 * Both are served below the one base URL the router allowlists (`zen/go/v1`). A model offering neither (Anthropic Messages,
 * Gemini) is not listed: the router does not forward those, so picking it could only fail.
 */
const PROTOCOLS: readonly (readonly [wire: string, api: OpenCodeGoApi])[] = [
  ["chat-completions", "openai-completions"],
  ["responses", "openai-responses"],
];

/** A cache rate is one number, or one number per cache lifetime ({ "30m": 0.125, "12h": 0.25 }). */
type CacheRate = number | Record<string, number>;
type Cache = { read?: CacheRate; write?: CacheRate };
type Price = { price?: number; cache?: Cache; overrides?: readonly { when?: { context?: { gt?: number } }; price?: number; cache?: Cache }[] };
type WireModel = {
  id: string;
  name?: string;
  type?: string;
  modalities?: { input?: readonly string[] };
  capabilities?: { reasoning?: { supported?: boolean; effort?: readonly string[] } };
  limit?: { context?: number; output?: number };
  cost?: { text?: { input?: Price; output?: Price } };
  api?: Record<string, unknown>;
};

const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const DEFAULT_CONTEXT = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

/** pi-ai's ModelCost takes a single rate, so a per-lifetime rate becomes its cheapest, the short-lived one a default session uses. */
function rate(value: CacheRate | undefined): number | undefined {
  return typeof value === "object" ? Math.min(...Object.values(value)) : value;
}

/** The live /models prices are USD per million tokens, like pi-ai's ModelCost. A `context.gt` override becomes a tier. */
function cost(wire: WireModel): ModelCost {
  const input = wire.cost?.text?.input;
  const output = wire.cost?.text?.output;
  const base = { input: input?.price ?? 0, output: output?.price ?? 0, cacheRead: rate(input?.cache?.read) ?? 0, cacheWrite: rate(input?.cache?.write) ?? 0 };
  const tiers = (input?.overrides ?? []).flatMap((override) => {
    const above = override.when?.context?.gt;
    if (typeof above !== "number") return [];
    const outputTier = (output?.overrides ?? []).find((entry) => entry.when?.context?.gt === above);
    return [{
      inputTokensAbove: above,
      input: override.price ?? base.input,
      output: outputTier?.price ?? base.output,
      cacheRead: rate(override.cache?.read) ?? base.cacheRead,
      cacheWrite: rate(override.cache?.write) ?? base.cacheWrite,
    }];
  });
  return tiers.length > 0 ? { ...base, tiers } : base;
}

/** A model that lists its efforts accepts exactly those; one that does not accept every level but cannot be switched off. */
function thinkingLevelMap(efforts: readonly string[] | undefined): ThinkingLevelMap {
  if (efforts === undefined) return { off: null };
  const map: ThinkingLevelMap = { off: efforts.includes("none") ? "none" : null };
  for (const level of EFFORT_LEVELS) if (!efforts.includes(level)) map[level] = null;
  return map;
}

/** One live /models entry as a pi-ai chat model, or nothing when it is not a chat model reachable through the router. */
export function opencodeGoModel(wire: WireModel, baseUrl: string): Model<OpenCodeGoApi> | undefined {
  if (wire.type !== "chat" || typeof wire.id !== "string") return undefined;
  const api = PROTOCOLS.find(([name]) => wire.api !== undefined && Object.hasOwn(wire.api, name))?.[1];
  if (api === undefined) return undefined;
  const reasoning = wire.capabilities?.reasoning?.supported === true;
  const input: ModelInputModality[] = wire.modalities?.input?.some((kind) => kind === "image" || kind.startsWith("image/")) ? ["text", "image"] : ["text"];
  return {
    type: "chat",
    id: wire.id,
    name: wire.name?.trim() || wire.id,
    provider: "opencode-go",
    api,
    baseUrl,
    input,
    cost: cost(wire),
    reasoning,
    ...(reasoning ? { thinkingLevelMap: thinkingLevelMap(wire.capabilities?.reasoning?.effort) } : {}),
    contextWindow: wire.limit?.context ?? DEFAULT_CONTEXT,
    maxTokens: wire.limit?.output ?? DEFAULT_MAX_TOKENS,
  };
}

/** OpenCode Go's public base when the factory holds a key directly (SWF_INFERENCE_PROVIDER=opencode). */
export const OPENCODE_GO_DIRECT_BASE_URL = "https://opencode.ai/zen/go/v1";

export type OpenCodeGoAuthSource = "SWF_EGRESS_KEY" | "SWF_INFERENCE_API_KEY";

export type OpenCodeGoMount = {
  readonly baseUrl: string;
  readonly token: string;
  /** Where the token came from; defaults to the egress key (router path). */
  readonly authSource?: OpenCodeGoAuthSource;
};

/** GET /models at the mount; throws on any answer that is not a model list. */
async function fetchWireModels(mount: OpenCodeGoMount, fetchImpl: typeof fetch): Promise<readonly WireModel[]> {
  const response = await fetchImpl(`${mount.baseUrl}/models`, {
    headers: { accept: "application/json", authorization: `Bearer ${mount.token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`OpenCode Go /models request failed: ${response.status}`);
  const body = (await response.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) throw new Error("OpenCode Go /models response has no data array");
  return body.data.filter((entry): entry is WireModel => typeof entry === "object" && entry !== null && typeof (entry as { id?: unknown }).id === "string");
}

/**
 * OpenCode Go with a live /models list. The mount is either the egress router (`<origin><prefix>/zen/go/v1`) or
 * OpenCode's public base (`OPENCODE_GO_DIRECT_BASE_URL`). There is no baked model list: a model OpenCode adds or
 * retires follows the next refresh. Auth is the mount's token (egress key or SWF_INFERENCE_API_KEY).
 */
export function buildOpenCodeGoProvider(mount: OpenCodeGoMount, fetchImpl: typeof fetch = fetch): Provider {
  const authSource: OpenCodeGoAuthSource = mount.authSource ?? "SWF_EGRESS_KEY";
  return createProvider<OpenCodeGoApi>({
    id: "opencode-go",
    name: "OpenCode Go",
    baseUrl: mount.baseUrl,
    auth: {
      apiKey: {
        name: authSource === "SWF_INFERENCE_API_KEY" ? "OpenCode Go API key" : "OpenCode Go egress key",
        resolve: async ({ signal }: { signal: AbortSignal }) => {
          signal.throwIfAborted();
          return { auth: { apiKey: mount.token, baseUrl: mount.baseUrl }, source: authSource };
        },
      },
    },
    models: [],
    fetchModels: async () => (await fetchWireModels(mount, fetchImpl)).flatMap((wire) => opencodeGoModel(wire, mount.baseUrl) ?? []),
    api: {
      "openai-completions": withOpenCodeSessionHeader(openAICompletionsApi()),
      "openai-responses": withOpenCodeSessionHeader(openAIResponsesApi()),
    },
  }) as unknown as Provider;
}
