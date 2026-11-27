import { afterEach, describe, expect, it, vi } from "vitest";
import type { BranchNode, BranchTree } from "../../shared/branches.ts";
import { BRANCHES_TOPIC, type ServerMessage } from "../../shared/protocol.ts";
import { unseen } from "./conversation-nav.ts";

const branch = (conversationId: number, children: BranchNode[] = []): BranchNode =>
  ({ conversationId, kind: "edit", source: 1, anchor: 1, anchorLabel: "first", prompt: conversationId * 10, label: `branch ${conversationId}`, children });
const tree = (...branches: BranchNode[]): BranchTree => ({ roots: [{ conversationId: 1, kind: "root", label: "Lead", children: branches }] });
const view = (conv: number, ...ids: number[]) => ({ conversation: { id: conv }, entries: ids.map((id) => ({ id, kind: "pi.assistant" })), docs: {} });

async function boot({ local = {}, session = {} }: { local?: Record<string, string>; session?: Record<string, string> } = {}) {
  vi.resetModules();
  const saved = new Map(Object.entries(local));
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  const tab = new Map(Object.entries(session));
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => tab.set(key, value) });
  const sent: { t: string; id?: number; method?: string; conv?: unknown }[] = [];
  let socket!: { onmessage: (event: { data: string }) => void };
  vi.stubGlobal("location", { protocol: "http:", host: "localhost" });
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    readyState = 1;
    onmessage = (_event: { data: string }) => {};
    constructor() {
      socket = this;
    }
    send(data: string) {
      sent.push(JSON.parse(data));
    }
    close() {}
  });
  const { store } = await import("./store.ts");
  store.connect();
  const deliver = (message: ServerMessage) => socket.onmessage({ data: JSON.stringify(message) });
  const hello = (bootedAt = 1) => deliver({ t: "hello", rootId: 1, bootedAt, providers: [] });
  const answerTree = async (result: BranchTree | undefined) => {
    const call = sent.findLast((message) => message.t === "rpc" && message.method === "conversation_branches")!;
    deliver(result === undefined ? { t: "rpc", id: call.id!, ok: false, error: "boom" } : { t: "rpc", id: call.id!, ok: true, result });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const watched = () => sent.filter((message) => message.t === "watch").map((message) => message.conv);
  return { store, deliver, hello, answerTree, watched, saved, tab };
}

afterEach(() => vi.unstubAllGlobals());

describe("active conversation", () => {
  it("restores the tab's branch on reload once the tree lists it, and keeps it across a reconnect", async () => {
    const { store, hello, answerTree, watched, tab } = await boot({ session: { "swf.active": "3" } });
    hello();
    expect(store.state.activeId).toBe(3);
    expect(watched()).not.toContain(3);
    await answerTree(tree(branch(2, [branch(3)])));
    expect(store.state.activeId).toBe(3);
    expect(watched()).toContain(3);
    hello(2);
    await answerTree(tree(branch(2, [branch(3)])));
    expect(store.state.activeId).toBe(3);
    store.setActive(2);
    expect(tab.get("swf.active")).toBe("2");
  });

  it("lands on Lead when the stored id is not a branch the tree lists, or the tree cannot load", async () => {
    const unknown = await boot({ session: { "swf.active": "9" } });
    unknown.hello();
    await unknown.answerTree(tree(branch(2)));
    expect(unknown.store.state.activeId).toBe(1);
    expect(unknown.watched()).not.toContain(9);

    const failed = await boot({ session: { "swf.active": "2" } });
    failed.hello();
    await failed.answerTree(undefined);
    expect(failed.store.state.activeId).toBe(1);
  });
});

describe("conversation marks", () => {
  it("starts a new browser's conversations seen, but dots a branch that appears later", async () => {
    const { store, deliver, hello, answerTree, watched, saved } = await boot();
    hello();
    deliver({ t: "ops", conv: 1, ops: [["r", view(1, 10, 11)]] });
    await answerTree(tree(branch(2)));
    expect(watched()).toContain(2);
    deliver({ t: "ops", conv: 2, ops: [["r", view(2, 20)]] });
    expect(store.state.convSeen).toEqual({ 1: 11, 2: 20 });
    expect(unseen(store.state, 1) || unseen(store.state, 2)).toBe(false);

    deliver({ t: "push", topic: BRANCHES_TOPIC, data: tree(branch(2), branch(4)) });
    deliver({ t: "ops", conv: 4, ops: [["r", view(4, 40)]] });
    expect(store.state.convSeen[4]).toBe(0);
    expect(unseen(store.state, 4)).toBe(true);
    expect(JSON.parse(saved.get("swf.convSeen")!)).toEqual({ 1: 11, 2: 20, 4: 0 });
  });

  it("leaves an unmarked conversation unseen once this browser has marks", async () => {
    const { store, deliver, hello, answerTree } = await boot({ local: { "swf.convSeen": JSON.stringify({ 1: 11 }) } });
    hello();
    await answerTree(tree(branch(2)));
    deliver({ t: "ops", conv: 2, ops: [["r", view(2, 20)]] });
    expect(store.state.convSeen).toEqual({ 1: 11 });
    expect(unseen(store.state, 2)).toBe(true);
  });
});
