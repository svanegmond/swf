import type { Report, ReportTask } from "@earendil-works/pi-durable";

const DEFAULT_CAP = 100;

export type RecentReport = {
  at: number;
  kind: Report["kind"];
  message: string;
  taskId?: number;
  taskKind?: string;
  conversationId?: number;
  extension?: string;
  reason?: string;
  callback?: string;
  restarts?: number;
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function taskFields(task: ReportTask | undefined): Pick<RecentReport, "taskId" | "taskKind" | "conversationId"> {
  if (!task) return {};
  return { taskId: task.id as number, taskKind: task.kind, conversationId: task.conversationId as number };
}

/** Compact, JSON-safe row for one pi-durable `onReport` event. */
export function summarizeReport(report: Report, at = Date.now()): RecentReport {
  const base: RecentReport = {
    at,
    kind: report.kind,
    message: errorMessage(report.error),
  };
  switch (report.kind) {
    case "storage_failed":
    case "listener_error":
      return base;
    case "task_faulted":
      return { ...base, ...taskFields(report.task), extension: report.extension, reason: report.reason };
    case "task_interrupted":
      return {
        ...base,
        ...taskFields(report.task),
        extension: report.extension,
        reason: report.reason,
        restarts: report.restarts,
      };
    case "migration_failed":
    case "task_error":
      return { ...base, ...taskFields(report.task), extension: report.extension };
    case "task_outdated":
      return { ...base, ...taskFields(report.task), extension: report.extension, reason: report.reason };
    case "extension_error":
      return {
        ...base,
        ...taskFields(report.task),
        extension: report.extension,
        ...(report.conversationId !== undefined ? { conversationId: report.conversationId as number } : {}),
      };
    case "host_error":
      return { ...base, ...taskFields(report.task), callback: report.callback };
    default: {
      const _exhaustive: never = report;
      return _exhaustive;
    }
  }
}

/** Bounded in-memory ring of recent harness faults for `factory_status`. */
export class RecentReports {
  readonly #cap: number;
  readonly #items: RecentReport[] = [];

  constructor(cap = DEFAULT_CAP) {
    if (!Number.isInteger(cap) || cap < 1) throw new Error(`recentReports cap must be a positive integer, got ${cap}`);
    this.#cap = cap;
  }

  get cap(): number {
    return this.#cap;
  }

  push(report: Report, at = Date.now()): RecentReport {
    const row = summarizeReport(report, at);
    this.#items.push(row);
    if (this.#items.length > this.#cap) this.#items.splice(0, this.#items.length - this.#cap);
    return row;
  }

  /** Newest last; a copy so callers cannot mutate the ring. */
  list(): RecentReport[] {
    return this.#items.slice();
  }
}
