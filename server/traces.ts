import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { type ConversationId, type ConversationRecord, type Cursor, type EntryRecord, type Page, type TaskId, ToolResultEntry, UsageDoc, type UsageState } from "@earendil-works/pi-durable";
import { AgentRoots, type AgentRootRecord } from "./agent-roots.ts";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";

type Spend = { totalTokens: number; cost: { total: number } };
type ToolUsageRow = { tool: string; calls: number } & Spend;

/** Which spend a usage report covers: one conversation and those it owns, transitively; entries at or after `since` (epoch ms). */
type UsageFilter = { conv?: number; since?: number };

/**
 * Usage and cost per model and per tool: the one source behind `traces_report` and the spend views. Unfiltered, it is every
 * conversation's `pi.usage` ledger summed, which is `harness.usage()`. `conv` keeps that conversation and the ones it owns
 * (subagents, helpers), transitively. `since` counts transcript entries stamped at or after it instead of the ledgers,
 * so it leaves out compaction summarization attempts, which have no entry.
 */
export async function usageReport(factory: Factory, filter: UsageFilter = {}) {
  const conversations = await factory.harness.commit(
    (tx) => scanAll<ConversationRecord>((cursor) => tx.scanConversations({ order: "ascending" }, 100, cursor)),
    context,
  );
  if (filter.conv !== undefined && !conversations.some((record) => record.id === filter.conv)) throw new Error(`no conversation ${filter.conv}`);
  const scoped = filter.conv === undefined ? conversations : owned(conversations, filter.conv as ConversationId);
  const ledgers = new Map<ConversationId, UsageState>();
  const results = new Map<ConversationId, EntryRecord[]>();
  for (const { id } of scoped) {
    const conversation = await factory.harness.conversation(id, context);
    const all = conversation === undefined ? [] : await scanAll((cursor) => conversation.entries({ order: "ascending" }, 200, cursor, context));
    // A fork's history repeats its source's entries; count each entry in the conversation that wrote it.
    const own = all.filter((entry) => entry.conversationId === id && (filter.since === undefined || stamp(entry) >= filter.since));
    results.set(id, own.filter((entry) => entry.kind === ToolResultEntry.kind));
    ledgers.set(id, filter.since === undefined ? ((await factory.harness.snapshot(UsageDoc, id, context)) ?? { models: {}, tools: {} }) : entrySpend(own));
  }
  const total: UsageState = { models: {}, tools: {} };
  for (const ledger of ledgers.values()) addState(total, ledger);
  const models = Object.entries(total.models).map(([model, value]) => ({ model, ...value }));
  const tools = toolRows(scoped, ledgers, results, total.tools, (await factory.harness.snapshot(AgentRoots, context)) ?? {});
  const totalCost = sumCost(total.models) + sumCost(total.tools);
  return { ...(filter.conv !== undefined || filter.since !== undefined ? { filter } : {}), totalCost, models, tools };
}

/** `since` as epoch milliseconds: a number as is, a string as an ISO 8601 date. */
export function sinceMs(since: number | string): number {
  if (typeof since === "number") return since;
  const ms = Date.parse(since);
  if (Number.isNaN(ms)) throw new Error(`since "${since}" is not an ISO 8601 date or epoch milliseconds`);
  return ms;
}

/** `root` and every conversation whose owner chain reaches it. */
function owned(conversations: ConversationRecord[], root: ConversationId): ConversationRecord[] {
  const byId = new Map(conversations.map((record) => [record.id, record]));
  const reaches = (record: ConversationRecord | undefined, seen = new Set<ConversationId>()): boolean => {
    if (record === undefined || seen.has(record.id)) return false;
    if (record.id === root) return true;
    seen.add(record.id);
    return record.owner !== undefined && reaches(byId.get(record.owner.conversationId), seen);
  };
  return conversations.filter((record) => reaches(record));
}

function stamp(entry: EntryRecord): number {
  const message = entry.model?.[0] as { timestamp?: unknown } | undefined;
  return typeof message?.timestamp === "number" ? message.timestamp : 0;
}

/** A conversation's spend from its own entries: assistant usage by `provider/model`, tool-result usage by tool. */
function entrySpend(entries: EntryRecord[]): UsageState {
  const state: UsageState = { models: {}, tools: {} };
  for (const entry of entries) {
    const message = entry.model?.[0] as AssistantMessage | ToolResultMessage | undefined;
    if (message?.role === "assistant") addInto(state.models, `${message.provider}/${message.model}`, message.usage);
    else if (message?.role === "toolResult" && message.usage !== undefined) addInto(state.tools, message.toolName, message.usage);
  }
  return state;
}

type UsageRow = UsageState["models"][string];

function addState(sum: UsageState, state: Readonly<UsageState>) {
  for (const [key, usage] of Object.entries(state.models ?? {})) addInto(sum.models, key, usage);
  for (const [key, usage] of Object.entries(state.tools ?? {})) addInto(sum.tools, key, usage);
}

function addInto(bucket: Record<string, UsageRow>, key: string, usage: UsageRow | undefined) {
  if (usage === undefined) return;
  const row = (bucket[key] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
  row.input += usage.input ?? 0;
  row.output += usage.output ?? 0;
  row.cacheRead += usage.cacheRead ?? 0;
  row.cacheWrite += usage.cacheWrite ?? 0;
  row.totalTokens += usage.totalTokens ?? 0;
  if (usage.cacheWrite1h !== undefined) row.cacheWrite1h = (row.cacheWrite1h ?? 0) + usage.cacheWrite1h;
  if (usage.reasoning !== undefined) row.reasoning = (row.reasoning ?? 0) + usage.reasoning;
  row.cost.input += usage.cost?.input ?? 0;
  row.cost.output += usage.cost?.output ?? 0;
  row.cost.cacheRead += usage.cost?.cacheRead ?? 0;
  row.cost.cacheWrite += usage.cost?.cacheWrite ?? 0;
  row.cost.total += usage.cost?.total ?? 0;
}

/**
 * Providers on a flat-fee login (Anthropic and ChatGPT OAuth, OpenCode Go). The ledger prices their tokens at list rates, which is
 * nominal, not billed, so no dollar figure swf exports counts them; the egress router keeps its own figure if wanted.
 */
const SUBSCRIPTION_PROVIDERS = new Set(["anthropic", "openai-codex", "opencode-go"]);

/** Whether a ledger model key (`provider/model`) is paid by a flat-fee login. */
export const isSubscriptionModel = (model: string): boolean => SUBSCRIPTION_PROVIDERS.has(model.split("/")[0]!);

/** Billed spend of a session (subscription models left out), from any harness handle (the read-only exporter has no Factory). */
export async function usageTotals(harness: { usage(context: import("@earendil-works/chord/context").Context): Promise<{ models?: Record<string, { cost?: { total?: number } }>; tools?: Record<string, { cost?: { total?: number } }> }> }) {
  const usage = await harness.usage(context);
  const billed = Object.fromEntries(Object.entries(usage.models ?? {}).filter(([model]) => !isSubscriptionModel(model)));
  return { cost: sumCost(billed) + sumCost(usage.tools) };
}

function sumCost(group: Record<string, { cost?: { total?: number } }> | undefined): number {
  return Object.values(group ?? {}).reduce((total, entry) => total + (entry.cost?.total ?? 0), 0);
}

export async function scanAll<T>(page: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: Cursor | undefined;
  do {
    const next = await page(cursor);
    items.push(...next.items);
    cursor = next.next;
  } while (cursor !== undefined);
  return items;
}

/**
 * One row per tool called in the report's conversations. `pi.usage.tools` holds only a tool's own spend, so a bash call
 * or a subagent call never appears there: calls come from the tool results, and a row's spend is the tool's own spend
 * plus that of the conversations its calls own, such as a subagent's child. The child's spend is also in its model's
 * row, so tool rows are a breakdown, not a term of the total.
 */
function toolRows(
  conversations: ConversationRecord[],
  ledgers: Map<ConversationId, UsageState>,
  results: Map<ConversationId, EntryRecord[]>,
  own: UsageState["tools"],
  roots: Record<string, AgentRootRecord>,
): ToolUsageRow[] {
  const rows = new Map<string, ToolUsageRow>();
  const row = (tool: string) => {
    let found = rows.get(tool);
    if (found === undefined) rows.set(tool, (found = { tool, calls: 0, totalTokens: 0, cost: { total: 0 } }));
    return found;
  };
  const charge = (tool: string, spend: Partial<Spend> | undefined) => {
    const target = row(tool);
    target.totalTokens += spend?.totalTokens ?? 0;
    target.cost.total += spend?.cost?.total ?? 0;
  };

  const toolOfTask = new Map<TaskId, string>();
  const toolOfCall = new Map<string, string>();
  for (const entries of results.values()) {
    for (const entry of entries) {
      const tool = (entry.model?.[0] as ToolResultMessage | undefined)?.toolName;
      if (tool === undefined) continue;
      row(tool).calls += 1;
      if (entry.byTaskId !== undefined) toolOfTask.set(entry.byTaskId, tool);
      const callId = (entry.model?.[0] as ToolResultMessage | undefined)?.toolCallId;
      if (callId !== undefined) toolOfCall.set(callId, tool);
    }
  }
  for (const [tool, spend] of Object.entries(own ?? {})) charge(tool, spend);
  for (const conversation of conversations) {
    // A helper's conversation is owned by its anchor task, not the call; its agent-roots row names the call.
    const spawnCall = roots[conversation.id]?.spawnCallId;
    const tool = (conversation.owner === undefined ? undefined : toolOfTask.get(conversation.owner.taskId)) ?? (spawnCall === undefined ? undefined : toolOfCall.get(spawnCall));
    if (tool === undefined) continue;
    const usage = ledgers.get(conversation.id);
    for (const spend of [...Object.values(usage?.models ?? {}), ...Object.values(usage?.tools ?? {})]) charge(tool, spend);
  }
  return [...rows.values()].sort((a, b) => a.tool.localeCompare(b.tool));
}
