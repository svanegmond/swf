import type { Context } from "@earendil-works/chord/context";
import { spawn } from "node:child_process";
import {
  type Conversation,
  type ConversationId,
  type Cursor,
  defineDoc,
  defineExtension,
  defineTask,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import { num, opt, str, unknown } from "@earendil-works/pi-schema";
import type { ConfigStore, CronJob } from "../config.ts";
import { agentTask, operation, type Operation } from "../operations.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import { fill } from "../prompt-text.ts";
import { dueSlot, nextDue } from "../../shared/schedule.ts";
import { TeamAgents } from "../team.ts";

const CRON_CHILD_INSTRUCTIONS =
  "You are running a scheduled factory job. Do the task with the tools you have and return a concise final answer. " +
  "Call cron_report with what a person needs to know; do not call it when nothing does. " +
  "You cannot delegate further and you cannot change the factory's configuration.";

const CRON_TASK = "swf.cron";
const CRON_ADMIT_TASK = "swf.cron-admit";

export type CronRun = {
  job: string;
  slot: number;
  at: number;
  status: "sent" | "answered" | "reported" | "failed" | "skipped" | "error";
  detail?: string;
  manual?: boolean;
  runAs?: string;
  /** The conversation the run was sent to: the Run as agent's own, or the run's child. */
  conversationId?: number;
  requestId?: string;
};
/** What the UI's "View all" and "Last run" read: newest runs last, capped. */
const CronHistory = defineDoc<{ runs: CronRun[]; streaks: Record<string, number> }>({
  kind: "swf.cron-history",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ runs: [], streaks: {} }),
  checkpointWhen: () => true,
});

const CRON_REPORT_KIND = "swf.cron-report";
/** A job's prompt as it lands in its Run as agent's own conversation. */
const CRON_RUN_KIND = "swf.cron-run";

type CronReportData = {
  job: string;
  conversationId: number;
  requestId: string;
  message: string;
};

type AdmitInput = {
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

/** Fill {{NAME}} placeholders: job vars first, then NOW, SLOT, SINCE, JOB, PRECONDITION. Unknown placeholders stay as written. Built-ins take precedence over job vars using Object.hasOwn. */
export function renderJobPrompt(name: string, job: CronJob, slot: number, now: number, since: number | undefined, preconditionStdout: string): string {
  return fill(job.prompt ?? "", {
    ...job.vars,
    NOW: new Date(now).toISOString(),
    SLOT: new Date(slot).toISOString(),
    SINCE: since === undefined ? "" : new Date(since).toISOString(),
    JOB: name,
    PRECONDITION: preconditionStdout,
  });
}

type PreconditionResult = { pass: boolean; stdout: string; detail: string };
/**
 * Run a job's cron precondition in the workspace: exit 0 passes, anything else (or a 30 s timeout) skips the run.
 * stdout keeps its last `stdoutLimit` characters.
 */
export function runPrecondition(command: string, cwd: string, signal?: AbortSignal, stdoutLimit = 4000): Promise<PreconditionResult> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, signal, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout = (stdout + chunk).slice(-stdoutLimit)));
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

/** How an operation job reaches its operation: the browser path, with the factory's authority. */
type OperationCaller = (name: string, args: unknown) => Promise<unknown>;

const HEARTBEAT_MS = 60_000;

type Data = {
  lastFired: Record<string, number>;
  seen: Record<string, number>;
};
type State = ({ phase: "wait" } & Data) | ({ phase: "fire" } & Data);

function admitInput(source: Omit<AdmitInput, "requestId">): AdmitInput {
  const manual = source.manual === true;
  return {
    ...source,
    requestId: manual ? `cron:${source.job}:manual:${source.slot}` : `cron:${source.job}:${source.slot}`,
  };
}

const MAX_CRON_HISTORY = 200;

function noteRun(history: { runs: CronRun[]; streaks: Record<string, number> }, run: CronRun): void {
  const streak = run.status === "skipped" ? (history.streaks[run.job] ?? 0) + 1 : 0;
  history.runs.push(run);
  history.streaks[run.job] = streak;
  if (history.runs.length > MAX_CRON_HISTORY) {
    history.runs = history.runs.slice(-MAX_CRON_HISTORY);
  }
}

function updateRunByRequestId(history: { runs: CronRun[] }, requestId: string, patch: Partial<CronRun> & Pick<CronRun, "status">): void {
  const index = history.runs.findIndex((run) => run.requestId === requestId);
  if (index === -1) return;
  history.runs[index] = { ...history.runs[index]!, ...patch };
}

/** The message `cron_report` appended on the child. Absent when the run said nothing. */
async function childReport(tx: Tx, conversationId: ConversationId): Promise<string | undefined> {
  let cursor: Cursor | undefined;
  let scannedCount = 0;
  const maxEntriesToScan = 200;
  for (;;) {
    const scanned = await tx.scanEntries({ conversationId, order: "descending" }, 50, cursor);
    for (const entry of scanned.items) {
      scannedCount++;
      if (entry.kind !== CRON_REPORT_KIND) continue;
      const message = (entry.data as { message?: string } | undefined)?.message;
      if (typeof message === "string" && message.length > 0) return message;
    }
    if (scanned.next === undefined || scannedCount >= maxEntriesToScan) return undefined;
    cursor = scanned.next;
  }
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
export function createCronExtension(
  store: ConfigStore,
  effective: EffectiveSettings,
  workspace: string,
  callOperation: OperationCaller,
  heartbeatMs: number = HEARTBEAT_MS,
) {
  const clocks = (state: Data, all: Record<string, CronJob>) =>
    Object.fromEntries(Object.entries(all).map(([name, job]) => [name, { anchor: job.anchor ?? state.seen[name], lastFired: state.lastFired[name] }]));

  /** A one-shot (`at`) job is spent once a scheduled run succeeded: remove it. A failed, skipped or manual run leaves it, and so does a job edited since the run began. */
  const retireOneShot = (input: AdmitInput) => {
    if (input.spec.at === undefined || input.manual) return;
    if (jobs(store)?.[input.job]?.at !== input.spec.at) return;
    try {
      store.apply("cron", "delete", `jobs.${input.job}`);
    } catch (error) {
      console.error(`[cron] could not retire one-shot ${input.job}: ${(error as Error).message}`);
    }
  };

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
        if (!checked.pass) {
          await runtime.commit(async (tx) => {
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, { job: input.job, slot: input.slot, at: input.now, status: "skipped", detail: checked.detail, ...(input.manual ? { manual: true } : {}), ...(input.spec.runAs ? { runAs: input.spec.runAs } : {}) });
            // Always written: whether to show it is the browser's display preference (ui.json showCronRuns), not the server's.
            await tx.appendEntry(runtime.conversationId, {
              kind: "swf.cron-skip",
              data: { job: input.job, slot: input.slot, streak: history.streaks[input.job] ?? 1, detail: checked.detail },
            });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, context);
          return;
        }
        const operationName = input.spec.operation;
        if (operationName !== undefined) {
          // No model turn and no conversation: call the operation, then record how it went. A replay after a crash calls it again.
          let failure: string | undefined;
          try {
            await callOperation(operationName, input.spec.args ?? {});
          } catch (error) {
            failure = ((error as Error).message ?? String(error)).slice(0, 300);
          }
          await runtime.commit(async (tx) => {
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, {
              job: input.job,
              slot: input.slot,
              at: input.now,
              status: failure === undefined ? "answered" : "failed",
              ...(failure === undefined ? {} : { detail: failure }),
              requestId: input.requestId,
              ...(input.manual ? { manual: true } : {}),
            });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, context);
          if (failure === undefined) retireOneShot(input);
          return;
        }
        await runtime.commit(async (tx) => {
          const prompt = (conversationId: ConversationId) => ({
            status: "running" as const,
            checkpoint: { phase: "prompt" as const, conversationId: conversationId as number, preconditionStdout: checked.stdout },
          });
          const runAs = input.spec.runAs;
          if (runAs !== undefined) {
            const own = (await tx.doc(TeamAgents))[runAs];
            if (own !== undefined) return prompt(own);
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, { job: input.job, slot: input.slot, at: input.now, status: "error", detail: `${runAs} has no conversation`, runAs, ...(input.manual ? { manual: true } : {}) });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }
          const existing = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
          const childId = (existing?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } })).id) as ConversationId;
          if (existing === undefined) {
            await effective.configureChild(tx, childId, runtime.registry, CRON_CHILD_INSTRUCTIONS, "lead", undefined, ["cron_report"]);
          }
          return prompt(childId);
        }, context);
      },
      prompt: async (task, runtime, context) => {
        const input = task.input;
        const checkpoint = task.state.checkpoint;
        const since = input.since ?? undefined;
        const text = renderJobPrompt(input.job, input.spec, input.slot, input.now, since, checkpoint.preconditionStdout);
        const childId = checkpoint.conversationId as ConversationId;
        const handle = (await runtime.conversation(childId, context))!;
        const { job, slot, requestId, manual } = input;
        const runAs = input.spec.runAs;
        const sentRun: CronRun = {
          job,
          slot,
          at: input.now,
          status: "sent",
          conversationId: childId,
          requestId,
          ...(manual ? { manual: true } : {}),
        };
        if (runAs !== undefined) {
          await runtime.commit(async (tx) => {
            await handle.admit(tx, { type: "input", content: text, whenBusy: "followUp", requestId, entry: { kind: CRON_RUN_KIND, data: { job, requestId } } });
            const history = await tx.doc(CronHistory, runtime.conversationId);
            noteRun(history, { ...sentRun, runAs });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, context);
          retireOneShot(input);
          return;
        }
        // A known request id returns the submission already admitted, so a restart waits on the same run.
        const submission = await handle.submit({ type: "input", content: text, requestId }, context);
        await runtime.commit(async (tx) => {
          const history = await tx.doc(CronHistory, runtime.conversationId);
          if (!history.runs.some((run) => run.requestId === requestId)) noteRun(history, sentRun);
          return undefined;
        }, context);
        const settled = await submission.wait(context);
        const leadId = (await runtime.snapshot(TeamAgents, context))!.lead!;
        const root = (await runtime.conversation(leadId, context))!;
        let report: string | undefined;
        await runtime.commit(async (tx) => {
          report = await childReport(tx, childId);
          return undefined;
        }, context);
        const failed = settled.status === "unanswered";
        const reason = failed ? (settled.reason ?? "unanswered") : undefined;
        const notice = failed ? (reason === "aborted" ? undefined : `Job ${job} ended unanswered: ${reason}.`) : report;
        if (notice !== undefined) {
          const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
          const data: CronReportData = { job, conversationId: childId, requestId, message: notice };
          await root.submit(
            {
              type: "input",
              content: `[cron ${job} ${failed ? "failed" : "reported"} (${at}), no reply needed] ${notice}`,
              whenBusy: "followUp",
              requestId: `cron-report:${requestId}`,
              entry: { kind: CRON_REPORT_KIND, data },
            },
            context,
          );
        }
        await runtime.commit(async (tx) => {
          const history = await tx.doc(CronHistory, runtime.conversationId);
          const status = failed ? "failed" : report !== undefined ? "reported" : "answered";
          updateRunByRequestId(history, requestId, { status, ...(reason === undefined ? {} : { detail: reason }) });
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }, context);
        if (!failed) retireOneShot(input);
      },
    },
    // Stopping this task cancels the phase, so an in-flight row is closed here. Lead is not told.
    abort: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const history = await tx.doc(CronHistory, runtime.conversationId);
        const requestId = task.input.requestId;
        const row = history.runs.find((run) => run.requestId === requestId);
        if (row?.status === "sent") updateRunByRequestId(history, requestId, { status: "failed", detail: "aborted" });
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

  const activeJobs = () => (effective.extensionOn("cron") && effective.settings.team.paused !== true ? jobs(store) : undefined);

  const Scheduler = defineTask<Record<string, never>, State, null>({
    name: CRON_TASK,
    version: 1,
    initial: () => ({ phase: "wait", lastFired: {}, seen: {} }),
    phases: {
      wait: async (task, runtime, context) => {
        const state = task.state.checkpoint;
        const all = activeJobs();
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
        const all = activeJobs();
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
const CRON_STATUS_TOOL = "cron_status";

export function cronOperations(cron: CronService): Operation[] {
  const jobKey = str({ description: "Job name, or jobs.<name>.<field> for one field" });
  const written = (key: string, result: { value?: unknown }) => ({ ok: true, key, value: result.value });
  return [
    // Not replay-safe: a second call is an error, and a replay after the entry exists would throw.
    operation({
      name: "cron_report",
      description:
        "Tell the operator what they need to know about this scheduled run. Only callable inside an isolated cron child run (jobs without runAs). Call with what a person needs to know; if nothing needs a person, do not call it; a second call in the same run is an error.",
      args: { message: str({ minLength: 1, description: "What a person needs to know about this run" }) },
      run: async (args, caller) => {
        const { api, context } = agentTask(caller, "cron_report");
        await api.commit(async (tx) => {
          const conv = await tx.conversation(api.conversationId);
          const ownerId = conv?.owner?.taskId;
          const owner = ownerId === undefined ? undefined : await tx.task(ownerId);
          if (owner?.kind !== CRON_ADMIT_TASK) throw new Error("cron_report runs only in a scheduled run");
          if ((await childReport(tx, api.conversationId)) !== undefined) throw new Error("cron_report was already called for this run");
          await tx.appendEntry(api.conversationId, { kind: CRON_REPORT_KIND, data: { message: args.message } });
        }, context);
        return args.message;
      },
    }),
    operation({
      name: "cron_set",
      description:
        "Create or replace a cron job, or set one field. Key is the job name or jobs.<name>.<field>. Value is the job object ({ prompt or operation+args, every|at|cron, precondition?, runAs?, vars?, enabled? }) or the field value. config_describe domain cron lists fields and {{PRECONDITION}}/{{NOW}}/{{SINCE}}; a new job gets an anchor so every: intervals start from create time.",
      args: {
        key: jobKey,
        value: opt(unknown({ description: "JSON value: a job object, or a single field value when key names a field" })),
      },
      run: (args) => written(args.key, cron.apply("set", args.key, args.value)),
    }),
    operation({
      name: "cron_delete",
      destructive: true,
      description: "Delete a cron job, or one field. Key is the job name or jobs.<name>.<field>.",
      args: { key: jobKey },
      run: (args) => written(args.key, cron.apply("delete", args.key)),
    }),
    operation({
      name: "cron_run",
      description:
        "Run a cron job now (in its runAs agent's conversation, or an isolated child conversation when runAs is unset), ignoring its precondition. Manage jobs with cron_set and cron_delete.",
      args: { key: str({ description: "Job name" }) },
      run: async (args) => ({ ok: true, key: args.key, value: await cron.runNow(args.key) }),
    }),
    operation({ name: CRON_STATUS_TOOL, description: "Report the scheduler and every cron job: its schedule, when it last fired, when it is next due, and its last run.", args: {}, run: () => cron.status() }),
    operation({
      name: "cron_history",
      description: "List recent cron runs, newest first, optionally for one job.",
      args: { job: opt(str()), limit: opt(num()) },
      run: (args) => cron.history(args.job, args.limit),
    }),
  ];
}

export class CronService {
  readonly #store: ConfigStore;
  /** The reserved root conversation: the scheduler task and its history stay here when Lead's seat is swapped to another conversation. */
  readonly #root: Conversation;
  readonly #harness: Harness;
  readonly #context: Context;
  readonly #scheduler: ReturnType<typeof createCronExtension>["Scheduler"];
  readonly #admit: ReturnType<typeof createCronExtension>["Admit"];

  constructor(
    store: ConfigStore,
    home: Conversation,
    harness: Harness,
    context: Context,
    scheduler: ReturnType<typeof createCronExtension>["Scheduler"],
    admit: ReturnType<typeof createCronExtension>["Admit"],
  ) {
    this.#store = store;
    this.#root = home;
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

  /** Newest first. */
  async history(job?: string, limit?: number): Promise<CronRun[]> {
    const doc = await this.#harness.snapshot(CronHistory, this.#root.id, this.#context);
    const runs = (doc?.runs ?? []).filter((run) => job === undefined || run.job === job);
    const page = limit === undefined ? runs : runs.slice(-limit);
    return page.reverse();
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
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      jobs: Object.entries(all).map(([name, job]) => {
        const clock = { anchor: job.anchor ?? state.seen[name], lastFired: state.lastFired[name] };
        const last = history?.runs.findLast((run) => run.job === name);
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

  /** Create, replace, or delete through ConfigStore.apply — the same path as config_set / config_delete domain cron. */
  apply(op: "set" | "delete", key: string, value?: unknown): { ok: true; value?: unknown; file?: string } {
    return this.#store.apply("cron", op, key, value);
  }
}
