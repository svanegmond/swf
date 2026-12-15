import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { LiveDoc, type Conversation, type ConversationId, type ConversationWatch, type UserInput } from "@earendil-works/pi-durable";
import { WebSocket, WebSocketServer } from "ws";
import { isEmptySubmitWire, parseSubmitWireContent, type ClientMessage, type RpcErrorCode, type ServerMessage, type ShellCaller } from "../shared/protocol.ts";
import type { InputCaptures } from "./input-captures.ts";
import { humanInput } from "./chat-submit.ts";
import { context, type Factory } from "./factory.ts";
import type { WorkspaceService } from "./workspace.ts";
import { ExtensionOffError, type Operations } from "./operations.ts";
import { conversationAgent } from "./team.ts";
import { shellSeat, shellTask } from "./shell-caller.ts";

const INTERRUPTED_ENTRY_KIND = "swf.interrupted";
const INTERRUPTED_NOTE = "[The user stopped the previous request before it was answered. Do not continue it; answer the next message.]";

export class WsBridge {
  readonly #factory: Factory;
  readonly #operations: Operations;
  readonly #wss = new WebSocketServer({ noServer: true });
  readonly #clients = new Set<Client>();

  readonly #workspace: WorkspaceService;
  readonly #captures: InputCaptures;

  constructor(factory: Factory, operations: Operations, workspace: WorkspaceService, captures: InputCaptures) {
    this.#captures = captures;
    this.#factory = factory;
    this.#operations = operations;
    this.#workspace = workspace;
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  /** Takes over an upgrade the router has already authorized: `as` is the conversation of a shell token. */
  accept(request: IncomingMessage, socket: Duplex, head: Buffer, as: ConversationId | undefined): void {
    this.#wss.handleUpgrade(request, socket, head, (ws) => {
      const client = new Client(ws, this.#factory, this.#operations, this.#workspace, this.#captures, as, () => this.#clients.delete(client));
      this.#clients.add(client);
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
  readonly #workspace: WorkspaceService;
  readonly #captures: InputCaptures;
  readonly #watches = new Map<number, ConversationWatch>();
  /** Watch and unwatch run one at a time: two at once for one conversation would each start a stream and leak one. */
  #watching: Promise<unknown> = Promise.resolve();
  readonly #onClose: () => void;
  /** The conversation a shell token connected as; such a connection may only call operations, as that conversation. */
  readonly #as: ConversationId | undefined;

  constructor(
    ws: WebSocket,
    factory: Factory,
    operations: Operations,
    workspace: WorkspaceService,
    captures: InputCaptures,
    as: ConversationId | undefined,
    onClose: () => void,
  ) {
    this.#as = as;
    this.#captures = captures;
    this.#ws = ws;
    this.#factory = factory;
    this.#operations = operations;
    this.#workspace = workspace;
    this.#onClose = onClose;
    ws.on("message", (data) => void this.#handle(data.toString()));
    ws.on("close", () => this.dispose());
    ws.on("error", () => this.dispose());
    const hello = { t: "hello", rootId: factory.root.id as number, bootedAt: factory.bootedAt, providers: factory.providers } as const;
    if (as === undefined) this.send(hello);
    else void this.#caller(as).then((caller) => this.send({ ...hello, as: caller }), () => this.send(hello));
  }

  async #caller(token: ConversationId): Promise<ShellCaller> {
    const seat = await shellSeat(this.#factory.harness, token, context);
    const agent = await conversationAgent(seat, this.#factory.harness, this.#factory.effective.settings, context);
    return { conv: seat as number, ...(agent ? { handle: agent.handle } : {}), ...(seat !== token ? { via: token as number } : {}) };
  }

  send(message: ServerMessage): void {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message));
  }

  dispose(): void {
    for (const watch of this.#watches.values()) void watch.stop();
    this.#watches.clear();
    this.#onClose();
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.close();
  }

  /**
   * A shell call acts as the token's own conversation. It may call its seat's tools: a helper's seat is the agent that
   * spawned it, whose rights it has, though it never speaks for that agent.
   */
  async #callAs(token: ConversationId, method: string, params: unknown): Promise<unknown> {
    const { harness, registry } = this.#factory;
    const seat = await shellSeat(harness, token, context);
    const conversation = await harness.conversation(seat, context);
    if (!conversation) throw new Error(`no conversation ${seat}`);
    const agent = await conversation.agent(context);
    const tools = agent.callable.map((tool) => tool.name);
    const task = shellTask(harness, registry, token, seat, method, context);
    const result = await this.#operations.callAs(method, params, task, tools);
    await task.settle();
    return result;
  }

  async #handle(text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const type = (raw as { t?: unknown } | null)?.t;
    if (this.#as !== undefined && type !== "rpc") {
      this.send({ t: "push", topic: "error", data: { message: "a shell token may only call operations (rpc)", request: String(type) } });
      return;
    }
    const message = raw as ClientMessage;
    try {
      switch (message.t) {
        case "watch":
          return await this.#serially(() => this.#watch(message.conv, message.from));
        case "unwatch":
          return await this.#serially(async () => {
            const watch = this.#watches.get(message.conv);
            this.#watches.delete(message.conv);
            await watch?.stop();
          });
        case "submit": {
          // a settings file edited by hand a moment ago must already apply to the run this message starts
          await this.#factory.settings.apply();
          const content = await this.#input(message.content);
          const conversation = await this.#conversation(message.conv);
          await conversation.submit(
            { type: "input", content, whenBusy: message.whenBusy ?? "followUp" },
            context,
          );
          await this.#factory.rooms.answeredInChat(this.#factory.harness, context, conversation.id as ConversationId);
          return;
        }
        case "abort":
          await this.#stop(await this.#conversation(message.conv));
          return;
        case "continue": {
          await this.#factory.settings.apply();
          await (await this.#conversation(message.conv)).submit({ type: "continue" }, context);
          return;
        }
        case "dismiss-failure": {
          const conversation = await this.#conversation(message.conv);
          await this.#factory.harness.commit(async (tx) => {
            const live = await tx.doc(LiveDoc, conversation.id);
            if (live.runFailure?.taskId === message.taskId) delete live.runFailure;
          }, context);
          return;
        }
        case "rpc": {
          try {
            const result = this.#as === undefined ? await this.#operations.callFromBrowser(message.method, message.params) : await this.#callAs(this.#as, message.method, message.params);
            this.send({ t: "rpc", id: message.id, ok: true, result: result ?? null });
          } catch (error) {
            let code: RpcErrorCode | undefined;
            if (error instanceof ExtensionOffError) code = "extension-off";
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

  async #input(content: unknown): Promise<UserInput> {
    const wire = parseSubmitWireContent(content);
    if (wire === undefined || isEmptySubmitWire(wire)) throw new Error("submit content is empty or invalid");
    return await humanInput(this.#workspace, this.#captures, this.#factory.effective.settings.skillsDir, wire);
  }

  /**
   * Stop ends the run in progress and keeps the inbox: `Conversation.abort()` also withdraws every queued input, so
   * abort the run task instead (its tools and helpers go with it). An aborted run leaves its input unanswered in the
   * model's context (pi-ai drops the aborted partial answer), so a plain follow-up would make the model answer the
   * stopped request first. Close it with a note the model reads.
   */
  async #stop(conversation: Conversation): Promise<void> {
    const live = () => this.#factory.harness.snapshot(LiveDoc, conversation.id, context);
    const run = (await live())?.run;
    if (run === undefined) return;
    await this.#factory.harness.abortTask(run.taskId, context);
    await conversation.waitForIdle(context);
    if ((await live())?.runFailure?.reason === "aborted") {
      await conversation.submit({ type: "write", entry: { kind: INTERRUPTED_ENTRY_KIND, model: [{ role: "user", content: INTERRUPTED_NOTE, timestamp: Date.now() }] } }, context);
    }
  }

  async #conversation(conv: number | undefined) {
    if (conv === undefined) return this.#factory.root;
    const conversation = await this.#factory.harness.conversation(conv as never, context);
    if (!conversation) throw new Error(`no conversation ${conv}`);
    return conversation;
  }

  #serially(task: () => Promise<void>): Promise<void> {
    const run = this.#watching.then(task);
    this.#watching = run.catch(() => undefined);
    return run;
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
