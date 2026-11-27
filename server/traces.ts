import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { type ConversationRecord, type Cursor, type Page, type TaskId, ToolResultEntry, UsageDoc, type UsageState } from "@earendil-works/pi-durable";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";

type Spend = { totalTokens: number; cost: { total: number } };
export type ToolUsageRow = { tool: string; calls: number } & Spend;

/** Session usage and cost from `harness.usage()`: the one source behind `traces_report` and Pulse spend. */
export async function usageReport(factory: Factory) {
  const usage = await factory.harness.usage(context);
  const models = Object.entries(usage.models ?? {}).map(([model, value]) => ({ model, ...value }));
  const tools = await toolRows(factory, usage.tools);
  const totalCost = sumCost(usage.models) + sumCost(usage.tools);
  return { totalCost, models, tools };
}

/** Total spend of a session, from any harness handle (the read-only exporter has no Factory). */
export async function usageTotals(harness: { usage(context: import("@earendil-works/chord").Context): Promise<{ models?: Record<string, { cost?: { total?: number } }>; tools?: Record<string, { cost?: { total?: number } }> }> }) {
  const usage = await harness.usage(context);
  return { cost: sumCost(usage.models) + sumCost(usage.tools) };
}

function sumCost(group: Record<string, { cost?: { total?: number } }> | undefined): number {
  return Object.values(group ?? {}).reduce((total, entry) => total + (entry.cost?.total ?? 0), 0);
}

async function scanAll<T>(page: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>): Promise<T[]> {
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
 * One row per tool called anywhere in the session. `pi.usage.tools` holds only a tool's own spend, so a bash call or a
 * subagent call never appears there: calls come from the tool results, and a row's spend is the tool's own spend plus
 * that of the conversations its calls own, such as a subagent's child. The child's spend is also in its model's row,
 * so tool rows are a breakdown, not a term of the total.
 */
async function toolRows(factory: Factory, own: UsageState["tools"]): Promise<ToolUsageRow[]> {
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

  const conversations = await factory.harness.commit(
    (tx) => scanAll<ConversationRecord>((cursor) => tx.scanConversations({ order: "ascending" }, 100, cursor)),
    context,
  );
  const toolOfTask = new Map<TaskId, string>();
  for (const { id } of conversations) {
    const conversation = await factory.harness.conversation(id, context);
    if (conversation === undefined) continue;
    const entries = await scanAll((cursor) => conversation.entries({ order: "ascending" }, 200, cursor, context));
    for (const entry of entries) {
      // A fork's history repeats its source's entries; count each result in the conversation that wrote it.
      if (entry.kind !== ToolResultEntry.kind || entry.conversationId !== id) continue;
      const tool = (entry.model?.[0] as ToolResultMessage | undefined)?.toolName;
      if (tool === undefined) continue;
      row(tool).calls += 1;
      if (entry.byTaskId !== undefined) toolOfTask.set(entry.byTaskId, tool);
    }
  }
  for (const [tool, spend] of Object.entries(own ?? {})) charge(tool, spend);
  for (const conversation of conversations) {
    const tool = conversation.owner === undefined ? undefined : toolOfTask.get(conversation.owner.taskId);
    if (tool === undefined) continue;
    const usage = await factory.harness.snapshot(UsageDoc, conversation.id, context);
    for (const spend of [...Object.values(usage?.models ?? {}), ...Object.values(usage?.tools ?? {})]) charge(tool, spend);
  }
  return [...rows.values()].sort((a, b) => a.tool.localeCompare(b.tool));
}
