import { describe, expect, it } from "vitest";
import { str } from "@earendil-works/pi-schema";
import { context } from "../server/factory.ts";
import { DEFAULT_MAX_AGENT_BYTES, ExtensionOffError, operation, Operations, type AgentTruncationEnvelope } from "../server/operations.ts";

const notes = () => {
  const store = new Map<string, string>([["a", "alpha"]]);
  const get = operation({
    name: "notes_get",
    description: "Read a note.",
    replay: "safe",
    args: { name: str({ description: "Note name" }) },
    run: (args) => store.get(args.name) ?? null,
  });
  const set = operation({
    name: "notes_set",
    description: "Write a note.",
    args: { name: str({ description: "Note name" }), text: str() },
    run: (args) => {
      store.set(args.name, args.text);
      return { name: args.name, length: args.text.length };
    },
  });
  const caller = operation({ name: "notes_caller", description: "Name the caller.", args: {}, run: (_args, task) => (task ? `task ${String(task.api.taskId)}` : "browser") });
  return { store, get, set, caller };
};

const call = async (tool: { execute: Function }, args: object) => (await tool.execute(args, { taskId: 7 }, context)) as { output: { text: string }[]; structuredOutput: unknown };

function blob(bytes: number): string {
  return "x".repeat(bytes);
}

describe("the operation table", () => {
  it("refuses a second row with a taken name, and a name that is not noun_verb", () => {
    const { get } = notes();
    const table = new Operations(() => true);
    table.add("notes", [get]);
    expect(() => table.add("other", [get])).toThrow("operation notes_get already exists");
    for (const name of ["notes", "notes.get", "notesGet", "Notes_get"]) {
      expect(() => table.add("notes", [{ ...get, name }])).toThrow(`operation ${name} must be named noun_verb, in lower case`);
    }
    expect(table.rows()).toEqual([{ name: "notes_get", extension: "notes", access: "write" }]);
  });

  it("gives the browser every row, with arguments checked", async () => {
    const { get, set, caller } = notes();
    const table = new Operations(() => true);
    table.add("notes", [get, set, caller]);
    expect(await table.callFromBrowser("notes_get", { name: "a" })).toBe("alpha");
    expect(await table.callFromBrowser("notes_caller", undefined)).toBe("browser");
    await expect(table.callFromBrowser("notes_get", {})).rejects.toThrow("notes_get needs name");
    await expect(table.callFromBrowser("notes_get", { name: "a", extra: 1 })).rejects.toThrow("notes_get: extra: unknown field");
    await expect(table.callFromBrowser("notes_missing", {})).rejects.toThrow("unknown method notes_missing");
  });

  it("builds one tool per row, with the row's name, description, arguments, replay flag and value", async () => {
    const { get, set, caller } = notes();
    const [getTool, setTool, callerTool] = new Operations(() => true).add("notes", [get, set, caller]);
    expect(getTool).toMatchObject({ name: "notes_get", description: "Read a note.", replay: "safe" });
    expect(getTool!.parameters).toEqual({ type: "object", properties: { name: { type: "string", description: "Note name" } }, required: ["name"], additionalProperties: false });
    expect(setTool!.replay).toBeUndefined();
    expect(await call(getTool!, { name: "a" })).toEqual({ output: [{ type: "text", text: "alpha" }], structuredOutput: "alpha" });
    expect(await call(setTool!, { name: "b", text: "beta" })).toEqual({
      output: [{ type: "text", text: JSON.stringify({ name: "b", length: 4 }, null, 2) }],
      structuredOutput: { name: "b", length: 4 },
    });
  });

  it("hands a handler the agent's task when a tool runs it, and nothing when the browser calls it", async () => {
    const { caller } = notes();
    const table = new Operations(() => true);
    const [tool] = table.add("notes", [caller]);
    expect((await call(tool!, {})).structuredOutput).toBe("task 7");
    expect(await table.callFromBrowser("notes_caller", {})).toBe("browser");
  });
  it("refuses a browser call whose extension is off", async () => {
    const { get } = notes();
    const table = new Operations((extension) => extension !== "notes");
    table.add("notes", [get]);
    await expect(table.callFromBrowser("notes_get", { name: "a" })).rejects.toBeInstanceOf(ExtensionOffError);
  });

  it("passes agent output through when under the default byte budget", async () => {
    const row = operation({
      name: "notes_dump",
      description: "Dump a payload.",
      args: {},
      run: () => ({ body: blob(1024) }),
    });
    const [tool] = new Operations(() => true).add("notes", [row]);
    const result = await call(tool!, {});
    expect(result.structuredOutput).toEqual({ body: blob(1024) });
    expect(result.output[0]!.text).toBe(JSON.stringify({ body: blob(1024) }, null, 2));
    expect(Buffer.byteLength(result.output[0]!.text, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_AGENT_BYTES);
  });

  it("returns a truncation envelope when agent output exceeds the budget", async () => {
    const payload = { body: blob(DEFAULT_MAX_AGENT_BYTES) };
    const fullText = JSON.stringify(payload, null, 2);
    const totalBytes = Buffer.byteLength(fullText, "utf8");
    expect(totalBytes).toBeGreaterThan(DEFAULT_MAX_AGENT_BYTES);

    const row = operation({
      name: "notes_dump",
      description: "Dump a payload.",
      args: {},
      run: () => payload,
    });
    const [tool] = new Operations(() => true).add("notes", [row]);
    const result = await call(tool!, {});
    const envelope = result.structuredOutput as AgentTruncationEnvelope;
    expect(envelope).toMatchObject({
      truncated: true,
      totalBytes,
      hint: expect.stringMatching(/Narrow filters|offset\/limit|tighter query/i),
    });
    expect(envelope.shownBytes).toBe(Buffer.byteLength(envelope.preview, "utf8"));
    expect(envelope.shownBytes).toBeLessThan(totalBytes);
    expect(Buffer.byteLength(result.output[0]!.text, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_AGENT_BYTES);
    expect(result.output[0]!.text).toBe(JSON.stringify(envelope, null, 2));
    expect(envelope.preview.startsWith("{\n  \"body\":")).toBe(true);
  });

  it("honours a per-row maxAgentBytes override on the agent path", async () => {
    const payload = { body: blob(2000) };
    const fullText = JSON.stringify(payload, null, 2);
    const totalBytes = Buffer.byteLength(fullText, "utf8");
    const row = operation({
      name: "notes_dump",
      description: "Dump a payload.",
      args: {},
      maxAgentBytes: 512,
      run: () => payload,
    });
    const [tool] = new Operations(() => true).add("notes", [row]);
    const result = await call(tool!, {});
    const envelope = result.structuredOutput as AgentTruncationEnvelope;
    expect(envelope).toMatchObject({ truncated: true, totalBytes });
    expect(Buffer.byteLength(result.output[0]!.text, "utf8")).toBeLessThanOrEqual(512);
    expect(envelope.shownBytes).toBeLessThan(totalBytes);
  });

  it("leaves browser callFromBrowser results unclipped", async () => {
    const payload = { body: blob(DEFAULT_MAX_AGENT_BYTES + 4096) };
    const row = operation({
      name: "notes_dump",
      description: "Dump a payload.",
      args: {},
      maxAgentBytes: 256,
      run: () => payload,
    });
    const table = new Operations(() => true);
    const [tool] = table.add("notes", [row]);
    expect(await table.callFromBrowser("notes_dump", {})).toEqual(payload);
    const agent = await call(tool!, {});
    expect((agent.structuredOutput as AgentTruncationEnvelope).truncated).toBe(true);
  });

  it("truncates on a UTF-8 character boundary", async () => {
    const emoji = "😀"; // 4 UTF-8 bytes
    const text = emoji.repeat(2000);
    const row = operation({
      name: "notes_dump",
      description: "Dump text.",
      args: {},
      maxAgentBytes: 512,
      run: () => text,
    });
    const [tool] = new Operations(() => true).add("notes", [row]);
    const result = await call(tool!, {});
    const envelope = result.structuredOutput as AgentTruncationEnvelope;
    expect(envelope.truncated).toBe(true);
    expect(envelope.preview.includes("\uFFFD")).toBe(false);
    expect(Buffer.from(envelope.preview, "utf8").toString("utf8")).toBe(envelope.preview);
    expect(Buffer.byteLength(envelope.preview, "utf8") % 4).toBe(0);
    expect(envelope.preview.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(result.output[0]!.text, "utf8")).toBeLessThanOrEqual(512);
  });

  it("refuses a maxAgentBytes below the envelope floor", () => {
    const row = operation({
      name: "notes_dump",
      description: "Dump.",
      args: {},
      maxAgentBytes: 64,
      run: () => null,
    });
    expect(() => new Operations(() => true).add("notes", [row])).toThrow(/maxAgentBytes must be at least/);
  });
});
