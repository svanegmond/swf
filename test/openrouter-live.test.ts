import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { wireEntryToCatalogRow } from "../server/openrouter-capability.ts";
import {
  displayName,
  mapWireChatToPiModels,
  parseModelsJson,
  registerOpenRouter,
} from "../server/openrouter-live.ts";

const RECORDED = (JSON.parse(readFileSync(new URL("./fixtures/openrouter-models.json", import.meta.url), "utf8")) as { data: Parameters<typeof wireEntryToCatalogRow>[0][] }).data;

describe("displayName", () => {
  it("returns trimmed name when present", () => {
    expect(displayName({ id: "org/model", name: "  My Model  " })).toBe("My Model");
  });

  it("returns id when name is absent", () => {
    expect(displayName({ id: "org/model" })).toBe("org/model");
  });

  it("returns id when name is null", () => {
    expect(displayName({ id: "org/model", name: null })).toBe("org/model");
  });

  it("returns id when name is blank", () => {
    expect(displayName({ id: "org/model", name: "   " })).toBe("org/model");
    expect(displayName({ id: "org/model", name: "" })).toBe("org/model");
  });
});

describe("parseModelsJson", () => {
  it("extracts entries with string ids", () => {
    const result = parseModelsJson({
      data: [
        { id: "thinkingmachines/inkling-2-small:free", name: "" },
        { id: "anthropic/claude-3-haiku", name: "Claude 3 Haiku" },
        { id: 42 }, // non-string id — filtered
        "not an object", // filtered
      ],
    });
    expect(result.data).toHaveLength(2);
    expect(result.data[0]!.id).toBe("thinkingmachines/inkling-2-small:free");
    expect(result.data[1]!.id).toBe("anthropic/claude-3-haiku");
  });

  it("throws when body has no data array", () => {
    expect(() => parseModelsJson(null)).toThrow("data array");
    expect(() => parseModelsJson({ data: "not-an-array" })).toThrow("data array");
    expect(() => parseModelsJson({})).toThrow("data array");
  });
});

describe("mapWireChatToPiModels", () => {
  it("the runtime model's context window is the catalog row's, whichever wire field supplies it", () => {
    const wire = [
      ...RECORDED.filter((entry) => entry.top_provider?.context_length && entry.top_provider.context_length !== entry.context_length).slice(0, 3),
      ...RECORDED.filter((entry) => !entry.top_provider?.context_length && entry.context_length).slice(0, 3),
      { id: "org/top-first", context_length: 1000, top_provider: { context_length: 2000, max_completion_tokens: 512 } },
      { id: "org/top-level-only", context_length: 4096 },
    ];
    expect(wire.length).toBeGreaterThan(2);
    for (const model of mapWireChatToPiModels(wire)) {
      const entry = wire.find((candidate) => candidate.id === model.id)!;
      expect(model.contextWindow, model.id).toBe(wireEntryToCatalogRow(entry).contextLength);
    }
    const [first, second] = mapWireChatToPiModels(wire.slice(-2));
    expect([first?.contextWindow, first?.maxTokens, second?.contextWindow]).toEqual([2000, 512, 4096]);
  });

  it("takes a reasoning setting only when the wire lists efforts, and never sends effort none to a mandatory-reasoning model", () => {
    const [unlisted, optional, mandatory] = mapWireChatToPiModels([
      { id: "anthropic/claude-sonnet-4.5", supported_parameters: ["reasoning"], reasoning: { mandatory: false } },
      { id: "org/opt", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["none", "low", "high"] } },
      { id: "org/must", supported_parameters: ["reasoning"], reasoning: { mandatory: true, supported_efforts: ["high"] } },
    ]);
    expect(unlisted?.reasoning).toBe(false);
    expect(optional?.reasoning).toBe(true);
    expect(optional?.thinkingLevelMap).toBeUndefined();
    expect(mandatory?.thinkingLevelMap).toEqual({ off: null });
    const [noNone] = mapWireChatToPiModels([{ id: "org/no-none", reasoning: { supported_efforts: ["low", "high"] } }]);
    expect(noNone?.thinkingLevelMap).toEqual({ off: null });
  });
});

function makeFixtureFetch(models: { id: string; name: string }[]) {
  return vi.fn(async (_url: string | URL | Request) =>
    Response.json({ data: models }),
  ) as typeof globalThis.fetch;
}

async function modelsWithOpenRouterKey(fetch: typeof globalThis.fetch) {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify("openrouter", async () => ({ type: "api_key", key: "test-key" }));
  const models = createModels({ credentials });
  registerOpenRouter(models, { kind: "direct" }, { fetch });
  return models;
}

describe("live catalog contract", () => {
  it("registers inkling-2-small:free after refresh with injected fetch", async () => {
    const fetch = makeFixtureFetch([
      { id: "thinkingmachines/inkling-2-small:free", name: "" },
    ]);
    const models = await modelsWithOpenRouterKey(fetch);

    const result = await models.refresh({ providers: ["openrouter"], force: true });
    expect(result.errors.size).toBe(0);

    const ids = models.getModels("openrouter").map((m) => m.id);
    expect(ids).toContain("thinkingmachines/inkling-2-small:free");
  });

  it("model with empty name has name equal to id after refresh", async () => {
    const fetch = makeFixtureFetch([
      { id: "thinkingmachines/inkling-2-small:free", name: "" },
    ]);
    const models = await modelsWithOpenRouterKey(fetch);

    await models.refresh({ providers: ["openrouter"], force: true });
    const model = models.getModels("openrouter").find((m) => m.id === "thinkingmachines/inkling-2-small:free");
    expect(model?.name).toBe("thinkingmachines/inkling-2-small:free");
  });

  it("list is empty before refresh", () => {
    const fetch = makeFixtureFetch([{ id: "org/model", name: "M" }]);
    const models = createModels({ credentials: new InMemoryCredentialStore() });
    registerOpenRouter(models, { kind: "direct" }, { fetch });
    expect(models.getModels("openrouter")).toHaveLength(0);
  });

  it("Anthropic models use the base without /v1, since the Messages client appends /v1/messages itself", async () => {
    const wire = [{ id: "anthropic/claude-haiku-4.5", name: "H" }, { id: "openai/gpt-4.1-mini", name: "M" }];
    for (const [mount, chat, messages] of [
      [{ kind: "direct" } as const, "https://openrouter.ai/api/v1", "https://openrouter.ai/api"],
      [{ kind: "egress", origin: "http://egress:8888/", prefix: "/openrouter", key: "egressor-key" } as const, "http://egress:8888/openrouter/api/v1", "http://egress:8888/openrouter/api"],
    ] as const) {
      const credentials = new InMemoryCredentialStore();
      await credentials.modify("openrouter", async () => ({ type: "api_key", key: "test-key" }));
      const models = createModels({ credentials });
      registerOpenRouter(models, mount, { fetch: makeFixtureFetch(wire) });
      await models.refresh({ providers: ["openrouter"], force: true });
      const base = (id: string) => models.getModels("openrouter").find((m) => m.id === id)?.baseUrl;
      expect(base("anthropic/claude-haiku-4.5")).toBe(messages);
      expect(base("openai/gpt-4.1-mini")).toBe(chat);
    }
  });
});
