import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { PagesService } from "../server/pages.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("PagesService", () => {
  const make = () => new PagesService(mkdtempSync(join(tmpdir(), "pages-")));
  it("creates, reads, updates, lists and deletes pages", () => {
    const pages = make();
    pages.create("notes/todo", "# Todo\n\n- a\n");
    expect(pages.read("notes/todo.md").content).toContain("- a");
    pages.update("notes/todo.md", "- b\n", true);
    expect(pages.read("notes/todo").content).toBe("# Todo\n\n- a\n- b\n");
    expect(pages.drill({ path: "notes" }).entries.filter((e) => e.kind === "page").map((p) => p.path)).toEqual(["notes/todo.md"]);
    pages.delete("notes/todo.md");
    expect(pages.index().pages).toEqual([]);
  });
  it("refuses paths that escape pages/ and bad operations", () => {
    const pages = make();
    expect(() => pages.create("../evil", "x")).toThrow(/outside|invalid/);
    expect(() => pages.create("/etc/passwd", "contained")).toThrow(/must be relative/);
    expect(() => pages.mkdir("/etc")).toThrow(/must be relative/);
    expect(() => pages.drill({ path: "/etc" })).toThrow(/must be relative/);
    expect(() => pages.writeSurface("/etc/a.surface.json", "{}")).toThrow(/must be relative/);
    expect(existsSync("/etc/passwd.md")).toBe(false);
    expect(() => pages.read("a/../../x")).toThrow();
    expect(() => pages.create(".hidden/x", "x")).toThrow(/invalid/);
    expect(() => pages.create("notes/todo", "x")).not.toThrow();
    expect(() => pages.create("notes/todo", "y")).toThrow(/already exists/);
    expect(() => pages.update("missing", "y")).toThrow(/no page/);
  });
  it("takes the workspace path pages/a/b.md as the page a/b.md, as room links write it", () => {
    const pages = make();
    pages.mkdir("pages/editor");
    pages.create("pages/editor/brief.md", "# Brief\n");
    expect(pages.read("editor/brief.md").content).toBe("# Brief\n");
    expect(pages.drill({ path: "pages/editor" }).entries.filter((e) => e.kind === "page").map((page) => page.path)).toEqual(["editor/brief.md"]);
    expect(pages.drill().entries.filter((e) => e.kind === "dir").map((d) => d.path)).toEqual(["editor"]);
  });
  it("scan reports pages changed by hand", () => {
    const pages = make();
    pages.scan();
    writeFileSync(join(pages.dir, "x.md"), "# X\n");
    expect(pages.scan().changed).toEqual(["x.md"]);
    expect(pages.scan().changed).toEqual([]);
    writeFileSync(join(pages.dir, "x.md"), "# X changed\n");
    expect(pages.scan().changed).toEqual(["x.md"]);
  });
});

describe("pages tools through the agent", () => {
  it("pages_update appends when requested and otherwise replaces content", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    app.pages.create("note", "first");
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("pages_update", { path: "note", content: " second", append: true })], { stopReason: "toolUse" }),
      fauxAssistantMessage("appended"),
    ]);
    await (await factory.root.submit({ type: "input", content: "append to the page" }, context)).wait(context);
    expect(app.pages.read("note").content).toBe("first second");
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("pages_update", { path: "note", content: "replacement" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("replaced"),
    ]);
    await (await factory.root.submit({ type: "input", content: "replace the page" }, context)).wait(context);
    expect(app.pages.read("note").content).toBe("replacement");
  });

  it("pages_create writes a file the service lists", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("pages_create", { path: "a/b", content: "# B\n" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("made it"),
    ]);
    const settled = await (await factory.root.submit({ type: "input", content: "make a page" }, context)).wait(context);
    expect(settled.status).toBe("done");
    expect(app.pages.index().pages.map((p) => p.path)).toEqual(["a/b.md"]);
  });
});

describe("subagent_run", () => {
  it("overlaps two child runs emitted in one assistant response", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const started = new Set<string>();
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => { release = resolve; });
    let barrierReached = false;
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      release();
    }, 5_000);
    const child: FauxResponseFactory = (request) => {
      const prompt = request.messages.filter((message) => message.role === "user").map((message) => typeof message.content === "string" ? message.content : "").join("\\n");
      const label = prompt.includes("child-alpha") ? "alpha" : prompt.includes("child-beta") ? "beta" : undefined;
      if (label === undefined) return fauxAssistantMessage("Unexpected child request");
      started.add(label);
      if (started.size === 2) {
        barrierReached = true;
        release();
      }
      return bothStarted.then(() => fauxAssistantMessage(`started:${label}`));
    };
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("subagent_run", { task: "child-alpha" }),
        fauxToolCall("subagent_run", { task: "child-beta" }),
      ], { stopReason: "toolUse" }),
      child,
      child,
      fauxAssistantMessage("Both children finished."),
    ]);

    try {
      const settled = await (await factory.root.submit({ type: "input", content: "Run child-alpha and child-beta" }, context)).wait(context);
      expect(settled.status).toBe("done");
      expect([...started].sort()).toEqual(["alpha", "beta"]);
      expect(barrierReached).toBe(true);
      expect(timedOut).toBe(false);
    } finally {
      clearTimeout(deadline);
      release();
      await app.close();
    }
  });
  it("runs a child on the models.subagent preset without subagent_run or factory-control tools", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "name a prime" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("seven")]),
      fauxAssistantMessage("The subagent said seven."),
    ]);
    const settled = await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    expect(settled.status).toBe("done");
    const page = await factory.root.entries({}, 50, undefined, context);
    const result = page.items.find((e) => e.kind === "pi.tool-result");
    const childId = (result!.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const agent = await child.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-2" });
    expect(agent.thinkingLevel).toBe("off");
    const names = agent.tools.map((t) => t.name);
    expect(names).not.toContain("subagent_run");
    expect(names).not.toContain("config_set");
    expect(names).toContain("pages_list");
    const rootNames = (await factory.root.agent(context)).tools.map((t) => t.name);
    expect(rootNames).toContain("subagent_run");
  });

  it("runs one child on a named preset with its model and reasoning", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "name a prime", preset: "deep" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("seven")]),
      fauxAssistantMessage("The subagent said seven."),
    ]);
    const settled = await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    expect(settled.status).toBe("done");
    const page = await factory.root.entries({}, 50, undefined, context);
    const result = page.items.find((e) => e.kind === "pi.tool-result");
    const childId = (result!.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const agent = await child.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect(agent.thinkingLevel).toBe("high");
  });
});

describe("folders", () => {
  it("empty folders appear in drill and structure-only scans", () => {
    const pages = new PagesService(mkdtempSync(join(tmpdir(), "pages-")));
    pages.mkdir("notes/2026");
    const dirs = () => pages.drill({ depth: 2 }).entries.filter((e) => e.kind === "dir").map((d) => d.path).sort();
    expect(dirs()).toEqual(["notes", "notes/2026"]);
    pages.scan();
    expect(pages.scan().changed).toEqual([]);
    expect(() => pages.mkdir("../x")).toThrow();
    pages.create("notes/2026/a", "# A\n");
    expect(dirs()).toEqual(["notes", "notes/2026"]);
  });
});

describe("background subagents", () => {
  it("spawn returns at once, the answer comes back as a report card, and the child has no subagent or factory-control tools", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const text = (request: { messages: { role: string; content: unknown }[] }) => {
      const last = request.messages.findLast((m) => m.role !== "system")!;
      const parts = typeof last.content === "string" ? [{ type: "text", text: last.content }] : (last.content as { type: string; text?: string }[]);
      return { role: last.role, text: parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("") };
    };
    const route = (request: never) => {
      const { role, text: said } = text(request);
      if (role === "toolResult") return fauxAssistantMessage("Started it.");
      if (said.includes("delegate")) return fauxAssistantMessage([fauxToolCall("background_spawn", { name: "reader", message: "name a prime" })], { stopReason: "toolUse" });
      if (said.includes("[subagent reader")) return fauxAssistantMessage("Noted.");
      return fauxAssistantMessage("seven"); // the subagent
    };
    faux.setResponses(Array.from({ length: 12 }, () => route as never));
    const settled = await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    expect(settled.status).toBe("done");
    const until = async (check: () => Promise<boolean>) => {
      for (let tries = 0; tries < 300 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const entries = async () => (await factory.root.entries({}, 100, undefined, context)).items;
    await until(async () => (await entries()).some((e) => e.kind === "swf.agent-report"));
    const report = (await entries()).find((e) => e.kind === "swf.agent-report")!;
    expect((report.data as { name: string }).name).toBe("reader");
    expect(JSON.stringify(report.model)).toContain("seven");
    const result = (await entries()).find((e) => e.kind === "pi.tool-result")!;
    const childId = (result.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const names = (await child.agent(context)).tools.map((t) => t.name);
    expect(names.filter((name) => name.startsWith("background_"))).toEqual([]);
    expect(names).not.toContain("subagent_run");
    expect(names).not.toContain("config_set");
    expect((await child.agent(context)).model).toEqual({ provider: "faux", modelId: "faux-2" });
    expect((await child.agent(context)).thinkingLevel).toBe("off");
    expect((await factory.root.agent(context)).tools.map((t) => t.name)).toEqual(expect.arrayContaining(["background_spawn", "background_send", "background_stop", "background_status"]));
  });

  it("refuses a taken name and an unknown one as errors, reports status, stops, and refuses the browser", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const script: [string, Record<string, string>][] = [
      ["background_spawn", { name: "reader", message: "name a prime" }],
      ["background_spawn", { name: "reader", message: "again" }],
      ["background_send", { name: "ghost", message: "hello" }],
      ["background_status", {}],
      ["background_stop", { name: "reader" }],
    ];
    const route = (request: { messages: { role: string; content: unknown }[] }) => {
      const fromSubagent = !JSON.stringify(request.messages).includes("run the script");
      if (fromSubagent) return fauxAssistantMessage("seven");
      const next = script[request.messages.filter((message) => message.role === "toolResult").length];
      return next ? fauxAssistantMessage([fauxToolCall(...next)], { stopReason: "toolUse" }) : fauxAssistantMessage("done");
    };
    faux.setResponses(Array.from({ length: 12 }, () => route as never));
    expect((await (await factory.root.submit({ type: "input", content: "run the script" }, context)).wait(context)).status).toBe("done");
    const results = (await factory.root.entries({ order: "ascending" }, 100, undefined, context)).items
      .filter((entry) => entry.kind === "pi.tool-result")
      .map((entry) => entry.model![0] as { isError: boolean; content: { text: string }[]; details?: { name: string; conversationId: number } })
      .map((result) => ({ isError: result.isError, text: result.content.map((part) => part.text).join("\n"), details: result.details }));
    expect(results[0]).toMatchObject({ isError: false, text: "Started reader.", details: { name: "reader" } });
    expect(results[1]).toMatchObject({ isError: true, text: expect.stringContaining("reader already exists; use background_send") });
    expect(results[2]).toMatchObject({ isError: true, text: expect.stringContaining("no subagent named ghost") });
    expect(results[3]).toMatchObject({ isError: false, text: expect.stringMatching(/^reader: (working|idle)$/) });
    expect(results[4]).toMatchObject({ isError: false, text: "Stopped reader.", details: results[0]!.details });
    await expect(app.operations.callFromBrowser("background_status", {})).rejects.toThrow("background_status runs only as an agent's tool call");
    await expect(app.operations.callFromBrowser("subagent_run", { task: "x" })).rejects.toThrow("subagent_run runs only as an agent's tool call");
  });

  it("spawns a background child on a named preset", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const text = (request: { messages: { role: string; content: unknown }[] }) => {
      const last = request.messages.findLast((m) => m.role !== "system")!;
      const parts = typeof last.content === "string" ? [{ type: "text", text: last.content }] : (last.content as { type: string; text?: string }[]);
      return { role: last.role, text: parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("") };
    };
    const route = (request: never) => {
      const { role, text: said } = text(request);
      if (role === "toolResult") return fauxAssistantMessage("Started it.");
      if (said.includes("delegate")) {
        return fauxAssistantMessage([fauxToolCall("background_spawn", { name: "reader", message: "name a prime", preset: "deep" })], { stopReason: "toolUse" });
      }
      if (said.includes("[subagent reader")) return fauxAssistantMessage("Noted.");
      return fauxAssistantMessage("seven");
    };
    faux.setResponses(Array.from({ length: 12 }, () => route as never));
    const settled = await (await factory.root.submit({ type: "input", content: "delegate" }, context)).wait(context);
    expect(settled.status).toBe("done");
    const until = async (check: () => Promise<boolean>) => {
      for (let tries = 0; tries < 300 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const entries = async () => (await factory.root.entries({}, 100, undefined, context)).items;
    await until(async () => (await entries()).some((e) => e.kind === "swf.agent-report"));
    const result = (await entries()).find((e) => e.kind === "pi.tool-result")!;
    const childId = (result.model![0] as { details?: { conversationId: number } }).details!.conversationId;
    const child = (await factory.harness.conversation(childId as never, context))!;
    const agent = await child.agent(context);
    expect(agent.model).toEqual({ provider: "faux", modelId: "faux-1" });
    expect(agent.thinkingLevel).toBe("high");
  });
});
