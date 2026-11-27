import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const LONG = "Write the word river on 40 lines.";
const MARK = "INTERRUPT-MARK: reply INTERRUPT-DONE";

/** A long answer that streams until the request is aborted. */
const longTurn: FauxResponseFactory = (_context, options) =>
  new Promise<AssistantMessage>((resolve) => {
    const partial = fauxAssistantMessage("river\nriver\n");
    if (options?.signal?.aborted) return resolve(partial);
    options?.signal?.addEventListener("abort", () => resolve(partial), { once: true });
  });

const userTexts = (messages: readonly Message[]) =>
  messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));

async function boltDuringLongTurn(stopAndSend: (client: TestClient) => Promise<void>) {
  const { app, faux } = await fauxApp();
  open.push(app);
  let seen: readonly Message[] = [];
  faux.setResponses([
    longTurn,
    (context) => {
      seen = context.messages;
      return fauxAssistantMessage("INTERRUPT-DONE");
    },
  ]);
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  open.push({ close: async () => client.close() });
  client.watch();
  await client.until(() => client.root !== undefined, 10_000, "root watched");

  client.send({ t: "submit", content: LONG });
  await client.until(() => faux.state.callCount === 1, 10_000, "long turn streaming");
  client.send({ t: "submit", content: MARK });
  await client.until(() => (client.root?.docs["pi.inbox"]?.items?.length ?? 0) === 1, 10_000, "mark queued");

  await stopAndSend(client);
  await client.until(() => faux.state.callCount === 2 && client.idle, 10_000, "interrupt answered");
  return { seen, entries: client.root!.entries };
}

const stopThenSend = async (client: TestClient) => {
  client.send({ t: "abort" });
  await client.until(() => client.idle && client.root!.entries.some((entry) => entry.kind === "swf.interrupted"), 10_000, "stopped");
  client.send({ t: "submit", content: MARK });
};

describe("a stopped request", () => {
  it.each([
    ["stop and send now (the composer's bolt)", async (client: TestClient) => client.send({ t: "interrupt", content: MARK })],
    ["Stop, then a new message", stopThenSend],
  ])("is closed so the model answers the next message, not the stopped one: %s", async (_name, stopAndSend) => {
    const { seen, entries } = await boltDuringLongTurn(stopAndSend);

    // The model's context for the interrupt run must not end the stopped request as an open user turn.
    const users = userTexts(seen);
    expect(users.at(-1)).toBe(MARK);
    const stopped = users.indexOf(LONG);
    expect(stopped).toBeGreaterThanOrEqual(0);
    expect(users.slice(stopped + 1, -1).some((text) => /stopped the previous request/.test(text))).toBe(true);

    // The transcript shows the stop between the two requests, the interrupt once as a user turn, and its answer last.
    const kinds = entries.map((entry) => entry.kind).filter((kind) => kind !== "pi.system");
    expect(kinds.slice(-3)).toEqual(["swf.interrupted", "pi.user", "pi.assistant"]);
    expect(entries.filter((entry) => entry.kind === "pi.user" && JSON.stringify(entry.model).includes("INTERRUPT-MARK"))).toHaveLength(1);
  });
});
