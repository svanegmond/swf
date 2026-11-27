/**
 * Agent evals: a task set for the lead agent, judged by its results in durable state.
 * An eval tests the context and scaffold an agent is given (tool descriptions, prompts, pages, cron, config and
 * subagent affordances), not coverage. A failing eval is information: its notes say which decision to revisit.
 */

/** Workspace-relative path to file text, as the files stood at one moment of a trial. */
export type Snapshot = ReadonlyMap<string, string>;

/** One transcript entry as `entries_list` returns it. */
export type Entry = { id: number; kind: string; model?: readonly unknown[]; data?: unknown };

export type Conversation = { id: number; entries: readonly Entry[] };

/** One row of `tasks_list`, the live task graph. */
export type TaskRow = { id: number; kind: string; conversationId: number; status: string; conversations: readonly number[] };

/** One `models_catalog` row, reduced to what checks price by. */
export type PricedModel = { ref: string; blendedPerM: number | null };

/** Everything a check may read. Built by the runner through the RPCs and files a client sees. */
export type EvalState = {
  workspace: string;
  /** Files after boot seeded them, before the first step. */
  start: Snapshot;
  /** Files after each step, in step order. */
  afterStep: readonly Snapshot[];
  /** Files at the end of the trial. */
  end: Snapshot;
  root: Conversation;
  /** Conversations a root tool call ran as a child (subagent_run, background_spawn). */
  children: readonly Conversation[];
  /** `tasks_list` at the end of the trial. */
  liveTasks: readonly TaskRow[];
  /** Tool names the root agent is offered at the end (`agent_get`). */
  rootTools: readonly string[];
  catalog: readonly PricedModel[];
  /** `factory_status` problems by configuration domain at the end. */
  problems: Readonly<Record<string, unknown>>;
  /** Values operator steps recorded for checks, such as the line a human typed. */
  marks: Readonly<Record<string, string>>;
  /** The chat messages sent, in order. */
  said: readonly string[];
};

/**
 * pass and fail judge the agent. human prints evidence a person must read: a check that cannot be decided from state
 * says so instead of passing silently.
 */
export type Verdict = { kind: "pass"; detail?: string } | { kind: "fail"; detail: string } | { kind: "human"; detail: string };

export type Check = { name: string; run(state: EvalState): Verdict };

export type OperatorContext = {
  workspace: string;
  /** The workspace files now. */
  files(): Snapshot;
  /** The files when the trial started, after boot. */
  start: Snapshot;
  rpc<T = unknown>(method: string, params?: unknown): Promise<T>;
  mark(key: string, value: string): void;
};

/**
 * A chat message to the lead agent, or something the operator does between messages through the same RPC the UI uses.
 * An operator step that cannot act (the page it edits does not exist) marks why and returns: the checks then fail.
 */
export type Step = { say: string } | { operator: string; act(context: OperatorContext): Promise<void> };

export type Setup = {
  /** Files written into the workspace before boot. */
  files?: Record<string, string>;
  /** Commit the seeded workspace as a git repository before boot. */
  git?: boolean;
  /** Settings the trial starts with, from the runner's base. Never the model: the runner owns that. */
  settings?(base: Record<string, any>): Record<string, any>;
  /** A precondition of the machine; throw to stop the trial as a run error, naming what to fix. */
  precheck?(): Promise<void>;
};

export type EvalTask = {
  name: string;
  /** One line: what the operator wants. */
  goal: string;
  setup?: Setup;
  steps: readonly Step[];
  checks: readonly Check[];
  /** What a failure usually means, and what to change: a tool description, context text, or an affordance. */
  notes: string;
};
