import type { TrialResult } from "./runner.ts";
import type { EvalTask } from "./types.ts";

const money = (value: number | null) => (value === null ? "n/a" : `$${value.toFixed(4)}`);

/** The results table, then for each trial what failed, where the agent was, and what to read. */
export function formatReport(tasks: readonly EvalTask[], results: readonly TrialResult[]): string {
  const rows = tasks.map((task) => {
    const mine = results.filter((result) => result.task === task.name);
    const failed = new Map<string, number>();
    const count = (key: string) => failed.set(key, (failed.get(key) ?? 0) + 1);
    for (const result of mine) {
      for (const check of result.checks) {
        if (check.kind === "fail") count(check.name);
        if (check.kind === "checker-error") count(`CHECKER ERROR ${check.name}`);
      }
      if (result.outcome === "run-error") count("RUN ERROR");
      if (result.stopped) count(`stopped: ${result.stopped.slice(0, 60)}`);
    }
    const costs = mine.map((result) => result.costUsd).filter((cost): cost is number => cost !== null);
    return [
      task.name,
      `${mine.filter((result) => result.outcome === "pass").length}/${mine.length}`,
      [...failed].map(([name, count]) => `${name} (${count})`).join("; ") || "-",
      costs.length ? money(costs.reduce((sum, cost) => sum + cost, 0)) : "n/a",
    ];
  });
  const table = [
    "| task | passed | failed checks (trials) | cost |",
    "|---|---|---|---|",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
  const details = results.map((result) => {
    const task = tasks.find((candidate) => candidate.name === result.task);
    const lines = [`### ${result.task}: ${result.outcome}`, `trial: ${result.dir} (workspace/, transcript.md, server.log)`];
    if (result.error) lines.push(`error: ${result.error.split("\n")[0]}`);
    if (result.stopped) lines.push(`stopped: ${result.stopped}`);
    for (const check of result.checks) {
      if (check.kind === "pass") continue;
      lines.push(`${check.kind === "human" ? "READ" : check.kind.toUpperCase()} ${check.name}: ${check.detail ?? ""}`);
    }
    if (result.outcome !== "pass" && result.trail.length) lines.push("where was it confused (last tool calls):", ...result.trail.map((line) => `  ${line}`));
    if (result.outcome === "fail" && task) lines.push(`what to change: ${task.notes}`);
    return lines.join("\n");
  });
  return [...table, "", ...details].join("\n");
}
