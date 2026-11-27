import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigStore, DEFAULT_SETTINGS } from "../server/config.ts";
import { freePresetSlug, presetSlugError, toPresetSlug } from "../shared/preset-slug.ts";
import { matchPreset } from "../shared/model-config.ts";
import { effortToThinking } from "../shared/reasoning-effort.ts";

describe("settings validation", () => {
  it.each([
    { thinkingLevel: "high" },
    { models: { stack: { workhorse: "faux/faux-1" } } },
    { models: { tier: "workhorse" } },
    { models: { subagentTier: "lightweight" } },
  ])("rejects removed settings fields on read: %j", (value) => {
    const dir = mkdtempSync(join(tmpdir(), "presets-"));
    writeFileSync(join(dir, "settings.json"), JSON.stringify(value));
    expect(() => new ConfigStore(dir).settings()).toThrow(/settings.json invalid:.*unknown field/);
  });

  it("rejects removed keys, a models.subagent that names no preset, and duplicate slugs", () => {
    const store = new ConfigStore(mkdtempSync(join(tmpdir(), "presets-")));
    store.ensureFiles();
    expect(() => store.apply("settings", "set", "thinkingLevel", "high")).toThrow(/rejected/);
    expect(() => store.apply("settings", "set", "models.stack.workhorse", "faux/faux-1")).toThrow(/rejected/);
    expect(() => store.apply("settings", "set", "models.subagent", "nope")).toThrow(/no preset "nope"/);
    expect(() => store.apply("settings", "set", "models.activePreset", "nope")).toThrow(/no preset "nope"/);
    const dup = { slug: "a", config: DEFAULT_SETTINGS.models.active };
    expect(() => store.apply("settings", "set", "models.presets", [dup, dup])).toThrow(/used twice/);
  });
});

describe("reasoning vocabulary", () => {
  it("maps known effort slugs 1:1 to thinking levels and rejects unknown slugs", () => {
    expect(effortToThinking("none")).toBe("off");
    expect(effortToThinking("minimal")).toBe("minimal");
    expect(effortToThinking("low")).toBe("low");
    expect(effortToThinking("medium")).toBe("medium");
    expect(effortToThinking("high")).toBe("high");
    expect(effortToThinking("xhigh")).toBe("xhigh");
    expect(effortToThinking("max")).toBe("max");
    expect(() => effortToThinking("turbo")).toThrow(/Unknown reasoning effort "turbo"/);
  });

  it("stores any effort slug the model lists, and rejects text that is not a slug", () => {
    const store = new ConfigStore(mkdtempSync(join(tmpdir(), "presets-")));
    store.ensureFiles();
    expect(store.apply("settings", "set", "models.active.reasoningEffort", "xhigh").value).toBe("xhigh");
    expect(() => store.apply("settings", "set", "models.active.reasoningEffort", "Very High")).toThrow(/rejected/);
  });
});

describe("active config vs presets", () => {
  const sonnetHigh = { slug: "sonnet-high", config: { ref: "r/sonnet", reasoningEffort: "high" } };
  const sonnetLow = { slug: "sonnet-low", config: { ref: "r/sonnet", reasoningEffort: "low" } };

  it("matches a preset on the same ref, preferring the one whose effort also matches", () => {
    expect(matchPreset({ ref: "r/sonnet", reasoningEffort: "low" }, [sonnetHigh, sonnetLow])).toEqual({ preset: sonnetLow, effortDiffers: false });
    expect(matchPreset({ ref: "r/sonnet", reasoningEffort: "medium" }, [sonnetHigh, sonnetLow])).toEqual({ preset: sonnetHigh, effortDiffers: true });
    expect(matchPreset({ ref: "r/other", reasoningEffort: "high" }, [sonnetHigh])).toBeNull();
  });
});

describe("preset slugs", () => {
  it("validates kebab-case and uniqueness; rename may keep its own slug", () => {
    expect(presetSlugError("sonnet-high", [])).toBeNull();
    expect(presetSlugError("Sonnet", [])).not.toBeNull();
    expect(presetSlugError("a--b", [])).not.toBeNull();
    expect(presetSlugError("", [])).not.toBeNull();
    expect(presetSlugError("a", ["a"])).not.toBeNull();
    expect(presetSlugError("a", ["a"], "a")).toBeNull();
    expect(toPresetSlug("  Haiku Subs! ")).toBe("haiku-subs");
    expect(freePresetSlug("sonnet-high", ["sonnet-high", "sonnet-high-2"])).toBe("sonnet-high-3");
  });
});
