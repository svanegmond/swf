import { useEffect, useState } from "react";
import type { ContextInfo } from "../../shared/protocol.ts";
import { useRun } from "./run-state.ts";
import { store, useApp } from "./store.ts";

type UsageReport = { totalCost: number };

/** Context usage of the active conversation, refreshed (debounced) whenever the active conversation changes. */
export function useUsage(): { context: ContextInfo | undefined } {
  const app = useApp();
  const { conversationId, entries, busy } = useRun();
  const [context, setContext] = useState<ContextInfo>();
  useEffect(() => {
    if (!app.connected) return;
    let current = true;
    const timer = setTimeout(() => {
      void store.read<ContextInfo>("Could not read context usage", "context_info", { conv: conversationId }).then((next) => current && next && setContext(next));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [conversationId, entries, busy, app.connected]);
  return { context };
}

/**
 * Spend since local midnight of one conversation and the conversations it owns (its helpers), or of the whole factory
 * when `conv` is undefined, refreshed as the shown conversation runs and once a minute (other agents spend too).
 */
export function useSpendToday(conv: number | undefined): number | undefined {
  const app = useApp();
  const { entries, busy } = useRun();
  const [spend, setSpend] = useState<{ conv: number | undefined; cost: number }>();
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!app.connected) return;
    let current = true;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const timer = setTimeout(() => {
      void store
        .read<UsageReport>("Could not read today's spend", "traces_report", { conv, since: midnight.getTime() })
        .then((report) => current && report && setSpend({ conv, cost: report.totalCost }));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [conv, entries, busy, minute, app.connected]);
  return spend !== undefined && spend.conv === conv ? spend.cost : undefined;
}

/** Context usage per agent conversation, fetched again (debounced) whenever one of them starts or stops a run. */
export function useContexts(convs: readonly number[], runs: string): Record<number, ContextInfo> {
  const app = useApp();
  const [contexts, setContexts] = useState<Record<number, ContextInfo>>({});
  const key = convs.join(",");
  useEffect(() => {
    if (!app.connected || key === "") return;
    let current = true;
    const timer = setTimeout(() => {
      const fetches = key.split(",").map(Number).map((conv) =>
        store
          .read<ContextInfo>("Could not read context usage", "context_info", { conv })
          .then((info): [number, ContextInfo] | undefined => info && [conv, info]),
      );
      void Promise.all(fetches).then((pairs) => {
        if (current) setContexts(Object.fromEntries(pairs.filter((pair) => pair !== undefined)));
      });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, runs, app.connected]);
  return contexts;
}

/** Spend since local midnight per conversation (each with the conversations it owns), fetched again (debounced) when `runs` changes. */
export function useSpendsToday(convs: readonly number[], runs: string): Record<number, number> {
  const app = useApp();
  const [spends, setSpends] = useState<Record<number, number>>({});
  const key = convs.join(",");
  useEffect(() => {
    if (!app.connected || key === "") return;
    let current = true;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const timer = setTimeout(() => {
      const fetches = key.split(",").map(Number).map((conv) =>
        store
          .read<UsageReport>("Could not read today's spend", "traces_report", { conv, since: midnight.getTime() })
          .then((report): [number, number] | undefined => report && [conv, report.totalCost]),
      );
      void Promise.all(fetches).then((pairs) => {
        if (current) setSpends(Object.fromEntries(pairs.filter((pair) => pair !== undefined)));
      });
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, runs, app.connected]);
  return spends;
}
