import { existsSync, readFileSync } from "node:fs";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { InputCaptures } from "../server/input-captures.ts";
import { BRANCH_SEND_KIND, type BranchResult } from "../shared/branches.ts";
import { TestClient } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const REDIRECT = "http://localhost/?iss=https://accounts.google.com&code=4/0AUn6SECRETCODE&scope=https://www.googleapis.com/auth/gmail.readonly";
const SECRET = "GOCSPX-dz62_SECRETVALUE";

describe("InputCaptures", () => {
  it("replaces only the secret, holds it for take once, and writes saveTo values", () => {
    const saved: [string, string][] = [];
    const captures = new InputCaptures((key, value) => saved.push([key, value]));
    captures.add({ name: "gmail.authCode", match: /[?&]code=([^&\s]+)/ });
    captures.add({ name: "gmail.clientSecret", match: /GOCSPX-[\w-]+/, saveTo: "extensionSettings.gmail.clientSecret" });
    expect(captures.redact(`here: ${REDIRECT} and ${SECRET}`)).toBe(
      "here: http://localhost/?iss=https://accounts.google.com&code=[captured: gmail.authCode]&scope=https://www.googleapis.com/auth/gmail.readonly and [captured: gmail.clientSecret]",
    );
    expect(saved).toEqual([["extensionSettings.gmail.clientSecret", SECRET]]);
    expect(captures.take("gmail.authCode")).toBe("4/0AUn6SECRETCODE");
    expect(captures.take("gmail.authCode")).toBeUndefined();
  });

  it("leaves text alone while a capture's `while` is false, and redacts text parts of mixed input", () => {
    let armed = false;
    const captures = new InputCaptures(() => {});
    captures.add({ name: "x.code", match: /code=(\w+)/, while: () => armed });
    expect(captures.redact("code=abc")).toBe("code=abc");
    armed = true;
    expect(captures.redact([{ type: "text", text: "code=abc" }, { type: "image", data: "code=zzz", mimeType: "image/png" }])).toEqual([
      { type: "text", text: "code=[captured: x.code]" },
      { type: "image", data: "code=zzz", mimeType: "image/png" },
    ]);
  });

  it("refuses a duplicate name", () => {
    const captures = new InputCaptures(() => {});
    captures.add({ name: "a.b", match: /x/ });
    expect(() => captures.add({ name: "a.b", match: /y/ })).toThrow(/already exists/);
  });
});

describe("a pasted credential on the running factory", () => {
  it("is in no transcript entry, no model context and no stored byte, and the extension still receives it", async () => {
    const { app, faux, paths } = await fauxApp({}, { sqlite: true, harnessFiles: { "grab.mjs": GRAB } });
    open.push(app);
    let seen = "";
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("grab_code", {})], { stopReason: "toolUse" }),
      (context) => {
        seen = JSON.stringify(context.messages);
        return fauxAssistantMessage("ok");
      },
    ]);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    open.push({ close: async () => client.close() });
    client.watch();
    await client.until(() => client.root !== undefined, 10_000, "root watched");
    client.send({ t: "submit", content: `here you go ${REDIRECT}` });
    await client.until(() => client.idle && faux.state.callCount === 2, 10_000, "answered");

    expect(seen).toContain("[captured: grab.code]");
    expect(seen).toContain("got 17 chars");
    expect(seen).not.toContain("SECRETCODE");
    expect(JSON.stringify(client.root!.entries)).not.toContain("SECRETCODE");
    await app.close();
    open.length = 0;
    for (const file of [paths.dbFile, `${paths.dbFile}-wal`]) {
      if (existsSync(file)) expect(readFileSync(file).includes("SECRETCODE")).toBe(false);
    }
  });

  it("is captured from a branch's opening input and from a send note", async () => {
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: { "grab.mjs": GRAB } });
    open.push(app);
    faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("branch"), fauxAssistantMessage("source")]);
    const first = await (await factory.root.submit({ type: "input", content: "prompt one" }, context)).wait(context);
    const { conv } = await app.operations.callFromBrowser("conversation_branch", { kind: "edit", prompt: first.entry, content: `edit ${REDIRECT}` }) as BranchResult;
    await factory.harness.waitForIdle(context);
    await app.operations.callFromBrowser("conversation_send", { conv, nonce: "n", answer: "result", note: `note ${REDIRECT}` });
    await factory.harness.waitForIdle(context);
    const captured = REDIRECT.replace("4/0AUn6SECRETCODE", "[captured: grab.code]");
    const branch = (await (await factory.harness.conversation(conv as never, context))!.entries({}, 20, undefined, context)).items;
    expect(branch.filter((entry) => entry.kind === "pi.user").map((entry) => entry.model?.[0]?.content)).toContain(`edit ${captured}`);
    const cards = (await factory.root.entries({}, 20, undefined, context)).items.filter((entry) => entry.kind === BRANCH_SEND_KIND);
    expect(cards.map((entry) => entry.model?.[0]?.content)).toEqual([`**Note:** note ${captured}\n\nresult`]);
  });
});

const GRAB = `export default (sdk) => {
  sdk.host.captures.add({ name: "grab.code", match: /[?&]code=([^&\\s]+)/ });
  return { name: "grab", extension: sdk.defineExtension({ name: "grab", tools: [sdk.defineTool({ name: "grab_code", description: "d", parameters: sdk.schema.obj({}),
    execute: async () => ({ output: [{ type: "text", text: "got " + (sdk.host.captures.take("grab.code") ?? "nothing").length + " chars" }] }) })] }) };
};`;
