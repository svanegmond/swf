import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../server/config.ts";
import { context } from "../server/factory.ts";
import { parsePrompt } from "../server/extensions/factory.ts";
import { parseBlocks } from "../client/src/markdown-parse.ts";
import { fauxApp } from "./support/faux.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("system prompt", () => {
  const text = "Base text.\n\n<!-- section: a -->\nAlpha\n<!-- section: b -->\nBeta\n";
  it("splits base text from section markers", () => {
    const parts = parsePrompt(text);
    expect(parts.base).toBe("Base text.");
    expect(parts.snippets.map((s) => s.name)).toEqual(["a", "b"]);
    expect(parts.snippets.map((s) => s.text)).toEqual(["Alpha", "Beta"]);
  });
});

describe("config store", () => {
  const make = () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "cfg-")), ".swf"));
    store.ensureFiles();
    return store;
  };
  it("round-trips settings through validate + atomic write", () => {
    const store = make();
    store.apply("settings", "set", "models.active.reasoningEffort", "high");
    expect(store.apply("settings", "get", "models.active.reasoningEffort").value).toBe("high");
    expect(JSON.parse(readFileSync(store.file("settings"), "utf8")).models.active.reasoningEffort).toBe("high");
  });
  it("rejects invalid values and leaves the file alone", () => {
    const store = make();
    const before = readFileSync(store.file("settings"), "utf8");
    expect(() => store.apply("settings", "set", "models.active.reasoningEffort", "Turbo!")).toThrow(/rejected/);
    expect(() => store.apply("settings", "set", "models.tier", "mega")).toThrow(/rejected/);
    expect(readFileSync(store.file("settings"), "utf8")).toBe(before);
  });
  it("refuses prototype-polluting keys", () => {
    const store = make();
    expect(() => store.apply("settings", "set", "__proto__.polluted", true)).toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("markdown", () => {
  it("parses headings, lists, code and paragraphs", () => {
    const blocks = parseBlocks("# T\n\n- a\n- b\n\n```ts\nx\n```\n\ntext **bold**");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "list", "code", "para"]);
  });
  it("parses task checkboxes and toggles them in source", async () => {
    const { toggleCheckboxAt } = await import("../client/src/markdown-parse.ts");
    const source = "- [ ] one\n- [x] two\n- plain\n";
    const blocks = parseBlocks(source);
    expect(blocks[0]).toMatchObject({
      kind: "list",
      items: [{ text: "one", checked: false }, { text: "two", checked: true }, { text: "plain" }],
    });
    expect(toggleCheckboxAt(source, 0)).toBe("- [x] one\n- [x] two\n- plain\n");
    expect(toggleCheckboxAt(source, 1)).toBe("- [ ] one\n- [ ] two\n- plain\n");
    expect(toggleCheckboxAt(source, 2)).toBeUndefined();
  });
});

describe("factory boot (MemoryStorage + faux provider)", () => {
  it("answers an input and the root agent carries the settings model", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([fauxAssistantMessage("hello there")]);
    const submission = await factory.root.submit({ type: "input", content: "hi" }, context);
    const settled = await submission.wait(context);
    expect(settled.status).toBe("done");
    const agent = await factory.root.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect(agent.extensions.map((e) => e.name)).toContain("factory");
    expect(agent.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["read", "write", "edit", "bash"]));
  });
});
