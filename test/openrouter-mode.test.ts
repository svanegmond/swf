import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";
import {
  createFactoryModels,
  parseEgressOrigin,
  requireConfiguredProviders,
  resolveDirectInference,
  resolveEgressConfig,
} from "../server/models.ts";
import { buildLiveOpenRouterProvider } from "../server/openrouter-live.ts";

const ORIGIN = "http://egress:8888";
const BASE = `${ORIGIN}/openrouter/api/v1`;
const PAIR = "SWF_EGRESS_URL and SWF_EGRESS_KEY must both be set, or neither";
const BAD_URL = "SWF_EGRESS_URL must be http:// or https://<host>[:port] with no path, userinfo, query, or hash";

const noRoutes = (async () => new Response("{}", { status: 404 })) as typeof fetch;
const grantsOpenRouter = (async () => Response.json({ routes: [{ id: "openrouter", prefix: "/openrouter" }] })) as typeof fetch;

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function egressMode() {
  const mode = resolveEgressConfig({
    SWF_EGRESS_URL: `${ORIGIN}/`,
    SWF_EGRESS_KEY: "egressor-key",
  });
  if (!mode) throw new Error("expected egress config");
  return mode;
}

describe("parseEgressOrigin", () => {
  it("accepts a bare http origin with or without a trailing slash", () => {
    expect(parseEgressOrigin(ORIGIN)).toBe(ORIGIN);
    expect(parseEgressOrigin(`${ORIGIN}/`)).toBe(ORIGIN);
  });

  it("accepts a bare https origin with or without a trailing slash", () => {
    const httpsOrigin = "https://egress.tinyplanet.ca";
    expect(parseEgressOrigin(httpsOrigin)).toBe(httpsOrigin);
    expect(parseEgressOrigin(`${httpsOrigin}/`)).toBe(httpsOrigin);
  });

  it("rejects a URL that is not a plain http or https origin", () => {
    for (const value of [
      "http://egressor:secret@egress:8888",
      "http://egress:8888/api/v1",
      "http://egress:8888/api/v1/",
      "http://egress:8888/chat",
      "http://egress:8888?q=1",
      "http://egress:8888#frag",
      "not a url",
    ]) {
      expect(() => parseEgressOrigin(value), value).toThrow(BAD_URL);
    }
  });
});

describe("resolveDirectInference and resolveEgressConfig", () => {
  it("are unset when no env is present", () => {
    expect(resolveDirectInference({})).toBeUndefined();
    expect(resolveEgressConfig({})).toBeUndefined();
    const blank = { SWF_INFERENCE_API_KEY: "  ", SWF_EGRESS_URL: " ", SWF_EGRESS_KEY: "\n" };
    expect(resolveDirectInference(blank)).toBeUndefined();
    expect(resolveEgressConfig(blank)).toBeUndefined();
  });

  it("resolves the direct key when present", () => {
    expect(resolveDirectInference({ SWF_INFERENCE_API_KEY: "  sk-laptop  " })).toEqual({ provider: "openrouter", apiKey: "sk-laptop" });
  });

  it("ignores the unprefixed OPENROUTER_API_KEY", () => {
    expect(resolveDirectInference({ OPENROUTER_API_KEY: "sk-laptop" })).toBeUndefined();
  });

  it("resolves the egress pair when present", () => {
    expect(egressMode()).toEqual({ url: `${ORIGIN}/`, key: "egressor-key" });
  });

  it("resolves direct inference and egress config orthogonally when both are set", () => {
    const env = {
      SWF_INFERENCE_API_KEY: "sk-laptop",
      SWF_EGRESS_URL: ORIGIN,
      SWF_EGRESS_KEY: "egressor-key",
    };
    expect(resolveDirectInference(env)).toEqual({ provider: "openrouter", apiKey: "sk-laptop" });
    expect(resolveEgressConfig(env)).toEqual({ url: ORIGIN, key: "egressor-key" });
  });

  it("names the provider a key is for, defaulting to openrouter", () => {
    expect(resolveDirectInference({ SWF_INFERENCE_API_KEY: "k", SWF_INFERENCE_PROVIDER: " openrouter " })).toMatchObject({ provider: "openrouter" });
    expect(resolveDirectInference({ SWF_INFERENCE_API_KEY: "k", SWF_INFERENCE_PROVIDER: "opencode" })).toEqual({
      provider: "opencode",
      apiKey: "k",
    });
  });

  it("refuses an unknown provider, listing the allowed values", () => {
    expect(() => resolveDirectInference({ SWF_INFERENCE_API_KEY: "k", SWF_INFERENCE_PROVIDER: "vercel" })).toThrow(
      'SWF_INFERENCE_PROVIDER "vercel" is not supported; use one of: openrouter, opencode',
    );
  });

  it("refuses a provider selector without a key rather than ignoring it", () => {
    expect(() => resolveDirectInference({ SWF_INFERENCE_PROVIDER: "openrouter", SWF_EGRESS_URL: ORIGIN, SWF_EGRESS_KEY: "x" })).toThrow(
      "SWF_INFERENCE_PROVIDER is set but SWF_INFERENCE_API_KEY is not",
    );
  });

  it("refuses half of the egress pair", () => {
    expect(() => resolveEgressConfig({ SWF_EGRESS_URL: ORIGIN })).toThrow(PAIR);
    expect(() => resolveEgressConfig({ SWF_EGRESS_KEY: "egressor-key" })).toThrow(PAIR);
  });
});

describe("buildLiveOpenRouterProvider egress", () => {
  it("sends the egressor key to the egress base and ignores a stored key", async () => {
    const mode = egressMode();
    const models = createModels({
      credentials: {
        read: async () => ({ type: "api_key", key: "stored-openrouter-key" }),
        list: async () => [],
        modify: async () => undefined,
        delete: async () => {},
      },
    });
    const provider = buildLiveOpenRouterProvider({ kind: "egress", origin: parseEgressOrigin(mode.url), prefix: "/openrouter", key: mode.key });
    models.setProvider(provider);
    expect(provider.id).toBe("openrouter");
    expect(provider.baseUrl).toBe(BASE);
    expect(provider.auth.oauth).toBeUndefined();
    expect(provider.getModels()).toHaveLength(0);
    const auth = await models.getAuth("openrouter");
    expect(auth?.auth).toEqual({ apiKey: "egressor-key" });
    expect(auth?.source).toBe("SWF_EGRESS_KEY");
  });
});

describe("createFactoryModels", () => {
  it("boots OpenRouter from the egress pair with the provider key absent", async () => {
    await withEnv({ SWF_INFERENCE_API_KEY: "sk-should-not-be-used" }, async () => {
      const { models, enabled } = await createFactoryModels({
        SWF_EGRESS_URL: `${ORIGIN}/`,
        SWF_EGRESS_KEY: "  egressor-key  ",
      }, new InMemoryCredentialStore(), grantsOpenRouter);
      expect(enabled).toEqual([{ provider: "openrouter", source: "router" }]);
      expect(models.getProvider("openrouter")?.id).toBe("openrouter");
      expect(models.getProvider("openrouter")?.auth.oauth).toBeUndefined();
      const auth = await models.getAuth("openrouter");
      expect(auth?.auth).toEqual({ apiKey: "egressor-key" });
      expect(models.getProvider("openrouter")?.baseUrl).toBe(BASE);
    });
  });

  it("keeps the laptop key on the live OpenRouter provider", async () => {
    const emptyCatalog = (async () => Response.json({ data: [] })) as typeof fetch;
    await withEnv(
      { SWF_INFERENCE_API_KEY: "sk-laptop", SWF_EGRESS_URL: undefined, SWF_EGRESS_KEY: undefined },
      async () => {
        const { models, enabled } = await createFactoryModels(
          { SWF_INFERENCE_API_KEY: "sk-laptop" },
          new InMemoryCredentialStore(),
          emptyCatalog,
        );
        expect(enabled).toEqual([{ provider: "openrouter", source: "key" }]);
        expect(models.getProvider("openrouter")?.id).toBe("openrouter");
        expect(models.getProvider("openrouter")?.baseUrl).toBe("https://openrouter.ai/api/v1");
        expect(models.getProvider("openrouter")?.auth.oauth).toBeDefined();
        const auth = await models.getAuth("openrouter");
        expect(auth?.auth.apiKey).toBe("sk-laptop");
        expect(auth?.auth.baseUrl).toBeUndefined();
      },
    );
  });

  it("enables nothing when the environment has no provider", async () => {
    expect((await createFactoryModels({}, new InMemoryCredentialStore())).enabled).toEqual([]);
  });

  it("enables Codex from a stored OAuth credential alone, and not from a stored api key", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("openai-codex", async () => ({ type: "api_key", key: "sk-not-oauth" }));
    expect((await createFactoryModels({}, credentials)).enabled).toEqual([]);
    await credentials.modify("openai-codex", async () => ({ type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 }));
    const { models, enabled } = await createFactoryModels({}, credentials);
    expect(enabled).toEqual([{ provider: "openai-codex", source: "login" }]);
    expect(models.getProvider("openai-codex")?.id).toBe("openai-codex");
    expect((await models.getAuth("openai-codex"))?.auth.apiKey).toBeTruthy();
  });

  it("names every remaining source when no provider is configured", () => {
    expect(() => requireConfiguredProviders([])).toThrow("SWF_EGRESS_URL and SWF_EGRESS_KEY (router)");
    expect(() => requireConfiguredProviders([])).toThrow("SWF_INFERENCE_API_KEY");
    expect(() => requireConfiguredProviders([{ provider: "openrouter", source: "router" }])).not.toThrow();
  });
});
