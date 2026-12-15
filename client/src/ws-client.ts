import type { ClientMessage, ServerMessage, RpcErrorCode } from "../../shared/protocol.ts";

/** A failed RPC; `code` is set when the server refused the call for a reason the client acts on. */
export class RpcError extends Error {
  readonly code: RpcErrorCode | undefined;
  constructor(message: string, code?: RpcErrorCode) {
    super(message);
    this.code = code;
  }
}

export class WsClient {
  #ws: WebSocket | undefined;
  #rpcId = 0;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #retryMs = 500;
  /** Persistent watches (root, team members); re-attached with `from` after every reconnect. */
  readonly #watched = new Set<number | "root">();
  /** Live claims from mounted views (`hold`), counted so one view's unmount never drops another's watch. */
  readonly #holds = new Map<number, number>();
  
  readonly #onOpen: () => void;
  readonly #onMessage: (message: ServerMessage) => void;
  readonly #onConnectedChange: (connected: boolean) => void;

  constructor(opts: {
    onOpen: () => void;
    onMessage: (message: ServerMessage) => void;
    onConnectedChange: (connected: boolean) => void;
  }) {
    this.#onOpen = opts.onOpen;
    this.#onMessage = opts.onMessage;
    this.#onConnectedChange = opts.onConnectedChange;
  }

  connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.#ws = ws;
    ws.onopen = () => {
      this.#retryMs = 500;
      this.#onConnectedChange(true);
      for (const conv of new Set<number | "root">([...this.#watched, ...this.#holds.keys()])) {
        this.#sendWatch(conv);
      }
      this.#onOpen();
    };
    ws.onmessage = (event) => {
      this.#onMessage(JSON.parse(event.data as string) as ServerMessage);
    };
    ws.onclose = () => {
      for (const pending of this.#pending.values()) {
        pending.reject(new Error("connection to the factory lost"));
      }
      this.#pending.clear();
      this.#onConnectedChange(false);
      setTimeout(() => this.connect(), this.#retryMs);
      this.#retryMs = Math.min(this.#retryMs * 2, 4000);
    };
  }

  /** False when the socket is not open: nothing was sent. */
  send(message: ClientMessage): boolean {
    if (this.#ws?.readyState !== WebSocket.OPEN) return false;
    this.#ws.send(JSON.stringify(message));
    return true;
  }

  isWebSocketOpen(): boolean {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  getWatched(): ReadonlySet<number | "root"> {
    return this.#watched;
  }

  getHolds(): ReadonlyMap<number, number> {
    return this.#holds;
  }

  hasWatch(conv: number | "root"): boolean {
    return this.#watched.has(conv);
  }

  hasHold(conv: number): boolean {
    return (this.#holds.get(conv) ?? 0) > 0;
  }

  watch(conv: number | "root", getResumeFrom?: (conv: number | "root") => number | undefined) {
    this.#watched.add(conv);
    if (this.isWebSocketOpen()) {
      this.#sendWatch(conv, getResumeFrom);
    }
  }

  unwatch(conv: number) {
    this.#watched.delete(conv);
    if (this.isWebSocketOpen()) {
      this.send({ t: "unwatch", conv });
    }
  }

  /** Stop treating "root" as watched, without a frame: the server keyed that stream by Lead's id, which `unwatch(id)` ends. */
  forgetRoot() {
    this.#watched.delete("root");
  }

  addHold(conv: number, getResumeFrom?: (conv: number | "root") => number | undefined): () => void {
    const count = this.#holds.get(conv) ?? 0;
    this.#holds.set(conv, count + 1);
    if (count === 0 && !this.#watched.has(conv) && this.isWebSocketOpen()) {
      this.#sendWatch(conv, getResumeFrom);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseHold(conv);
    };
  }

  releaseHold(conv: number): boolean {
    const count = (this.#holds.get(conv) ?? 0) - 1;
    if (count > 0) {
      this.#holds.set(conv, count);
      return false; // still held
    }
    this.#holds.delete(conv);
    if (this.#watched.has(conv)) return false; // still watched by persistent watch
    this.send({ t: "unwatch", conv });
    return true; // fully released and unwatched
  }

  #sendWatch(conv: number | "root", getResumeFrom?: (conv: number | "root") => number | undefined) {
    const from = getResumeFrom ? getResumeFrom(conv) : undefined;
    this.send({ t: "watch", conv, from });
  }

  /** Rejects at once while disconnected, and on a lost connection, so no caller waits on a reply that cannot come. */
  rpc<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.isWebSocketOpen()) return Promise.reject(new Error(`${method}: not connected to the factory`));
    const id = ++this.#rpcId;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ t: "rpc", id, method: method as never, params });
    });
  }

  resolveRpc(id: number, ok: boolean, result: unknown, error?: string, code?: RpcErrorCode) {
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    if (ok) pending?.resolve(result);
    else pending?.reject(new RpcError(error ?? "unknown error", code));
  }
}
