import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { PagesService } from "../server/pages.ts";
import type { WorkspaceRead } from "../shared/protocol.ts";
import {
  FOCUS_TOPIC,
  isSurfaceFilePath,
  parseAgentSurfacePush,
  parseFocusPush,
} from "../shared/protocol.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const text = { kind: "text" as const, text: "Hello surface" };

describe("surface file paths", () => {
  it("recognizes workspace paths under pages/", () => {
    expect(isSurfaceFilePath("pages/hub/today.surface.json")).toBe(true);
    expect(isSurfaceFilePath("pages/x.json")).toBe(false);
    expect(isSurfaceFilePath("hub/today.surface.json")).toBe(false);
    expect(isSurfaceFilePath("pages/.swf/hidden.surface.json")).toBe(false);
    expect(isSurfaceFilePath("pages/../escape.surface.json")).toBe(false);
  });

  it("selects a file when the server pushes focus", () => {
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "file", path: "pages/hub/today.surface.json" })).toEqual({
      kind: "file",
      path: "pages/hub/today.surface.json",
    });
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "file", path: "notes.md" })).toBeUndefined();
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "file", path: "pages/../x.surface.json" })).toBeUndefined();
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "file", path: "pages/.swf/a.surface.json" })).toBeUndefined();
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "file", path: "pages/notes/plan.md" })).toEqual({ kind: "file", path: "pages/notes/plan.md" });
    expect(parseFocusPush(FOCUS_TOPIC, { kind: "view", id: "" })).toBeUndefined();
    expect(parseFocusPush("agent-surface", { kind: "view", id: "pulse" })).toBeUndefined();
  });
});

describe("PagesService.writeSurface", () => {
  it("writes under pages/ and can be read from the workspace", () => {
    const pages = new PagesService(mkdtempSync(join(tmpdir(), "pages-")));
    const body = JSON.stringify({ blocks: [text] }, null, 2);
    const saved = pages.writeSurface("hub/today.surface.json", `${body}\n`);
    expect(saved.workspacePath).toBe("pages/hub/today.surface.json");
    expect(parseAgentSurfacePush(JSON.parse(readFileSync(join(pages.dir, "hub/today.surface.json"), "utf8")))).toEqual({
      blocks: [text],
    });
    expect(() => pages.writeSurface("hub/today.json", body)).toThrow(/\.surface\.json/);
    expect(() => pages.writeSurface("../escape.surface.json", body)).toThrow(/invalid|outside/);
  });
});

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const call = (args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall("surface_push", args)], { stopReason: "toolUse" });

describe("surface_push path", () => {
  it("rejects a bad path through the agent tool", async () => {
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    faux.setResponses([call({ blocks: [text], path: "hub/bad.json" }), fauxAssistantMessage("saw error")]);
    await (await factory.root.submit({ type: "input", content: "bad path" }, context)).wait(context);
    const page = await factory.root.entries({}, 20, undefined, context);
    const result = page.items.find((entry) => entry.kind === "pi.tool-result")!.model![0] as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/\.surface\.json/);
  });

  it("writes a good path the workspace can read and pushes file focus", async () => {
    const { app, faux, factory, dir } = await fauxApp();
    open.push(app);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    faux.setResponses([
      call({ blocks: [text], path: "hub/good.surface.json", focus: true }),
      fauxAssistantMessage("done"),
    ]);
    await (await factory.root.submit({ type: "input", content: "save surface" }, context)).wait(context);
    const read = (await app.operations.callFromBrowser("workspace_read", { path: "pages/hub/good.surface.json" })) as WorkspaceRead;
    expect("content" in read && parseAgentSurfacePush(JSON.parse(read.content))?.blocks).toEqual([text]);
    expect(readFileSync(join(dir, "pages/hub/good.surface.json"), "utf8")).toContain("Hello surface");
    await client.until(
      () => client.pushes.some((push) => push.topic === FOCUS_TOPIC),
      5_000,
      "focus push",
    );
    expect(client.pushes.find((push) => push.topic === FOCUS_TOPIC)).toEqual({
      topic: FOCUS_TOPIC,
      data: { kind: "file", path: "pages/hub/good.surface.json" },
    });
  });
});
