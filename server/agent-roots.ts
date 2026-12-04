import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  defineDoc,
  type ConversationId,
  type Cursor,
  type EntryId,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import { textOf } from "./message-text.ts";

export type AgentRootRecord = Readonly<{
  label: string;
  spawnLeadId: ConversationId;
  spawnCallId: string;
  spawnEntryId: EntryId;
  /** The user message before the spawning call; absent when that call was not found. */
  spawnAnchorLabel?: string;
  archived?: boolean;
}>;

/** One row per task-owned subagent root conversation. Session scope like swf.branches. */
export const AgentRoots = defineDoc<Record<string, AgentRootRecord>>({
  kind: "swf.agent-roots",
  version: 1,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});

const LABEL_MAX = 42;

export function labelFromTask(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "untitled";
  const first = flat.split(/\n/)[0] ?? flat;
  if (first.length <= LABEL_MAX) return first;
  return `${first.slice(0, LABEL_MAX - 3)}...`;
}

async function newestUserBefore(tx: Tx, leadId: ConversationId, before: EntryId): Promise<string | undefined> {
  const page = await tx.scanEntries({ conversationId: leadId, maxEntryId: before, order: "descending" }, 30);
  const user = page.items.find((entry) => entry.kind === "pi.user");
  return user === undefined ? undefined : labelFromTask(textOf(user.model?.[0]));
}

function toolCalls(message: AssistantMessage | undefined): ToolCall[] {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return [];
  return message.content.filter((block): block is ToolCall => block.type === "toolCall");
}

/** Assistant entry on the parent that issued the spawning tool call. */
export async function spawnAnchorOnLead(
  tx: Tx,
  leadId: ConversationId,
  callId: string,
): Promise<{ spawnEntryId: EntryId; spawnAnchorLabel: string } | undefined> {
  let cursor: import("@earendil-works/pi-durable").Cursor | undefined;
  for (;;) {
    const page = await tx.scanEntries({ conversationId: leadId, order: "descending" }, 100, cursor);
    for (const entry of page.items) {
      if (entry.kind !== AssistantEntry.kind) continue;
      const calls = toolCalls(entry.model?.[0] as AssistantMessage | undefined);
      if (!calls.some((call) => call.id === callId)) continue;
      const anchor = (await newestUserBefore(tx, leadId, entry.id)) ?? "";
      return { spawnEntryId: entry.id, spawnAnchorLabel: anchor };
    }
    if (page.next === undefined) return undefined;
    cursor = page.next;
  }
}

export type SpawnAnchor = Awaited<ReturnType<typeof spawnAnchorOnLead>>;

/** `anchor` comes from spawnAnchorOnLead, read before the transaction's first table write. */
export async function registerAgentRoot(
  tx: Tx,
  childId: ConversationId,
  parentId: ConversationId,
  callId: string,
  label: string,
  anchor: SpawnAnchor,
): Promise<void> {
  const table = await tx.doc(AgentRoots);
  table[String(childId)] = {
    label: labelFromTask(label),
    spawnLeadId: parentId,
    spawnCallId: callId,
    spawnEntryId: anchor?.spawnEntryId ?? (0 as EntryId),
    ...(anchor?.spawnAnchorLabel ? { spawnAnchorLabel: anchor.spawnAnchorLabel } : {}),
  };
}

export async function resolveSpawnEntry(tx: Tx, row: AgentRootRecord): Promise<EntryId> {
  if (row.spawnEntryId !== 0) return row.spawnEntryId;
  const anchor = await spawnAnchorOnLead(tx, row.spawnLeadId, row.spawnCallId);
  return anchor?.spawnEntryId ?? row.spawnEntryId;
}

export async function agentRootOf(tx: Tx, id: ConversationId): Promise<AgentRootRecord | undefined> {
  return (await tx.doc(AgentRoots))[String(id)];
}

const CRON_ADMIT_TASK = "swf.cron-admit";

/** Drops agent-root rows for cron admit child conversations; idempotent across startups. */
export async function purgeCronAgentRoots(tx: Tx): Promise<void> {
  const table = await tx.doc(AgentRoots);
  for (const key of Object.keys(table)) {
    const id = Number(key) as ConversationId;
    const conv = await tx.conversation(id);
    const taskId = conv?.owner?.taskId;
    if (taskId === undefined) continue;
    const task = await tx.task(taskId);
    if (task?.kind === CRON_ADMIT_TASK) delete table[key];
  }
}

export async function archiveAgentRoot(tx: Tx, id: ConversationId, archived: boolean): Promise<boolean> {
  const table = await tx.doc(AgentRoots);
  const row = table[String(id)];
  if (row === undefined) return false;
  const { archived: _, ...rest } = row;
  table[String(id)] = archived ? { ...rest, archived: true } : rest;
  return true;
}

export async function ensureAgentRootsDoc(harness: Harness): Promise<void> {
  await harness.commit(async (tx) => {
    await tx.doc(AgentRoots);
    await purgeCronAgentRoots(tx);
  }, BACKGROUND_CONTEXT);
}

export async function watchAgentRoots(harness: Harness) {
  const feed = await harness.watchDoc(AgentRoots, BACKGROUND_CONTEXT);
  if (feed === undefined) throw new Error("swf.agent-roots was not initialized");
  return feed;
}
