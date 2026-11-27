import { arr, obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { CronJobSchema, CronSchema, SettingsSchema, ThemeSchema, UiSchema } from "../server/config.ts";
import { MODEL_FIELD } from "../shared/config-fields.ts";
import { applyConfig } from "../server/config-ops.ts";
import { configDescribe, describeSchema } from "../server/config-describe.ts";
import { TOGGLEABLE_EXTENSIONS } from "../shared/tool-presets.ts";
import { DOMAINS, type Domain } from "../shared/domains.ts";
import { DEFAULT_SETTINGS } from "../server/config.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigStore } from "../server/config.ts";
import { BAR_PIECE_IDS, HOTKEY_ACTION_IDS } from "../shared/ui-ids.ts";
import { ACTIONS } from "../client/src/hotkeys.ts";
import { editorKindForField, filterAllSettingsFields, isUnder } from "../client/src/settings/all-settings.ts";
import { COVERED_BY_CARDS } from "../client/src/settings/covered-keys.ts";

type JsonSchema = Record<string, unknown>;

function assertDescriptions(schema: JsonSchema, path = "schema"): void {
  if (typeof schema.description !== "string" || schema.description.trim() === "") {
    throw new Error(`missing description at ${path}`);
  }
  if (schema.type === "object" && schema.properties) {
    for (const [name, prop] of Object.entries(schema.properties as Record<string, JsonSchema>)) {
      assertDescriptions(prop, `${path}.${name}`);
    }
  }
  if (typeof schema.additionalProperties === "object" && schema.additionalProperties !== null && (schema.additionalProperties as JsonSchema).properties) {
    assertDescriptions(schema.additionalProperties as JsonSchema, `${path}.<name>`);
  }
}

function independentLeafKeys(schema: JsonSchema, prefix = ""): string[] {
  const keys: string[] = [];
  const walkProperty = (node: JsonSchema, key: string) => {
    if (node.type === "object" && node.properties && node.additionalProperties === false) {
      const required = (node.required as string[] | undefined) ?? [];
      for (const [name, prop] of Object.entries(node.properties as Record<string, JsonSchema>)) {
        walkProperty(prop, `${key}.${name}`);
      }
      return;
    }
    if (node.type === "object" && typeof node.additionalProperties === "object" && node.additionalProperties !== null) {
      const value = node.additionalProperties as JsonSchema;
      if (value.type === "object" && value.properties) {
        const required = (value.required as string[] | undefined) ?? [];
        for (const [name, prop] of Object.entries(value.properties as Record<string, JsonSchema>)) {
          walkProperty(prop, `${key}.<name>.${name}`);
        }
        return;
      }
      keys.push(key);
      return;
    }
    if (node.type === "array") {
      keys.push(key);
      return;
    }
    keys.push(key);
  };
  if (schema.type === "object" && schema.properties) {
    const required = (schema.required as string[] | undefined) ?? [];
    for (const [name, prop] of Object.entries(schema.properties as Record<string, JsonSchema>)) {
      const key = prefix ? `${prefix}.${name}` : name;
      walkProperty(prop, key);
    }
  }
  return keys.sort();
}

const DOMAIN_SCHEMAS: Record<Domain, JsonSchema> = {
  settings: SettingsSchema as JsonSchema,
  cron: CronSchema as JsonSchema,
  themes: ThemeSchema as JsonSchema,
  ui: UiSchema as JsonSchema,
};

describe("config schema descriptions", () => {
  it("every property in the four domain schemas has a non-empty description", () => {
    for (const schema of [SettingsSchema, UiSchema, CronSchema, ThemeSchema, CronJobSchema]) {
      assertDescriptions(schema as JsonSchema);
    }
  });
});

describe("configDescribe", () => {
  it("lists exactly these leaf paths for settings", () => {
    expect(configDescribe("settings").fields.map((field) => field.key).sort()).toEqual([
      "afterFailedRun", "compaction.backgroundTokens", "compaction.enabled", "compaction.keepRecentTokens", "compaction.reserveTokens",
      "cwd", "extensionSettings", "extensions", "maxTurns", "models.active.reasoningEffort", "models.active.ref", "models.activePreset", "models.chat.reasoningEffort", "models.chat.ref", "models.presets",
      "models.subagent", "pinnedSkills", "skillsDir", "snippets", "team.members.<name>.accent",
      "team.members.<name>.name", "team.members.<name>.preset", "team.members.<name>.role", "team.operator",
    ]);
  });

  it("lists exactly these leaf paths for ui, with one hotkey per hotkey action", () => {
    expect(configDescribe("ui").fields.map((field) => field.key).sort()).toEqual(
      [
        "bars.agent", "bars.center", "bars.global", "bars.pages", "cast", "nav", "panels.agent", "panels.focus", "panels.lists",
        "showCronRuns", "sidebar.default", "sidebar.modes", "theme", "title",
        ...HOTKEY_ACTION_IDS.map((id) => `hotkeys.${id}`),
      ].sort(),
    );
  });

  for (const domain of DOMAINS.filter((name) => name !== "settings" && name !== "ui")) {
    it(`lists every leaf path for domain ${domain}`, () => {
      const schema = DOMAIN_SCHEMAS[domain];
      const expected = independentLeafKeys(schema);
      const actual = describeSchema(schema).map((field) => field.key).sort();
      expect(actual).toEqual(expected);
    });
  }

  it("spot-checks kinds and dynamic extension names", () => {
    const ui = configDescribe("ui");
    const sidebarModes = ui.fields.find((field) => field.key === "sidebar.modes");
    expect(sidebarModes).toMatchObject({ kind: "list", item: "enum", values: ["pages", "files", "changed"] });

    const cron = configDescribe("cron");
    expect(cron.fields.some((field) => field.key === "jobs.<name>.precondition")).toBe(true);

    const extensions = configDescribe("settings").fields.find((field) => field.key === "extensions")!;
    expect(extensions.kind).toBe("map");
    for (const name of [...TOGGLEABLE_EXTENSIONS, ...Object.keys(DEFAULT_SETTINGS.extensions)]) {
      expect(extensions.description).toContain(name);
    }

    const themeVars = configDescribe("themes").fields.find((field) => field.key === "vars");
    expect(themeVars?.kind).toBe("map");
  });

  it("filters fields by key prefix", () => {
    const ui = configDescribe("ui", "sidebar");
    expect(ui.fields.every((field) => field.key === "sidebar" || field.key.startsWith("sidebar."))).toBe(true);
    expect(ui.fields.some((field) => field.key === "sidebar.modes")).toBe(true);
  });
});

describe("model field marker", () => {
  it("copies the marker onto a string and a list of strings", () => {
    const fields = describeSchema(obj({
      one: { ...str({ description: "The one." }), [MODEL_FIELD]: true },
      many: arr({ ...str(), [MODEL_FIELD]: true }, { description: "The many." }),
    }) as JsonSchema);
    expect(fields.find((field) => field.key === "one")).toMatchObject({ kind: "string", model: true, description: "The one." });
    expect(fields.find((field) => field.key === "many")).toMatchObject({ kind: "list", item: "string", model: true, description: "The many." });
  });
});

describe("applyConfig describe", () => {
  it("returns the same shape as configDescribe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-describe-"));
    const store = new ConfigStore(join(dir, ".swf"));
    store.ensureFiles();
    const result = await applyConfig({ store, settings: { apply: async () => {}, lastError: undefined } as any }, "ui", "describe");
    expect(result.value).toEqual(configDescribe("ui", undefined, store.extensionSettingsSchemas()));
  });
});

describe("ui ids", () => {
  const uiStore = () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "swf-ui-ids-")), ".swf"));
    store.ensureFiles();
    return store;
  };

  it("config_describe lists every bar piece id as a value of each lane", () => {
    const lanes = configDescribe("ui", "bars").fields.filter((field) => field.key.startsWith("bars."));
    expect(lanes).toHaveLength(4);
    for (const lane of lanes) expect(lane).toMatchObject({ kind: "list", item: "enum", values: [...BAR_PIECE_IDS] });
  });

  it("ui.bars and ui.hotkeys refuse an id the client does not have, and accept one it does", () => {
    const store = uiStore();
    expect(() => store.apply("ui", "set", "bars.global", ["title", "no-such-piece"])).toThrow(/expected one of/);
    expect(() => store.apply("ui", "set", "hotkeys.no-such-action", "x")).toThrow();
    store.apply("ui", "set", "bars.global", ["title", "spacer"]);
    store.apply("ui", "set", "hotkeys.panel-list", "x");
    expect(store.apply("ui", "get", "hotkeys.panel-list").value).toBe("x");
  });

  it("hotkey action ids match the schema table (bar pieces are enforced by the PIECES type)", () => {
    expect(ACTIONS.map((action) => action.id).sort()).toEqual([...HOTKEY_ACTION_IDS].sort());
  });
});

describe("All settings shows what the cards do not", () => {
  for (const domain of ["settings", "ui"] as const) {
    it(`every card-covered prefix matches a described ${domain} key`, () => {
      const keys = configDescribe(domain).fields.map((field) => field.key);
      for (const prefix of COVERED_BY_CARDS[domain]) {
        expect(keys.some((key) => isUnder(key, prefix)), prefix).toBe(true);
      }
    });
  }

  it("leaves only keys without a dedicated card", () => {
    for (const domain of ["settings", "ui"] as const) {
      const fields = configDescribe(domain).fields;
      const all = fields.map((field) => field.key);
      const remaining = filterAllSettingsFields(domain, fields).map((field) => field.key);
      const covered = fields
        .filter((field) => field.model || field.key === "extensionSettings" || COVERED_BY_CARDS[domain].some((prefix) => isUnder(field.key, prefix)))
        .map((field) => field.key);
      expect([...covered, ...remaining].sort(), domain).toEqual([...all].sort());
      expect(remaining.some((key) => covered.includes(key)), domain).toBe(false);
    }
    expect(filterAllSettingsFields("settings", configDescribe("settings").fields).map((field) => field.key)).toContain("maxTurns");
    expect(filterAllSettingsFields("ui", configDescribe("ui").fields).map((field) => field.key)).toContain("sidebar.modes");
    expect(filterAllSettingsFields("settings", configDescribe("settings").fields).map((field) => field.key)).not.toContain("models.active.ref");
  });

  it("picks editors by field kind", () => {
    const field = (domain: "settings" | "ui", key: string) => configDescribe(domain).fields.find((entry) => entry.key === key)!;
    expect(editorKindForField(field("ui", "sidebar.modes"))).toBe("enum-list");
    expect(editorKindForField(field("settings", "maxTurns"))).toBe("text");
    expect(editorKindForField(field("ui", "cast"))).toBe("json");
  });
});
