export type PulseTask = {
  readonly id: number;
  readonly kind: string;
  readonly label: string;
  readonly status: string;
  readonly background: boolean;
  readonly phase: string | null;
  readonly owner: number | null;
  readonly conversationId: number;
  readonly waitingOn: readonly number[];
  readonly blocked: string | null;
};

export type CostSample = { readonly sampledAtMs: number; readonly totalDollars: number };

export const RECENT_SPEND_WINDOW_MS = 60_000;

/** Dollars per minute across the latest rising run in the window. Blank until that run has two samples. */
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
  return (last.totalDollars - first.totalDollars) / minutes;
}

export function pulseTasks(value: unknown): readonly PulseTask[] {
  if (!Array.isArray(value)) return [];
  const rows: PulseTask[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const task = item as Record<string, unknown>;
    if (typeof task.id !== "number" || typeof task.label !== "string") continue;
    rows.push({
      id: task.id,
      kind: typeof task.kind === "string" ? task.kind : "",
      label: task.label,
      status: typeof task.status === "string" ? task.status : "",
      background: task.background === true,
      phase: typeof task.phase === "string" ? task.phase : null,
      owner: typeof task.owner === "number" ? task.owner : null,
      conversationId: typeof task.conversationId === "number" ? task.conversationId : 0,
      waitingOn: Array.isArray(task.waitingOn) ? task.waitingOn.filter((id): id is number => typeof id === "number") : [],
      blocked: typeof task.blocked === "string" ? task.blocked : null,
    });
  }
  return rows;
}

/** Depth from the owner chain (roots are 0). */
export function taskOwnerDepth(rows: readonly PulseTask[], task: PulseTask): number {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let depth = 0;
  let owner = task.owner;
  const guard = new Set<number>();
  while (owner != null) {
    if (guard.has(owner)) break;
    guard.add(owner);
    const parent = byId.get(owner);
    if (!parent) break;
    depth += 1;
    owner = parent.owner;
  }
  return depth;
}

/** Children immediately after their owner, stable by task id. */
export function orderPulseTasks(rows: readonly PulseTask[]): readonly PulseTask[] {
  if (rows.length === 0) return [];
  const byOwner = new Map<number | null, PulseTask[]>();
  for (const row of rows) {
    const key = row.owner ?? null;
    const bucket = byOwner.get(key) ?? [];
    bucket.push(row);
    byOwner.set(key, bucket);
  }
  for (const bucket of byOwner.values()) bucket.sort((a, b) => a.id - b.id);
  const out: PulseTask[] = [];
  const seen = new Set<number>();
  const walk = (parent: number | null) => {
    for (const row of byOwner.get(parent) ?? []) {
      out.push(row);
      seen.add(row.id);
      walk(row.id);
    }
  };
  walk(null);
  for (const row of rows) {
    if (!seen.has(row.id)) out.push(row);
  }
  return out;
}
