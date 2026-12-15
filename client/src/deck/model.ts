import type { BranchNode, BranchTree, RootNode } from "../../../shared/branches.ts";
import type { CronStatusJob } from "../../../shared/protocol.ts";
import { jobStatus, seatStatus, workStatus, type BoardStatus } from "../../../shared/board-status.ts";
import type { StatusLine } from "../../../shared/team.ts";
import type { ConversationRun } from "../run-state.ts";
import type { Agent, TaskLike } from "../team.ts";

type BoardKind = "agent" | "helper" | "branch" | "aside" | "cron";
export type BoardRow = {
  readonly key: string;
  readonly kind: BoardKind;
  readonly who: string;
  /** The agent the row is, or the agent it works for. */
  readonly agent: Agent | undefined;
  readonly owner: Agent | undefined;
  readonly conv: number | undefined;
  readonly status: BoardStatus;
  readonly doing: string;
  /** When the row last changed state: a status line, or a cron run. */
  readonly at: number | undefined;
  /** When a cron job fires next. */
  readonly next: number | undefined;
  /** Finished rows fade, and hide unless the Board shows finished work. */
  readonly finished: boolean;
  readonly archived: boolean;
  readonly unseen: boolean;
};

export type BoardInput = {
  readonly agents: readonly Agent[];
  readonly tree: BranchTree | undefined;
  readonly rootId: number;
  readonly tasks: readonly TaskLike[];
  readonly status: Readonly<Record<string, StatusLine>>;
  readonly decisions: Readonly<Record<string, number>>;
  readonly cron: readonly CronStatusJob[] | undefined;
  readonly run: (conv: number) => Pick<ConversationRun, "busy" | "failure" | "queued">;
  readonly unseen: (conv: number) => boolean;
  /** Show finished helpers and branches, not only the live ones and those with news. */
  readonly showFinished: boolean;
  /** The newest assistant line of a helper or branch, once read: what it is doing, or how it answered. */
  readonly latest?: Readonly<Record<number, string>>;
};

/** What a helper or branch row says it does: its newest line (an answer, once finished), else the prompt it began from. */
function doingOf(latest: string | undefined, finished: boolean, fallback: string): string {
  if (latest === undefined || latest === "") return fallback;
  return finished ? `answered: ${latest}` : latest;
}

const convOf = (agent: Agent, rootId: number) => agent.conv ?? (agent.handle === "lead" ? rootId : undefined);

/**
 * The Board: every agent, then the helpers and branches at work, then the cron jobs. Finished helpers and branches
 * show when they hold news you have not seen, or when the Board shows finished work; archived ones come with the tree
 * only when it was fetched with archived roots.
 */
export function boardRows(input: BoardInput): BoardRow[] {
  const { agents, tree, rootId, tasks, status, decisions, run, unseen, showFinished } = input;
  const working = new Set(tasks.flatMap((task) => [task.conversationId, ...task.conversations]));
  const agentAt = (conv: number | undefined) => agents.find((agent) => convOf(agent, rootId) === conv);
  const rows: BoardRow[] = agents.map((agent) => {
    const conv = convOf(agent, rootId);
    const state = conv === undefined ? { busy: false, failure: undefined, queued: 0 } : run(conv);
    const { status: seat, line } = seatStatus(state, decisions[agent.handle] ?? 0, status[agent.handle]);
    return {
      key: `agent:${agent.handle}`,
      kind: "agent",
      who: agent.name,
      agent,
      owner: undefined,
      conv,
      status: seat,
      doing: line,
      at: status[agent.handle]?.at,
      next: undefined,
      finished: false,
      archived: false,
      unseen: conv !== undefined && unseen(conv),
    };
  });
  const keep = (row: BoardRow) => !row.finished || row.unseen || row.archived || showFinished;
  const branches = (node: RootNode | BranchNode, owner: Agent | undefined): BoardRow[] =>
    node.children.flatMap((child) => {
      const busy = run(child.conversationId).busy || working.has(child.conversationId);
      const archived = child.archived === true;
      const row: BoardRow = {
        key: `conv:${child.conversationId}`,
        kind: child.kind === "aside" ? "aside" : "branch",
        who: child.label,
        agent: undefined,
        owner,
        conv: child.conversationId,
        status: workStatus(busy, archived),
        doing: doingOf(input.latest?.[child.conversationId], !busy, child.anchorLabel),
        at: undefined,
        next: undefined,
        finished: !busy,
        archived,
        unseen: unseen(child.conversationId),
      };
      return [...(keep(row) ? [row] : []), ...branches(child, owner)];
    });
  for (const root of tree?.roots ?? []) {
    const member = agents.find((agent) => convOf(agent, rootId) === root.conversationId);
    if (member) {
      rows.push(...branches(root, member));
      continue;
    }
    if (root.spawnParentId === undefined) continue;
    const owner = agentAt(root.spawnParentId);
    const busy = working.has(root.conversationId) || run(root.conversationId).busy;
    const archived = root.archived === true;
    const row: BoardRow = {
      key: `conv:${root.conversationId}`,
      kind: "helper",
      who: root.label,
      agent: undefined,
      owner,
      conv: root.conversationId,
      status: workStatus(busy, archived),
      doing: doingOf(input.latest?.[root.conversationId], !busy, root.spawnAnchorLabel ?? ""),
      at: undefined,
      next: undefined,
      finished: !busy,
      archived,
      unseen: unseen(root.conversationId),
    };
    if (keep(row)) rows.push(row);
    rows.push(...branches(root, owner));
  }
  for (const job of input.cron ?? []) {
    const owner = job.runAs === undefined ? undefined : agents.find((agent) => agent.handle === job.runAs);
    const last = job.lastRun ?? undefined;
    rows.push({
      key: `cron:${job.name}`,
      kind: "cron",
      who: job.name,
      agent: undefined,
      owner,
      conv: last?.conversationId,
      status: jobStatus(job.enabled),
      doing: last ? [last.status, last.detail].filter(Boolean).join(": ") : "not run yet",
      at: last?.at,
      next: job.enabled === false ? undefined : (job.nextAt ?? undefined),
      finished: false,
      archived: false,
      unseen: false,
    });
  }
  // live work first among the helpers and branches; agents and cron keep their places
  const order = (row: BoardRow) => (row.kind === "agent" ? 0 : row.kind === "cron" ? 3 : row.finished ? 2 : 1);
  return rows.map((row, index) => ({ row, index })).sort((a, b) => order(a.row) - order(b.row) || a.index - b.index).map(({ row }) => row);
}

/** The collapsed Deck's one line: what needs you, what works, and when cron fires next. */
export function deckSummary(rows: readonly BoardRow[], now: number): string {
  const needs = rows.filter((row) => row.status === "needs-you").length;
  const busy = rows.filter((row) => row.kind === "agent" && row.status === "busy").length;
  const helpers = rows.filter((row) => row.kind === "helper" && row.status === "running").length;
  const branches = rows.filter((row) => (row.kind === "branch" || row.kind === "aside") && row.status === "running").length;
  const next = rows.flatMap((row) => (row.next === undefined ? [] : [row.next])).sort((a, b) => a - b)[0];
  const parts = [
    needs > 0 ? `${needs} need${needs === 1 ? "s" : ""} you` : "",
    `${busy} busy`,
    helpers > 0 ? `${helpers} helper${helpers === 1 ? "" : "s"} running` : "",
    branches > 0 ? `${branches} branch${branches === 1 ? "" : "es"} running` : "",
    next === undefined ? "" : next <= now ? "cron due" : `next cron ${until(next, now)}`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** "in 12m", "in 3h": how long until a future time. */
export function until(at: number, now: number): string {
  const minutes = Math.max(1, Math.round((at - now) / 60_000));
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}
