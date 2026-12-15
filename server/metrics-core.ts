import { LiveDoc, type Report } from "@earendil-works/pi-durable";
import type { CronService } from "./extensions/cron.ts";
import { context, type Factory } from "./factory.ts";
import type { Metrics } from "./host.ts";
import type { TasksService } from "./tasks.ts";
import { spendBySeat } from "./spend-metrics.ts";
import { usageTotals } from "./traces.ts";
import { cacheHitRatio } from "../shared/cache-hit.ts";

type CoreMetricsDeps = { factory: Factory; tasks: TasksService; cron: CronService; clients: () => number };

/**
 * What a monitoring system wants to know about the factory, collected when Prometheus scrapes. Nothing here changes state.
 * `swf_tasks_blocked` is the one to alert on after a self-modification: a task blocked on a missing extension is what a bad
 * reload looks like.
 */
export function registerCoreMetrics(metrics: Metrics, deps: CoreMetricsDeps): void {
  const { factory, tasks, cron } = deps;
  /** A counts-only series that `/metrics` shows without a key; everything else here stays behind it. */
  const pub = (name: string, help: string, collect: Parameters<Metrics["gauge"]>[2], type: "gauge" | "counter" = "gauge") => metrics.gauge(name, help, collect, type, "public");
  pub("swf_up", "1 while the factory process serves requests", () => 1);
  pub("swf_boot_time_seconds", "Unix time the process started", () => Math.floor(factory.bootedAt / 1000));
  pub("swf_ws_clients", "Open WebSocket clients", () => deps.clients());
  pub("swf_tasks", "Live durable tasks by kind and status", () => {
    const counts = new Map<string, number>();
    for (const task of tasks.list()) {
      const key = `${task.kind}\u0000${task.status}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([key, value]) => {
      const [kind, status] = key.split("\u0000");
      return { labels: { kind: kind!, status: status! }, value };
    });
  });
  pub("swf_tasks_blocked", "Tasks that cannot run because no registered definition can take them", () => tasks.list().filter((task) => task.blocked).length);
  pub("swf_run_busy", "1 while the root conversation is working on a run", async () => {
    const live = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
    return live?.run === undefined ? 0 : 1;
  });
  metrics.gauge("swf_run_failure", "1 for the reason the newest run ended without an answer, until dismissed or the next run starts", async () => {
    const live = await factory.harness.snapshot(LiveDoc, factory.root.id, context);
    return live?.runFailure ? [{ labels: { reason: live.runFailure.reason }, value: 1 }] : [];
  });
  pub("swf_cost_dollars", "Session billed model and tool spend (subscription models are nominal and left out)", async () => (await usageTotals(factory.harness)).cost);
  pub(
    "swf_spend_dollars_total",
    "Spend in dollars by seat (helpers rolled into their seat), route (byok, direct or tool; subscription logins are nominal, not billed, and left out) and model; persisted, so it survives restarts",
    async () => (await spendBySeat(factory.harness, context)).map((row) => ({ labels: { seat: row.seat, route: row.route, model: row.model }, value: row.dollars })),
    "counter",
  );
  pub("swf_tokens", "Session tokens by model and direction", async () => {
    const usage = await factory.harness.usage(context);
    return Object.entries(usage.models ?? {}).map(([model, value]) => ({ model, ...value })).flatMap((row) => [
      { labels: { model: row.model, direction: "input" }, value: row.input },
      { labels: { model: row.model, direction: "output" }, value: row.output },
      { labels: { model: row.model, direction: "cache_read" }, value: row.cacheRead ?? 0 },
      { labels: { model: row.model, direction: "cache_write" }, value: row.cacheWrite ?? 0 },
    ]);
  });
  pub("swf_cache_hit_ratio", "Share of prompt tokens read from the provider cache per model: cache_read / (input + cache_read + cache_write), session total", async () => {
    const usage = await factory.harness.usage(context);
    return Object.entries(usage.models ?? {}).flatMap(([model, value]) => {
      const ratio = cacheHitRatio(value);
      return ratio === undefined ? [] : [{ labels: { model }, value: ratio }];
    });
  });
  metrics.gauge("swf_cron_last_fire_age_seconds", "Seconds since each enabled cron job last fired (absent if never)", async () => {
    const status = await cron.status();
    const now = Date.now();
    return status.jobs.filter((job) => job.enabled !== false && job.lastFired).map((job) => ({ labels: { job: job.name }, value: Math.round((now - (job.lastFired as number)) / 1000) }));
  });
  metrics.gauge("swf_cron_skip_streak", "Consecutive cron-precondition skips per cron job", async () => (await cron.status()).jobs.map((job) => ({ labels: { job: job.name }, value: job.skipStreak })));

  const reports = metrics.counter("swf_durable_reports_total", "pi-durable reports by kind (task_faulted, task_interrupted, storage_failed, ...)", "public");
  factory.reportListeners.push((report: Report) => reports.inc({ kind: report.kind }));
}
