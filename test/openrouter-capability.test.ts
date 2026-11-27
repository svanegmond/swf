import { describe, expect, it } from "vitest";
import { buildCatalogIndex, catalogRows, wireEntryToCatalogRow } from "../server/openrouter-capability.ts";
import { mapWireChatToPiModels } from "../server/openrouter-live.ts";

describe("capability index", () => {
  it("lists non-chat models in the catalog but never registers them as chat models", () => {
    const wire = [
      { id: "o/chat", architecture: { output_modalities: ["text"] } },
      { id: "g/veo", architecture: { output_modalities: ["video"] } },
      { id: "s/voice", architecture: { output_modalities: ["speech"] } },
    ];
    const chat = mapWireChatToPiModels(wire);
    expect(chat.map((model) => model.id)).toEqual(["o/chat"]);
    const rows = catalogRows(chat.map((model) => ({ ...model, provider: "openrouter" })), buildCatalogIndex(wire));
    expect(rows.map((row) => row.ref).sort()).toEqual(["openrouter/g/veo", "openrouter/o/chat", "openrouter/s/voice"]);
  });

  it("reads a generator's 0/0 price and 0 context as unknown, while a free chat model stays free", () => {
    const veo = wireEntryToCatalogRow({ id: "g/veo", context_length: 0, pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["video"] } });
    expect([veo.pricing, veo.expenseTier, veo.contextLength]).toEqual([null, null, null]);
    const free = wireEntryToCatalogRow({ id: "o/chat:free", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } });
    expect(free.expenseTier).toBe("free");
  });

  it("maps the wire's model facts onto a row", () => {
    const sonnet = wireEntryToCatalogRow({
      id: "anthropic/claude-sonnet-4",
      name: "Claude Sonnet",
      description: "A model.",
      knowledge_cutoff: "2025-01-31",
      expiration_date: null,
      hugging_face_id: "",
      supported_parameters: ["tools", "reasoning", "temperature"],
      default_parameters: { temperature: 1, top_k: null },
      pricing: {
        prompt: "0.000003",
        completion: "0.000015",
        input_cache_read: "0.0000003",
        web_search: "0.01",
        overrides: [{ utc_start: 1, prompt: "0.000001", completion: "0.000001" }, { min_prompt_tokens: 200000, prompt: "0.000006", completion: "0.0000225" }],
      },
      top_provider: { context_length: 1_000_000, max_completion_tokens: 64_000, is_moderated: true },
    });
    expect(sonnet).toMatchObject({
      ref: "openrouter/anthropic/claude-sonnet-4",
      description: "A model.",
      knowledgeCutoff: "2025-01-31",
      expiresAt: null,
      huggingFaceId: null,
      moderated: true,
      maxCompletionTokens: 64_000,
      parameters: ["tools", "reasoning", "temperature"],
      parameterDefaults: { temperature: 1 },
      expenseTier: "gold",
      pricing: { prompt: 0.000003, completion: 0.000015, cacheRead: 0.0000003, webSearch: 0.01, longPrompt: { aboveTokens: 200000, prompt: 0.000006, completion: 0.0000225 } },
    });
    expect(sonnet.reasoning).toEqual({ supported: false, mandatory: false, supportedEfforts: [], defaultEffort: null });

    const haiku = wireEntryToCatalogRow({ id: "anthropic/claude-3-haiku", name: "Haiku", supported_parameters: ["tools"], pricing: { prompt: "0.00000025", completion: "0.00000125" } });
    expect(haiku.reasoning.supported).toBe(false);
    expect(haiku.reasoning.supportedEfforts).toEqual([]);
  });

  it("reads the wire's efforts: known slugs in canonical order, others after in wire order, mandatory drops none", () => {
    const row = wireEntryToCatalogRow({
      id: "x/thinker",
      supported_parameters: ["reasoning"],
      reasoning: { mandatory: true, supported_efforts: ["turbo", "high", "xhigh", "minimal", "low", "none"], default_effort: "low" },
    });
    expect(row.reasoning).toEqual({ supported: true, mandatory: true, supportedEfforts: ["minimal", "low", "high", "xhigh", "turbo"], defaultEffort: "low" });
  });

  it("maps odd wire reasoning onto the runtime flag without inventing support", () => {
    const wire = [
      { id: "x/only-none", reasoning: { mandatory: true, supported_efforts: ["none"] } },
      { id: "x/not-a-slug", reasoning: { supported_efforts: ["Low High"] } },
      { id: "x/normal", reasoning: { supported_efforts: ["none", "low"] } },
    ];
    const runtime = new Map(mapWireChatToPiModels(wire).map((model) => [model.id, model]));
    expect(runtime.get("x/only-none")?.reasoning).toBe(false);
    expect(runtime.get("x/not-a-slug")?.reasoning).toBe(false);
    expect(runtime.get("x/normal")?.reasoning).toBe(true);
  });

  it("shows the agentic index, resolving a ~alias through alias_target, and null when unscored", () => {
    const index = buildCatalogIndex([
      { id: "z-ai/glm-5.3", benchmarks: { artificial_analysis: { agentic_index: 53.1 } } },
      { id: "~z-ai/glm-latest", alias_target: { slug: "z-ai/glm-5.3" } },
      { id: "x/unscored", benchmarks: { artificial_analysis: { agentic_index: null } } },
      { id: "~x/dangling-latest", alias_target: { slug: "x/not-listed" } },
    ]);
    expect(index.get("openrouter/z-ai/glm-5.3")?.agenticScore).toBe(53.1);
    expect(index.get("openrouter/~z-ai/glm-latest")?.agenticScore).toBe(53.1);
    expect(index.get("openrouter/x/unscored")?.agenticScore).toBeNull();
    expect(index.get("openrouter/~x/dangling-latest")?.agenticScore).toBeNull();
  });

  it("treats negative router prices as unknown rather than cheap", () => {
    const row = wireEntryToCatalogRow({ id: "openrouter/auto", pricing: { prompt: "-1", completion: "-1" } });
    expect(row.pricing).toBeNull();
    expect(row.expenseTier).toBeNull();
    expect(row.blendedPerM).toBeNull();
  });
});
