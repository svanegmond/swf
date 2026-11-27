import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { compile } from "@earendil-works/pi-schema";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import {
  AGENT_SURFACE_TOPIC,
  AGENT_SURFACE_VIEW_ID,
  FOCUS_TOPIC,
  parseAgentSurfacePush,
  parseFocusPush,
  SURFACE_INPUT_KINDS,
  SURFACE_KIND_HELP,
  SURFACE_TONES,
} from "../shared/protocol.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const text = { kind: "text" as const, text: "Hello surface" };
const heading = { kind: "heading" as const, text: "Status" };
const fields = { kind: "fields" as const, rows: [{ label: "Run", value: "idle" }] };

describe("agent surface document", () => {
  it("accepts text, headings, and field rows", () => {
    expect(parseAgentSurfacePush({ blocks: [heading, text, fields] })).toEqual({
      blocks: [heading, text, fields],
    });
  });

  it("rejects a block that does not match its kind", () => {
    expect(parseAgentSurfacePush({ blocks: [{ kind: "text" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "heading", text: 3 }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "fields", rows: [{ label: "Run" }] }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "html", text: "<b>no</b>" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: "Hello surface" })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [text], focus: true })).toBeUndefined();
  });

  it("accepts markdown, status, callout, and a section of leaves", () => {
    const document = {
      blocks: [
        heading,
        { kind: "status", label: "Running", tone: "accent", detail: "2m elapsed" },
        { kind: "markdown", markdown: "API healthy. **Drain still in progress.**\n\n- [x] Build\n- [ ] Drain" },
        {
          kind: "section",
          title: "Checks",
          blocks: [
            fields,
            { kind: "callout", tone: "danger", title: "Hold", markdown: "Do not promote until lag is under 30s." },
          ],
        },
      ],
    };
    expect(parseAgentSurfacePush(document)).toEqual(document);
  });

  it("omits optional status detail and callout title when they are absent", () => {
    expect(parseAgentSurfacePush({
      blocks: [
        { kind: "status", label: "Idle", tone: "neutral" },
        { kind: "callout", tone: "success", markdown: "Clear." },
      ],
    })).toEqual({
      blocks: [
        { kind: "status", label: "Idle", tone: "neutral" },
        { kind: "callout", tone: "success", markdown: "Clear." },
      ],
    });
  });

  it("rejects text, heading, or fields blocks that carry an extra key", () => {
    expect(parseAgentSurfacePush({
      blocks: [{ kind: "text", text: "Hello surface", markdown: "ignored", blocks: [{ kind: "markdown", markdown: "no" }] }],
    })).toBeUndefined();
    expect(parseAgentSurfacePush({
      blocks: [{ kind: "heading", text: "Status", tone: "accent" }],
    })).toBeUndefined();
    expect(parseAgentSurfacePush({
      blocks: [{ kind: "fields", rows: [{ label: "Run", value: "idle" }], text: "no" }],
    })).toBeUndefined();
    expect(parseAgentSurfacePush({
      blocks: [{ kind: "fields", rows: [{ label: "Run", value: "idle", note: "extra" }] }],
    })).toBeUndefined();
  });

  it("rejects the whole document when any new block has a bad shape", () => {
    const markdown = { kind: "markdown", markdown: "ok" };
    expect(parseAgentSurfacePush({ blocks: [markdown, { kind: "markdown", markdown: "ok", text: "extra" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "status", label: "Running", tone: "warn" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "status", label: "Running" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "callout", tone: "danger", title: 3, markdown: "no" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "callout", tone: "danger" }] })).toBeUndefined();
    expect(parseAgentSurfacePush({
      blocks: [{ kind: "section", title: "Checks", blocks: [{ kind: "section", title: "Nested", blocks: [] }] }],
    })).toBeUndefined();
    expect(parseAgentSurfacePush({
      blocks: [text, { kind: "section", title: "Checks", extra: true, blocks: [fields] }],
    })).toBeUndefined();
    expect(parseAgentSurfacePush({ blocks: [{ kind: "section", title: "Checks", blocks: "no" }] })).toBeUndefined();
  });

  it("parses focus pushes for views and rejects bad payloads", () => {
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "view", id: AGENT_SURFACE_VIEW_ID })).toEqual({
      kind: "view",
      id: AGENT_SURFACE_VIEW_ID,
    });
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "view", id: "pulse" })).toEqual({ kind: "view", id: "pulse" });
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "view", id: "" })).toBeUndefined();
    expect(parseFocusPush("tasks", { kind: "view", id: AGENT_SURFACE_VIEW_ID })).toBeUndefined();
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "view", id: "pulse", extra: true })).toBeUndefined();
  });
});

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const call = (args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall("surface_push", args)], { stopReason: "toolUse" });
const json = (value: Parameters<typeof fauxToolCall>[1]) => value;

describe("surface_push", () => {
  it("pushes the document to connected clients and can ask them to open the view", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    faux.setResponses([
      call({ blocks: [text], focus: true }),
      call({ blocks: [heading, fields] }),
      fauxAssistantMessage("done"),
    ]);
    await (await factory.root.submit({ type: "input", content: "show the surface" }, context)).wait(context);
    const surface = () => client.pushes.filter((push) => push.topic === AGENT_SURFACE_TOPIC);
    await client.until(() => surface().length === 2, 5_000, "two surface pushes");
    expect(surface()).toEqual([
      { topic: AGENT_SURFACE_TOPIC, data: { blocks: [text] } },
      { topic: AGENT_SURFACE_TOPIC, data: { blocks: [heading, fields] } },
    ]);
    const focus = () => client.pushes.filter((push) => push.topic === FOCUS_TOPIC);
    await client.until(() => focus().length === 1, 5_000, "focus push");
    expect(focus()[0]).toEqual({ topic: FOCUS_TOPIC, data: { kind: "view", id: AGENT_SURFACE_VIEW_ID } });
  });

  it("pushes markdown, status, callout, and a section, and rejects extra keys on text", async () => {
    const rich = json({
      blocks: [
        heading,
        { kind: "status", label: "Running", tone: "accent", detail: "2m elapsed" },
        { kind: "markdown", markdown: "API healthy." },
        {
          kind: "section",
          title: "Checks",
          blocks: [fields, { kind: "callout", tone: "danger", title: "Hold", markdown: "Wait." }],
        },
      ],
    });
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    faux.setResponses([
      call(rich),
      call({ blocks: [{ kind: "text", text: "Hello surface", markdown: "ignored" }] }),
      fauxAssistantMessage("done"),
    ]);
    await (await factory.root.submit({ type: "input", content: "show a richer surface" }, context)).wait(context);
    const surface = () => client.pushes.filter((push) => push.topic === AGENT_SURFACE_TOPIC);
    await client.until(() => surface().length === 1, 5_000, "one surface push");
    expect(surface()).toEqual([{ topic: AGENT_SURFACE_TOPIC, data: rich }]);
    const page = await factory.root.entries({}, 20, undefined, context);
    const results = page.items.filter((entry) => entry.kind === "pi.tool-result").map((entry) => entry.model![0] as { isError: boolean });
    expect(results.map((result) => result.isError)).toEqual([true, false]);
  });

  it("does not push a section that contains a section", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    faux.setResponses([
      call({ blocks: [{ kind: "section", title: "Outer", blocks: [{ kind: "section", title: "Inner", blocks: [] }] }] }),
      fauxAssistantMessage("saw error"),
    ]);
    await (await factory.root.submit({ type: "input", content: "nest a section" }, context)).wait(context);
    expect(client.pushes.filter((push) => push.topic === AGENT_SURFACE_TOPIC)).toEqual([]);
    const page = await factory.root.entries({}, 20, undefined, context);
    const result = page.items.find((entry) => entry.kind === "pi.tool-result")!.model![0] as { isError: boolean };
    expect(result.isError).toBe(true);
  });

  it("offers every kind and tone in the tool the agent sees", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const tool = (await factory.root.agent(context)).tools.find((item) => item.name === "surface_push");
    expect(tool).toBeDefined();
    for (const kind of SURFACE_INPUT_KINDS) expect(tool!.description).toContain(SURFACE_KIND_HELP[kind]);
    for (const tone of SURFACE_TONES) expect(tool!.description).toContain(tone);
    expect(tool!.description).toMatch(/leaves, not sections/);
    const schema = tool!.parameters as {
      properties: {
        blocks: { items: { properties: { kind: { enum: string[] }; blocks: { items: { properties: { kind: { enum: string[] } } } } } } };
      };
    };
    expect(schema.properties.blocks.items.properties.kind.enum).toEqual([...SURFACE_INPUT_KINDS]);
    expect(schema.properties.blocks.items.properties.blocks.items.properties.kind.enum).toEqual(
      SURFACE_INPUT_KINDS.filter((kind) => kind !== "section"),
    );
    const validator = compile(tool!.parameters);
    expect(validator.check({ blocks: [fields] })).toBe(true);
    expect(validator.check({ blocks: [{ kind: "fields", rows: [["Run", "idle"]] }] })).toBe(false);
    expect(validator.check({ blocks: [{ kind: "section", title: "Checks", blocks: [fields] }] })).toBe(true);
    expect(validator.check({ blocks: [{ kind: "section", title: "Checks", blocks: [{ kind: "fields", rows: [["Run", "idle"]] }] }] })).toBe(false);
  });

  it("does not push a document the parser rejects", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    faux.setResponses([
      call({ blocks: [{ kind: "text" }] }),
      fauxAssistantMessage("saw error"),
    ]);
    await (await factory.root.submit({ type: "input", content: "show a bad surface" }, context)).wait(context);
    expect(client.pushes.filter((push) => push.topic === AGENT_SURFACE_TOPIC)).toEqual([]);
    const page = await factory.root.entries({}, 20, undefined, context);
    const result = page.items.find((entry) => entry.kind === "pi.tool-result")!.model![0] as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/rejected/);
  });
});
