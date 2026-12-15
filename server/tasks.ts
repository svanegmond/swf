import { InboxDoc, type ConversationId, type SubmissionId } from "@earendil-works/pi-durable";
import type { TaskGraph } from "@earendil-works/pi-durable";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";

const LABELS: Record<string, string> = {
  "swf.cron": "Cron scheduler",
  "receipts.post": "Run receipt",
  "pi.generation": "Model run",
  "pi.tool": "Tool call",
  "pi.compaction": "Compaction",
  "team.delivery": "Room delivery",
};

export type TaskRow = {
  id: number;
  kind: string;
  label: string;
  conversationId: number;
  owner: number | null;
  background: boolean;
  abortRequested: boolean;
  status: string;
  phase: string | null;
  until: number | null;
  waitingOn: number[];
  blocked: string | null;
  /** Conversations this task owns: a subagent's or background agent's conversation. */
  conversations: number[];
};

/** Live tasks of the whole session (pi-durable's task graph) and the root conversation's queued inputs. The one source behind `tasks_list` and the `inbox_*` operations. */
export class TasksService {
  #latest: TaskGraph | undefined;
  readonly #factory: Factory;
  #stop: (() => Promise<unknown>) | undefined;

  constructor(factory: Factory) {
    this.#factory = factory;
  }

  /** Follow the task graph; `onChange` fires after every change. */
  async start(onChange: () => void): Promise<void> {
    const watch = await this.#factory.harness.watchTaskGraph(context);
    this.#latest = watch.value;
    watch.start(async (call) => {
      if (call.kind !== "value") return;
      this.#latest = call.value;
      onChange();
    });
    this.#stop = () => watch.stop();
  }

  async stop(): Promise<void> {
    await this.#stop?.();
  }

  list(): TaskRow[] {
    const nodes = Object.values(this.#latest?.tasks ?? {});
    return nodes
      .map((node) => ({
        id: node.id as number,
        kind: node.kind,
        label: LABELS[node.kind] ?? node.kind,
        conversationId: node.conversationId as number,
        owner: (node.owner as number | undefined) ?? null,
        background: node.background,
        abortRequested: node.abortRequested,
        status: node.state.status,
        phase: "phase" in node.state ? node.state.phase : null,
        until: node.state.status === "sleeping" ? (node.state.until ?? null) : null,
        waitingOn: node.state.status === "waiting" ? node.state.on.map((id) => id as number) : [],
        blocked: node.blocked ?? null,
        conversations: node.conversations.map((id) => id as number),
      }))
      .sort((a, b) => a.id - b.id);
  }

  async inbox(conv: number) {
    const doc = await this.#factory.harness.snapshot(InboxDoc, conv as ConversationId, context);
    return (doc?.items ?? []).map((item) => ({
      id: item.id as number,
      mode: item.mode,
      text: item.mode === "write" ? JSON.stringify(item.entry) : typeof item.content === "string" ? item.content : JSON.stringify(item.content),
    }));
  }

  /** Drops a queued input of `conv` only; the durable abort answers `not_found` for another conversation's submission. */
  async withdraw(id: number, conv: number) {
    const result = await this.#factory.harness.abortSubmission(id as SubmissionId, context, conv as ConversationId);
    if (result === "not_found") throw new Error(`no queued message ${id} in conversation ${conv}`);
    return { id, result };
  }
}
