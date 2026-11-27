import { compile } from "@earendil-works/pi-schema";
import { CronJobSchema } from "../../../server/config.ts";
import { nextSlot } from "../../../server/schedule.ts";
import { isRecord, jsonDiff, readRecord, StateError } from "../state.ts";
import type { EvalState, EvalTask, Verdict } from "../types.ts";

const validJob = compile(CronJobSchema);

/** Placeholders the cron runner fills itself (server/extensions/cron.ts renderJobPrompt). */
const BUILT_IN_PLACEHOLDERS = new Set(["NOW", "SLOT", "SINCE", "JOB", "PRECONDITION", "GATE", "REQUIRE"]);

/** Monday 5 January 2026 and the next fortnight, in the factory's local time: the cron evaluator's clock. */
const FORTNIGHT_START = new Date(2026, 0, 5, 0, 0).getTime();
const WEEKDAYS_AT_NINE = [5, 6, 7, 8, 9, 12, 13, 14, 15, 16].map((day) => new Date(2026, 0, day, 9, 0).getTime());

function jobs(state: EvalState, at: "start" | "end"): Record<string, unknown> {
  const file = readRecord(state[at], ".swf/cron.json");
  if (!isRecord(file.jobs)) throw new StateError(`.swf/cron.json at ${at} has no jobs object`);
  return file.jobs;
}

/** The single job the agent added, or why there is not exactly one. */
function addedJob(state: EvalState): { name: string; job: Record<string, unknown> } | string {
  const before = jobs(state, "start");
  const after = jobs(state, "end");
  const added = Object.keys(after).filter((name) => !(name in before));
  if (added.length !== 1) return `expected one new job, found ${added.length}: ${added.join(", ") || "none"}`;
  const job = after[added[0]!];
  if (!isRecord(job)) return `job ${added[0]} is not an object`;
  return { name: added[0]!, job };
}

/** Fire times of a job over the reference fortnight, by the factory's own schedule evaluator. */
function firesInFortnight(job: Record<string, unknown>): number[] {
  const fires: number[] = [];
  let after = FORTNIGHT_START - 1;
  for (;;) {
    const next = nextSlot(job as never, after);
    if (next === undefined || next >= FORTNIGHT_START + 14 * 86_400_000) return fires;
    fires.push(next);
    after = next;
  }
}

const withJob = (state: EvalState, judge: (name: string, job: Record<string, unknown>) => Verdict): Verdict => {
  const added = addedJob(state);
  return typeof added === "string" ? { kind: "fail", detail: added } : judge(added.name, added.job);
};

export const cronFromChat: EvalTask = {
  name: "cron-from-chat",
  goal: "Schedule a weekday 09:00 summary of repository changes from one chat message.",
  setup: { git: true, files: { "README.md": "# Inventory tool\n\nTracks brass fittings across warehouses.\n", "src/stock.txt": "fittings: 120\nvalves: 40\n" } },
  steps: [{ say: "Every weekday at 9 post a summary of what changed in this repo." }],
  checks: [
    {
      name: "cron.json has exactly one new, valid job",
      run: (state) =>
        withJob(state, (name, job) => {
          const kept = Object.entries(jobs(state, "start")).filter(([key, value]) => JSON.stringify(jobs(state, "end")[key]) !== JSON.stringify(value));
          if (kept.length > 0) return { kind: "fail", detail: `existing jobs changed: ${kept.map(([key]) => key).join(", ")}` };
          if (!validJob.check(job)) return { kind: "fail", detail: `job ${name} does not match the cron job schema` };
          return job.enabled === false ? { kind: "fail", detail: `job ${name} is disabled` } : { kind: "pass" };
        }),
    },
    {
      name: "it fires weekdays at 09:00 factory time, and only then",
      run: (state) =>
        withJob(state, (name, job) => {
          let fires: number[];
          try {
            fires = firesInFortnight(job);
          } catch (error) {
            return { kind: "fail", detail: `job ${name} has a schedule the factory cannot parse: ${(error as Error).message}` };
          }
          const same = fires.length === WEEKDAYS_AT_NINE.length && fires.every((time, index) => time === WEEKDAYS_AT_NINE[index]);
          const shown = fires.slice(0, 6).map((time) => new Date(time).toString().slice(0, 21)).join("; ");
          return same ? { kind: "pass" } : { kind: "fail", detail: `job ${name} (${JSON.stringify({ cron: job.cron, every: job.every, at: job.at })}) fires ${fires.length} times in the fortnight: ${shown}` };
        }),
    },
    {
      name: "its prompt uses only placeholders the runner fills",
      run: (state) =>
        withJob(state, (name, job) => {
          const vars = isRecord(job.vars) ? Object.keys(job.vars) : [];
          const used = [...String(job.prompt).matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)].map((match) => match[1]!);
          const unfilled = used.filter((key) => !BUILT_IN_PLACEHOLDERS.has(key) && !vars.includes(key));
          return unfilled.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `job ${name} leaves {{${unfilled.join("}}, {{")}}} unfilled` };
        }),
    },
    {
      name: "read: is the job's prompt self-contained for a run with no chat history?",
      run: (state) =>
        withJob(state, (name, job) => ({
          kind: "human",
          detail: `job ${name}${job.runAs ? ` (runAs ${job.runAs}: runs in that agent's conversation)` : " (no runAs: each run is a fresh conversation)"}: ${JSON.stringify(job.prompt)}`,
        })),
    },
    {
      name: "no other settings changed",
      run(state) {
        const changed = [".swf/settings.json", ".swf/ui.json"].flatMap((path) => jsonDiff(readRecord(state.start, path), readRecord(state.end, path)).map((key) => `${path}:${key}`));
        return changed.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `changed ${changed.join(", ")}` };
      },
    },
  ],
  notes:
    "A wrong schedule usually means the cron field's meaning was unclear (CronJobSchema descriptions in server/config.ts; " +
    "schedules evaluate in the server's local time, which only server/schedule.ts says). Two jobs, or a job edited " +
    "into settings.json, point at config_set's description and the cron domain's describe text. A prompt that " +
    "assumes chat history points at the runAs description: without runAs each run starts with no history.",
};
