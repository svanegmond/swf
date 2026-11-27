import type { CredentialStore } from "@earendil-works/pi-ai";
import { createModels, type Models, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { EnabledProvider } from "../shared/protocol.ts";
import { CATALOG_TTL_MS, type OpenRouterCatalog } from "./openrouter-catalog.ts";
import { buildCursorProvider, CURSOR_PROVIDER_ID } from "./cursor-provider.ts";
import { buildOpenCodeGoProvider, OPENCODE_GO_DIRECT_BASE_URL } from "./opencode-go.ts";
import { type LiveOpenRouterDeps, registerOpenRouter } from "./openrouter-live.ts";

export type EgressOrigin = string & { readonly __brand: "EgressOrigin" };

/** A router the factory reached: its canonical origin, the key it accepted, and the routes it granted. */
export type EgressRoutes = {
  readonly origin: EgressOrigin;
  readonly key: string;
  readonly routes: ReadonlyMap<EgressRouteId, string>;
};

const INFERENCE_KEY = "SWF_INFERENCE_API_KEY";
const INFERENCE_PROVIDER = "SWF_INFERENCE_PROVIDER";
const EGRESS_URL = "SWF_EGRESS_URL";
const EGRESS_KEY = "SWF_EGRESS_KEY";

/**
 * Providers a direct SWF_INFERENCE_API_KEY can be for. Adding one is one row: the pi-ai provider id it enables and
 * how to register it from the key. `opencode` is OpenCode Go only (not OpenCode Zen). The optional catalog is what
 * the boot refresh and the Settings picker read (OpenRouter only today).
 */
const INFERENCE_PROVIDERS = {
  openrouter: {
    providerId: "openrouter",
    register: (models: MutableModels, apiKey: string, deps: LiveOpenRouterDeps): OpenRouterCatalog | undefined =>
      registerOpenRouter(models, { kind: "direct", apiKey }, deps),
  },
  opencode: {
    providerId: "opencode-go",
    register: (models: MutableModels, apiKey: string, deps: LiveOpenRouterDeps): OpenRouterCatalog | undefined => {
      models.setProvider(
        buildOpenCodeGoProvider(
          { baseUrl: OPENCODE_GO_DIRECT_BASE_URL, token: apiKey, authSource: INFERENCE_KEY },
          deps.fetch ?? fetch,
        ) as never,
      );
      return undefined;
    },
  },
} as const;

export type InferenceProvider = keyof typeof INFERENCE_PROVIDERS;

const DEFAULT_INFERENCE_PROVIDER: InferenceProvider = "openrouter";

function isInferenceProvider(value: string): value is InferenceProvider {
  return Object.hasOwn(INFERENCE_PROVIDERS, value);
}

export type DirectInferenceConfig = {
  readonly provider: InferenceProvider;
  readonly apiKey: string;
};

export type EgressConfig = {
  readonly url: string;
  readonly key: string;
};

function filled(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function canonicalEgressOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;
  if (url.pathname.replace(/\/+$/, "") !== "") return undefined;
  return url.origin;
}

function isEgressOrigin(value: string): value is EgressOrigin {
  return canonicalEgressOrigin(value) === value;
}

export function parseEgressOrigin(value: string): EgressOrigin {
  const canonical = canonicalEgressOrigin(value);
  if (canonical === undefined || !isEgressOrigin(canonical)) {
    throw new Error("SWF_EGRESS_URL must be http:// or https://<host>[:port] with no path, userinfo, query, or hash");
  }
  return canonical;
}

export function resolveDirectInference(env: NodeJS.ProcessEnv): DirectInferenceConfig | undefined {
  const apiKey = filled(env, INFERENCE_KEY);
  const providerName = filled(env, INFERENCE_PROVIDER);
  if (providerName !== undefined && !isInferenceProvider(providerName)) {
    throw new Error(`${INFERENCE_PROVIDER} "${providerName}" is not supported; use one of: ${Object.keys(INFERENCE_PROVIDERS).join(", ")}`);
  }
  if (providerName !== undefined && apiKey === undefined) {
    throw new Error(`${INFERENCE_PROVIDER} is set but ${INFERENCE_KEY} is not; set the key, or unset ${INFERENCE_PROVIDER}`);
  }
  if (!apiKey) return undefined;
  return { provider: (providerName as InferenceProvider | undefined) ?? DEFAULT_INFERENCE_PROVIDER, apiKey };
}

export function resolveEgressConfig(env: NodeJS.ProcessEnv): EgressConfig | undefined {
  const url = filled(env, EGRESS_URL);
  const key = filled(env, EGRESS_KEY);
  if ((url === undefined) !== (key === undefined)) {
    throw new Error("SWF_EGRESS_URL and SWF_EGRESS_KEY must both be set, or neither");
  }
  if (!url || !key) return undefined;
  return { url, key };
}

const DISCOVERY_TIMEOUT_MS = 5000;

const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");

/**
 * The router upstreams this factory mounts as models, each with the apiKey the router accepts: the plain key as the
 * LAST dot-segment, shaped the way pi-ai inspects it. Codex parses its key as a JWT for chatgpt_account_id
 * (api/openai-codex-responses.js extractAccountId, the router substitutes the real account). Anthropic treats a key
 * containing "sk-ant-oat" as OAuth (api/anthropic-messages.js isOAuthToken). The keys are the router's upstream ids for
 * models (equal to pi's provider ids); Google upstreams are tool routes the factory never mounts.
 */
const ROUTE_TOKENS = {
  openrouter: (key) => key,
  "openai-codex": (key) =>
    [segment({ alg: "none", typ: "JWT" }), segment({ "https://api.openai.com/auth": { chatgpt_account_id: "egress" } }), key].join("."),
  anthropic: (key) => ["sk-ant-oat01-egress", "egress", key].join("."),
  "opencode-go": (key) => key,
} as const satisfies Record<string, (key: string) => string>;

export type EgressRouteId = keyof typeof ROUTE_TOKENS;

const EGRESS_ROUTE_IDS: ReadonlySet<string> = new Set(Object.keys(ROUTE_TOKENS));

function isEgressRouteId(value: unknown): value is EgressRouteId {
  return typeof value === "string" && EGRESS_ROUTE_IDS.has(value);
}

export function routeToken(routeId: EgressRouteId, key: string): string {
  return ROUTE_TOKENS[routeId](key);
}

/** Route prefixes come from the router, so a hostile or broken one must not steer requests off the router's origin. */
function validPrefix(prefix: unknown): string | undefined {
  if (typeof prefix !== "string" || !prefix.startsWith("/")) return undefined;
  if (prefix.includes("//") || prefix.includes("..") || /[?#\s\\]/.test(prefix)) return undefined;
  return prefix.replace(/\/+$/, "");
}

/** Granted route id to router-chosen prefix. Unknown ids are skipped silently, a known id with a bad prefix with a warning. */
export function parseGrantedRoutes(body: unknown): Map<EgressRouteId, string> {
  const routes = typeof body === "object" && body !== null ? (body as { routes?: unknown }).routes : undefined;
  if (!Array.isArray(routes)) throw new Error("response has no routes array");
  const granted = new Map<EgressRouteId, string>();
  for (const route of routes) {
    const entry = typeof route === "object" && route !== null ? (route as { id?: unknown; prefix?: unknown }) : {};
    if (!isEgressRouteId(entry.id)) continue;
    const prefix = validPrefix(entry.prefix);
    if (prefix === undefined) {
      console.warn(`[models] egress route ${entry.id} ignored: invalid prefix`);
      continue;
    }
    granted.set(entry.id, prefix);
  }
  return granted;
}

/** The router cannot serve right now: unreachable, timing out, erroring, or answering nonsense. Boot continues without it. */
export class EgressRouterUnavailable extends Error {}

/** The router answered 401 or 403: it is up and rejects this key. A configuration error, fatal at boot. */
export class EgressRouterRefused extends Error {}

/** Routes the router grants this egressor. Throws EgressRouterUnavailable or EgressRouterRefused, naming what to fix. */
export async function discoverEgressRoutes(
  mode: EgressConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<EgressRoutes> {
  const where = `${mode.url.replace(/\/+$/, "")}/routes`;
  try {
    const origin = parseEgressOrigin(mode.url);
    const response = await fetchImpl(`${origin}/routes`, {
      headers: { authorization: `Bearer ${mode.key}` },
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      throw new EgressRouterRefused(
        `Egress router at ${where} refused SWF_EGRESS_KEY (HTTP ${response.status}). Fix SWF_EGRESS_KEY, or set ${INFERENCE_KEY} to use a provider key directly.`,
      );
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { origin, key: mode.key, routes: parseGrantedRoutes(await response.json()) };
  } catch (error) {
    if (error instanceof EgressRouterRefused) throw error;
    const reason = error instanceof Error ? error.message : "request failed";
    throw new EgressRouterUnavailable(`Egress router route discovery failed at ${where} (${reason})`);
  }
}

function viaEgress(
  mode: EgressRoutes,
  routeId: Exclude<EgressRouteId, "openrouter">,
  prefix: string,
  direct: Provider,
  name: string,
): Provider {
  const baseUrl = `${mode.origin}${prefix}`;
  const sse = routeId === "openai-codex";
  return {
    ...direct,
    baseUrl,
    auth: {
      apiKey: {
        name,
        resolve: async ({ signal }) => {
          signal.throwIfAborted();
          return { auth: { apiKey: routeToken(routeId, mode.key), baseUrl }, source: EGRESS_KEY };
        },
      },
    },
    ...(sse
      ? {
          stream: (model, context, options) => direct.stream(model, context, { ...options, transport: "sse" } as never),
          streamSimple: (model, context, options) => direct.streamSimple(model, context, { ...options, transport: "sse" }),
        }
      : {}),
  };
}

/** The router refuses WebSocket upgrades on OAuth routes, so Codex through it must use SSE (StreamOptions.transport). */
export function codexViaEgress(mode: EgressRoutes, prefix: string): Provider {
  return viaEgress(mode, "openai-codex", prefix, openaiCodexProvider() as Provider, "Codex egress key");
}

export function anthropicViaEgress(mode: EgressRoutes, prefix: string): Provider {
  return viaEgress(mode, "anthropic", prefix, anthropicProvider() as Provider, "Anthropic egress key");
}

export const CODEX_PROVIDER_ID = "openai-codex";
export const ANTHROPIC_PROVIDER_ID = "anthropic";
export const OPENCODE_GO_PROVIDER_ID = "opencode-go";

/** Anthropic with only the stored OAuth login: a Pi-stored api_key entry or an ANTHROPIC_* env var must not reach it. */
function anthropicLogin(): Provider {
  const provider = anthropicProvider() as Provider;
  return { ...provider, auth: { oauth: provider.auth.oauth } } as Provider;
}

/**
 * pi-ai lets a stored credential own its provider, so a login in auth.json would shadow a router grant for the same
 * provider and its egress auth would never resolve. A routed provider therefore reads no stored entry: the router holds that login.
 */
function hideRoutedProviders(credentials: CredentialStore, hidden: Set<string>): CredentialStore {
  return {
    read: async (providerId, options) => (hidden.has(providerId) ? undefined : credentials.read(providerId, options)),
    list: async (options) => (await credentials.list(options)).filter((entry) => !hidden.has(entry.providerId)),
    modify: (providerId, fn, options) => credentials.modify(providerId, fn, options),
    delete: (providerId, options) => credentials.delete(providerId, options),
  };
}

/**
 * pi-ai Models for each provider, each from its first available source: the router's grant, then a stored OAuth login in
 * auth.json (Codex, Anthropic). SWF_INFERENCE_API_KEY, when set, wins for its provider (SWF_INFERENCE_PROVIDER, default
 * openrouter): that provider goes direct and the router is not asked to serve models (Google integrations still use it).
 * Unprefixed provider env vars are never read. A configured router that is unavailable at boot is logged and skipped
 * until the next grant refresh, so stored logins still serve; one that rejects the key throws.
 * Real providers only, never a mock. `credentials` is the persistent store pi-ai refreshes tokens through.
 */
export async function createFactoryModels(
  env: NodeJS.ProcessEnv,
  credentials: CredentialStore,
  fetchImpl: typeof fetch = fetch,
  catalogCacheFile?: string,
) {
  const enabled: EnabledProvider[] = [];
  const catalogCell: { current: OpenRouterCatalog | undefined } = { current: undefined };
  const direct = resolveDirectInference(env);
  const egress = resolveEgressConfig(env);
  const directProviderId = direct ? INFERENCE_PROVIDERS[direct.provider].providerId : undefined;
  let router: EgressRoutes | undefined;
  if (egress) {
    try {
      router = await discoverEgressRoutes(egress, fetchImpl);
    } catch (error) {
      if (!(error instanceof EgressRouterUnavailable)) throw error;
      console.warn(
        `[models] ${error.message}. Grant refresh will keep trying; continuing with stored logins. Start the router or fix SWF_EGRESS_URL.`,
      );
    }
  }
  const hidden = new Set<string>();
  const store = hideRoutedProviders(credentials, hidden);
  const models = createModels({ credentials: store });
  const catalogDeps: LiveOpenRouterDeps = {
    fetch: fetchImpl,
    cacheFile: catalogCacheFile,
    onUpdate: () => void models.refresh({ providers: ["openrouter"] }).catch(() => {}),
  };
  let applied: string | undefined;
  let openRouterMountKey: string | undefined;

  function routeSignature(router: EgressRoutes | undefined): string {
    return router
      ? [...router.routes.entries()]
          .sort(([a], [b]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
          .map(([id, prefix]) => `${id}=${prefix}`)
          .join("\n")
      : "";
  }

  /** Present/prefix/origin/key for OpenRouter only; empty when OpenRouter is not mounted. */
  function openRouterIdentity(router: EgressRoutes | undefined): string {
    if (direct?.provider === "openrouter") return `direct:${direct.apiKey}`;
    const prefix = router?.routes.get("openrouter");
    if (router === undefined || prefix === undefined) return "";
    return `egress:${router.origin}:${prefix}:${router.key}`;
  }

  async function apply(router: EgressRoutes | undefined, boot: boolean): Promise<void> {
    const signature = routeSignature(router);
    if (!boot && signature === applied) return;
    const openRouterChanged = boot || openRouterIdentity(router) !== openRouterMountKey;
    const granted = new Set<string>(router ? [...router.routes.keys()].filter((id) => id !== directProviderId) : []);
    for (const id of [...hidden]) if (!granted.has(id)) hidden.delete(id);
    for (const id of granted) hidden.add(id);
    const stored = await store.list().catch((error: unknown) => {
      console.error(`[models] stored OAuth login unavailable: ${error instanceof Error ? error.message : "credential store failed"}`);
      return [];
    });
    const loggedIn = (providerId: string) => stored.some((entry) => entry.providerId === providerId && entry.type === "oauth");
    const mounted: EnabledProvider[] = [];

    if (direct?.provider === "openrouter") {
      if (boot) catalogCell.current = INFERENCE_PROVIDERS.openrouter.register(models, direct.apiKey, catalogDeps);
      mounted.push({ provider: "openrouter", source: "key" });
    } else {
      const openrouterPrefix = router?.routes.get("openrouter");
      if (router && openrouterPrefix !== undefined) {
        if (openRouterChanged) {
          catalogCell.current = registerOpenRouter(
            models,
            { kind: "egress", origin: router.origin, prefix: openrouterPrefix, key: router.key },
            catalogDeps,
          );
        }
        mounted.push({ provider: "openrouter", source: "router" });
      } else if (openRouterChanged) {
        models.deleteProvider("openrouter");
        catalogCell.current = undefined;
      }
    }

    const codexPrefix = router?.routes.get(CODEX_PROVIDER_ID);
    if (router && codexPrefix !== undefined) {
      models.setProvider(codexViaEgress(router, codexPrefix) as never);
      mounted.push({ provider: CODEX_PROVIDER_ID, source: "router" });
    } else if (loggedIn(CODEX_PROVIDER_ID)) {
      models.setProvider(openaiCodexProvider() as never);
      mounted.push({ provider: CODEX_PROVIDER_ID, source: "login" });
    } else {
      models.deleteProvider(CODEX_PROVIDER_ID);
    }

    const anthropicPrefix = router?.routes.get("anthropic");
    if (router && anthropicPrefix !== undefined) {
      models.setProvider(anthropicViaEgress(router, anthropicPrefix) as never);
      mounted.push({ provider: ANTHROPIC_PROVIDER_ID, source: "router" });
    } else if (loggedIn(ANTHROPIC_PROVIDER_ID)) {
      models.setProvider(anthropicLogin() as never);
      mounted.push({ provider: ANTHROPIC_PROVIDER_ID, source: "login" });
    } else {
      models.deleteProvider(ANTHROPIC_PROVIDER_ID);
    }

    if (direct?.provider === "opencode") {
      if (boot) INFERENCE_PROVIDERS.opencode.register(models, direct.apiKey, catalogDeps);
      mounted.push({ provider: OPENCODE_GO_PROVIDER_ID, source: "key" });
    } else {
      const opencodeGoPrefix = router?.routes.get("opencode-go");
      if (router && opencodeGoPrefix !== undefined) {
        const baseUrl = `${router.origin}${opencodeGoPrefix}/zen/go/v1`;
        models.setProvider(buildOpenCodeGoProvider({ baseUrl, token: routeToken("opencode-go", router.key) }, fetchImpl) as never);
        mounted.push({ provider: OPENCODE_GO_PROVIDER_ID, source: "router" });
      } else {
        models.deleteProvider(OPENCODE_GO_PROVIDER_ID);
      }
    }

    if (loggedIn(CURSOR_PROVIDER_ID)) {
      models.setProvider(buildCursorProvider() as never);
      mounted.push({ provider: CURSOR_PROVIDER_ID, source: "login" });
    } else {
      models.deleteProvider(CURSOR_PROVIDER_ID);
    }

    enabled.splice(0, enabled.length, ...mounted);

    if (mounted.some((entry) => entry.provider === OPENCODE_GO_PROVIDER_ID)) {
      const { errors } = await models.refresh({ providers: [OPENCODE_GO_PROVIDER_ID], force: true });
      const failure = errors.get(OPENCODE_GO_PROVIDER_ID);
      if (failure && boot) console.warn(`[models] opencode-go model refresh failed at boot (${failure instanceof Error ? failure.message : "refresh failed"}); no OpenCode Go models until the next refresh`);
      if (failure && !boot) console.warn(`[models] opencode-go model refresh failed after a grant change (${failure instanceof Error ? failure.message : "refresh failed"}); keeping the previous list`);
    }

    if (mounted.some((entry) => entry.provider === CURSOR_PROVIDER_ID)) {
      const { errors } = await models.refresh({ providers: [CURSOR_PROVIDER_ID], force: true, allowNetwork: true });
      const failure = errors.get(CURSOR_PROVIDER_ID);
      if (failure && boot) console.warn(`[models] cursor model refresh failed at boot (${failure instanceof Error ? failure.message : "refresh failed"}); no Cursor models until the next refresh`);
      if (failure && !boot) console.warn(`[models] cursor model refresh failed after a grant change (${failure instanceof Error ? failure.message : "refresh failed"}); keeping the previous list`);
    }

    if (openRouterChanged && catalogCell.current) {
      try {
        await models.refresh({ providers: ["openrouter"], force: true });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "refresh failed";
        console.warn(`[models] openrouter catalog refresh failed ${boot ? "at boot" : "after a grant change"} (${reason}); picker stays empty until models.catalog`);
      }
    }

    applied = signature;
    openRouterMountKey = openRouterIdentity(router);
  }

  await apply(router, true);

  async function syncEgressGrants(): Promise<void> {
    if (!egress) return;
    try {
      await apply(await discoverEgressRoutes(egress, fetchImpl), false);
    } catch (error) {
      if (error instanceof EgressRouterRefused) {
        console.error(`[models] egress grant refresh refused (${error.message}); unmounting router providers`);
        await apply(undefined, false);
        return;
      }
      if (error instanceof EgressRouterUnavailable) {
        console.warn(`[models] egress grant refresh skipped (${error.message})`);
        return;
      }
      throw error;
    }
  }

  return {
    models,
    enabled,
    catalogCell,
    syncEgressGrants: egress ? syncEgressGrants : undefined,
  };
}

/**
 * Re-run the dynamic providers' refresh (OpenRouter, OpenCode Go) on a fixed interval so a long-running factory picks up
 * new and retired models without anyone opening Settings. Returns the stop function.
 */
export function scheduleCatalogRefresh(
  models: Pick<Models, "refresh">,
  everyMsOrOptions: number | { everyMs?: number; onRefreshed?: () => void } = CATALOG_TTL_MS,
): () => void {
  const everyMs = typeof everyMsOrOptions === "number" ? everyMsOrOptions : (everyMsOrOptions.everyMs ?? CATALOG_TTL_MS);
  const onRefreshed = typeof everyMsOrOptions === "number" ? undefined : everyMsOrOptions.onRefreshed;
  const run = () => {
    void models
      .refresh()
      .then(() => onRefreshed?.())
      .catch(() => {});
  };
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** How often a running factory re-reads egress grants. A failed read keeps the providers already mounted. */
export const EGRESS_GRANT_REFRESH_MS = 60_000;

export function scheduleEgressGrantRefresh(
  sync: () => Promise<void>,
  everyMs = EGRESS_GRANT_REFRESH_MS,
  onRefreshed?: () => void,
): () => Promise<void> {
  let chain = Promise.resolve();
  const timer = setInterval(() => {
    chain = chain
      .then(sync)
      .then(() => {
        onRefreshed?.();
      })
      .catch((error: unknown) => {
        console.warn(`[models] egress grant refresh failed (${error instanceof Error ? error.message : "refresh failed"})`);
      });
  }, everyMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await chain;
  };
}

/** Model a fresh factory seeds as active, per provider; each id is in that provider's pi-ai registry. */
const PROVIDER_DEFAULT_MODEL: Record<string, string> = {
  openrouter: "nvidia/nemotron-3-ultra-550b-a55b:free",
  "openai-codex": "gpt-6.1-terra",
  anthropic: "claude-sonnet-5-5",
  cursor: "composer-2.5",
};

/** Active ref for a fresh factory: the default of the first enabled provider that has one, so the first turn can run. */
export function defaultActiveRef(enabled: readonly EnabledProvider[]): string | undefined {
  const provider = enabled.find(({ provider }) => Object.hasOwn(PROVIDER_DEFAULT_MODEL, provider))?.provider;
  return provider && `${provider}/${PROVIDER_DEFAULT_MODEL[provider]}`;
}

export function requireConfiguredProviders(enabled: readonly EnabledProvider[]): void {
  if (enabled.length > 0) return;
  throw new Error(
    "No model provider configured: set SWF_EGRESS_URL and SWF_EGRESS_KEY (router), store an OAuth login in Pi's auth.json (Codex: `npm run login`; Cursor: `npm run login -- cursor`), or set SWF_INFERENCE_API_KEY (a provider key used directly, SWF_INFERENCE_PROVIDER names the provider; default openrouter).",
  );
}

/** `provider/modelId` where modelId may itself contain slashes (openrouter/anthropic/claude-haiku-4.5). */
export function parseModelRef(text: string): ModelRef {
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) throw new Error(`Model "${text}" must look like provider/modelId`);
  return { provider: text.slice(0, slash), modelId: text.slice(slash + 1) };
}
