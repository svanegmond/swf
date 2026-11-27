import { describe, expect, it } from "vitest";
import { parseModelRef } from "../server/models.ts";
import { fauxApp } from "./support/faux.ts";

describe("parseModelRef", () => {
  it("keeps slashes inside the model id", () => {
    expect(parseModelRef("openrouter/openrouter/free")).toEqual({ provider: "openrouter", modelId: "openrouter/free" });
    expect(parseModelRef("openrouter/~anthropic/claude-haiku-latest")).toEqual({
      provider: "openrouter",
      modelId: "~anthropic/claude-haiku-latest",
    });
  });
});

describe("models_catalog rpc", () => {
  it("sorts context_wrecker rows by provider then name", async () => {
    const { app } = await fauxApp();
    try {
      const result = (await app.operations.callFromBrowser("models_catalog", { context_wrecker: true })) as {
        models: { ref: string; provider: string; name: string }[];
        providers: string[];
      };
      const refs = result.models.map((model) => model.ref);
      expect(refs).toContain("faux/faux-1");
      expect(refs).toContain("faux/faux-2");
      expect(result.models.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < result.models.length; i++) {
        const prev = result.models[i - 1]!;
        const next = result.models[i]!;
        const cmp = prev.provider.localeCompare(next.provider) || prev.name.localeCompare(next.name);
        expect(cmp).toBeLessThanOrEqual(0);
      }
    } finally {
      await app.close();
    }
  });
});