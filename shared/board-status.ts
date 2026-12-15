/**
 * The Board's status rule, in one place so the browser and a server module (sessions.mjs) cannot drift. Pure: the
 * caller reads the facts (a run in progress, a failed run, queued inputs, open decisions, a status line) and this says
 * what the row is and what it says. `unseen` (news this browser has not looked at) is the browser's alone and not here.
 */
import type { StatusLine } from "./team.ts";

/** An agent's status: what it needs from the operator first, then whether it works. */
export type SeatStatus = "needs-you" | "busy" | "failed" | "idle";
/** A helper or branch: at work, finished, or put away. */
type WorkStatus = "running" | "done" | "archived";
/** A cron job: waiting for its time, or switched off. */
type JobStatus = "scheduled" | "off";
export type BoardStatus = SeatStatus | WorkStatus | JobStatus;

/** What a conversation's run is doing. `failure` is the stopped run's reason; `queued` counts inputs waiting for the run. */
export type RunFacts = { readonly busy: boolean; readonly failure?: { readonly reason: string } | undefined; readonly queued: number };

/**
 * An agent's status and its one line. The status: a decision waiting, or a status line asking for the operator, comes
 * first, then a run in progress, then a stopped run, else idle. The line: the agent's own status line, else what the run
 * is doing, followed by the queue.
 */
export function seatStatus(run: RunFacts, decisions: number, line?: StatusLine): { status: SeatStatus; line: string } {
  const status: SeatStatus = decisions > 0 || line?.state === "needs-operator" ? "needs-you" : run.busy ? "busy" : run.failure ? "failed" : "idle";
  const doing = line ? `${line.state} · ${line.text}` : run.busy ? "working" : run.failure ? `stopped: ${run.failure.reason}` : "idle";
  return { status, line: run.queued > 0 ? `${doing} · ${run.queued} queued` : doing };
}

/** A helper or branch: put away wins over at work, which wins over finished. */
export function workStatus(busy: boolean, archived: boolean): WorkStatus {
  return archived ? "archived" : busy ? "running" : "done";
}

/** A cron job is scheduled unless it is switched off. */
export function jobStatus(enabled: boolean | undefined): JobStatus {
  return enabled === false ? "off" : "scheduled";
}
