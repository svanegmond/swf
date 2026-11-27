import type { Context } from "@earendil-works/chord";
import { spawn } from "node:child_process";
import {
  type Conversation,
  type ConversationId,
  defineDoc,
  defineExtension,
  defineTask,
  type Harness,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import { num, opt, str } from "@earendil-works/pi-schema";
import type { ConfigStore, CronJob } from "../config.ts";
import { operation, type Operation } from "../operations.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import { dueSlot, nextDue } from "../schedule.ts";
import { TeamAgents } from "../team.ts";

const CRON_CHILD_INSTRUCTIONS =
  "You are running a scheduled factory job. Do the task with the tools you have and return a concise final answer. " +
  "You cannot delegate further and you cannot change the factory's configuration.";

const CRON_TASK = "swf.cron";
const CRON_ADMIT_TASK = "swf.cron-admit";

export type CronRun = {
  job: string;
  slot: number;
  at: number;
  status: "sent" | "skipped" | "error";
  detail?: string;
  manual?: boolean;
  runAs?: string;
  /** The conversation the run was sent to: the Run as agent's own, or the run's child. */
  conversationId?: number;
  requestId?: string;
};
/** What the UI's "View all" and "Last run" read: newest runs last, capped. */
export const CronHistory = defineDoc<{ runs: CronRun[]; streaks: Record<string, number> }>({
  kind: "swf.cron-history",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ runs: [], streaks: {} }),
  checkpointWhen: () => true,
});
const HISTORY_CAP = 200;

export const CRON_RESULT_KIND = "swf.cron-result";
/** A job's prompt as it lands in its Run as agent's own conversation. */
export const CRON_RUN_KIND = "swf.cron-run";

export type CronResultData = {
  job: string;
  slot: number;
  conversationId: number;
  requestId: string;
  manual?: true;
};

export type AdmitInput = {
  job: string;
  spec: CronJob;
  slot: number;
  now: number;
  since: number | null;
  checkPrecondition: boolean;
  requestId: string;
  manual?: true;
};

type AdmitState = { phase: "open" } | { phase: "prompt"; conversationId: number; preconditionStdout: string };

/** Fill {{NAME}} placeholders: job vars first, then NOW, SLOT, SINCE, JOB, PRECONDITION. Unknown placeholders stay as written. */
export function renderJobPrompt(name: string, job: CronJob, slot: number, now: number, since: number | undefined, preconditionStdout: string): string {
  const values: Record<string, string> = {
    ...(job.vars ?? {}),
    NOW: new Date(now).toISOString(),
    SLOT: new Date(slot).toISOString(),
    SINCE: since === undefined ? "" : new Date(since).toISOString(),
    JOB: name,
    PRECONDITION: preconditionStdout,
    GATE: preconditionStdout,
    REQUIRE: preconditionStdout,
  };
  return job.prompt.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (match, key: string) => values[key] ?? match);
}

type PreconditionResult = { pass: boolean; stdout: string; detail: string };
/** Run a job's cron precondition in the workspace: exit 0 passes, anything else (or a 30 s timeout) skips the run. */
export function runPrecondition(command: string, cwd: string, signal?: AbortSignal): Promise<PreconditionResult> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, signal, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout = (stdout + chunk).slice(-4000)));
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk).slice(-2000)));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ pass: false, stdout: "", detail: error.message });
    });
    child.on("close", (code, killed) => {
      clearTimeout(timer);
      resolve({
        pass: code === 0,
        stdout: stdout.trim(),
        detail: code === 0 ? "" : (killed ? "precondition timed out" : (stderr.trim() || stdout.trim() || `precondition exited ${code}`)).slice(0, 300),
      });
    });
  });
}

/** The scheduler never sleeps longer than this, so edits to cron.json are noticed within a minute. */
export const HEARTBEAT_MS = 60_000;

type Data = {
  lastFired: Record<string, number>;
  seen: Record<string, number>;
};
type State = ({ phase: "wait" } & Data) | ({ phase: "fire" } & Data);

export function cronRequestId(job: string, slot: number, manual: boolean): string {
  return manual ? `cron:${job}:manual:${slot}` : `cron:${job}:${slot}`;
}

export function admitInput(source: Omit<AdmitInput, "requestId">): AdmitInput {
  const manual = source.manual === true;
  return {
    ...source,
    ...(manual ? { manual: true as const } : {}),
    requestId: cronRequestId(source.job, source.slot, manual),
  };
}

function noteRun(history: { runs: CronRun[]; streaks: Record<string, number> }, run: CronRun): void {
  const streak = run.status === "skipped" ? (history.streaks[run.job] ?? 0) + 1 : 0;
  history.runs.push(run);
  if (history.runs.length > HISTORY_CAP) history.runs.splice(0, history.runs.length - HISTORY_CAP);
  history.streaks[run.job] = streak;
}

function jobs(store: ConfigStore): Record<string, CronJob> | undefined {
  try {
    return store.cron().jobs;
  } catch (error) {
    console.error(`[cron] ${(error as Error).message}`);
    return undefined;
  }
}

/**
 * Exactly one durable scheduler task. `wait` sleeps until the earliest due job (capped at a heartbeat). `fire` enqueues
 * one background CronAdmit per due slot and returns without waiting on the model. Missed slots collapse into one fire.
 */
export function createCronExtension(store: ConfigStore, effective: EffectiveSettings, workspace: string, heartbeatMs: number = HEARTBEAT_MS) {
  const clocks = (state: Data, all: Record<string, CronJob>) =>
    Object.fromEntries(Object.entries(all).map(([name, job]) => [name, { anchor: job.anchor ?? state.seen[name], lastFired: state.lastFired[name] }]));

  const CronAdmit = defineTask<AdmitInput, AdmitState, null>({
    name: CRON_ADMIT_TASK,
    version: 1,
    initial: () => ({ phase: "open" }),
    phases: {
      open: async (task, runtime, context) => {
        const input = task.input;
        const checked = input.checkPrecondition && input.spec.precondition
          ? await runPrecondition(input.spec.precondition, workspace, runtime.signal)
          : { pass: true, stdout: "", detail: "" };
        const showSkips = (() => {
          try {
            return store.ui().showCronRuns === true;
          } catch {
            return false;
          }
        })();
        if (!checked.pass) {
          await runtime.commit(async (tx) => {
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, { job: input.job, slot: input.slot, at: input.now, status: "skipped", detail: checked.detail, ...(input.manual ? { manual: true } : {}), ...(input.spec.runAs ? { runAs: input.spec.runAs } : {}) });
            if (showSkips) {
              await tx.appendEntry(runtime.conversationId, {
                kind: "swf.cron-skip",
                data: { job: input.job, slot: input.slot, streak: history.streaks[input.job] ?? 1, detail: checked.detail },
              });
            }
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, context);
          return;
        }
        await runtime.commit(async (tx) => {
          const prompt = (conversationId: ConversationId) => ({
            status: "running" as const,
            checkpoint: { phase: "prompt" as const, conversationId: conversationId as number, preconditionStdout: checked.stdout },
          });
          const runAs = input.spec.runAs;
          if (runAs !== undefined) {
            const own = runAs === "lead" ? ROOT_CONVERSATION_ID : (await tx.doc(TeamAgents))[runAs];
            if (own !== undefined) return prompt(own);
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, { job: input.job, slot: input.slot, at: input.now, status: "error", detail: `${runAs} has no conversation`, runAs, ...(input.manual ? { manual: true } : {}) });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          const existing = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
          if (existing !== undefined) return prompt(existing.id);
          const created = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
          await effective.configureChild(tx, created.id, runtime.registry, CRON_CHILD_INSTRUCTIONS);
          return prompt(created.id);
        }, context);
      },
      prompt: async (task, runtime, context) => {
        const input = task.input;
        const checkpoint = task.state.checkpoint;
        const since = input.since === null ? undefined : input.since;
        const text = renderJobPrompt(input.job, input.spec, input.slot, input.now, since, checkpoint.preconditionStdout);
        const handle = (await runtime.conversation(checkpoint.conversationId as ConversationId, context))!;
        const { job, slot, requestId, manual } = input;
        const runAs = input.spec.runAs;
        await runtime.commit(async (tx) => {
          if (runAs === undefined) {
            await handle.submit(tx, { type: "input", content: text, requestId });
            const data: CronResultData = { job, slot, conversationId: checkpoint.conversationId, requestId, ...(manual ? { manual: true } : {}) };
            await tx.appendEntry(runtime.conversationId, { kind: CRON_RESULT_KIND, data });
          } else {
            await handle.submit(tx, { type: "input", content: text, whenBusy: "followUp", requestId, entry: { kind: CRON_RUN_KIND, data: { job, requestId } } });
          }
          const history = await tx.doc(CronHistory, runtime.conversationId);
          noteRun(history, {
            job,
            slot,
            at: input.now,
            status: "sent",
            conversationId: checkpoint.conversationId,
            requestId,
            ...(manual ? { manual: true } : {}),
            ...(runAs ? { runAs } : {}),
          });
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  const Scheduler = defineTask<Record<string, never>, State, null>({
    name: CRON_TASK,
    version: 1,
    initial: () => ({ phase: "wait", lastFired: {}, seen: {} }),
    phases: {
      wait: async (task, runtime, context) => {
        const state = task.state.checkpoint;
        const all = effective.extensionOn("cron") ? jobs(store) : undefined;
        const now = runtime.now();
        let wake = now + heartbeatMs;
        if (all) {
          const clock = clocks(state, all);
          for (const [name, job] of Object.entries(all)) {
            if (job.enabled === false) continue;
            const due = nextDue(job, clock[name]!);
            if (due !== undefined && due < wake) wake = due;
            else if (due === undefined && job.anchor === undefined && state.seen[name] === undefined) wake = Math.min(wake, now);
          }
        }
        await runtime.sleepUntil(Math.max(wake, now), { lastFired: state.lastFired, seen: state.seen, phase: "fire" }, context);
      },
      fire: async (task, runtime, context) => {
        const state = task.state.checkpoint;
        const all = effective.extensionOn("cron") ? jobs(store) : undefined;
        const now = runtime.now();
        const next: Data = { lastFired: { ...state.lastFired }, seen: { ...state.seen } };
        let fire: { name: string; job: CronJob; slot: number } | undefined;
        if (all) {
          for (const name of Object.keys(next.lastFired)) if (!(name in all)) delete next.lastFired[name];
          for (const name of Object.keys(next.seen)) if (!(name in all)) delete next.seen[name];
          const clock = clocks(next, all);
          for (const [name, job] of Object.entries(all).sort(([a], [b]) => a.localeCompare(b))) {
            if (job.enabled === false) continue;
            if (job.anchor === undefined && next.seen[name] === undefined) {
              next.seen[name] = now;
              clock[name] = { anchor: now, lastFired: next.lastFired[name] };
              continue;
            }
            const slot = dueSlot(job, clock[name]!, now);
            if (slot !== undefined && fire === undefined) fire = { name, job, slot };
          }
        }
        if (!fire) {
          await runtime.commit(() => ({ status: "running", checkpoint: { ...next, phase: "wait" } }), context);
          return;
        }
        const since = state.lastFired[fire.name] ?? fire.job.anchor ?? state.seen[fire.name] ?? null;
        next.lastFired[fire.name] = fire.slot;
        await runtime.commit(async (tx) => {
          await tx.createTask(
            CronAdmit,
            admitInput({
              job: fire.name,
              spec: fire.job,
              slot: fire.slot,
              now,
              since,
              checkPrecondition: true,
            }),
            { ownership: { kind: "conversation" }, conversationId: runtime.conversationId, background: true },
          );
          return { status: "running", checkpoint: { ...next, phase: "fire" } };
        }, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  return {
    extension: defineExtension({ name: "cron", tasks: [Scheduler, CronAdmit] }),
    Scheduler,
    Admit: CronAdmit,
  };
}

/** A tool this extension always registers while on: proof that turning the extension off removes it. */
export const CRON_STATUS_TOOL = "cron_status";

export function cronOperations(cron: CronService): Operation[] {
  return [
    operation({
      name: "cron_run",
      description: "Submit a cron job's prompt into the root conversation now, queued after any live turn. Ignores the job's precondition.",
      args: { key: str({ description: "Job name" }) },
      run: async (args) => ({ ok: true, key: args.key, value: await cron.runNow(args.key) }),
    }),
    operation({ name: CRON_STATUS_TOOL, access: "read", description: "Report the scheduler and every cron job: its schedule, when it last fired, when it is next due, and its last run.", args: {}, run: () => cron.status() }),
    operation({
      name: "cron_history",
      access: "read",
      description: "List recent cron runs, newest first, optionally for one job.",
      args: { job: opt(str()), limit: opt(num()) },
      run: (args) => cron.history(args.job, args.limit),
    }),
  ];
}

export class CronService {
  readonly #store: ConfigStore;
  readonly #root: Conversation;
  readonly #harness: Harness;
  readonly #context: Context;
  readonly #scheduler: ReturnType<typeof createCronExtension>["Scheduler"];
  readonly #admit: ReturnType<typeof createCronExtension>["Admit"];

  constructor(
    store: ConfigStore,
    root: Conversation,
    harness: Harness,
    context: Context,
    scheduler: ReturnType<typeof createCronExtension>["Scheduler"],
    admit: ReturnType<typeof createCronExtension>["Admit"],
  ) {
    this.#store = store;
    this.#root = root;
    this.#harness = harness;
    this.#context = context;
    this.#scheduler = scheduler;
    this.#admit = admit;
  }

  /** Create the one scheduler task unless a live one exists. Idempotent across restarts. */
  async ensureScheduler(): Promise<void> {
    await this.#root.commit(async (tx) => {
      const page = await tx.scanTasks({ kind: CRON_TASK }, 50);
      if (page.items.some((task) => task.state.status !== "terminal")) return;
      await tx.createTask(this.#scheduler, {}, { ownership: { kind: "conversation" }, conversationId: this.#root.id, background: true });
    }, this.#context);
  }

  /** Live scheduler tasks (always 1 once ensureScheduler ran). */
  async schedulerCount(): Promise<number> {
    const inspection = await this.#harness.inspect(this.#context);
    return inspection.tasks.filter((task) => task.record.kind === CRON_TASK).length;
  }

  /** Newest first. */
  async history(job?: string, limit = 100): Promise<CronRun[]> {
    const doc = await this.#harness.snapshot(CronHistory, this.#root.id, this.#context);
    const runs = (doc?.runs ?? []).filter((run) => job === undefined || run.job === job);
    return runs.slice(-limit).reverse();
  }

  async status() {
    const history = await this.#harness.snapshot(CronHistory, this.#root.id, this.#context);
    const inspection = await this.#harness.inspect(this.#context);
    const task = inspection.tasks.find((entry) => entry.record.kind === CRON_TASK);
    const state = ((task?.record.state as { checkpoint?: Data } | undefined)?.checkpoint ?? { lastFired: {}, seen: {} }) as Data;
    let all: Record<string, CronJob> = {};
    let problem: string | undefined;
    try {
      all = this.#store.cron().jobs;
    } catch (error) {
      problem = (error as Error).message;
    }
    return {
      schedulerTasks: inspection.tasks.filter((entry) => entry.record.kind === CRON_TASK).length,
      problem,
      jobs: Object.entries(all).map(([name, job]) => {
        const clock = { anchor: job.anchor ?? state.seen[name], lastFired: state.lastFired[name] };
        const last = [...(history?.runs ?? [])].reverse().find((run) => run.job === name);
        return { name, ...job, lastFired: state.lastFired[name] ?? null, nextAt: job.enabled === false ? null : (nextDue(job, clock) ?? null), lastRun: last ?? null, skipStreak: history?.streaks[name] ?? 0 };
      }),
    };
  }

  async runNow(name: string): Promise<{ job: string; requestId: string }> {
    const job = this.#store.cron().jobs[name];
    if (!job) throw new Error(`no cron job "${name}"`);
    const now = Date.now();
    const input = admitInput({
      job: name,
      spec: job,
      slot: now,
      now,
      since: null,
      checkPrecondition: false,
      manual: true,
    });
    await this.#root.commit(async (tx) => {
      await tx.createTask(this.#admit, input, {
        ownership: { kind: "conversation" },
        conversationId: this.#root.id,
        background: true,
      });
    }, this.#context);
    return { job: name, requestId: input.requestId };
  }
}
