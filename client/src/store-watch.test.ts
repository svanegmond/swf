import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runningConversationIds } from "./run-state.ts";
import { store } from "./store.ts";

// A socket the test drives by hand: messages in, frames out.
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  readonly sent: string[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    sockets.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
}
const sockets: FakeSocket[] = [];

const ROOT = 1;
const CHILD = 5;
const OTHER = 7;
const running = (run: string) => ({ entries: [], docs: { "pi.live": { run: { id: run } } } });
const idle = { entries: [], docs: { "pi.live": {} } };
const frames = (socket: FakeSocket) => socket.sent.map((text) => JSON.parse(text) as { t: string; conv?: number });
const unwatchFrames = (socket: FakeSocket, conv: number) => frames(socket).filter((frame) => frame.t === "unwatch" && frame.conv === conv);

let releases: Array<() => void> = [];
function hold(conv: number): () => void {
  const release = store.hold(conv);
  releases.push(release);
  return release;
}

function openSocket() {
  store.connect();
  const socket = sockets.at(-1)!;
  socket.onopen?.();
  const deliver = (message: unknown) => socket.onmessage?.({ data: JSON.stringify(message) });
  deliver({ t: "hello", rootId: ROOT, bootedAt: 1 });
  return { socket, deliver };
}

describe("watched conversations drive the run state the tab shows", () => {
  beforeEach(() => {
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
    (globalThis as { location?: unknown }).location = { protocol: "http:", host: "test" };
  });
  afterEach(() => {
    // the store is a module singleton: drop every claim this test made so the next starts clean
    for (const release of releases) release();
    releases = [];
    sockets.length = 0;
  });

  it("a conversation released mid-run is no longer counted as running", () => {
    const { deliver } = openSocket();
    const release = hold(CHILD);
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r1")]] });
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([CHILD]);

    release();
    // the run may have ended on the server since; this tab has no claim and cannot hear it
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([]);
  });

  it("ops still in flight for a released conversation do not bring its run back", () => {
    const { deliver } = openSocket();
    const release = hold(CHILD);
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r1")]] });
    release();

    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r1")]] });
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([]);
  });

  it("requests a fresh window after releasing and reopening a child", () => {
    const { socket, deliver } = openSocket();
    const release = hold(CHILD);
    deliver({ t: "ops", conv: CHILD, ops: [["r", { ...idle, before: 40 }]] });
    release();
    hold(CHILD);
    const watches = frames(socket).filter((frame) => frame.t === "watch" && frame.conv === CHILD);
    expect(watches.at(-1)).toEqual({ t: "watch", conv: CHILD });
  });

  it("two consumers of one conversation: releasing one keeps the other's updates and watch", () => {
    const { socket, deliver } = openSocket();
    const first = hold(CHILD);
    hold(CHILD);
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r1")]] });

    first();
    expect(unwatchFrames(socket, CHILD)).toEqual([]);
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r2")]] });
    const live = store.getSnapshot().convs[CHILD]?.docs["pi.live"] as { run?: { id: string } };
    expect(live.run?.id).toBe("r2");
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([CHILD]);
  });

  it("the last consumer to release unwatches the conversation once", () => {
    const { socket, deliver } = openSocket();
    const first = hold(CHILD);
    const second = hold(CHILD);
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r1")]] });

    first();
    second();
    expect(unwatchFrames(socket, CHILD)).toHaveLength(1);
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([]);
  });

  it("releasing the same claim twice does not release another consumer's claim", () => {
    const { socket, deliver } = openSocket();
    const first = hold(CHILD);
    hold(CHILD);
    first();
    first();
    deliver({ t: "ops", conv: CHILD, ops: [["r", running("r3")]] });
    expect(unwatchFrames(socket, CHILD)).toEqual([]);
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([CHILD]);
  });

  it("a persistent watch outlives every consumer's release", () => {
    const { socket, deliver } = openSocket();
    store.watch(OTHER);
    const release = hold(OTHER);
    deliver({ t: "ops", conv: OTHER, ops: [["r", running("kept")]] });
    release();

    expect(unwatchFrames(socket, OTHER)).toEqual([]);
    deliver({ t: "ops", conv: OTHER, ops: [["r", running("kept-2")]] });
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([OTHER]);
    deliver({ t: "ops", conv: OTHER, ops: [["r", idle]] });
  });

  it("a claim made while the socket is closed is watched when it opens", () => {
    store.connect();
    const socket = sockets.at(-1)!;
    socket.readyState = 0;
    const release = hold(CHILD);
    expect(frames(socket)).toEqual([]);
    socket.readyState = 1;
    socket.onopen?.();
    expect(frames(socket).filter((frame) => frame.t === "watch" && frame.conv === CHILD)).toHaveLength(1);
    release();
  });

  it("the root keeps reporting its run without an explicit watch by id", () => {
    const { deliver } = openSocket();
    deliver({ t: "ops", conv: ROOT, ops: [["r", running("root-run")]] });
    expect(runningConversationIds(store.getSnapshot().convs)).toEqual([ROOT]);
    deliver({ t: "ops", conv: ROOT, ops: [["r", idle]] });
  });
});
