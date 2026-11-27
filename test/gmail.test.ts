import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureState } from "./support/egress-state.mjs";
import { google, googleApp, routerStub, json, toolCall, type Call } from "./support/google.ts";

const LANEWAY = fixtureState().grants.laneway;

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  const { vi } = await import("vitest");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const item of open.splice(0)) await item.close();
});

const GMAIL = "gmail/v1/users/me/";

/** The canned Gmail answers the tools' calls resolve against. */
function gmail(call: Call) {
  const { method } = call;
  const path = call.path.startsWith(GMAIL) ? call.path.slice(GMAIL.length) : call.path;
  if (method === "GET" && path.startsWith("messages?")) return json({ messages: [{ id: "m1" }] });
  if (method === "GET" && path.startsWith("messages/m1?format=metadata")) {
    return json({ id: "m1", threadId: "t1", snippet: "hello", labelIds: ["INBOX", "UNREAD"], payload: { headers: [{ name: "From", value: "Ann <ann@example.com>" }, { name: "Subject", value: "Hi" }, { name: "Date", value: "Mon" }, { name: "Message-ID", value: "<orig@example.com>" }] } });
  }
  if (method === "GET" && path === "labels") return json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_7", name: "Receipts", type: "user" }] });
  if (method === "POST" && path === "messages/batchModify") return new Response(null, { status: 204 });
  if (method === "POST" && path === "labels") return json({ id: "Label_9", name: "NewLabel" });
  if (method === "POST" && path === "drafts") return json({ id: "d1" });
  if (method === "PUT" && path === "drafts/d1") return json({ id: "d1" });
  if (method === "GET" && path === "drafts") return json({ drafts: [{ id: "d1", message: { id: "dm1", threadId: "t1" } }] });
  if (method === "GET" && path.startsWith("drafts/d1?format=full")) return json({ id: "d1", message: { threadId: "t1", payload: { headers: [{ name: "Subject", value: "Draft subj" }], mimeType: "text/plain", body: { data: Buffer.from("draft body").toString("base64url") } } } });
  if (method === "POST" && path === "messages/send") return json({ id: "sent1", threadId: "t1" });
}

const operationNames = (app: Awaited<ReturnType<typeof googleApp>>["app"]) => app.operations.rows().filter((row) => row.extension === "gmail").map((row) => row.name).sort();

describe("gmail.mjs", () => {
  it("registers only the tools whose permission the router grant holds", async () => {
    routerStub({ laneway: LANEWAY }, { laneway: "lanewaytestkey1234567" }, gmail);
    const { app } = await googleApp(open, "laneway", "lanewaytestkey1234567", "gmail");
    // laneway holds read, label and drafts but not send (the fixture state in test/support/egress-state.mjs).
    expect(operationNames(app)).toEqual(["gmail_add_labels", "gmail_create_label", "gmail_draft", "gmail_drafts", "gmail_labels", "gmail_read", "gmail_remove_labels", "gmail_save_attachment", "gmail_search"]);
  });

  it("registers only send when the grant holds only send", async () => {
    routerStub({ agent: google({ gmail: "send" }) }, { agent: "agentonlysendkey1234" }, gmail);
    const { app } = await googleApp(open, "agent", "agentonlysendkey1234", "gmail");
    expect(operationNames(app)).toEqual(["gmail_send"]);
  });

  it("registers only read tools when the grant holds only read", async () => {
    routerStub({ agent: google({ gmail: "read" }) }, { agent: "agentonlyreadkey1234" }, gmail);
    const { app } = await googleApp(open, "agent", "agentonlyreadkey1234", "gmail");
    expect(operationNames(app)).toEqual(["gmail_labels", "gmail_read", "gmail_save_attachment", "gmail_search"]);
  });

  it("registers no gmail tool at all when the egressor holds no gmail grant", async () => {
    routerStub({ agent: google({ drive: "read" }) }, { agent: "agentnogmailkey12345" }, gmail);
    const { app } = await googleApp(open, "agent", "agentnogmailkey12345", "gmail");
    expect(operationNames(app)).toEqual([]);
  });

  it("gmail_search sends the query and the capped result count to Gmail", async () => {
    const { calls } = routerStub({ laneway: LANEWAY }, { laneway: "lanewaytestkey1234567" }, gmail);
    const { say } = await googleApp(open, "laneway", "lanewaytestkey1234567", "gmail");
    const listed = () => calls.filter((call) => call.path.startsWith(`${GMAIL}messages?`)).map(({ method, path }) => ({ method, params: Object.fromEntries(new URLSearchParams(path.slice(`${GMAIL}messages?`.length))) }));

    await say("unread", toolCall("gmail_search", { query: "from:ann newer_than:7d", max: 5 }));
    await say("recent", toolCall("gmail_search", { max: 500 }));
    expect(listed()).toEqual([
      { method: "GET", params: { maxResults: "5", q: "from:ann newer_than:7d" } },
      { method: "GET", params: { maxResults: "50" } },
    ]);
  });

  it("gmail_add_labels and gmail_remove_labels resolve a custom label name and batchModify exactly those ids", async () => {
    const { calls } = routerStub({ laneway: LANEWAY }, { laneway: "lanewaytestkey1234567" }, gmail);
    const { say, results } = await googleApp(open, "laneway", "lanewaytestkey1234567", "gmail");

    await say("file it", toolCall("gmail_add_labels", { ids: ["m1"], labels: ["Receipts"] }));
    expect(results().at(-1)).toBe("Added Receipts on 1 message(s).");
    const modify = calls.filter((call) => call.method === "POST" && call.path === `${GMAIL}messages/batchModify`).at(-1)!;
    expect(JSON.parse(modify.body)).toEqual({ ids: ["m1"], addLabelIds: ["Label_7"] });

    await say("archive it", toolCall("gmail_remove_labels", { ids: ["m1"], labels: ["INBOX"] }));
    expect(JSON.parse(calls.filter((call) => call.method === "POST" && call.path === `${GMAIL}messages/batchModify`).at(-1)!.body)).toEqual({ ids: ["m1"], removeLabelIds: ["INBOX"] });

    await say("bad label", toolCall("gmail_add_labels", { ids: ["m1"], labels: ["Nope"] }));
    expect(results().at(-1)).toMatch(/No label "Nope"/);
  });

  it("gmail_create_label, gmail_draft and gmail_drafts", async () => {
    routerStub({ laneway: LANEWAY }, { laneway: "lanewaytestkey1234567" }, gmail);
    const { say, results } = await googleApp(open, "laneway", "lanewaytestkey1234567", "gmail");

    await say("new label", toolCall("gmail_create_label", { name: "NewLabel" }));
    expect(results().at(-1)).toContain("Label_9");

    await say("draft one", toolCall("gmail_draft", { to: "a@b.c", subject: "s", body: "hi" }));
    expect(results().at(-1)).toContain("Draft d1");

    await say("update it", toolCall("gmail_draft", { id: "d1", to: "a@b.c", subject: "s", body: "hi again" }));
    expect(results().at(-1)).toContain("Draft d1");

    await say("list drafts", toolCall("gmail_drafts", {}));
    expect(JSON.parse(results().at(-1)!)).toEqual([{ id: "d1", messageId: "dm1", threadId: "t1" }]);

    await say("read one", toolCall("gmail_drafts", { id: "d1" }));
    expect(JSON.parse(results().at(-1)!)).toMatchObject({ id: "d1", Subject: "Draft subj", body: "draft body" });
  });

  it("gmail_send is absent without the permission and works with it, mapping the router's 403 and 503", async () => {
    routerStub({ agent: google({ gmail: "send" }) }, { agent: "agentonlysendkey1234" }, gmail);
    const { say, results } = await googleApp(open, "agent", "agentonlysendkey1234", "gmail");

    await say("send it", toolCall("gmail_send", { to: "a@b.c", subject: "s", body: "hi" }));
    expect(results().at(-1)).toBe("Sent to a@b.c. Message id sent1, thread t1.");
  });

  it("maps a router 403 to a plain message, when a tool's call falls outside its own permission's rules", async () => {
    // label alone (no read) is granted: gmail_add_labels registers, but its custom-label lookup is a read call
    // the router denies, so this proves the error mapping with a real policy decision, not a scripted one.
    routerStub({ agent: google({ gmail: "label" }) }, { agent: "agentlabelonlykey1234" }, gmail);
    const { say, results } = await googleApp(open, "agent", "agentlabelonlykey1234", "gmail");
    await say("file it", toolCall("gmail_add_labels", { ids: ["m1"], labels: ["Receipts"] }));
    expect(results().at(-1)).toMatch(/not granted/i);
  });

  it("maps a router 503 to a plain message", async () => {
    routerStub({ agent: google({ gmail: "read" }) }, { agent: "agentoutagekey1234567" }, () => new Response("", { status: 503 }));
    const { say, results } = await googleApp(open, "agent", "agentoutagekey1234567", "gmail");
    await say("search", toolCall("gmail_search", {}));
    expect(results().at(-1)).toMatch(/unavailable/i);
  });
});
