import { afterEach, expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { context } from "../server/factory.ts";
import type { TeamState } from "../shared/team.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const app of open.splice(0)) await app.close(); });

it.each([false, true])("creates and posts atomically, rejecting invalid first posts (sqlite=%s)", async (sqlite) => {
  const { app } = await fauxApp({ team: { members: { research: { name: "Research", role: "Research" } } } }, { sqlite });
  open.push(app);
  const state = () => app.operations.callFromBrowser("team_state", {}) as Promise<TeamState>;
  const before = await state();
  for (const replyTo of ["p1", ""]) {
    await expect(app.operations.callFromBrowser("team_send", { title: "Invalid", participants: ["research"], text: "hello", replyTo })).rejects.toThrow("omit replyTo when opening a room");
    expect(await state()).toEqual(before);
  }
  await expect(app.operations.callFromBrowser("team_send", { title: "Invalid", participants: ["research"], text: " " })).rejects.toThrow("a post needs text");
  await expect(app.operations.callFromBrowser("team_send", { title: "Invalid", participants: ["research"], mentions: ["nobody"], text: "hello" })).rejects.toThrow("nobody is not in room");
  expect(await state()).toEqual(before);
  const sent = await app.operations.callFromBrowser("team_send", { title: "Valid", participants: ["research"], text: "hello" });
  expect(sent).toMatchObject({ room: "r1", opened: true, post: { id: "p1", text: "hello" } });
  expect(await app.operations.callFromBrowser("room_read", { room: "r1" })).toContain("p1");
});

it("keeps an agent's explicit reply target and rejects an empty target without appending", async () => {
  const { app, factory, faux } = await fauxApp({ team: { members: { research: { name: "Research", role: "Research" } } } });
  open.push(app);
  await app.operations.callFromBrowser("team_send", { room: "team", text: "first" });
  await app.operations.callFromBrowser("team_send", { room: "team", text: "second" });
  faux.setResponses([fauxAssistantMessage([fauxToolCall("team_send", { room: "team", replyTo: "p1", text: "explicit" })], { stopReason: "toolUse" }), fauxAssistantMessage("")]);
  await (await factory.root.submit({ type: "input", content: "reply" }, context)).wait(context);
  expect(await app.operations.callFromBrowser("room_read", { room: "team" })).toContain("reply to p1");
  await expect(app.operations.callFromBrowser("team_send", { room: "team", replyTo: "", text: "invalid" })).rejects.toThrow();
  expect(await app.operations.callFromBrowser("room_read", { room: "team" })).not.toContain("invalid");
});
