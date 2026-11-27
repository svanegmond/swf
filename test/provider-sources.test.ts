import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileCredentialStore } from "../server/credential-store.ts";
import { openFactory } from "../server/factory.ts";
import { CURSOR_PROVIDER_ID } from "../server/cursor-provider.ts";
import { createFactoryModels, requireConfiguredProviders, scheduleEgressGrantRefresh } from "../server/models.ts";
import * as openrouterLive from "../server/openrouter-live.ts";
import { makePaths } from "../server/paths.ts";
import { hostState, routerRoutes } from "./support/router.ts";

const BASE = "http://egress:8888";
const ROUTER_ENV = { SWF_EGRESS_URL: BASE, SWF_EGRESS_KEY: "egressor-key" };
const ROUTES = routerRoutes(hostState(), "main");
const PI_ROUTES = routerRoutes(hostState(), "pi");
const routesFetch = (async () => Response.json({ routes: ROUTES })) as typeof fetch;
const routerDown = (async () => {
  throw new TypeError("fetch failed");
}) as typeof fetch;
const emptyCatalog = (async () => Response.json({ data: [] })) as typeof fetch;

const storeFile = () => join(mkdtempSync(join(tmpdir(), "swf-sources-")), "auth.json");
const oauth = (access: string, expires = Date.now() + 3_600_000) => ({ type: "oauth" as const, access, refresh: `${access}-refresh`, expires });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider discovery order: router, then stored login", () => {
  it("prefers a router grant over a stored login", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => oauth("login-token"));
    const { enabled, models } = await createFactoryModels(
      ROUTER_ENV,
      credentials,
      routesFetch,
    );
    expect(enabled).toContainEqual({ provider: "anthropic", source: "router" });
    expect(enabled).not.toContainEqual(expect.objectContaining({ provider: "anthropic", source: "login" }));
    expect((await models.getAuth("anthropic"))?.auth.apiKey).toMatch(/^sk-ant-oat01-egress\./);
  });

  it("prefers the router grant over a stored Codex login", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("openai-codex", async () => oauth("codex-login"));
    const { enabled } = await createFactoryModels({ ...ROUTER_ENV }, credentials, routesFetch);
    expect(enabled).toEqual([
      { provider: "openrouter", source: "router" },
      { provider: "openai-codex", source: "router" },
      { provider: "anthropic", source: "router" },
    ]);
  });
});

describe("OpenCode Go", () => {
  const wire = (id: string, api: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id,
    name: id.toUpperCase(),
    type: "chat",
    modalities: { input: ["text", "image/png"] },
    capabilities: { reasoning: { supported: true, effort: ["low", "high"] } },
    limit: { context: 200_000, output: 16_000 },
    cost: { text: { input: { price: 1, cache: { read: 0.1 } }, output: { price: 2 } } },
    api,
    ...extra,
  });
  const live = {
    data: [
      wire("beam", { "chat-completions": {} }),
      wire("luna", { responses: {} }, { cost: { text: { input: { price: 1, cache: { read: 0.1, write: { "30m": 1.25, "12h": 2.5 } }, overrides: [{ when: { context: { gt: 100_000 } }, price: 2, cache: { write: { "30m": 2.5 } } }] }, output: { price: 2, overrides: [{ when: { context: { gt: 100_000 } }, price: 4 }] } } } }),
      wire("claude", { messages: {} }),
      wire("embed", { "chat-completions": {} }, { type: "embedding" }),
    ],
  };
  function router(body: () => unknown) {
    const urls: { url: string; authorization: string | null }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
      if (url.endsWith("/routes")) return Response.json({ routes: PI_ROUTES });
      if (url.endsWith("/opencode-go/zen/go/v1/models")) return Response.json(body());
      return Response.json({ data: [] });
    }) as typeof fetch;
    return { fetchImpl, urls };
  }

  it("lists what the router's /models lists now, by protocol, and follows a model disappearing", async () => {
    let body: unknown = live;
    const { fetchImpl, urls } = router(() => body);
    const { enabled, models } = await createFactoryModels(ROUTER_ENV, new InMemoryCredentialStore(), fetchImpl);
    expect(enabled).toContainEqual({ provider: "opencode-go", source: "router" });
    const listed = () => models.getProvider("opencode-go")!.getModels().map((model) => `${model.id}:${model.api}`).sort();
    expect(listed()).toEqual(["beam:openai-completions", "luna:openai-responses"]);
    const beam = models.getProvider("opencode-go")!.getModels().find((model) => model.id === "beam")!;
    expect(beam).toMatchObject({ baseUrl: `${BASE}/opencode-go/zen/go/v1`, input: ["text", "image"], contextWindow: 200_000, maxTokens: 16_000, reasoning: true });
    expect(beam.cost).toMatchObject({ input: 1, output: 2, cacheRead: 0.1 });
    expect(beam.thinkingLevelMap).toMatchObject({ off: null, medium: null, xhigh: null });
    expect(urls.find((entry) => entry.url.endsWith("/opencode-go/zen/go/v1/models"))?.authorization).toBe("Bearer egressor-key");
    expect((await models.getAuth("opencode-go"))?.auth.apiKey).toBe("egressor-key");

    const luna = models.getProvider("opencode-go")!.getModels().find((model) => model.id === "luna")!;
    expect(luna.cost).toEqual({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25, tiers: [{ inputTokensAbove: 100_000, input: 2, output: 4, cacheRead: 0.1, cacheWrite: 2.5 }] });

    body = { data: [live.data[1]] };
    await models.refresh({ providers: ["opencode-go"], force: true });
    expect(listed()).toEqual(["luna:openai-responses"]);
  });

  it("is enabled only when the router grants it", async () => {
    const withheld = await createFactoryModels(ROUTER_ENV, new InMemoryCredentialStore(), routesFetch);
    expect(withheld.enabled.map(({ provider }) => provider)).not.toContain("opencode-go");
    expect(withheld.models.getProvider("opencode-go")).toBeUndefined();
  });

  it("still boots, with no models, when /models fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/routes") ? Response.json({ routes: PI_ROUTES }) : new Response("no", { status: 500 })) as typeof fetch;
    const { enabled, models } = await createFactoryModels(ROUTER_ENV, new InMemoryCredentialStore(), failing);
    expect(enabled).toContainEqual({ provider: "opencode-go", source: "router" });
    expect(models.getProvider("opencode-go")!.getModels()).toEqual([]);
    expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain("opencode-go model refresh failed");
  });

  it("registers OpenCode Go direct from SWF_INFERENCE_PROVIDER=opencode while still mounting other router grants", async () => {
    const urls: string[] = [];
    const spy = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      if (String(input).endsWith("/routes")) return Response.json({ routes: PI_ROUTES });
      if (String(input).endsWith("/models")) return Response.json(live);
      return Response.json({ data: [] });
    }) as typeof fetch;
    const { enabled, models } = await createFactoryModels(
      { ...ROUTER_ENV, SWF_INFERENCE_API_KEY: "oc-direct", SWF_INFERENCE_PROVIDER: "opencode" },
      new InMemoryCredentialStore(),
      spy,
    );
    expect(enabled).toEqual([
      { provider: "openrouter", source: "router" },
      { provider: "openai-codex", source: "router" },
      { provider: "anthropic", source: "router" },
      { provider: "opencode-go", source: "key" },
    ]);
    expect(models.getProvider("opencode")).toBeUndefined();
    expect(models.getProvider("openrouter")).toBeDefined();
    expect(models.getProvider("opencode-go")!.baseUrl).toBe("https://opencode.ai/zen/go/v1");
    expect(models.getProvider("opencode-go")!.getModels().map((model) => model.id).sort()).toEqual(["beam", "luna"]);
    expect((await models.getAuth("opencode-go"))?.auth.apiKey).toBe("oc-direct");
    expect((await models.getAuth("opencode-go"))?.source).toBe("SWF_INFERENCE_API_KEY");
    expect(urls.some((url) => url.includes("/routes"))).toBe(true);
    expect(urls.some((url) => url.startsWith("https://opencode.ai/zen/go/v1/models"))).toBe(true);
  });
});

describe("prefix-only keys", () => {
  it("ignores unprefixed and removed provider keys entirely", async () => {
    const { enabled, models } = await createFactoryModels(
      {
        ANTHROPIC_API_KEY: "sk-ant",
        OPENAI_API_KEY: "sk-openai",
        OPENROUTER_API_KEY: "sk-or",
        SWF_ANTHROPIC_API_KEY: "sk-ant-removed",
        SWF_OPENAI_API_KEY: "sk-openai-removed",
      },
      new InMemoryCredentialStore(),
    );
    expect(enabled).toEqual([]);
    expect(models.getProvider("anthropic")).toBeUndefined();
    expect(models.getProvider("openai")).toBeUndefined();
    expect(models.getProvider("openrouter")).toBeUndefined();
    expect(() => requireConfiguredProviders(enabled)).toThrow("SWF_INFERENCE_API_KEY");
  });
});

describe("router failure", () => {
  it("boots without the router when it is down, warning with the URL and reason, and serves a stored login", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => oauth("login-token"));
    const { enabled, models } = await createFactoryModels(ROUTER_ENV, credentials, routerDown);
    expect(enabled).toEqual([{ provider: "anthropic", source: "login" }]);
    expect(models.getProvider("openrouter")).toBeUndefined();
    const line = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(line).toContain("http://egress:8888/routes");
    expect(line).toContain("fetch failed");
    expect(line).toContain("Grant refresh will keep trying");
    warn.mockRestore();
  });

  it("stops boot when the router rejects the key, even with a stored login", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => oauth("login-token"));
    const rejects = (async () => new Response("no", { status: 401 })) as typeof fetch;
    await expect(createFactoryModels(ROUTER_ENV, credentials, rejects)).rejects.toThrow(/refused SWF_EGRESS_KEY \(HTTP 401\).*SWF_INFERENCE_API_KEY/);
  });

  it("stops boot on an unknown SWF_INFERENCE_PROVIDER, listing the allowed values", async () => {
    await expect(
      createFactoryModels({ SWF_INFERENCE_API_KEY: "k", SWF_INFERENCE_PROVIDER: "nope" }, new InMemoryCredentialStore(), emptyCatalog),
    ).rejects.toThrow("use one of: openrouter, opencode");
  });

  it("with a dead router, no key and no login, boots empty and requireConfiguredProviders stops it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { enabled } = await createFactoryModels(ROUTER_ENV, new InMemoryCredentialStore(), routerDown);
    expect(enabled).toEqual([]);
    expect(() => requireConfiguredProviders(enabled)).toThrow("SWF_INFERENCE_API_KEY");
  });

  it("mounts Cursor from a stored login when the router is down", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(CURSOR_PROVIDER_ID, async () => oauth("cursor-login"));
    const { enabled, models } = await createFactoryModels(ROUTER_ENV, credentials, routerDown);
    expect(enabled).toContainEqual({ provider: CURSOR_PROVIDER_ID, source: "login" });
    expect(models.getProvider(CURSOR_PROVIDER_ID)?.id).toBe(CURSOR_PROVIDER_ID);
    warn.mockRestore();
  });

  it("still boots direct inference when the router is unreachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { enabled } = await createFactoryModels(
      { ...ROUTER_ENV, SWF_INFERENCE_API_KEY: "sk-or-direct" },
      new InMemoryCredentialStore(),
      routerDown,
    );
    expect(enabled).toEqual([{ provider: "openrouter", source: "key" }]);
  });

  it("with an inference key, a router URL and an egress key set, overrides only the named provider and still mounts other router grants", async () => {
    const urls: string[] = [];
    const spy = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      if (String(input).endsWith("/routes")) return Response.json({ routes: ROUTES });
      return Response.json({ data: [] });
    }) as typeof fetch;
    const { enabled, models } = await createFactoryModels(
      { ...ROUTER_ENV, SWF_INFERENCE_API_KEY: "sk-or-direct" },
      new InMemoryCredentialStore(),
      spy,
    );
    expect(enabled).toEqual([
      { provider: "openrouter", source: "key" },
      { provider: "openai-codex", source: "router" },
      { provider: "anthropic", source: "router" },
    ]);
    expect(models.getProvider("openrouter")?.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect((await models.getAuth("openrouter"))?.auth.apiKey).toBe("sk-or-direct");
    expect(urls.some((url) => url.startsWith(`${BASE}/routes`))).toBe(true);
  });
});

describe("Anthropic OAuth from a fake auth.json", () => {
  it("reads a stored login, refreshes it once across stores, and keeps other entries", async () => {
    const file = storeFile();
    const seed = new FileCredentialStore(file, ["anthropic"]);
    await seed.modify("anthropic", async () => ({ type: "oauth", access: "old-access", refresh: "refresh-1", expires: Date.now() - 1000 }));
    const tokenFetch = vi.fn(async (_url: string, init: { body: string }) => {
      expect(String(init.body)).toContain("refresh-1");
      await new Promise((done) => setTimeout(done, 20));
      return Response.json({ access_token: "new-access", refresh_token: "refresh-2", expires_in: 3600 });
    });
    vi.stubGlobal("fetch", tokenFetch);
    const a = await createFactoryModels({}, new FileCredentialStore(file));
    const b = await createFactoryModels({}, new FileCredentialStore(file));
    expect(a.enabled).toEqual([{ provider: "anthropic", source: "login" }]);
    const auths = await Promise.all([a.models.getAuth("anthropic"), b.models.getAuth("anthropic")]);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    for (const auth of auths) expect(auth?.auth.apiKey).toBe("new-access");
    expect(await new FileCredentialStore(file).read("anthropic")).toMatchObject({ type: "oauth", refresh: "refresh-2" });
  });

  it("ignores a Pi-stored Anthropic api_key entry and any ANTHROPIC_* env var", async () => {
    const file = storeFile();
    await new FileCredentialStore(file, ["anthropic"]).modify("anthropic", async () => ({ type: "api_key", key: "sk-ant-pi-stored" }));
    const { enabled, models } = await createFactoryModels({ ANTHROPIC_AUTH_TOKEN: "env-token" }, new FileCredentialStore(file));
    expect(enabled).toEqual([]);
    expect(models.getProvider("anthropic")).toBeUndefined();
  });

  it("writes only the anthropic entry and leaves other providers in auth.json alone", async () => {
    const file = storeFile();
    const seed = new FileCredentialStore(file, ["anthropic"]);
    await seed.modify("anthropic", async () => ({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() - 1000 }));
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    raw.deepseek = { type: "api_key", key: "untouched" };
    writeFileSync(file, JSON.stringify(raw));
    vi.stubGlobal("fetch", async () => Response.json({ access_token: "new", refresh_token: "r2", expires_in: 3600 }));
    const { models } = await createFactoryModels({}, new FileCredentialStore(file));
    await models.getAuth("anthropic");
    const after = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(after.deepseek).toEqual({ type: "api_key", key: "untouched" });
    expect(after.anthropic).toMatchObject({ type: "oauth", refresh: "r2" });
  });
});

describe("egress grants after boot", () => {
  function routesFetch(routes: () => { id: string; prefix: string; permissions: string[] }[], fail: () => boolean) {
    return (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/routes")) {
        if (fail()) throw new TypeError("fetch failed");
        return Response.json({ routes: routes() });
      }
      return Response.json({ data: [] });
    }) as typeof fetch;
  }

  it("mounts a grant added after boot and removes it when the grant is revoked, without restarting", async () => {
    let routes = ROUTES.filter((route) => route.id !== "anthropic");
    let down = false;
    const { models, enabled, syncEgressGrants } = await createFactoryModels(
      ROUTER_ENV,
      new InMemoryCredentialStore(),
      routesFetch(() => routes, () => down),
    );
    expect(models.getProvider("anthropic")).toBeUndefined();
    routes = ROUTES;
    await syncEgressGrants!();
    expect(enabled).toContainEqual({ provider: "anthropic", source: "router" });
    expect((await models.getAuth("anthropic"))?.auth.apiKey).toMatch(/^sk-ant-oat01-egress\./);
    down = true;
    await syncEgressGrants!();
    expect((await models.getAuth("anthropic"))?.auth.apiKey).toMatch(/^sk-ant-oat01-egress\./);
    down = false;
    routes = ROUTES.filter((route) => route.id !== "anthropic");
    await syncEgressGrants!();
    expect(models.getProvider("anthropic")).toBeUndefined();
    expect(enabled.some((entry) => entry.provider === "anthropic")).toBe(false);
    await syncEgressGrants!();
    expect(models.getProvider("anthropic")).toBeUndefined();
  });

  it("uses a stored login again when the router revokes that grant", async () => {
    let routes = ROUTES;
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => oauth("login-token"));
    const { models, enabled, syncEgressGrants } = await createFactoryModels(
      ROUTER_ENV,
      credentials,
      routesFetch(() => routes, () => false),
    );
    expect(enabled).toContainEqual({ provider: "anthropic", source: "router" });
    routes = ROUTES.filter((route) => route.id !== "anthropic");
    await syncEgressGrants!();
    expect(enabled).toContainEqual({ provider: "anthropic", source: "login" });
    expect((await models.getAuth("anthropic"))?.auth.apiKey).toBe("login-token");
  });

  it("re-reads grants on its interval and stops when the timer is cleared", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const stop = scheduleEgressGrantRefresh(async () => {
      calls += 1;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);
    await stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(2);
    vi.useRealTimers();
  });

  it("rebuilds after a grant sync and skips the rebuild when the sync throws", async () => {
    vi.useFakeTimers();
    let syncs = 0;
    let refreshed = 0;
    const stop = scheduleEgressGrantRefresh(
      async () => {
        syncs += 1;
        if (syncs === 2) throw new Error("down");
      },
      1_000,
      () => {
        refreshed += 1;
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect([syncs, refreshed]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([syncs, refreshed]).toEqual([2, 1]);
    await stop();
    vi.useRealTimers();
  });

  it("stop awaits an in-flight egress sync before returning", async () => {
    vi.useFakeTimers();
    let finish: (() => void) | undefined;
    const stop = scheduleEgressGrantRefresh(
      () =>
        new Promise<void>((done) => {
          finish = done;
        }),
      1_000,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finish).toBeTypeOf("function");
    const stopping = stop();
    finish!();
    await stopping;
    vi.useRealTimers();
  });

  it("leaves OpenRouter stable when only another route grant changes", async () => {
    const registerSpy = vi.spyOn(openrouterLive, "registerOpenRouter");
    let routes = ROUTES.filter((route) => route.id !== "anthropic");
    const { models, syncEgressGrants } = await createFactoryModels(
      ROUTER_ENV,
      new InMemoryCredentialStore(),
      routesFetch(() => routes, () => false),
    );
    const openrouter = models.getProvider("openrouter")!;
    const before = { baseUrl: openrouter.baseUrl, ids: openrouter.getModels().map((model) => model.id).sort() };
    expect(registerSpy).toHaveBeenCalledTimes(1);
    registerSpy.mockClear();
    routes = ROUTES;
    await syncEgressGrants!();
    expect(registerSpy).not.toHaveBeenCalled();
    expect(models.getProvider("openrouter")!.baseUrl).toBe(before.baseUrl);
    expect(models.getProvider("openrouter")!.getModels().map((model) => model.id).sort()).toEqual(before.ids);
    registerSpy.mockRestore();
  });

  it("retries the same route set after apply fails before committing", async () => {
    let routes = ROUTES.filter((route) => route.id !== "anthropic");
    let failApply = false;
    const { models, enabled, syncEgressGrants } = await createFactoryModels(
      ROUTER_ENV,
      new InMemoryCredentialStore(),
      routesFetch(() => routes, () => false),
    );
    expect(models.getProvider("anthropic")).toBeUndefined();
    routes = ROUTES;
    const originalSet = models.setProvider.bind(models);
    vi.spyOn(models, "setProvider").mockImplementation((provider) => {
      if (failApply && provider.id === "anthropic") throw new Error("mount failed");
      return originalSet(provider as never);
    });
    failApply = true;
    await expect(syncEgressGrants!()).rejects.toThrow("mount failed");
    expect(enabled.some((entry) => entry.provider === "anthropic")).toBe(false);
    failApply = false;
    await syncEgressGrants!();
    expect(enabled).toContainEqual({ provider: "anthropic", source: "router" });
    expect(models.getProvider("anthropic")).toBeDefined();
  });

  for (const status of [401, 403]) {
    it(`unmounts router-sourced providers when grant refresh gets HTTP ${status}, leaving stored logins`, async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const credentials = new InMemoryCredentialStore();
      await credentials.modify("openai-codex", async () => oauth("login-token"));
      let refuse = false;
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/routes")) {
          if (refuse) return new Response("no", { status });
          return Response.json({ routes: ROUTES });
        }
        return Response.json({ data: [] });
      }) as typeof fetch;
      const { models, enabled, syncEgressGrants } = await createFactoryModels(ROUTER_ENV, credentials, fetchImpl);
      expect(enabled.some((entry) => entry.source === "router")).toBe(true);
      refuse = true;
      await syncEgressGrants!();
      expect(enabled).toEqual([{ provider: "openai-codex", source: "login" }]);
      expect(models.getProvider("openrouter")).toBeUndefined();
      expect(models.getProvider("anthropic")).toBeUndefined();
      expect(models.getProvider("openai-codex")).toBeDefined();
      expect(errorSpy).toHaveBeenCalled();
    });
  }

  it("openFactory re-reads egress grants on the interval until close", async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), "swf-grant-refresh-"));
    const priorUrl = process.env.SWF_EGRESS_URL;
    const priorKey = process.env.SWF_EGRESS_KEY;
    try {
      process.env.SWF_EGRESS_URL = BASE;
      process.env.SWF_EGRESS_KEY = ROUTER_ENV.SWF_EGRESS_KEY;
      let routeReads = 0;
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/routes")) {
          routeReads += 1;
          return Response.json({ routes: ROUTES });
        }
        return Response.json({ data: [] });
      }) as typeof fetch;
      vi.stubGlobal("fetch", fetchImpl);
      const factory = await openFactory({ paths: makePaths(dir), storage: new MemoryStorage() });
      expect(routeReads).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(routeReads).toBe(2);
      await factory.close();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(routeReads).toBe(2);
    } finally {
      if (priorUrl === undefined) delete process.env.SWF_EGRESS_URL;
      else process.env.SWF_EGRESS_URL = priorUrl;
      if (priorKey === undefined) delete process.env.SWF_EGRESS_KEY;
      else process.env.SWF_EGRESS_KEY = priorKey;
      vi.useRealTimers();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
