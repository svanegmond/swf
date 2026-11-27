import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, DEFAULT_SETTINGS } from "../server/config.ts";
import { context } from "../server/factory.ts";
import { applyPreset, matchToolPreset, TOGGLEABLE_EXTENSIONS, type ToolPreset } from "../shared/tool-presets.ts";
import { fauxApp } from "./support/faux.ts";

const CHAT = Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, false]));
const PAGES = Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, name === "pages"]));
const FULL = Object.fromEntries(TOGGLEABLE_EXTENSIONS.map((name) => [name, true]));

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("tool presets", () => {
  it("matches a preset only when every toggleable flag agrees, and a missing flag counts as on", () => {
    expect(matchToolPreset(DEFAULT_SETTINGS.extensions)).toBe("full");
    expect(matchToolPreset({})).toBe("full");
    expect(matchToolPreset(CHAT)).toBe("chat");
    expect(matchToolPreset(PAGES)).toBe("pages");
    expect(matchToolPreset({ ...PAGES, "coding-tools": true })).toBeUndefined();
  });

  it("writes a preset through settings.extensions and leaves sample modules alone", () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "presets-")), ".swf"));
    store.ensureFiles();
    store.apply("settings", "set", "extensions.browser-use", true);
    store.apply("settings", "set", "extensions", applyPreset(store.settings().extensions, "pages"));
    expect(store.settings().extensions).toMatchObject({ ...PAGES, "browser-use": true });
    expect(matchToolPreset(store.settings().extensions)).toBe("pages");

    store.apply("settings", "set", "extensions", applyPreset(store.settings().extensions, "chat"));
    expect(store.settings().extensions).toMatchObject({ ...CHAT, "browser-use": true });
    expect(matchToolPreset(store.settings().extensions)).toBe("chat");

    store.apply("settings", "set", "extensions", applyPreset(store.settings().extensions, "full"));
    expect(store.settings().extensions).toMatchObject({ ...FULL, "browser-use": true });
    expect(matchToolPreset(store.settings().extensions)).toBe("full");
  });

  it("applying a preset changes which tools the root agent has", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const apply = async (preset: ToolPreset) => {
      factory.store.apply("settings", "set", "extensions", applyPreset(factory.store.settings().extensions, preset));
      await factory.settings.apply();
      const agent = await factory.root.agent(context);
      return {
        extensions: agent.extensions.map((extension) => extension.name),
        tools: agent.tools.map((tool) => tool.name),
      };
    };

    const chat = await apply("chat");
    expect(chat.extensions).toContain("factory");
    expect(chat.extensions).not.toContain("coding-tools");
    expect(chat.extensions).not.toContain("pages");
    expect(chat.tools).not.toContain("bash");
    expect(chat.tools).not.toContain("pages_update");
    expect(chat.tools).not.toContain("cron_run");
    expect(chat.tools).not.toContain("subagent_run");
    expect(chat.tools).toContain("config_set");

    const pages = await apply("pages");
    expect(pages.tools).toContain("pages_read");
    expect(pages.tools).toContain("pages_update");
    expect(pages.tools).not.toContain("bash");
    expect(pages.tools).toContain("config_set");

    const full = await apply("full");
    expect(full.tools).toEqual(expect.arrayContaining(["bash", "pages_read", "pages_update", "config_set"]));
  });
});
