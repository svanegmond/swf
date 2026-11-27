// npm run evals -- [name-filter ...] [--trials N] [--model provider/model] [--minutes M] [--out dir]
// Runs agent evals against a real model. Never part of verify or CI: a failing eval is information, not a gate.
// Exits non-zero only when the runner could not judge: a run error or a checker error.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AUTH_HELP, DEFAULT_EVAL_MODEL, evalAuth, realBoot } from "./boot-real.ts";
import { formatReport } from "./report.ts";
import { DEFAULT_LIMITS, runTrial, type TrialResult } from "./runner.ts";
import { TASKS } from "./tasks/index.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    trials: { type: "string", default: "3" },
    model: { type: "string", default: DEFAULT_EVAL_MODEL },
    minutes: { type: "string", default: String(DEFAULT_LIMITS.wallClockMs / 60_000) },
    out: { type: "string" },
  },
});

const auth = evalAuth(process.env);
if (!auth) {
  console.error(AUTH_HELP);
  process.exit(2);
}
const trials = Number(values.trials);
const minutes = Number(values.minutes);
if (!Number.isInteger(trials) || trials < 1 || !(minutes > 0)) {
  console.error("--trials must be a positive integer and --minutes a positive number");
  process.exit(2);
}
const tasks = TASKS.filter((task) => positionals.length === 0 || positionals.some((filter) => task.name.includes(filter)));
if (tasks.length === 0) {
  console.error(`no eval matches ${positionals.join(" ")}; have: ${TASKS.map((task) => task.name).join(", ")}`);
  process.exit(2);
}

const out = values.out ?? join(tmpdir(), `swf-evals-${new Date().toISOString().replace(/[:.]/g, "-")}`);
console.log(`evals: ${tasks.length} tasks x ${trials} trials on ${values.model}, ${minutes} min each; output in ${out}`);
const results: TrialResult[] = [];
for (const task of tasks) {
  for (let trial = 1; trial <= trials; trial++) {
    const dir = join(out, `${task.name}-${trial}`);
    mkdirSync(dir, { recursive: true });
    console.log(`- ${task.name} trial ${trial}`);
    const result = await runTrial({ task, boot: realBoot(auth, dir), dir, modelRef: values.model, limits: { ...DEFAULT_LIMITS, wallClockMs: minutes * 60_000 } });
    console.log(`  ${result.outcome}${result.stopped ? ` (${result.stopped})` : ""}`);
    results.push(result);
  }
}
console.log(`\n${formatReport(tasks, results)}`);
process.exit(results.some((result) => result.outcome === "run-error" || result.outcome === "checker-error") ? 1 : 0);
