import { readFileSync } from "node:fs";
import { InMemoryCredentialStore, type Context, type Usage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";
import { registerOpenRouter } from "../server/openrouter-live.ts";
import { wireEntryToCatalogRow } from "../server/openrouter-capability.ts";
import type { OpenRouterWireModel } from "../server/openrouter-wire.ts";

/**
 * The outgoing request, checked against what the provider documents, for every chat model OpenRouter really lists.
 * The fixture is OpenRouter's recorded /models body (scripts/record-openrouter-models.mjs), so the test sees the real
 * spread of modalities, not a handful of hand-built rows. The real pi-ai client runs; only the network is replaced, and
 * the fake upstream refuses what OpenRouter refuses, so a bad request fails here as it fails for the operator.
 */
const WIRE = (JSON.parse(readFileSync(new URL("./fixtures/openrouter-models.json", import.meta.url), "utf8")) as { data: OpenRouterWireModel[] }).data;
const ROWS = new Map(WIRE.map((entry) => [entry.id, wireEntryToCatalogRow(entry)]));

/** What the wire itself says a model takes: the oracle, independent of the code that builds catalog rows. */
const rawInput = (entry: OpenRouterWireModel): readonly string[] => entry.architecture?.input_modalities ?? ["text"];
const rawOutput = (entry: OpenRouterWireModel): readonly string[] => entry.architecture?.output_modalities ?? ["text"];
const RAW = new Map(WIRE.map((entry) => [entry.id, entry]));

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const NO_IMAGE_ENDPOINT = { error: { message: "No endpoints found that support image input", code: 404 } };
const IMAGE_PART = /"type"\s*:\s*"image(_url)?"/;

/** A conversation like the operator's: an image they sent, a tool that returned an image, then a plain text turn. */
function conversation(model: { api: string; provider: string; id: string }): Context {
  const from = { api: model.api, provider: model.provider, model: model.id, usage: ZERO };
  return {
    messages: [
      { role: "user", content: [{ type: "text", text: "what is in this picture?" }, { type: "image", data: PNG, mimeType: "image/png" }], timestamp: 1 },
      { role: "assistant", content: [{ type: "toolCall", id: "call_1", name: "screenshot", arguments: {} }], stopReason: "toolUse", timestamp: 2, ...from },
      { role: "toolResult", toolCallId: "call_1", toolName: "screenshot", content: [{ type: "image", data: PNG, mimeType: "image/png" }], isError: false, timestamp: 3 },
      { role: "assistant", content: [{ type: "text", text: "A single pixel." }], stopReason: "stop", timestamp: 4, ...from },
      { role: "user", content: "1+1", timestamp: 5 },
    ],
    tools: [{ name: "screenshot", description: "Take a screenshot.", parameters: { type: "object", properties: {} } }],
  } as Context;
}

const MOUNTS = [
  { name: "direct", mount: { kind: "direct", apiKey: "test-key" } as const, base: "https://openrouter.ai/api" },
  { name: "egress", mount: { kind: "egress", origin: "http://egress:8888", prefix: "/openrouter", key: "test-key" } as const, base: "http://egress:8888/openrouter/api" },
];

describe("OpenRouter requests for every recorded chat model", () => {
  it("every catalog row lists exactly the modalities the wire lists", () => {
    const problems: string[] = [];
    for (const [id, row] of ROWS) {
      const entry = RAW.get(id)!;
      if (JSON.stringify([...row.inputModalities].sort()) !== JSON.stringify([...rawInput(entry)].sort())) problems.push(`${id}: input ${row.inputModalities} vs wire ${rawInput(entry)}`);
      if (JSON.stringify([...row.outputModalities].sort()) !== JSON.stringify([...rawOutput(entry)].sort())) problems.push(`${id}: output ${row.outputModalities} vs wire ${rawOutput(entry)}`);
    }
    expect(problems.slice(0, 15), `${problems.length} problems`).toEqual([]);
    expect(WIRE.some((entry) => rawInput(entry).includes("file"))).toBe(true);
    expect(WIRE.some((entry) => rawOutput(entry).includes("image"))).toBe(true);
  });

  for (const { name, mount, base } of MOUNTS) {
    it(`${name}: a model gets an image exactly when the catalog says it takes images, at the documented endpoint`, async () => {
      const credentials = new InMemoryCredentialStore();
      await credentials.modify("openrouter", async () => ({ type: "api_key", key: "test-key" }));
      const models = createModels({ credentials });
      registerOpenRouter(models, mount, { fetch: (async () => Response.json({ data: WIRE })) as typeof fetch });
      await models.refresh({ providers: ["openrouter"], force: true });
      const chat = models.getModels("openrouter");
      expect(chat.length).toBe(ROWS.size);

      const problems: string[] = [];
      for (const model of chat) {
        const takesImages = rawInput(RAW.get(model.id)!).includes("image");
        const seen: { url: string; body: string }[] = [];
        const fetchImpl = (async (url: unknown, init: RequestInit) => {
          const body = String(init.body ?? "");
          seen.push({ url: String(url), body });
          if (IMAGE_PART.test(body) && !takesImages) return Response.json(NO_IMAGE_ENDPOINT, { status: 404 });
          return new Response("upstream stops here", { status: 500 });
        }) as typeof fetch;

        const result = await models.complete(model, conversation(model), { apiKey: "test-key", fetch: fetchImpl, maxRetries: 0 } as never);
        const request = seen[0];
        const expectedPath = model.api === "anthropic-messages" ? `${base}/v1/messages` : `${base}/v1/chat/completions`;
        if (seen.length !== 1) problems.push(`${model.id}: sent ${seen.length} requests`);
        else if (request!.url.split("?")[0] !== expectedPath) problems.push(`${model.id}: url ${request!.url}`);
        else if (IMAGE_PART.test(request!.body) !== takesImages) problems.push(`${model.id}: image ${IMAGE_PART.test(request!.body) ? "sent to" : "dropped for"} a model whose wire entry ${takesImages ? "takes" : "does not take"} images`);
        else if (/image input/.test(result.errorMessage ?? "")) problems.push(`${model.id}: provider refused the image`);
      }
      expect(problems.slice(0, 15), `${problems.length} of ${chat.length} models`).toEqual([]);
    });
  }
});
