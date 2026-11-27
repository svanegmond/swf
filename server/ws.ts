import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { LiveDoc, type Conversation, type ConversationWatch, type UserInput } from "@earendil-works/pi-durable";
import { WebSocket, WebSocketServer } from "ws";
import { isEmptySubmitWire, isTermClientTopic, parseTermClient, parseSubmitWireContent, type ClientMessage, type RpcErrorCode, type ServerMessage, type TermClientMessage, type TermServerMessage } from "../shared/protocol.ts";
import type { InputCaptures } from "./input-captures.ts";
import { humanInput } from "./chat-submit.ts";
import { context, type Factory } from "./factory.ts";
import type { WorkspaceService } from "./workspace.ts";
import { ExtensionOffError, ReadOnlyAccessError, type OperationAccess, type Operations } from "./operations.ts";
import { check, keysConfigured, type AuthRole, type Policy } from "./security.ts";
import type { TerminalTable } from "./terminal.ts";

const INTERRUPTED_ENTRY_KIND = "swf.interrupted";
const INTERRUPTED_NOTE = "[The user stopped the previous request before it was answered. Do not continue it; answer the next message.]";

export class WsBridge {
  readonly #factory: Factory;
  readonly #operations: Operations;
  readonly #wss = new WebSocketServer({ noServer: true });
  readonly #clients = new Set<Client>();

  readonly #policy: Policy;
  readonly #terminals: TerminalTable;
  readonly #workspace: WorkspaceService;
  readonly #captures: InputCaptures;

  constructor(factory: Factory, operations: Operations, policy: Policy, terminals: TerminalTable, workspace: WorkspaceService, captures: InputCaptures) {
    this.#captures = captures;
    this.#factory = factory;
    this.#operations = operations;
    this.#policy = policy;
    this.#terminals = terminals;
    this.#workspace = workspace;
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  attach(server: Server): void {
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (new URL(request.url ?? "/", "http://x").pathname !== "/ws") return socket.destroy();
      const verdict = check(this.#policy, request, keysConfigured(this.#policy));
      if (!verdict.ok) {
        socket.write(`HTTP/1.1 ${verdict.status} ${verdict.status === 401 ? "Unauthorized" : "Forbidden"}\r\nConnection: close\r\n\r\n`);
        return socket.destroy();
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => {
        const client = new Client(
          ws,
          this.#factory,
          this.#operations,
          this.#terminals,
          this.#workspace,
          this.#captures,
          verdict.role,
          () => this.#clients.delete(client),
        );
        this.#clients.add(client);
      });
    });
  }

  /** Push a server-initiated message to every client. */
  push(topic: string, data: unknown): void {
    for (const client of this.#clients) client.send({ t: "push", topic, data });
  }

  async close(): Promise<void> {
    for (const client of this.#clients) client.dispose();
    this.#wss.close();
  }
}

class Client {
  readonly #ws: WebSocket;
  readonly #factory: Factory;
  readonly #operations: Operations;
  readonly #terminals: TerminalTable;
  readonly #workspace: WorkspaceService;
  readonly #captures: InputCaptures;
  readonly #watches = new Map<number, ConversationWatch>();
  readonly #onClose: () => void;
  readonly #role: AuthRole;
  #termAttached = false;
  readonly #term = {
    send: (event: TermServerMessage) => this.send(event),
  };

  constructor(
    ws: WebSocket,
    factory: Factory,
    operations: Operations,
    terminals: TerminalTable,
    workspace: WorkspaceService,
    captures: InputCaptures,
    role: AuthRole,
    onClose: () => void,
  ) {
    this.#captures = captures;
    this.#ws = ws;
    this.#factory = factory;
    this.#operations = operations;
    this.#terminals = terminals;
    this.#workspace = workspace;
    this.#role = role;
    this.#onClose = onClose;
    ws.on("message", (data) => void this.#handle(data.toString()));
    ws.on("close", () => this.dispose());
    ws.on("error", () => this.dispose());
    this.send({
      t: "hello",
      rootId: factory.root.id as number,
      bootedAt: factory.bootedAt,
      providers: factory.providers,
    });
  }

  send(message: ServerMessage): void {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  dispose(): void {
    if (this.#termAttached) this.#terminals.detach(this.#term);
    this.#termAttached = false;
    for (const watch of this.#watches.values()) void watch.stop();
    this.#watches.clear();
    this.#onClose();
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.close();
  }

  async #handle(text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    if (isTermClientTopic(raw)) {
      if (this.#role === "readonly") {
        this.send({ t: "term.error", message: "read-only callers cannot use the host terminal" });
        return;
      }
      const parsed = parseTermClient(raw);
      if (!parsed) {
        this.send({ t: "term.error", message: "Unrecognized terminal message." });
        return;
      }
      try {
        this.#termCommand(parsed);
      } catch (error) {
        this.send({ t: "term.error", message: (error as Error).message });
      }
      return;
    }
    const message = raw as ClientMessage;
    try {
      switch (message.t) {
        case "watch":
          return await this.#watch(message.conv, message.from);
        case "unwatch": {
          const watch = this.#watches.get(message.conv);
          this.#watches.delete(message.conv);
          await watch?.stop();
          return;
        }
        case "submit": {
          if (this.#role === "readonly") {
            this.send({ t: "push", topic: "error", data: { message: "read-only callers cannot drive the factory", request: message.t } });
            return;
          }
          // a settings file edited by hand a moment ago must already apply to the run this message starts
          await this.#factory.settings.apply();
          const content = this.#input(message.content);
          const conversation = await this.#conversation(message.conv);
          await conversation.submit(
            { type: "input", content, whenBusy: message.whenBusy ?? "followUp" },
            context,
          );
          return;
        }
        case "interrupt": {
          if (this.#role === "readonly") {
            this.send({ t: "push", topic: "error", data: { message: "read-only callers cannot drive the factory", request: message.t } });
            return;
          }
          await this.#factory.settings.apply();
          const content = this.#input(message.content);
          const conversation = await this.#conversation(message.conv);
          await this.#stop(conversation);
          await conversation.submit({ type: "input", content }, context);
          return;
        }
        case "abort":
          if (this.#role === "readonly") {
            this.send({ t: "push", topic: "error", data: { message: "read-only callers cannot drive the factory", request: message.t } });
            return;
          }
          await this.#stop(await this.#conversation(message.conv));
          return;
        case "continue": {
          if (this.#role === "readonly") {
            this.send({ t: "push", topic: "error", data: { message: "read-only callers cannot drive the factory", request: message.t } });
            return;
          }
          await this.#factory.settings.apply();
          await (await this.#conversation(message.conv)).submit({ type: "continue" }, context);
          return;
        }
        case "dismiss-failure": {
          if (this.#role === "readonly") {
            this.send({ t: "push", topic: "error", data: { message: "read-only callers cannot drive the factory", request: message.t } });
            return;
          }
          const conversation = await this.#conversation(message.conv);
          await this.#factory.harness.commit(async (tx) => {
            const live = await tx.doc(LiveDoc, conversation.id);
            if (live.runFailure?.taskId === message.taskId) delete live.runFailure;
          }, context);
          return;
        }
        case "rpc": {
          const caller: OperationAccess = this.#role === "readonly" ? "read" : "write";
          try {
            this.send({ t: "rpc", id: message.id, ok: true, result: (await this.#operations.callFromBrowser(message.method, message.params, caller)) ?? null });
          } catch (error) {
            let code: RpcErrorCode | undefined;
            if (error instanceof ExtensionOffError) code = "extension-off";
            else if (error instanceof ReadOnlyAccessError) code = "read-only";
            this.send({ t: "rpc", id: message.id, ok: false, error: (error as Error).message, ...(code ? { code } : {}) });
          }
          return;
        }
      }
    } catch (error) {
      // submit/continue/abort failures (busy, idle) are reported through a push so the UI can show them
      this.send({ t: "push", topic: "error", data: { message: (error as Error).message, request: message.t } });
    }
  }

  #termCommand(message: TermClientMessage): void {
    switch (message.t) {
      case "term.open":
        this.#termAttached = true;
        this.#terminals.attach(this.#term, { cols: message.cols, rows: message.rows });
        return;
      case "term.input":
        this.#terminals.input(message.data);
        return;
      case "term.resize":
        this.#terminals.resize(message.cols, message.rows);
        return;
      case "term.close":
        if (this.#termAttached) this.#terminals.detach(this.#term);
        this.#termAttached = false;
        return;
    }
  }

  #input(content: unknown): UserInput {
    const wire = parseSubmitWireContent(content);
    if (wire === undefined || isEmptySubmitWire(wire)) throw new Error("submit content is empty or invalid");
    return humanInput(this.#workspace, this.#captures, this.#factory.effective.settings.skillsDir, wire);
  }

  /**
   * An aborted run leaves its input unanswered in the model's context (pi-ai drops the aborted partial answer), so a
   * plain follow-up would make the model answer the stopped request first. Close it with a note the model reads.
   */
  async #stop(conversation: Conversation): Promise<void> {
    const live = () => this.#factory.harness.snapshot(LiveDoc, conversation.id, context);
    const wasBusy = (await live())?.run !== undefined;
    await conversation.abort(context);
    if (wasBusy && (await live())?.runFailure?.reason === "aborted") {
      await conversation.submit({ type: "write", entry: { kind: INTERRUPTED_ENTRY_KIND, model: [{ role: "user", content: INTERRUPTED_NOTE, timestamp: Date.now() }] } }, context);
    }
  }

  async #conversation(conv: number | undefined) {
    if (conv === undefined) return this.#factory.root;
    const conversation = await this.#factory.harness.conversation(conv as never, context);
    if (!conversation) throw new Error(`no conversation ${conv}`);
    return conversation;
  }

  async #watch(conv: number | "root", from: number | undefined): Promise<void> {
    const conversation =
      conv === "root" ? this.#factory.root : await this.#factory.harness.conversation(conv as never, context);
    if (!conversation) return this.send({ t: "push", topic: "error", data: { message: `no conversation ${conv}` } });
    const id = conversation.id as number;
    const previous = this.#watches.get(id);
    this.#watches.delete(id);
    await previous?.stop();
    const watch = await conversation.watch(context, from === undefined ? undefined : { from: from as never });
    this.#watches.set(id, watch);
    this.send({ t: "ops", conv: id, ops: [["r", watch.value]] });
    watch.start(async (call) => {
      if (call.kind !== "value") return;
      this.send({ t: "ops", conv: id, ops: call.ops as never });
    });
  }
}
