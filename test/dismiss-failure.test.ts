import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { LiveDoc } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { TestClient } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const app of open.splice(0)) await app.close();
});

describe("dismiss stopped-run failure", () => {
  it("persists dismissal through a server reload and a fresh watch", async () => {
    const first = await fauxApp({}, { sqlite: true });
    open.push(first.app);
    first.faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "payment required" })]);
    const client = new TestClient(`ws://127.0.0.1:${first.app.port}/ws`);
    clients.push(client);
    await client.connect();
    client.watch();

    const run = await first.factory.root.submit({ type: "input", content: "fail this run" }, context);
    await run.wait(context);
    await first.factory.harness.waitForIdle(context);
    await client.until(() => client.root?.docs["pi.live"]?.runFailure !== undefined, 10_000, "stopped run failure");

    const taskId = client.root!.docs["pi.live"].runFailure.taskId;
    client.send({ t: "dismiss-failure", taskId });
    await client.until(() => client.root?.docs["pi.live"]?.runFailure === undefined, 10_000, "dismissed failure");
    expect((await first.factory.harness.snapshot(LiveDoc, first.factory.root.id, context))?.runFailure).toBeUndefined();

    client.close();
    await first.app.close();
    open.splice(open.indexOf(first.app), 1);

    const reloaded = await fauxApp({}, { dir: first.dir, sqlite: true });
    open.push(reloaded.app);
    const reconnected = new TestClient(`ws://127.0.0.1:${reloaded.app.port}/ws`);
    clients.push(reconnected);
    await reconnected.connect();
    reconnected.watch();
    await reconnected.until(() => reconnected.root?.docs["pi.live"] !== undefined, 10_000, "reloaded conversation");
    expect(reconnected.root?.docs["pi.live"]?.runFailure).toBeUndefined();
  });
});
