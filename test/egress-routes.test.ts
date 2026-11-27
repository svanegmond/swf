import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { UPSTREAMS } from "../egress/upstreams.mjs";
import {
  codexViaEgress,
  createFactoryModels,
  discoverEgressRoutes,
  EgressRouterRefused,
  EgressRouterUnavailable,
  type EgressRouteId,
  parseEgressOrigin,
  parseGrantedRoutes,
  resolveEgressConfig,
  routeToken,
} from "../server/models.ts";
import { hostState, routerRoutes } from "./support/router.ts";

const BASE = "http://egress:8888";
const KEY = "egressor-key";
const ENV = { SWF_EGRESS_URL: BASE, SWF_EGRESS_KEY: KEY };
const MAIN_ROUTES = routerRoutes(hostState(), "main");
const ALL = MAIN_ROUTES.filter((route) => !route.id.startsWith("google-"));

function mode() {
  const resolved = resolveEgressConfig(ENV);
  if (!resolved) throw new Error("expected egress config");
  return resolved;
}

function routesFetch(routes: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify({ egressor: "swf", routes }), { status })) as typeof fetch;
}

afterEach(() => vi.restoreAllMocks());

describe("discovery", () => {
  it("parses granted ids with their prefixes and ignores unknown ids", () => {
    const granted = parseGrantedRoutes({
      egressor: "swf",
      routes: [...MAIN_ROUTES, { id: "mystery", prefix: "/x" }],
    });
    expect([...granted]).toEqual([
      ["openrouter", "/openrouter"],
      ["openai-codex", "/openai-codex"],
      ["anthropic", "/anthropic"],
    ]);
    expect(() => parseGrantedRoutes({ egressor: "swf" })).toThrow("no routes array");
  });

  it("ignores extra fields on a route entry, such as a route's permissions", () => {
    const granted = parseGrantedRoutes({ routes: [{ id: "anthropic", prefix: "/anthropic", permissions: ["read", "write"] }] });
    expect([...granted]).toEqual([["anthropic", "/anthropic"]]);
  });

  it("accepts exactly the router's route ids", () => {
    expectTypeOf<EgressRouteId>().toEqualTypeOf<"openrouter" | "openai-codex" | "anthropic" | "opencode-go">();
    const every = UPSTREAMS.map((route) => ({ id: route.id, prefix: route.prefix }));
    expect([...parseGrantedRoutes({ routes: every }).keys()]).toEqual(["openrouter", "openai-codex", "anthropic", "opencode-go"]);
  });

  it("ignores a route whose prefix is unsafe, with a warning, and trims a trailing slash", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = ["chatgpt", "//evil.example", "/a//b", "/../x", "/x?y=1", "/x#f", "/x y", "/x\\y", undefined, 5];
    for (const prefix of bad) {
      expect(parseGrantedRoutes({ routes: [{ id: "anthropic", prefix }] }).size, String(prefix)).toBe(0);
    }
    expect(warn).toHaveBeenCalledTimes(bad.length);
    expect(parseGrantedRoutes({ routes: [{ id: "anthropic", prefix: "/claude/" }] }).get("anthropic")).toBe("/claude");
  });

  it("asks <origin>/routes with the key as Bearer", async () => {
    const fetchImpl = vi.fn(routesFetch(ALL));
    expect((await discoverEgressRoutes(mode(), fetchImpl)).routes).toEqual(new Map(ALL.map((route) => [route.id, route.prefix])));
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://egress:8888/routes");
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
  });
});

describe("routeToken", () => {
  const lastSegment = (token: string) => token.split(".").at(-1);

  it("shapes the Codex token as a JWT with the account claim", () => {
    const token = routeToken("openai-codex", KEY);
    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    const payload = JSON.parse(atob(parts[1]!));
    expect(payload["https://api.openai.com/auth"].chatgpt_account_id).toBeTruthy();
    expect(lastSegment(token)).toBe(KEY);
  });

  it("shapes the Anthropic token as an OAuth token", () => {
    const token = routeToken("anthropic", KEY);
    expect(token).toContain("sk-ant-oat");
    expect(token.split(".")).toHaveLength(3);
    expect(lastSegment(token)).toBe(KEY);
  });

  it("leaves the OpenRouter token plain", () => {
    expect(routeToken("openrouter", KEY)).toBe(KEY);
  });
});

describe("createFactoryModels with egress", () => {
  it("builds base URLs from the discovered prefix", async () => {
    const { models } = await createFactoryModels(
      ENV,
      new InMemoryCredentialStore(),
      routesFetch([ALL[0], { id: "anthropic", prefix: "/claude" }]),
    );
    expect((await models.getAuth("anthropic"))?.auth.baseUrl).toBe("http://egress:8888/claude");
  });

  it("registers only the granted routes", async () => {
    const { models, enabled } = await createFactoryModels(ENV, new InMemoryCredentialStore(), routesFetch([ALL[0], ALL[1]]));
    expect(enabled).toEqual([
      { provider: "openrouter", source: "router" },
      { provider: "openai-codex", source: "router" },
    ]);
    expect(models.getProvider("openai-codex")?.baseUrl).toBe("http://egress:8888/openai-codex");
    expect(models.getProvider("anthropic")).toBeUndefined();
    const auth = await models.getAuth("openai-codex");
    expect(auth?.auth.baseUrl).toBe("http://egress:8888/openai-codex");
    expect(auth?.auth.apiKey).toBe(routeToken("openai-codex", KEY));
  });

  it("registers anthropic via egress", async () => {
    const { models, enabled } = await createFactoryModels(
      ENV,
      new InMemoryCredentialStore(),
      routesFetch(ALL),
    );
    expect(enabled).toEqual([
      { provider: "openrouter", source: "router" },
      { provider: "openai-codex", source: "router" },
      { provider: "anthropic", source: "router" },
    ]);
    const auth = await models.getAuth("anthropic");
    expect(auth?.auth.baseUrl).toBe("http://egress:8888/anthropic");
    expect(auth?.auth.apiKey).toContain("sk-ant-oat");
  });

  it("treats an old router's 404 as unavailable, naming the status", async () => {
    await expect(discoverEgressRoutes(mode(), routesFetch([], 404))).rejects.toThrow(EgressRouterUnavailable);
    await expect(discoverEgressRoutes(mode(), routesFetch([], 404))).rejects.toThrow("HTTP 404");
  });

  it("treats 5xx, a refused connection and a malformed body as unavailable, without leaking the key", async () => {
    const failing = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as typeof fetch;
    const malformed = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
    for (const fetchImpl of [failing, routesFetch([], 503), malformed]) {
      const error = await discoverEgressRoutes(mode(), fetchImpl).catch((e: Error) => e);
      expect(error).toBeInstanceOf(EgressRouterUnavailable);
      const message = (error as Error).message;
      expect(message).not.toContain(KEY);
      expect(message).not.toContain(routeToken("openai-codex", KEY));
    }
    expect(((await discoverEgressRoutes(mode(), failing).catch((e: Error) => e)) as Error).message).toContain("ECONNREFUSED");
  });

  it("treats an invalid SWF_EGRESS_URL as unavailable", async () => {
    const bad = { kind: "egress" as const, url: "http://egress:8888/api/v1", key: KEY };
    await expect(discoverEgressRoutes(bad, routesFetch([]))).rejects.toThrow(EgressRouterUnavailable);
  });

  it("treats 401 and 403 as a refused key, not an unavailable router", async () => {
    for (const status of [401, 403]) {
      const error = await discoverEgressRoutes(mode(), routesFetch([], status)).catch((e: Error) => e);
      expect(error).toBeInstanceOf(EgressRouterRefused);
      expect((error as Error).message).toContain("SWF_EGRESS_KEY");
    }
  });

  it("keeps the stored Codex login when egress is not configured", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("openai-codex", async () => ({ type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 }));
    const fetchImpl = vi.fn(routesFetch(ALL));
    const { enabled } = await createFactoryModels({}, credentials, fetchImpl);
    expect(enabled).toEqual([{ provider: "openai-codex", source: "login" }]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("codexViaEgress transport", () => {
  it("forces SSE on stream and streamSimple", async () => {
    const provider = codexViaEgress({ origin: parseEgressOrigin(BASE), key: KEY, routes: new Map() }, "/openai-codex");
    const model = provider.getModels()[0]!;
    const seen: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init: RequestInit) => {
      seen.push(init.method);
      return new Response("", { status: 500 });
    }) as typeof fetch;
    const token = routeToken("openai-codex", KEY);
    const context = { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never;
    const WebSocketSpy = vi.fn();
    vi.stubGlobal("WebSocket", WebSocketSpy);
    try {
      for (const run of [provider.stream, provider.streamSimple]) {
        const stream = run(model as never, context, { apiKey: token, fetch: fetchImpl, maxRetries: 0 } as never);
        await stream.result();
      }
    } finally {
      vi.unstubAllGlobals();
    }
    expect(WebSocketSpy).not.toHaveBeenCalled();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((method) => method === "POST")).toBe(true);
  });
});
