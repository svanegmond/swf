import type { CronJob } from "../../../shared/config-types.ts";
import type { CronStatusJob } from "../../../shared/protocol.ts";

/** A one-shot job fires once at a time (`at`); every other job recurs. */
export type CronKind = "all" | "recurring" | "one-shot";
/** How the job's last run ended: `never` is no run yet; `ok` covers sent, answered and reported. */
export type CronOutcome = "all" | "ok" | "failed" | "skipped" | "never";
/** `seat` keeps the Run as groups; the rest list every job in one run, ordered by the named key. */
export type CronSort = "seat" | "next" | "fired" | "name";

export type CronFilters = { runAs: string | null; kind: CronKind; outcome: CronOutcome; sort: CronSort };

export const DEFAULT_CRON_FILTERS: CronFilters = { runAs: null, kind: "all", outcome: "all", sort: "seat" };

export const CRON_KINDS: readonly { id: CronKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "recurring", label: "Recurring" },
  { id: "one-shot", label: "One-shot" },
];

export const CRON_OUTCOMES: readonly { id: CronOutcome; label: string }[] = [
  { id: "all", label: "Any" },
  { id: "ok", label: "OK" },
  { id: "failed", label: "Failed" },
  { id: "skipped", label: "Skipped" },
  { id: "never", label: "Never run" },
];

export const CRON_SORTS: readonly { id: CronSort; label: string }[] = [
  { id: "seat", label: "Seat" },
  { id: "next", label: "Next due" },
  { id: "fired", label: "Last fired" },
  { id: "name", label: "Name" },
];

const kindOf = (job: CronJob): Exclude<CronKind, "all"> => (job.at ? "one-shot" : "recurring");

function outcomeOf(last: CronStatusJob["lastRun"]): Exclude<CronOutcome, "all"> {
  if (!last) return "never";
  if (last.status === "failed" || last.status === "error") return "failed";
  if (last.status === "skipped") return "skipped";
  return "ok";
}

/** True when any control narrows or reorders the list. */
export const isFiltered = (filters: CronFilters) => JSON.stringify(filters) !== JSON.stringify(DEFAULT_CRON_FILTERS);

/**
 * `jobs` narrowed by the filters. `info` is the scheduler's view by job name; before it has loaded, a job's outcome is
 * unknown and only the `all` outcome shows it, so "Never run" is not claimed early.
 */
export function filterJobs(
  jobs: readonly (readonly [string, CronJob])[],
  info: Readonly<Record<string, CronStatusJob>> | undefined,
  filters: CronFilters,
): [string, CronJob][] {
  return jobs.filter(([name, job]) => {
    if (filters.runAs !== null && (job.runAs ?? "") !== filters.runAs) return false;
    if (filters.kind !== "all" && kindOf(job) !== filters.kind) return false;
    if (filters.outcome === "all") return true;
    return info !== undefined && outcomeOf(info[name]?.lastRun) === filters.outcome;
  }).map(([name, job]) => [name, job]);
}

/** Compare two times by `direction` (1 earliest first, -1 latest first); a missing time sorts after every number. */
const byTime = (direction: 1 | -1, a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? Number(a == null) - Number(b == null) : direction * (a - b);

/** `jobs` in the order of `sort`; `seat` leaves them as given. A disabled job has no next due. */
export function sortJobs(jobs: readonly [string, CronJob][], info: Readonly<Record<string, CronStatusJob>> | undefined, sort: CronSort): [string, CronJob][] {
  const next = ([name, job]: readonly [string, CronJob]) => (job.enabled === false ? null : info?.[name]?.nextAt);
  const fired = ([name]: readonly [string, CronJob]) => info?.[name]?.lastRun?.at;
  const byName = (a: readonly [string, CronJob], b: readonly [string, CronJob]) => a[0].localeCompare(b[0]);
  const order = {
    seat: () => 0,
    name: byName,
    next: (a, b) => byTime(1, next(a), next(b)) || byName(a, b),
    fired: (a, b) => byTime(-1, fired(a), fired(b)) || byName(a, b),
  } satisfies Record<CronSort, (a: readonly [string, CronJob], b: readonly [string, CronJob]) => number>;
  return [...jobs].sort(order[sort]);
}
