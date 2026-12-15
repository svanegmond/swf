import type { Context } from "@earendil-works/chord/context";
import { type ConversationRecord, type Harness, UsageDoc } from "@earendil-works/pi-durable";
import { seatResolver } from "./team.ts";
import { isSubscriptionModel, scanAll } from "./traces.ts";

/**
 * How billed spend was paid for, told from the provider id alone (the harness records no route). Subscription spend (a flat-fee
 * login, see `isSubscriptionModel`) is nominal list price, not billed, so it has no route and is not counted here.
 * - `byok`: a key of our own at a router (OpenRouter), billed per token.
 * - `direct`: any other provider, billed per token by its own API. No such provider is mounted today.
 * - `tool`: a tool's own spend, which has no provider.
 * What cannot be told apart: an OpenRouter key set in this factory versus one a shared egress router holds (both `byok`).
 */
type SpendRoute = "byok" | "direct" | "tool";

function routeOf(providerId: string): SpendRoute {
  return providerId === "openrouter" ? "byok" : "direct";
}

type SpendRow = { seat: string; route: SpendRoute; model: string; dollars: number };

/**
 * Every conversation's billed spend, grouped by the seat that owns it (helpers, subagents and branches roll into the seat they hang
 * under), the route and the model. Totals come from each conversation's persisted `pi.usage`, so they only grow and survive a
 * restart. A conversation under no seat is `unattributed`.
 */
export async function spendBySeat(harness: Harness, context: Context): Promise<SpendRow[]> {
  const records = await harness.commit((tx) => scanAll<ConversationRecord>((cursor) => tx.scanConversations({ order: "ascending" }, 100, cursor)), context);
  const spawners = new Map(records.map((record) => [record.id, record.owner?.conversationId ?? record.parent?.conversationId]));
  const seatOf = await seatResolver(harness, context, (id) => spawners.get(id));

  const rows = new Map<string, SpendRow>();
  const add = (seat: string, route: SpendRoute, model: string, dollars: number) => {
    if (dollars === 0) return;
    const key = JSON.stringify([seat, route, model]);
    const row = rows.get(key) ?? { seat, route, model, dollars: 0 };
    row.dollars += dollars;
    rows.set(key, row);
  };
  for (const { id } of records) {
    const usage = await harness.snapshot(UsageDoc, id, context);
    const seat = seatOf(id)?.handle ?? "unattributed";
    for (const [model, value] of Object.entries(usage?.models ?? {})) if (!isSubscriptionModel(model)) add(seat, routeOf(model.split("/")[0]!), model, value.cost?.total ?? 0);
    for (const [tool, value] of Object.entries(usage?.tools ?? {})) add(seat, "tool", tool, value.cost?.total ?? 0);
  }
  return [...rows.values()];
}
