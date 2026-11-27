import { describe, expect, it } from "vitest";
import { filterAllSettingsFields, valueAtPath } from "./all-settings.ts";

describe("all settings helpers", () => {
  it("reads dotted values", () => {
    expect(valueAtPath({ sidebar: { modes: ["pages"] } }, "sidebar.modes")).toEqual(["pages"]);
    expect(valueAtPath({ sidebar: {} }, "sidebar.default")).toBeUndefined();
  });

  it("hides a model ref from All settings", () => {
    expect(filterAllSettingsFields("settings", [
      { key: "extensionSettings.plug.arena-cross-judge-pool", kind: "list", description: "arena cross-judge pool", optional: true, model: true },
      { key: "extensionSettings.plug.salutation", kind: "string", description: "Greeting word.", optional: true },
    ]).map((field) => field.key)).toEqual(["extensionSettings.plug.salutation"]);
  });
});
