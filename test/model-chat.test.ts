import { describe, expect, it } from "vitest";
import { appliedPreset, chatModel, sameModelConfig } from "../shared/model-config.ts";

describe("chat model baseline", () => {
  const base = {
    active: { ref: "openrouter/nemotron", reasoningEffort: "none" as const },
    presets: [{ slug: "deep", config: { ref: "openrouter/claude", reasoningEffort: "high" as const } }],
  };

  it("treats missing chat as active", () => {
    expect(chatModel(base)).toEqual(base.active);
  });

  it("distinguishes chat from a preset-applied active", () => {
    const withChat = { ...base, chat: base.active, active: base.presets[0]!.config, activePreset: "deep" };
    expect(sameModelConfig(withChat.active, chatModel(withChat))).toBe(false);
    expect(sameModelConfig(chatModel(withChat), base.active)).toBe(true);
    expect(appliedPreset(withChat)?.preset.slug).toBe("deep");
  });

  it("keeps chat mode when a preset shares the same config", () => {
    const twin = { ...base, chat: base.active, active: base.active, activePreset: undefined };
    expect(appliedPreset(twin)).toBeNull();
    const onPreset = { ...twin, activePreset: "deep", presets: [{ slug: "deep", config: base.active }] };
    expect(appliedPreset(onPreset)?.preset.slug).toBe("deep");
  });
});