import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigStore } from "../server/config.ts";
import { context } from "../server/factory.ts";
import { cronMatches, dueSlot, nextDue, parseCron, parseEvery } from "../server/schedule.ts";
import { fauxApp } from "./support/faux.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

describe("schedules", () => {
  it("parses intervals", () => {
    expect(parseEvery("30s")).toBe(30_000);
    expect(parseEvery("5m")).toBe(300_000);
    expect(() => parseEvery("5")).toThrow();
  });
  it("every: first fire is anchor + interval, missed slots collapse into one", () => {
    const job = { prompt: "p", every: "5m" };
    const anchor = 1_000_000;
    expect(dueSlot(job, { anchor, lastFired: undefined }, anchor + 299_999)).toBeUndefined();
    expect(dueSlot(job, { anchor, lastFired: undefined }, anchor + 300_000)).toBe(anchor + 300_000);
    // an hour of downtime: one fire, for the latest slot
    expect(dueSlot(job, { anchor, lastFired: undefined }, anchor + 3_600_000 + 10)).toBe(anchor + 3_600_000);
    // already fired for that slot: not due again
    expect(dueSlot(job, { anchor, lastFired: anchor + 3_600_000 }, anchor + 3_600_000 + 10)).toBeUndefined();
    expect(nextDue(job, { anchor, lastFired: anchor + 3_600_000 })).toBe(anchor + 3_900_000);
  });
  it("at: fires once", () => {
    const at = new Date(2_000_000).toISOString();
    const job = { prompt: "p", at };
    expect(dueSlot(job, { anchor: 1_000_000, lastFired: undefined }, 1_999_999)).toBeUndefined();
    expect(dueSlot(job, { anchor: 1_000_000, lastFired: undefined }, 2_000_500)).toBe(Date.parse(at));
    expect(dueSlot(job, { anchor: 1_000_000, lastFired: Date.parse(at) }, 9_000_000)).toBeUndefined();
  });
  it("cron expressions", () => {
    const expr = parseCron("*/15 9-17 * * 1-5");
    const monday10 = new Date(2024, 0, 1, 10, 30).getTime();
    const sunday10 = new Date(2024, 0, 7, 10, 30).getTime();
    expect(cronMatches(expr, monday10)).toBe(true);
    expect(cronMatches(expr, sunday10)).toBe(false);
    expect(cronMatches(expr, new Date(2024, 0, 1, 10, 31).getTime())).toBe(false);
    expect(() => parseCron("* * *")).toThrow();
    const job = { prompt: "p", cron: "0 * * * *" };
    const anchor = new Date(2024, 0, 1, 10, 5).getTime();
    expect(nextDue(job, { anchor, lastFired: undefined })).toBe(new Date(2024, 0, 1, 11, 0).getTime());
  });
});

describe("config domains", () => {
  const make = () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "cfg-")), ".swf"));
    store.ensureFiles();
    return store;
  };
  it("cron needs exactly one schedule", () => {
    const store = make();
    expect(() => store.apply("cron", "set", "jobs.x", { prompt: "p" })).toThrow(/exactly one/);
    expect(() => store.apply("cron", "set", "jobs.x", { prompt: "p", every: "5m", cron: "* * * * *" })).toThrow(/exactly one/);
    store.apply("cron", "set", "jobs.x", { prompt: "p", every: "5m" });
    expect(Object.keys(store.cron().jobs)).toEqual(["x"]);
    store.apply("cron", "delete", "jobs.x");
    expect(store.cron().jobs).toEqual({});
  });
  it("themes are files; the active theme is ui.theme and cannot be deleted", () => {
    const store = make();
    store.apply("themes", "set", "ocean", { vars: { "--bg": "#001122" } });
    expect(store.themeNames()).toEqual(["day", "default", "dune", "ember", "ink", "moss", "ocean", "paper", "plum", "tide"]);
    store.apply("ui", "set", "theme", "ocean");
    expect(() => store.apply("themes", "delete", "ocean")).toThrow(/active/);
    expect(() => store.apply("themes", "set", "../evil", { vars: {} })).toThrow(/theme name/);
    expect(() => store.apply("themes", "set", "bad", { vars: { "--x": 1 } })).toThrow(/rejected/);
  });
  it("ui nav is validated", () => {
    const store = make();
    store.apply("ui", "set", "nav", [{ label: "Home", page: "pages/welcome.md" }]);
    expect(store.ui().nav).toHaveLength(1);
    expect(() => store.apply("ui", "set", "nav", [{ label: "x" }])).toThrow(/rejected/);
  });
});

describe("config tools through the agent: cron, themes, ui", () => {
  it("creates, runs and deletes a job; exactly one scheduler task exists", async () => {
    const { app, faux, factory, dir } = await fauxApp();
    open.push(app);
    faux.setResponses([
      call("config_set", { domain: "cron", key: "pulse", value: { prompt: "pulse check", every: "5m" } }),
      fauxAssistantMessage("created"),
      call("cron_run", { key: "pulse" }),
      fauxAssistantMessage("ran"),
      fauxAssistantMessage("pulse answered"),
      call("config_delete", { domain: "cron", key: "pulse" }),
      fauxAssistantMessage("deleted"),
    ]);
    await (await factory.root.submit({ type: "input", content: "make pulse" }, context)).wait(context);
    const file = JSON.parse(readFileSync(join(dir, ".swf", "cron.json"), "utf8"));
    expect(file.jobs.pulse.every).toBe("5m");
    expect(typeof file.jobs.pulse.anchor).toBe("number");
    expect(await app.cron.schedulerCount()).toBe(1);
    await (await factory.root.submit({ type: "input", content: "run pulse" }, context)).wait(context);
    await factory.harness.waitForIdle(context);
    const deadline = Date.now() + 10_000;
    let entries = (await factory.root.entries({}, 100, undefined, context)).items;
    let run = entries.find((e) => e.kind === "swf.cron-result");
    while (!run && Date.now() < deadline) {
      await sleep(50);
      entries = (await factory.root.entries({}, 100, undefined, context)).items;
      run = entries.find((e) => e.kind === "swf.cron-result");
    }
    expect(run).toBeDefined();
    expect((run!.data as { job: string; manual: boolean }).job).toBe("pulse");
    expect((run!.data as { manual: boolean }).manual).toBe(true);
    expect(typeof (run!.data as { conversationId: number }).conversationId).toBe("number");
    expect(entries.some((e) => e.kind === "swf.cron-run")).toBe(false);
    await (await factory.root.submit({ type: "input", content: "delete pulse" }, context)).wait(context);
    expect(JSON.parse(readFileSync(join(dir, ".swf", "cron.json"), "utf8")).jobs).toEqual({});
    expect(await app.cron.schedulerCount()).toBe(1);
  });
});

describe("cron scheduler (real clock, SQLite, restart)", () => {
  it("fires a due job once, labeled, and never again after a restart", async () => {
    const first = await fauxApp({}, { sqlite: true, cronHeartbeatMs: 300 });
    const { dir } = first;
    first.faux.setResponses([fauxAssistantMessage("pulse one")]);
    const at = new Date(Date.now() + 1500).toISOString();
    first.app.factory.store.apply("cron", "set", "jobs.once", { prompt: "fire once", at, anchor: Date.now() });
    await first.app.factory.harness.waitForIdle(context);
    const runs = async (f: typeof first) => (await f.factory.root.entries({}, 100, undefined, context)).items.filter((e) => e.kind === "swf.cron-result");
    await vi.waitFor(async () => expect(await runs(first)).toHaveLength(1), { timeout: 10_000 });
    await first.app.factory.harness.waitForIdle(context);
    expect(await runs(first)).toHaveLength(1);
    const firstRun = (await runs(first))[0]!;
    expect(typeof (firstRun.data as { conversationId: number }).conversationId).toBe("number");
    expect((await first.factory.root.entries({}, 100, undefined, context)).items.some((e) => e.kind === "swf.cron-run")).toBe(false);
    await first.app.close();

    const second = await fauxApp({}, { dir, sqlite: true, cronHeartbeatMs: 300 });
    open.push(second.app);
    second.faux.setResponses([fauxAssistantMessage("should not run")]);
    // Each scheduler pass moves the task's `until`; three distinct values after restart means three passes ran, each of which would have fired a due job.
    const passes = new Set<number>();
    await vi.waitFor(async () => {
      const inspection = await second.factory.harness.inspect(context);
      const task = inspection.tasks.find((entry) => entry.record.kind === "swf.cron");
      const until = (task?.record.state as { until?: number } | undefined)?.until;
      if (until !== undefined) passes.add(until);
      expect(passes.size).toBeGreaterThanOrEqual(3);
    }, { timeout: 10_000, interval: 50 });
    expect(await runs(second)).toHaveLength(1);
    expect(await second.app.cron.schedulerCount()).toBe(1);
    expect(second.faux.state.callCount).toBe(0);
  });
});

describe("string values from models", () => {
  it("accepts JSON-quoted strings, booleans and objects sent as text", () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "cfg-")), ".swf"));
    store.ensureFiles();
    store.apply("themes", "set", "ocean", '{"vars":{"--bg":"#001122"}}');
    store.apply("ui", "set", "theme", '"ocean"');
    expect(store.ui().theme).toBe("ocean");
    store.apply("settings", "set", "extensions.pages", "false");
    expect(store.settings().extensions.pages).toBe(false);
  });
});
