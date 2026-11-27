import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, DEFAULT_SETTINGS } from "../server/config.ts";
import { EffectiveSettings } from "../server/effective-settings.ts";
import { context } from "../server/factory.ts";
import { parseModelRef } from "../server/models.ts";
import { TeamAgents } from "../server/team.ts";
import { effortToThinking } from "../shared/reasoning-effort.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const names = (extensions: unknown) => (extensions as { name: string }[]).map((extension) => extension.name);

describe("effective settings", () => {
  it("a child keeps switched-off extensions off and deny-lists factory, cron, subagent and team tools", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const registry = factory.registry.snapshot();
    const child = () => {
      const change = factory.effective.child(registry, "task");
      const remove = change.tools && "remove" in change.tools ? names(change.tools.remove) : [];
      return { extensions: names(change.extensions), remove };
    };
    const control = ["factory", "cron", "subagent", "team"].flatMap((name) => names(registry.extension(name)!.tools ?? []));
    expect(control).toEqual(expect.arrayContaining(["config_set", "factory_reload", "cron_run", "subagent_run", "background_spawn"]));
    const normal = child();
    expect(normal.remove).toEqual(expect.arrayContaining(control));
    expect(normal.remove.filter((name) => !control.includes(name))).toEqual([]);
    factory.store.apply("settings", "set", "extensions.coding-tools", false);
    factory.store.apply("settings", "set", "extensions.pages", false);
    await factory.settings.apply();
    const off = child();
    expect(off.extensions).not.toContain("coding-tools");
    expect(off.extensions).not.toContain("pages");
    expect(off.extensions).toContain("factory");
    expect(off.remove).toEqual(expect.arrayContaining(control));
  });
  it("a child gets the configured cwd", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const project = mkdtempSync(join(tmpdir(), "swf-cwd-"));
    factory.store.apply("settings", "set", "cwd", project);
    await factory.settings.apply();
    expect(factory.effective.child(factory.registry.snapshot(), "task").cwd).toBe(project);
  });
  describe("child model routing", () => {
    const deep = { slug: "deep", config: { ref: "faux/faux-1", reasoningEffort: "high" as const } };
    const light = { slug: "light", config: { ref: "faux/faux-2", reasoningEffort: "none" as const } };
    const childWith = (models: Record<string, unknown>) => {
      const dir = mkdtempSync(join(tmpdir(), "effective-"));
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ models }));
      const effective = new EffectiveSettings(new ConfigStore(dir));
      return (preset?: string) => effective.child(createRegistry().snapshot(), "task", preset);
    };
    const modelOf = (config: { ref: string; reasoningEffort: Parameters<typeof effortToThinking>[0] }) => ({ model: parseModelRef(config.ref), thinkingLevel: effortToThinking(config.reasoningEffort) });

    it("uses the named preset, else models.subagent, else the root's active config", () => {
      const both = childWith({ presets: [deep, light], subagent: "light" });
      expect(both("deep")).toMatchObject(modelOf(deep.config));
      expect(both()).toMatchObject(modelOf(light.config));
      expect(childWith({ presets: [deep] })()).toMatchObject(modelOf(DEFAULT_SETTINGS.models.active));
    });
    it("names the known presets when a call asks for a missing one", () => {
      expect(() => childWith({ presets: [deep] })("gone")).toThrow('no preset "gone"; presets: deep');
    });
  });

  it("an invalid hand edit leaves Lead, a member, the prompt and a child on the same last good settings", async () => {
    const project = mkdtempSync(join(tmpdir(), "swf-cwd-"));
    writeFileSync(join(project, "AGENTS.md"), "<!-- agent: must-know -->\nPROJECT-FACT\n<!-- /agent -->\n");
    const { app, factory, dir } = await fauxApp({
      cwd: project,
      extensions: { ...DEFAULT_SETTINGS.extensions, pages: false },
      snippets: { extra: false },
      team: { members: { scout: { name: "Scout", role: "Scouts", preset: "light" } } },
    });
    open.push(app);
    writeFileSync(join(dir, ".swf", "settings.json"), '{"models": 3}');
    await factory.settings.apply();
    expect(factory.settings.lastError).toMatch(/invalid/);

    const lead = await factory.root.agent(context);
    const index = (await factory.harness.snapshot(TeamAgents, context))!;
    const scout = await (await factory.harness.conversation(index.scout!, context))!.agent(context);
    const child = factory.effective.child(factory.registry.snapshot(), "task");
    expect(child.tools && "remove" in child.tools ? child.tools.remove.length : 0).toBeGreaterThan(0);
    const prompt = (await app.operations.callFromBrowser("prompt_read", { include: ["rendered", "base"] })) as { rendered: string };
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { extensions: { name: string; enabled: boolean }[] };

    expect([lead.cwd, scout.cwd, child.cwd]).toEqual([project, project, project]);
    expect([lead.model, scout.model, child.model]).toEqual([
      { provider: "faux", modelId: "faux-1" },
      { provider: "faux", modelId: "faux-2" },
      { provider: "faux", modelId: "faux-2" },
    ]);
    for (const extensions of [lead.extensions, scout.extensions, child.extensions!]) expect(names(extensions)).not.toContain("pages");
    expect(prompt.rendered).toContain("PROJECT-FACT");
    expect(prompt.rendered).not.toContain("EXTRA SNIPPET");
    expect(listing.extensions.find((extension) => extension.name === "pages")?.enabled).toBe(false);
  });
});
