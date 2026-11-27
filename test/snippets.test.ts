import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { SnippetsService } from "../server/snippets.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});
/** The newest system message's factory section, as the model would see it for this request. */
const lastSystem = (ctx: unknown): string => {
  const messages = (ctx as { messages: { role: string; sections?: Record<string, string> }[] }).messages;
  return [...messages].reverse().find((m) => m.role === "system")?.sections?.factory ?? "";
};
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

describe("snippets", () => {
  it("are files: list, set, get, delete, with name validation", () => {
    const service = new SnippetsService(join(mkdtempSync(join(tmpdir(), "snip-")), "snippets"));
    expect(service.list()).toEqual([]);
    service.set("be-brief", "Answer in one sentence.");
    expect(service.get("be-brief").text).toBe("Answer in one sentence.");
    expect(service.list().map((s) => s.name)).toEqual(["be-brief"]);
    expect(() => service.set("Bad Name", "x")).toThrow(/lower-case/);
    expect(() => service.set("../x", "x")).toThrow();
    service.delete("be-brief");
    expect(service.list()).toEqual([]);
  });
  it("reach the system prompt through snippets_set and switch off with config_set", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      call("snippets_set", { name: "pirate", text: "Talk like a pirate." }),
      fauxAssistantMessage("ok"),
    ]);
    await (await factory.root.submit({ type: "input", content: "add snippet" }, context)).wait(context);
    const seen: string[] = [];
    faux.setResponses([(ctx) => { seen.push(lastSystem(ctx)); return fauxAssistantMessage("arr"); }]);
    await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(seen.join("")).toContain("Talk like a pirate.");
    factory.store.apply("settings", "set", "snippets.pirate", false);
    await factory.settings.apply();
    const again: string[] = [];
    faux.setResponses([(ctx) => { again.push(lastSystem(ctx)); return fauxAssistantMessage("plain"); }]);
    await (await factory.root.submit({ type: "input", content: "hi again" }, context)).wait(context);
    expect(again.join("")).not.toContain("Talk like a pirate.");
  });
});
