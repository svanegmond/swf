export type CostSample = { readonly sampledAtMs: number; readonly totalDollars: number };

export const RECENT_SPEND_WINDOW_MS = 60_000;

/** Dollars per minute across the latest rising run in the window. Blank until that run has two samples, and when nothing was spent in it. */
export function recentDollarsPerMinute(
  samples: readonly CostSample[],
  nowMs: number,
  windowMs = RECENT_SPEND_WINDOW_MS,
): number | undefined {
  const start = nowMs - windowMs;
  const ordered = samples
    .filter((sample) => sample.sampledAtMs >= start && sample.sampledAtMs <= nowMs)
    .sort((a, b) => a.sampledAtMs - b.sampledAtMs);
  let run: CostSample[] = [];
  let chosen: CostSample[] = [];
  for (const sample of ordered) {
    const prev = run[run.length - 1];
    if (!prev || (sample.sampledAtMs > prev.sampledAtMs && sample.totalDollars >= prev.totalDollars)) run.push(sample);
    else run = [sample];
    if (run.length >= 2) chosen = run;
  }
  const first = chosen[0];
  const last = chosen[chosen.length - 1];
  if (!first || !last) return undefined;
  const minutes = (last.sampledAtMs - first.sampledAtMs) / 60_000;
  if (minutes <= 0) return undefined;
  const rate = (last.totalDollars - first.totalDollars) / minutes;
  return rate > 0 ? rate : undefined;
}
