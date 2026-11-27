import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { usageReport } from "../server/traces.ts";
import { cacheHitRatio } from "../shared/cache-hit.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("cache hit rate", () => {
  it("is read / (input + read + write), and undefined with no prompt tokens", () => {
    expect(cacheHitRatio({ input: 10, cacheRead: 80, cacheWrite: 10 })).toBe(0.8);
    expect(cacheHitRatio({ input: 5 })).toBe(0);
    expect(cacheHitRatio({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
  });

  it("shows on /metrics once a second turn reads the first turn's prefix", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await (await factory.root.submit({ type: "input", content: "first" }, context)).wait(context);
    await (await factory.root.submit({ type: "input", content: "second" }, context)).wait(context);

    const row = (await usageReport(factory)).models.find((m) => m.model === "faux/faux-1")!;
    expect(row.cacheRead).toBeGreaterThan(0);
    expect(row.cacheWrite).toBeGreaterThan(0);
    const ratio = cacheHitRatio(row)!;
    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThan(1);

    const metrics = await (await fetch(`http://127.0.0.1:${app.port}/metrics`)).text();
    expect(metrics).toContain(`swf_tokens{model="faux/faux-1",direction="cache_write"} ${row.cacheWrite}`);
    const line = metrics.split("\n").find((l) => l.startsWith('swf_cache_hit_ratio{model="faux/faux-1"}'))!;
    expect(Number(line.split(" ")[1])).toBeCloseTo(ratio, 6);
  });

  it("has no ratio series before any model call", async () => {
    const { app } = await fauxApp();
    open.push(app);
    const metrics = await (await fetch(`http://127.0.0.1:${app.port}/metrics`)).text();
    expect(metrics).not.toContain("swf_cache_hit_ratio{");
  });
});

describe("usage report tool rows (Pulse Spend)", () => {
  it("lists a row per tool called, and charges a subagent's child conversation to the subagent row", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("ran bash twice"),
    ]);
    expect((await (await factory.root.submit({ type: "input", content: "run bash" }, context)).wait(context)).status).toBe("done");

    const afterBash = await usageReport(factory);
    expect(afterBash.tools.map((row) => [row.tool, row.calls])).toEqual([["bash", 2]]);
    expect(afterBash.tools[0]!.totalTokens).toBe(0);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "reply SUBAGENT-DONE" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("SUBAGENT-DONE")]),
      fauxAssistantMessage("the subagent replied"),
    ]);
    expect((await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context)).status).toBe("done");

    const report = await usageReport(factory);
    expect(report.tools.map((row) => [row.tool, row.calls])).toEqual([["bash", 2], ["subagent_run", 1]]);
    const child = report.models.find((row) => row.model === "faux/faux-2");
    expect(child?.totalTokens).toBeGreaterThan(0);
    expect(report.tools.find((row) => row.tool === "subagent_run")!.totalTokens).toBe(child!.totalTokens);
  });
});

describe("usage report tool rows across a fork", () => {
  it("counts a tool call once even though the fork's history repeats it", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("ran bash"),
      fauxAssistantMessage("second answer"),
    ]);
    expect((await (await factory.root.submit({ type: "input", content: "run bash" }, context)).wait(context)).status).toBe("done");
    expect((await (await factory.root.submit({ type: "input", content: "second prompt" }, context)).wait(context)).status).toBe("done");

    const users = [];
    for (let cursor = undefined; ; ) {
      const page = await factory.root.entries({ order: "ascending" }, 100, cursor, context);
      users.push(...page.items.filter((entry) => entry.kind === "pi.user"));
      if (page.next === undefined) break;
      cursor = page.next;
    }
    faux.setResponses([fauxAssistantMessage("fork answer")]);
    const forked = (await app.operations.callFromBrowser("conversation_branch", { kind: "edit", prompt: users[1]!.id, content: "second prompt, again" })) as { conv: number };
    expect(forked.conv).not.toBe(factory.root.id);
    await factory.harness.waitForIdle(context);

    expect((await usageReport(factory)).tools.map((row) => [row.tool, row.calls])).toEqual([["bash", 1]]);
  });
});
