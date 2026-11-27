import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { MODEL_FIELD } from "../shared/config-fields.ts";
import { describe, expect, it } from "vitest";
import { ConfigStore } from "../server/config.ts";
import { configDescribe } from "../server/config-describe.ts";
import { loadHarnessDir } from "../server/harness-dir.ts";
import { Operations } from "../server/operations.ts";

describe("extensionSettings", () => {
  it("rejects an invalid registered plugin value on config_set", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-ext-set-"));
    const store = new ConfigStore(join(dir, ".swf"));
    store.ensureFiles();
    store.registerExtensionSettings(
      "demo",
      obj({ flag: bool({ description: "A boolean toggle." }) }) as Record<string, unknown>,
    );
    expect(() => store.apply("settings", "set", "extensionSettings.demo", { flag: "nope" })).toThrow(/rejected/);
  });

  it("persists a valid registered plugin value", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-ext-ok-"));
    const store = new ConfigStore(join(dir, ".swf"));
    store.ensureFiles();
    store.registerExtensionSettings(
      "demo",
      obj({ flag: bool({ description: "A boolean toggle." }) }) as Record<string, unknown>,
    );
    store.apply("settings", "set", "extensionSettings.demo", { flag: true });
    expect(store.settings().extensionSettings?.demo).toEqual({ flag: true });
  });

  it("rejects setting an unregistered extensionSettings name, while still reading and deleting existing ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-ext-pass-"));
    const store = new ConfigStore(join(dir, ".swf"));
    store.ensureFiles();
    expect(() => store.apply("settings", "set", "extensionSettings.removed", { keep: 1 })).toThrow(
      /rejected: extensionSettings\.removed: unknown extension or module has no settings schema/,
    );
    writeFileSync(store.file("settings"), JSON.stringify({ extensionSettings: { removed: { keep: 1 } } }, null, 2));
    expect(store.settings().extensionSettings?.removed).toEqual({ keep: 1 });
    store.apply("settings", "delete", "extensionSettings.removed");
    expect(store.settings().extensionSettings?.removed).toBeUndefined();
  });

  it("accepts a model ref and describes it for the Model page", () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-ext-model-"));
    const store = new ConfigStore(join(dir, ".swf"));
    store.ensureFiles();
    store.registerExtensionSettings(
      "demo",
      obj({ model: { ...str({ description: "Which model." }), [MODEL_FIELD]: true } }) as Record<string, unknown>,
    );
    store.apply("settings", "set", "extensionSettings.demo.model", "anthropic/claude-sonnet-4-5");
    expect(store.settings().extensionSettings?.demo).toEqual({ model: "anthropic/claude-sonnet-4-5" });
    const field = configDescribe("settings", undefined, store.extensionSettingsSchemas()).fields.find((item) => item.key === "extensionSettings.demo.model");
    expect(field).toMatchObject({ model: true, description: "Which model." });
  });

  it("describe lists registered plugin fields under extensionSettings.<name>", () => {
    const store = new ConfigStore(mkdtempSync(join(tmpdir(), "swf-ext-desc-")));
    store.registerExtensionSettings(
      "plug",
      obj({ salutation: str({ description: "Greeting word." }) }) as Record<string, unknown>,
    );
    const fields = configDescribe("settings", undefined, store.extensionSettingsSchemas()).fields.map((field) => field.key);
    expect(fields).toContain("extensionSettings");
    expect(fields).toContain("extensionSettings.plug.salutation");
  });
});

describe("harness module settings schema", () => {
  const dirWith = (files: Record<string, string>) => {
    const dir = join(mkdtempSync(join(tmpdir(), "he-settings-")), "harness_engineering");
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };

  it("fails load when a settings property has no description", async () => {
    const dir = dirWith({
      "bad.mjs": `export default (sdk) => ({
        name: "badset",
        settings: sdk.schema.obj({ x: sdk.schema.str() }),
        extension: sdk.defineExtension({ name: "badset", tools: [] }),
      });`,
    });
    const store = new ConfigStore(mkdtempSync(join(tmpdir(), "he-store-")));
    const target = { host: { store }, operations: new Operations(() => true) } as Parameters<typeof loadHarnessDir>[3];
    const result = await loadHarnessDir(dir, "/tmp", [{ name: "factory" }], target);
    expect(result.loaded).toEqual([]);
    expect(result.errors[0]?.message).toMatch(/no description/);
  });
});
