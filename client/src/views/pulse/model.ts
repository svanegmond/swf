import { useEffect, useRef, useState } from "react";
import { useRun, type RunState } from "../../run-state.ts";
import { store, useApp } from "../../store.ts";
import { useUsage, type UsageModelRow, type UsageToolRow } from "../../usage.ts";
import type { SwfGoodLag } from "../../../../shared/swf-good.ts";
import {
  orderPulseTasks,
  pulseTasks,
  recentDollarsPerMinute,
  RECENT_SPEND_WINDOW_MS,
  type CostSample,
  type PulseTask,
} from "./stats.ts";

export type { CostSample, PulseTask } from "./stats.ts";
export { pulseTasks, recentDollarsPerMinute, RECENT_SPEND_WINDOW_MS } from "./stats.ts";

export type ScopeLabel =
  | { readonly kind: "active-conversation"; readonly conversationId: number }
  | { readonly kind: "workspace" };

export type PulseModel = {
  /** How far the rollback tag lags HEAD, from the server's status RPC. Null without git or the tag. */
  readonly swfGood: SwfGoodLag | null;
  readonly run: { readonly scope: Extract<ScopeLabel, { kind: "active-conversation" }>; readonly state: RunState };
  readonly tasks: { readonly scope: Extract<ScopeLabel, { kind: "workspace" }>; readonly rows: readonly PulseTask[] };
  readonly spend: {
    readonly scope: Extract<ScopeLabel, { kind: "workspace" }>;
    readonly sessionDollars: number | undefined;
    readonly recentDollarsPerMinute: number | undefined;
    readonly models: readonly UsageModelRow[];
    readonly tools: readonly UsageToolRow[];
  };
  readonly context: {
    readonly scope: Extract<ScopeLabel, { kind: "active-conversation" }>;
    readonly tokens: number | undefined;
    readonly window: number | undefined;
    readonly percent: number | undefined;
  };
};

function readContext(context: unknown): { tokens: number | undefined; window: number | undefined; percent: number | undefined } {
  if (typeof context !== "object" || context === null) return { tokens: undefined, window: undefined, percent: undefined };
  const row = context as Record<string, unknown>;
  const tokens = typeof row.tokens === "number" ? row.tokens : undefined;
  const window = typeof row.contextWindow === "number" ? row.contextWindow : undefined;
  const percent = typeof row.percent === "number" ? row.percent : tokens !== undefined && window ? Math.round((tokens / window) * 100) : undefined;
  return { tokens, window, percent };
}

export function usePulseModel(): PulseModel {
  const app = useApp();
  const { conversationId: activeId, state: runState } = useRun();
  const { context, cost, report } = useUsage();
  const pushed = app.topics.tasks;
  const [boot, setBoot] = useState<unknown>();
  const [swfGood, setSwfGood] = useState<SwfGoodLag | null>(null);
  const samples = useRef<CostSample[]>([]);
  const [rate, setRate] = useState<number | undefined>();
  const watchedEntries = Object.values(app.convs).reduce((sum, conv) => sum + (conv.value?.entries.length ?? 0), 0);

  useEffect(() => {
    let cancelled = false;
    store.rpc("tasks_list").then((rows) => {
      if (!cancelled) setBoot(rows);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [app.connected]);

  useEffect(() => {
    if (!app.connected) return;
    let cancelled = false;
    store.rpc<{ swfGood: SwfGoodLag | null }>("factory_status").then((status) => {
      if (!cancelled) setSwfGood(status.swfGood);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [app.connected, activeId, watchedEntries]);

  useEffect(() => {
    if (cost === undefined) return;
    const take = () => {
      const now = Date.now();
      const cutoff = now - RECENT_SPEND_WINDOW_MS * 3;
      const next = [...samples.current, { sampledAtMs: now, totalDollars: cost }];
      samples.current = next.filter((sample) => sample.sampledAtMs >= cutoff).slice(-40);
      setRate(recentDollarsPerMinute(samples.current, now));
    };
    take();
    const timer = setInterval(take, 5_000);
    return () => clearInterval(timer);
  }, [cost]);

  const active: ScopeLabel = { kind: "active-conversation", conversationId: activeId };
  const workspace: ScopeLabel = { kind: "workspace" };
  const numbers = readContext(context);
  return {
    run: { scope: active, state: runState },
    tasks: { scope: workspace, rows: orderPulseTasks(pulseTasks(pushed ?? boot)) },
    spend: { scope: workspace, sessionDollars: cost, recentDollarsPerMinute: rate, models: report?.models ?? [], tools: report?.tools ?? [] },
    context: { scope: active, ...numbers },
    swfGood,
  };
}
