import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { ConfigStore } from "../server/config.ts";
import { createFactoryModels, defaultActiveRef, parseModelRef } from "../server/models.ts";
import { EffectiveSettings } from "../server/effective-settings.ts";

const noNetwork = (async () => {
  throw new Error("offline");
}) as typeof fetch;

const openRouterCatalog = (async () => Response.json(JSON.parse(readFileSync(new URL("./fixtures/openrouter-models.json", import.meta.url), "utf8")))) as typeof fetch;

async function seededRef(env: NodeJS.ProcessEnv, login?: string, fetchImpl: typeof fetch = noNetwork) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const credentials = new InMemoryCredentialStore();
  if (login) await credentials.modify(login, async () => ({ type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 }));
  const { models, enabled } = await createFactoryModels(env, credentials, fetchImpl);
  await models.refresh({ providers: ["openrouter"], force: true });
  const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "seed-")), ".swf"));
  store.ensureFiles(defaultActiveRef(enabled));
  const { provider, modelId } = parseModelRef(store.settings().models.active.ref);
  return { provider, modelId, models, enabled };
}

describe("fresh factory seeds an active model its provider serves", () => {
  it("openrouter only", async () => {
    const { provider, modelId, models, enabled } = await seededRef({ SWF_INFERENCE_API_KEY: "k" }, undefined, openRouterCatalog);
    expect(enabled.map((entry) => entry.provider)).toEqual(["openrouter"]);
    expect(provider).toBe("openrouter");
    expect(models.getProvider(provider)!.getModels().map((model) => model.id)).toContain(modelId);
  });
  it("openai-codex only", async () => {
    const { provider, modelId, models, enabled } = await seededRef({}, "openai-codex");
    expect(enabled.map((entry) => entry.provider)).toEqual(["openai-codex"]);
    expect(provider).toBe("openai-codex");
    expect(models.getProvider(provider)!.getModels().map((model) => model.id)).toContain(modelId);
  });
  it("anthropic only", async () => {
    const { provider, modelId, models, enabled } = await seededRef({}, "anthropic");
    expect(enabled.map((entry) => entry.provider)).toEqual(["anthropic"]);
    expect(provider).toBe("anthropic");
    expect(models.getProvider(provider)!.getModels().map((model) => model.id)).toContain(modelId);
  });
});

describe("a saved active ref whose provider is not enabled", () => {
  it("keeps the saved ref when settings are projected without cross-provider fallback", () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "seed-")), ".swf"));
    store.ensureFiles("openrouter/some/model");
    const registry = { installed: () => [] } as never;
    const effective = new EffectiveSettings(store, [{ provider: "openai-codex", source: "login" }]);
    expect(effective.agent("lead", registry).model).toEqual({ provider: "openrouter", modelId: "some/model" });
    expect(new EffectiveSettings(store).agent("lead", registry).model).toEqual({ provider: "openrouter", modelId: "some/model" });
  });
});
