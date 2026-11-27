import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { buildChatSubmit, createChatAttachmentId, planChatImage } from "../client/src/attachments.ts";
import { CHAT_IMAGE_PATH, MAX_CHAT_IMAGE_BYTES } from "../shared/chat-attachments.ts";
import { workspaceFileUrl } from "../client/src/markdown-parse.ts";
import type { ClientMessage } from "../shared/protocol.ts";
import { resolveUserInput } from "../server/chat-submit.ts";
import { WorkspaceService } from "../server/workspace.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ID = "abcd1234ef567890";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("chat image plan", () => {
  it("creates unique path-safe ids", () => {
    const ids = Array.from({ length: 50 }, () => createChatAttachmentId(crypto));
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("stores a sniffed png under attachments and refuses other bytes, size, and ids", () => {
    const png = planChatImage({ name: "../../secret.png", size: PNG.length, head: PNG }, ID);
    expect(png).toEqual({ ok: true, path: `attachments/${ID}.png`, name: "secret.png" });
    if (!png.ok) return;
    expect(CHAT_IMAGE_PATH.test(png.path)).toBe(true);
    expect(workspaceFileUrl(png.path)).toBe(`/w/attachments/${ID}.png`);

    expect(planChatImage({ name: "notes.txt", size: 5, head: Buffer.from("hello") }, ID)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("notes.txt is not an image"),
    });
    expect(planChatImage({ name: "big.png", size: MAX_CHAT_IMAGE_BYTES + 1, head: PNG }, ID)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("too large"),
    });
    for (const bad of ["../x", "ABCD", "", `${ID}/..`]) {
      expect(planChatImage({ name: "a.png", size: PNG.length, head: PNG }, bad)).toMatchObject({ ok: false });
    }
  });

  it("rejects path-as-text submits", async () => {
    const { app } = await fauxApp();
    open.push(app);
    const workspace = new WorkspaceService(app.factory.paths.workspace);
    const path = `attachments/${ID}.png`;
    workspace.upload(path, PNG.toString("base64"));
    expect(() => resolveUserInput(workspace, `look\n\n${path}`)).toThrow(/not supported/);
    expect(() => buildChatSubmit("look\n\n" + path, [])).toThrow(/not supported/);
  });

  it("keeps composer submit as text plus paths, not base64 on the wire", () => {
    const png = `attachments/${ID}.png`;
    const payload = buildChatSubmit("look at these", [png]);
    expect(payload).toEqual({ text: "look at these", attachments: [png] });
    expect(buildChatSubmit("   ", [png])).toEqual({ text: "", attachments: [png] });
    expect(buildChatSubmit("hi", [])).toEqual({ text: "hi" });
    expect(() => buildChatSubmit("hi", ["pages/shot.png"])).toThrow(/refused attachment path/);

    const message: ClientMessage = { t: "submit", content: payload };
    expect(JSON.stringify(message)).not.toContain('"type":"image"');
    expect(JSON.stringify(message)).toContain(png);
  });
});

describe("chat submit resolver", () => {
  it("accepts an image at the shared size limit and rejects one byte more", async () => {
    const { app } = await fauxApp();
    open.push(app);
    const workspace = new WorkspaceService(app.factory.paths.workspace);
    const path = `attachments/${ID}.png`;
    const payload = buildChatSubmit("look", [path]);
    const bytes = Buffer.alloc(MAX_CHAT_IMAGE_BYTES);
    workspace.upload(path, bytes.toString("base64"));
    expect(resolveUserInput(workspace, payload)).toEqual([
      { type: "text", text: "look" },
      { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
    ]);
    workspace.upload(path, Buffer.alloc(MAX_CHAT_IMAGE_BYTES + 1).toString("base64"));
    expect(() => resolveUserInput(workspace, payload)).toThrow(/attachment too large/);
  });

});

describe("chat image upload", () => {
  it("writes the bytes at the planned path and persists vision blocks on the user entry", async () => {
    const { app, faux } = await fauxApp();
    open.push(app);
    let seen: { messages: { role: string; content: unknown }[] } | undefined;
    faux.setResponses([(context) => {
      seen = context as typeof seen;
      return fauxAssistantMessage("ok");
    }]);
    const plan = planChatImage({ name: "shot.png", size: PNG.length, head: PNG }, ID);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    client.watch("root");
    await client.until(() => client.root !== undefined, 10_000, "watch");
    await client.rpc("workspace_upload", { path: plan.path, bytesBase64: PNG.toString("base64") });
    expect(readFileSync(join(app.factory.paths.workspace, plan.path)).equals(PNG)).toBe(true);

    client.send({ t: "submit", content: buildChatSubmit("look", [plan.path]) });
    await client.until(() => (client.root?.entries ?? []).some((entry) => entry.kind === "pi.user"), 15_000, "user entry");
    const user = client.root!.entries.find((entry) => entry.kind === "pi.user");
    const model = user?.model?.[0]?.content;
    const block = { type: "image", data: PNG.toString("base64"), mimeType: "image/png" };
    expect(model).toContainEqual(block);
    await client.until(() => seen !== undefined, 15_000, "model call");
    const sent = seen!.messages.find((message) => message.role === "user");
    expect(sent?.content).toContainEqual(block);
    client.close();
  });
});
