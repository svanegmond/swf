import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigStore } from "../server/config.ts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderJobPrompt, runPrecondition } from "../server/extensions/cron.ts";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("cron precondition, variables and history", () => {
  it.each(["gate", "require"])("rejects removed cron field %s on read and write", (field) => {
    const dir = mkdtempSync(join(tmpdir(), "cron-schema-"));
    const store = new ConfigStore(dir);
    const job = { prompt: "check", every: "5m", [field]: "exit 0" };
    expect(() => store.apply("cron", "set", "jobs.check", job)).toThrow(/rejected:.*unknown field/);
    writeFileSync(join(dir, "cron.json"), JSON.stringify({ jobs: { check: job } }));
    expect(() => store.cron()).toThrow(/cron.json invalid:.*unknown field/);
  });

  it("fills placeholders and leaves unknown ones", () => {
    const text = renderJobPrompt("pulse", { prompt: "{{JOB}} since {{SINCE}} on {{PAGE}} pre={{PRECONDITION}} {{UNKNOWN}}", every: "5m", vars: { PAGE: "Pulse" } }, Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1), Date.UTC(2025, 11, 31), "42");
    expect(text).toBe("pulse since 2025-12-31T00:00:00.000Z on Pulse pre=42 {{UNKNOWN}}");
  });
  it("a precondition passes on exit 0 with stdout, skips on any other exit", async () => {
    expect(await runPrecondition("echo 7", "/tmp")).toMatchObject({ pass: true, stdout: "7" });
    expect(await runPrecondition("echo nope >&2; exit 3", "/tmp")).toMatchObject({ pass: false, detail: "nope" });
  });
  it("a failing precondition skips the run and records it; a passing one sends the filled prompt", async () => {
    const { app, faux, factory } = await fauxApp({}, { cronHeartbeatMs: 250 });
    open.push(app);
    factory.store.apply("ui", "set", "showCronRuns", true);
    faux.setResponses([fauxAssistantMessage("pulse answered")]);
    const old = Date.now() - 2500;
    factory.store.apply("cron", "set", "jobs.skipme", { prompt: "never sent", every: "1s", anchor: old, precondition: "exit 1" });
    await vi.waitFor(async () => expect((await app.cron.history("skipme")).length).toBeGreaterThan(0), { timeout: 10_000 });
    let history = await app.cron.history("skipme");
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((run) => run.status === "skipped")).toBe(true);
    const entries = (await factory.root.entries({}, 100, undefined, context)).items;
    expect(entries.some((e) => e.kind === "swf.cron-run")).toBe(false);
    expect(entries.some((e) => e.kind === "swf.cron-result")).toBe(false);
    expect(entries.some((e) => e.kind === "swf.cron-skip")).toBe(true);
    factory.store.apply("cron", "delete", "jobs.skipme");
    factory.store.apply("cron", "set", "jobs.sendme", { prompt: "page={{PAGE}} pre={{PRECONDITION}}", every: "1s", anchor: Date.now() - 1500, precondition: "echo ready", vars: { PAGE: "Pulse" } });
    await vi.waitFor(async () => expect((await app.cron.history("sendme")).some((run) => run.status === "sent")).toBe(true), { timeout: 10_000 });
    await factory.harness.waitForIdle(context);
    history = await app.cron.history("sendme");
    expect(history.some((run) => run.status === "sent")).toBe(true);
    const sent = (await factory.root.entries({}, 100, undefined, context)).items.find((e) => e.kind === "swf.cron-result");
    expect(sent).toBeDefined();
    const childId = (sent!.data as { conversationId: number }).conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const childText = JSON.stringify((await child.entries({}, 100, undefined, context)).items);
    expect(childText).toContain("page=Pulse pre=ready");
    expect((await factory.root.entries({}, 100, undefined, context)).items.some((e) => e.kind === "swf.cron-run")).toBe(false);
  });
});
