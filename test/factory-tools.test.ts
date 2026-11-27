import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

type Faux = Awaited<ReturnType<typeof fauxApp>>;
type Result = { toolName: string; isError: boolean; text: string };

async function agentCalls({ faux, factory }: Faux, calls: [name: string, args: Parameters<typeof fauxToolCall>[1]][]): Promise<Result[]> {
  faux.setResponses([...calls.map(([name, args]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" })), fauxAssistantMessage("done")]);
  const settled = await (await factory.root.submit({ type: "input", content: "go" }, context)).wait(context);
  expect(settled.status).toBe("done");
  return (await factory.root.entries({ order: "ascending" }, 200, undefined, context)).items
    .filter((entry) => entry.kind === "pi.tool-result")
    .map((entry) => entry.model![0] as { toolName: string; isError: boolean; content: { text: string }[] })
    .map((result) => ({ toolName: result.toolName, isError: result.isError, text: result.content.map((part) => part.text).join("\n") }))
    .slice(-calls.length);
}

async function browser(app: Faux["app"]): Promise<TestClient> {
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  open.push({ close: async () => client.ws.close() });
  return client;
}

describe("the workspace operations keep to the workspace root for the agent and for the browser", () => {
  const setup = async () => {
    const made = await fauxApp();
    open.push(made.app);
    const outside = mkdtempSync(join(tmpdir(), "swf-outside-"));
    writeFileSync(join(outside, "secret.txt"), "SECRET");
    symlinkSync(outside, join(made.dir, "link"));
    symlinkSync(join(outside, "secret.txt"), join(made.dir, "secret-link.txt"));
    return { ...made, outside };
  };
  const traversal = /has an invalid segment/;
  const symlink = /is outside the workspace/;
  const escapes = (outside: string): [name: string, args: Record<string, string>, refusal: RegExp][] => [
    ["workspace_read", { path: "../secret.txt" }, traversal],
    ["workspace_read", { path: "link/secret.txt" }, symlink],
    ["workspace_read", { path: "secret-link.txt" }, symlink],
    ["workspace_read", { path: join(outside, "secret.txt") }, /must be relative/],
    ["workspace_write", { path: "../written.txt", content: "x" }, traversal],
    ["workspace_write", { path: "link/written.txt", content: "x" }, symlink],
    ["workspace_upload", { path: "link/written.txt", bytesBase64: "eA==" }, symlink],
    ["workspace_delete", { path: "link/secret.txt" }, symlink],
    ["workspace_git_diff", { path: "../secret.txt" }, traversal],
    ["workspace_read", { path: ".swf/factory.sqlite" }, /is not available/],
  ];
  const untouched = (outside: string) => {
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("SECRET");
    expect(existsSync(join(outside, "written.txt"))).toBe(false);
  };

  it("the agent's workspace tools refuse every path outside the root, and work inside it", async () => {
    const made = await setup();
    const results = await agentCalls(made, [...escapes(made.outside).map(([name, args]) => [name, args] as [string, Record<string, string>]), ["workspace_write", { path: "notes/in.txt", content: "inside" }], ["workspace_read", { path: "notes/in.txt" }]]);
    const refused = results.slice(0, -2);
    expect(refused.map((result) => result.isError)).toEqual(refused.map(() => true));
    escapes(made.outside).forEach(([name, args, refusal], index) => expect(refused[index]!.text, `${name} ${args.path}`).toMatch(refusal));
    expect(refused.map((result) => result.text).join("\n")).not.toContain("SECRET");
    untouched(made.outside);
    expect(results.at(-2)).toMatchObject({ toolName: "workspace_write", isError: false });
    expect(JSON.parse(results.at(-1)!.text)).toMatchObject({ path: "notes/in.txt", content: "inside" });
  });

  it("the browser's workspace methods refuse the same paths", async () => {
    const made = await setup();
    const client = await browser(made.app);
    for (const [method, params, refusal] of escapes(made.outside)) {
      await expect(client.rpc(method, params), `${method} ${params.path}`).rejects.toThrow(refusal);
    }
    untouched(made.outside);
    await client.rpc("workspace_write", { path: "notes/in.txt", content: "inside" });
    expect(await client.rpc("workspace_read", { path: "notes/in.txt" })).toMatchObject({ content: "inside" });
  });

  it("refuses absolute paths rather than stripping leading slashes", async () => {
    const made = await setup();
    const client = await browser(made.app);
    await expect(client.rpc("workspace_write", { path: "/etc/swf-probe.txt", content: "inside" })).rejects.toThrow(/must be relative/);
    expect(existsSync(join(made.dir, "etc/swf-probe.txt"))).toBe(false);
    expect(existsSync("/etc/swf-probe.txt")).toBe(false);
  });
});

describe("session_new", () => {
  const recording = (seen: string[], answer: string) => ((request: { messages: unknown[] }) => {
    seen.push(JSON.stringify(request.messages));
    return fauxAssistantMessage(answer);
  }) as never;

  it("called by the agent, continues the run in a fresh context that starts from the handoff note", async () => {
    const made = await fauxApp();
    open.push(made.app);
    const seen: string[] = [];
    made.faux.setResponses([fauxAssistantMessage([fauxToolCall("session_new", { handoff: "CARRY-ON-NOTE" })], { stopReason: "toolUse" }), recording(seen, "carried on")]);
    const settled = await (await made.factory.root.submit({ type: "input", content: "ORIGINAL-ASK" }, context)).wait(context);
    expect(settled.status).toBe("done");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("CARRY-ON-NOTE");
    expect(seen[0]).not.toContain("ORIGINAL-ASK");
  });

  it("called by the agent without a note, is refused", async () => {
    const made = await fauxApp();
    open.push(made.app);
    const [result] = await agentCalls(made, [["session_new", {}]]);
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("session_new needs handoff") });
  });

  it("called by the browser, resets the root conversation's context", async () => {
    const made = await fauxApp();
    open.push(made.app);
    made.faux.setResponses([fauxAssistantMessage("first answer")]);
    await (await made.factory.root.submit({ type: "input", content: "ORIGINAL-ASK" }, context)).wait(context);
    const client = await browser(made.app);
    expect(await client.rpc("session_new")).toEqual({ ok: true });
    const seen: string[] = [];
    made.faux.setResponses([recording(seen, "second answer")]);
    await (await made.factory.root.submit({ type: "input", content: "SECOND-ASK" }, context)).wait(context);
    expect(seen[0]).toContain("SECOND-ASK");
    expect(seen[0]).not.toContain("ORIGINAL-ASK");
  });
});

describe("conversation_branch from the agent", () => {
  it("branches its own conversation and the calling run still answers", async () => {
    const { app, factory, faux } = await fauxApp();
    open.push(app);
    const { root } = factory;
    faux.setResponses([fauxAssistantMessage("first answer")]);
    const original = await (await root.submit({ type: "input", content: "first" }, context)).wait(context);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("conversation_branch", { kind: "edit", prompt: original.entry!, content: "replaced" })], { stopReason: "toolUse" }),
      (request) => fauxAssistantMessage(JSON.stringify(request.messages).includes("\"role\":\"toolResult\"") ? "source answer" : "branch answer"),
      (request) => fauxAssistantMessage(JSON.stringify(request.messages).includes("\"role\":\"toolResult\"") ? "source answer" : "branch answer"),
    ]);
    const call = await (await root.submit({ type: "input", content: "branch my first question" }, context)).wait(context);
    expect(call.status).toBe("done");
    const entries = (await root.entries({}, 20, undefined, context)).items;
    const result = entries.find((entry) => entry.kind === "pi.tool-result")?.model?.[0];
    expect(result).toMatchObject({ role: "toolResult", toolName: "conversation_branch", isError: false });
    expect(entries.find((entry) => entry.id === call.answer)?.model?.[0]).toMatchObject({ content: [{ type: "text", text: "source answer" }] });
    const tree = await app.operations.callFromBrowser("conversation_branches", {});
    expect(tree).toMatchObject({ roots: [{ conversationId: root.id, children: [{ kind: "edit", anchor: original.entry, label: "replaced" }] }] });
    await factory.harness.waitForIdle(context);
  });
});
