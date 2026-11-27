import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyConfig } from "../server/config-ops.ts";
import { DOMAINS } from "../server/config.ts";
import { fauxApp } from "./support/faux.ts";
import { callTool } from "./support/tools.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("one meaning for a config key", () => {
  it("the browser's config_get returns what the config_get tool returns, in every domain", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    await applyConfig(factory, "cron", "set", "pulse", { every: "1h", prompt: "hi", enabled: false });
    const keys: Record<(typeof DOMAINS)[number], (string | undefined)[]> = {
      settings: [undefined, "maxTurns", "compaction.enabled"],
      ui: [undefined, "panels.lists", "title"],
      cron: [undefined, "pulse", "jobs.pulse", "pulse.every", "jobs.pulse.every"],
      themes: [undefined, "default"],
    };
    for (const domain of DOMAINS) {
      for (const key of keys[domain]) {
        const viaTool = (await callTool(app, "config_get", { domain, key })).value;
        expect(await app.operations.callFromBrowser("config_get", { domain, key }), `${domain} ${key}`).toEqual(viaTool);
        if (key !== undefined) expect(viaTool, `${domain} ${key} exists`).not.toBeNull();
      }
    }
  });

  it("the browser's config_describe returns what the config_describe tool returns", async () => {
    const { app } = await fauxApp();
    open.push(app);
    for (const domain of DOMAINS) {
      const viaTool = (await callTool(app, "config_describe", { domain })).value;
      expect(viaTool).toMatchObject({ domain });
      expect(await app.operations.callFromBrowser("config_describe", { domain })).toEqual(viaTool);
    }
  });

  it("the cron_run tool and the browser's cron_run take the job name as key and admit the same job", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    await applyConfig(factory, "cron", "set", "pulse", { every: "1h", prompt: "hi", enabled: false });
    expect((await callTool(app, "cron_run", { key: "pulse" })).value).toMatchObject({ ok: true, key: "pulse", value: { job: "pulse" } });
    expect(await app.operations.callFromBrowser("cron_run", { key: "pulse" })).toMatchObject({ ok: true, key: "pulse", value: { job: "pulse" } });
    await expect(app.operations.callFromBrowser("cron_run", { name: "pulse" })).rejects.toThrow("cron_run needs key");
  });

  it("a hand-edited job name the tool cannot address makes cron.json invalid, shown in cron status", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    writeFileSync(join(dir, ".swf", "cron.json"), JSON.stringify({ jobs: { "bad name": { prompt: "p", every: "5m" } } }));
    expect(() => factory.store.cron()).toThrow(/cron\.json invalid: job name "bad name" must be letters, digits, - or _/);
    expect((await app.cron.status()).problem).toMatch(/job name "bad name"/);
  });

  it("the tool and the store refuse the same names with the same wording", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const refusal = /^job name "bad name" must be letters, digits, - or _$/;
    await expect(callTool(app, "config_set", { domain: "cron", key: "bad name", value: { prompt: "p", every: "5m" } })).rejects.toThrow(refusal);
    expect(() => factory.store.apply("cron", "set", "jobs.bad name", { prompt: "p", every: "5m" })).toThrow(refusal);
  });

  it("the tool, the RPC and a hand edit refuse the same team handles and member presets with the same wording", async () => {
    const { app, factory, dir } = await fauxApp();
    open.push(app);
    const deps = { ...factory, cron: app.cron };
    const file = join(dir, ".swf", "settings.json");
    const good = readFileSync(file, "utf8");
    const member = { name: "M", role: "m work" };
    const message = async (attempt: () => unknown) => {
      try {
        await attempt();
      } catch (error) {
        return (error as Error).message;
      }
      return "accepted";
    };
    const cases: [string, object, string][] = [
      ...["lead", "all", "operator", "Research", "9lives", "a".repeat(25)].map((handle): [string, object, string] => [handle, member, `team.members: invalid handle "${handle}"`]),
      ["research", { ...member, preset: "missing" }, 'team.members.research.preset: no preset "missing"'],
    ];
    for (const [handle, value, refusal] of cases) {
      const key = `team.members.${handle}`;
      expect(await message(() => applyConfig(deps, "settings", "set", key, value)), `swf_config ${handle}`).toBe(`rejected: ${refusal}`);
      expect(await message(() => app.operations.callFromBrowser("config_set", { domain: "settings", key, value })), `config.set ${handle}`).toBe(`rejected: ${refusal}`);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(good), team: { members: { [handle]: value } } }));
      expect(await message(() => factory.store.settings()), `hand edit ${handle}`).toBe(`settings.json invalid: ${refusal}`);
      writeFileSync(file, good);
    }
    expect(await message(() => applyConfig(deps, "settings", "set", "team.members.research", { ...member, preset: "light" }))).toBe("accepted");
  });
});
