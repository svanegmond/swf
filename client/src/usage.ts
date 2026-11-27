import { useEffect, useState } from "react";
import { useRun } from "./run-state.ts";
import { store, useApp } from "./store.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type UsageModelRow = { model: string; input: number; output: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
/** A tool called in the session: its calls, and its own spend plus that of the conversations its calls own. */
export type UsageToolRow = { tool: string; calls: number; totalTokens: number; cost: { total: number } };
export type UsageReport = { totalCost: number; models: UsageModelRow[]; tools: UsageToolRow[] };

/** Context usage of the active conversation and session cost, refreshed (debounced) whenever the active conversation changes. */
export function useUsage(): { context: any; cost: number | undefined; report: UsageReport | undefined } {
  const app = useApp();
  const { conversationId, entries, busy } = useRun();
  const [context, setContext] = useState<any>();
  const [report, setReport] = useState<UsageReport>();
  useEffect(() => {
    if (!app.connected) return;
    let current = true;
    const timer = setTimeout(() => {
      store.rpc("context_info", { conv: conversationId }).then((next) => current && setContext(next)).catch(() => {});
      store.rpc("traces_report").then((next: UsageReport) => setReport(next)).catch(() => {});
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [conversationId, entries, busy, app.connected]);
  return { context, cost: report?.totalCost, report };
}
