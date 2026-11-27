import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, type Context, type Usage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listen } from "../egress/server.mjs";
import { createUsage } from "../egress/usage.mjs";
import { KEYS, EGRESSOR_KEYS, fixtureStore, login } from "./support/egress-state.mjs";
import { createFactoryModels } from "../server/models.ts";
import { registerOpenRouter } from "../server/openrouter-live.ts";
import type { OpenRouterWireModel } from "../server/openrouter-wire.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const IMAGE_PART = /"type"\s*:\s*"image(_url)?"/;
const NO_IMAGE_ENDPOINT = { error: { message: "No endpoints found that support image input", code: 404 } };
const CATALOG = (JSON.parse(readFileSync(new URL("./fixtures/openrouter-models.json", import.meta.url), "utf8")) as { data: OpenRouterWireModel[] }).data;
const catalogTakesImages = (id: string) => CATALOG.find((entry) => entry.id === id)?.architecture?.input_modalities?.includes("image") ?? false;

/** An image the user sent, a tool result image, then a plain text turn. */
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

const chunk = (delta: object, finish: string | null, extra: object = {}) =>
  `data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
const OPENROUTER_REPLY = new Response(
  chunk({ role: "assistant", content: "2" }, null) + chunk({}, "stop", { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } },
);

const EGRESSOR_KEY = EGRESSOR_KEYS.main;
const REAL_ACCOUNT = "acct-real-1";
const jwtPart = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const CODEX_ACCESS = `${jwtPart({ alg: "none" })}.${jwtPart({ "https://api.openai.com/auth": { chatgpt_account_id: REAL_ACCOUNT } })}.sig`;
const ANTHROPIC_ACCESS = "sk-ant-oat-real";

type Seen = { url: string; headers: Record<string, string>; method: string; body: string };

const sse = (events: readonly { event?: string; data: unknown }[]) =>
  new Response(events.map((e) => `${e.event ? `event: ${e.event}\n` : ""}data: ${JSON.stringify(e.data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const CODEX_REPLY = [
  { event: "response.created", data: { type: "response.created", response: { id: "resp_1" } } },
  {
    event: "response.completed",
    data: {
      type: "response.completed",
      response: { id: "resp_1", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    },
  },
];

const ANTHROPIC_REPLY = [
  { event: "message_start", data: { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 1, output_tokens: 0 } } } },
  { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
  { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } } },
  { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
  { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } } },
  { event: "message_stop", data: { type: "message_stop" } },
];

describe("SWF clients against the real egress router", () => {
  const seen: Seen[] = [];
  const logs: string[] = [];
  let dir: string;
  let router: { port: number; close(): Promise<void> };

  const fakeUpstream = async (url: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[name.toLowerCase()] = value;
    const body = init?.body ? await new Response(init.body as ReadableStream).text() : "";
    const href = String(url);
    seen.push({ url: href, headers, method: String(init?.method), body });
    if (href.startsWith("https://chatgpt.com/backend-api/codex/responses")) return sse(CODEX_REPLY);
    if (href.startsWith("https://api.anthropic.com/v1/messages")) return sse(ANTHROPIC_REPLY);
    if (href === "https://openrouter.ai/api/v1/chat/completions") {
      const model = String(JSON.parse(body).model);
      if (IMAGE_PART.test(body) && !catalogTakesImages(model)) return Response.json(NO_IMAGE_ENDPOINT, { status: 404 });
      return new Response(OPENROUTER_REPLY.clone().body, { headers: OPENROUTER_REPLY.headers });
    }
    return new Response("unexpected upstream", { status: 599 });
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "swf-egress-it-"));
    const future = Date.now() + 3_600_000;
    const { store } = await fixtureStore((state: any) => {
      state.credentials.codex = login("openai", { access: CODEX_ACCESS, refresh: "r1", expires: future, accountId: REAL_ACCOUNT });
      state.credentials.claude = login("anthropic", { access: ANTHROPIC_ACCESS, refresh: "r2", expires: future });
    });
    router = await listen(store, { usage: createUsage(),
      port: 0,
      host: "127.0.0.1",
      log: (line: string) => logs.push(String(line)),
      fetch: fakeUpstream,
    });
  });

  afterAll(async () => {
    await router?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("discovers routes, and the real Codex and Anthropic clients complete through the router", async () => {
    const { models, enabled } = await createFactoryModels(
      { SWF_EGRESS_URL: `http://127.0.0.1:${router.port}`, SWF_EGRESS_KEY: EGRESSOR_KEY },
      new InMemoryCredentialStore(),
    );
    expect(enabled).toEqual([
      { provider: "openrouter", source: "router" },
      { provider: "openai-codex", source: "router" },
      { provider: "anthropic", source: "router" },
    ]);
    const context = { messages: [{ role: "user" as const, content: "Say ok", timestamp: Date.now() }] };

    const codexModel = models.getModels("openai-codex")[0]!;
    const codex = await models.complete(codexModel, context);
    expect(codex.stopReason, codex.errorMessage).not.toBe("error");
    const anthropicModel = models.getModels("anthropic")[0]!;
    const claude = await models.complete(anthropicModel, context);
    expect(claude.stopReason, claude.errorMessage).not.toBe("error");

    const codexCall = seen.find((call) => call.url.includes("chatgpt.com"))!;
    const anthropicCall = seen.find((call) => call.url.includes("api.anthropic.com"))!;
    expect(codexCall.method).toBe("POST");
    expect(codexCall.url).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(codexCall.headers.authorization).toBe(`Bearer ${CODEX_ACCESS}`);
    expect(codexCall.headers["chatgpt-account-id"]).toBe(REAL_ACCOUNT);
    expect(codexCall.headers.accept).toContain("text/event-stream");
    expect(anthropicCall.method).toBe("POST");
    expect(anthropicCall.url).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(anthropicCall.headers.authorization).toBe(`Bearer ${ANTHROPIC_ACCESS}`);
    expect(anthropicCall.headers["x-api-key"]).toBeUndefined();
    expect(JSON.stringify(JSON.parse(anthropicCall.body).system)).toContain("You are Claude Code");

    if (process.env.EGRESS_IT_DUMP) writeFileSync(process.env.EGRESS_IT_DUMP, JSON.stringify({ seen: seen.map((c) => ({ ...c, body: c.body.slice(0, 400) })), logs }, null, 1));
    const everything = JSON.stringify(seen) + logs.join("\n");
    expect(everything).not.toContain(EGRESSOR_KEY);
  });

  it("an image turn reaches OpenRouter only for a model whose catalog row takes images, through the router", async () => {
    const models = createModels({ credentials: new InMemoryCredentialStore() });
    registerOpenRouter(
      models,
      { kind: "egress", origin: `http://127.0.0.1:${router.port}`, prefix: "/openrouter", key: EGRESSOR_KEY },
      { fetch: (async () => Response.json({ data: CATALOG })) as typeof fetch },
    );
    await models.refresh({ providers: ["openrouter"], force: true });
    const chat = models.getModels("openrouter").filter((model) => model.api === "openai-completions");
    const textOnly = chat.find((model) => !catalogTakesImages(model.id))!;
    const vision = chat.find((model) => catalogTakesImages(model.id))!;
    expect(textOnly).toBeDefined();
    expect(vision).toBeDefined();

    seen.length = 0;
    logs.length = 0;
    for (const model of [textOnly, vision]) {
      const result = await models.complete(model, conversation(model), { maxRetries: 0 } as never);
      expect(result.stopReason, `${model.id}: ${result.errorMessage}`).not.toBe("error");
    }

    const callsFor = (id: string) => seen.filter((call) => call.url.includes("/chat/completions") && JSON.parse(call.body).model === id);
    const textCalls = callsFor(textOnly.id);
    const visionCalls = callsFor(vision.id);
    expect(textCalls).toHaveLength(1);
    expect(visionCalls).toHaveLength(1);
    expect(IMAGE_PART.test(textCalls[0]!.body)).toBe(false);
    expect(IMAGE_PART.test(visionCalls[0]!.body)).toBe(true);
    for (const call of [...textCalls, ...visionCalls]) {
      expect(call.url).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(call.headers.authorization).toBe(`Bearer ${KEYS["openrouter-main"]}`);
    }
    expect(JSON.stringify(seen) + logs.join("\n")).not.toContain(EGRESSOR_KEY);
  });
});
