import { useEffect, useRef, useState } from "react";
import { describeLag, type SwfGoodLag } from "../../../shared/swf-good.ts";
import { store, useApp } from "../store.ts";
import { useSpendToday } from "../usage.ts";
import { RECENT_SPEND_WINDOW_MS, recentDollarsPerMinute, type CostSample } from "./spend-rate.ts";

const money = (dollars: number) => `$${dollars.toFixed(dollars < 1 ? 3 : 2)}`;

/** Dollars per minute over the last minute, sampled every few seconds from a spend total. Blank until the total moves. */
function useSpendRate(total: number | undefined): number | undefined {
  const samples = useRef<CostSample[]>([]);
  const [rate, setRate] = useState<number>();
  useEffect(() => {
    if (total === undefined) return;
    const take = () => {
      const now = Date.now();
      samples.current = [...samples.current, { sampledAtMs: now, totalDollars: total }].filter((sample) => sample.sampledAtMs >= now - RECENT_SPEND_WINDOW_MS * 3).slice(-40);
      setRate(recentDollarsPerMinute(samples.current, now));
    };
    take();
    const timer = setInterval(take, 5_000);
    return () => clearInterval(timer);
  }, [total]);
  return rate;
}

/** How far the rollback tag lags HEAD, read on connect and each minute. Null without git or the tag. */
function useSwfGoodLag(): SwfGoodLag | null {
  const app = useApp();
  const [lag, setLag] = useState<SwfGoodLag | null>(null);
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!app.connected) return;
    let current = true;
    store.rpc<{ swfGood: SwfGoodLag | null }>("factory_status").then((status) => current && setLag(status.swfGood)).catch(() => {});
    return () => {
      current = false;
    };
  }, [app.connected, minute]);
  return lag;
}

/** What the whole factory has spent today and at what rate, and a quiet note when the swf-good rollback tag lags. */
export function BoardFooter() {
  const today = useSpendToday(undefined);
  const rate = useSpendRate(today);
  const lag = describeLag(useSwfGoodLag());
  return (
    <span className="board-spend small dim" data-board-spend>
      {today !== undefined && <span data-field="spend-today">{money(today)} today</span>}
      {rate !== undefined && <span data-field="spend-rate">{money(rate)}/min</span>}
      {lag && <span data-field="swf-good-lag">{lag}</span>}
    </span>
  );
}
