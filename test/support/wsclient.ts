import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript, type TranscriptView } from "@earendil-works/pi-durable";
import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.ts";

export type View = {
  conversation: { id: number };
  entries: { id: number; kind: string; model?: any[]; data?: any }[];
  before?: number;
  docs: Record<string, any>;
};

/** A headless client that speaks the same wire protocol as the browser. Used by tests and durability drills. */
export class TestClient {
  ws!: WebSocket;
  views = new Map<number, View>();
  pushes: { topic: string; data: any }[] = [];
  rootId = 0;
  #rpcId = 0;
  #pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  #waiters: (() => void)[] = [];
  opsCount = 0;
  /** Like the browser: a ConversationTranscript per watched conversation, merged from every view value. */
  transcripts = new Map<number, ConversationTranscript>();
  transcriptViews = new Map<number, TranscriptView>();
  readonly url: string;
  readonly #headers: Record<string, string>;

  constructor(url: string, headers: Record<string, string> = {}) {
    this.url = url;
    this.#headers = headers;
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(this.url, { headers: this.#headers });
    this.ws.on("message", (data) => this.#onMessage(JSON.parse(data.toString()) as ServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
    await this.until(() => this.rootId !== 0);
  }

  get rootItems() {
    return this.transcriptViews.get(this.rootId)?.items ?? [];
  }

  #onMessage(message: ServerMessage): void {
    if (message.t === "hello") this.rootId = message.rootId;
    else if (message.t === "ops") {
      this.opsCount++;
      const next = applyImmutable<View>(this.views.get(message.conv), message.ops as unknown as Op[]);
      this.views.set(message.conv, next);
      let transcript = this.transcripts.get(message.conv);
      if (!transcript) {
        transcript = new ConversationTranscript((query, limit) => this.rpc("entries_list", { conv: message.conv, query, limit }), { pageSize: 40 });
        this.transcripts.set(message.conv, transcript);
      }
      this.transcriptViews.set(message.conv, transcript.merge(next as never));
    } else if (message.t === "rpc") {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.ok) pending?.resolve(message.result);
      else pending?.reject(new Error(message.error));
    } else if (message.t === "push") this.pushes.push({ topic: message.topic, data: message.data });
    for (const waiter of this.#waiters.splice(0)) waiter();
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  rpc<T = any>(method: string, params?: unknown): Promise<T> {
    const id = ++this.#rpcId;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.send({ t: "rpc", id, method, params });
    });
  }

  watch(conv: number | "root" = "root", from?: number): void {
    this.send({ t: "watch", conv, from });
  }

  /** Drop the socket and reconnect, resuming the root transcript the way the browser store does. */
  async reconnect(): Promise<void> {
    const from = this.transcripts.get(this.rootId)?.resume?.from;
    this.ws.removeAllListeners();
    this.ws.terminate();
    await this.connect();
    this.watch("root", from as number | undefined);
  }

  get root(): View | undefined {
    return this.views.get(this.rootId);
  }

  /** Resolve when `predicate` holds, re-checking after every message. */
  async until(predicate: () => boolean, timeoutMs = 120_000, label = "condition"): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  get idle(): boolean {
    const live = this.root?.docs["pi.live"];
    return live !== undefined && live.run === undefined;
  }

  close(): void {
    this.ws.close();
  }
}

export function assistantText(entry: { model?: readonly any[] }): string {
  const message = entry.model?.[0];
  if (message?.role !== "assistant") return "";
  return message.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("");
}
