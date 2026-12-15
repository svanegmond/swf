import { useEffect, useState } from "react";
import { seatStatus } from "../../../shared/board-status.ts";
import type { RoomRecord, TeamState } from "../../../shared/team.ts";
import { useBranchTree } from "../conversation-nav.ts";
import { useTeamState } from "../rooms.ts";
import { conversationRun, type ConversationRun } from "../run-state.ts";
import { store, useApp } from "../store.ts";
import { runningHelpers, useTasks, useTeam, waitingOn, type Agent } from "../team.ts";
import { ago } from "../ui.tsx";
import { useContexts, useSpendsToday } from "../usage.ts";

/**
 * The team as the far-left rail. One button per seat: monogram in its accent, ring while its run is busy, dimmed idle, a
 * context bar, and a badge: red when the seat needs you (its decisions and notes, or ! for a needs-operator status alone), else helpers running.
 * Hover shows mechanical facts only. Opening the seat calls team_seen, which drops a needs-operator status to waiting.
 */

/** Whom a seat waits on: an open room whose newest post is the seat's and mentions someone (no reply since). */
function waitsOn(handle: string, team: TeamState): { who: string; room: RoomRecord; at: number }[] {
  return Object.values(team.rooms)
    .filter((room) => room.open && room.activity?.latest.author === handle)
    .flatMap((room) => room.activity!.latest.mentions.filter((who) => who !== handle).map((who) => ({ who, room, at: room.activity!.latest.at })));
}

const short = (ms: number, now: number) => ago(ms, now).replace(" ago", "").replace("just now", "<1 min");
const STALE_MS = 30 * 60_000;

export function TeamRail() {
  const app = useApp();
  const team = useTeamState();
  const tasks = useTasks();
  const tree = useBranchTree();
  const { agents, selected } = useTeam();
  const [now, setNow] = useState(Date.now());
  const [hover, setHover] = useState<{ handle: string; top: number } | undefined>();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const convOf = (agent: Agent) => agent.conv ?? (agent.handle === "lead" ? app.rootId : undefined);
  const convs = agents.map(convOf).filter((conv): conv is number => conv !== undefined);
  const runs = convs.map((conv) => (conversationRun(app, conv).busy ? 1 : 0)).join("");
  const contexts = useContexts(convs, runs);
  const spends = useSpendsToday(convs, runs);
  const waiting = waitingOn(agents, team);
  const helpers = runningHelpers(tasks, agents, tree?.roots ?? []);
  const seats = agents.map((agent) => {
    const conv = convOf(agent);
    const run = conversationRun(app, conv ?? -1);
    const wait = waiting[agent.handle] ?? { decisions: 0, notes: 0 };
    const { status } = seatStatus(run, wait.decisions, team.status[agent.handle]);
    const percent = conv === undefined ? null : (contexts[conv]?.percent ?? null);
    return { agent, conv, run, wait, status, percent, helpers: helpers.filter((helper) => helper.parent?.handle === agent.handle) };
  });
  const shown = hover && seats.find((seat) => seat.agent.handle === hover.handle);
  return (
    <div className="team-rail" role="group" aria-label="Team" onMouseLeave={() => setHover(undefined)}>
      {seats.map(({ agent, status, percent, helpers: own, wait }) => {
        const asks = wait.decisions + wait.notes;
        const badge = status === "needs-you" ? (asks > 0 ? String(asks) : "!") : own.length > 0 ? String(own.length) : null;
        return (
          <button
            key={agent.handle}
            type="button"
            className="rail-seat"
            data-rail-seat={agent.handle}
            data-status={status}
            aria-pressed={agent.handle === selected.handle}
            aria-label={`${agent.name}, ${status}`}
            style={{ ["--agent" as string]: agent.accent }}
            onClick={() => store.selectAgent(agent.handle)}
            onMouseEnter={(event) => setHover({ handle: agent.handle, top: event.currentTarget.getBoundingClientRect().top })}
            onFocus={(event) => setHover({ handle: agent.handle, top: event.currentTarget.getBoundingClientRect().top })}
            onBlur={() => setHover(undefined)}
          >
            <span className="rail-mono">{agent.name.slice(0, 2)}</span>
            <span className="rail-name">{agent.name}</span>
            {percent !== null ? (
              <span className="rail-ctx" data-hot={percent > 75 || undefined}>
                <span style={{ width: `${Math.min(100, percent)}%` }} />
              </span>
            ) : null}
            {badge !== null ? <span className="rail-badge" data-red={status === "needs-you" || undefined}>{badge}</span> : null}
          </button>
        );
      })}
      {shown ? <RailPreview seat={shown} top={hover!.top} now={now} team={team} spend={shown.conv === undefined ? undefined : spends[shown.conv]} agents={agents} /> : null}
    </div>
  );
}

type Seat = {
  agent: Agent;
  run: ConversationRun;
  wait: { decisions: number; notes: number };
  status: string;
  percent: number | null;
  helpers: { name: string }[];
};

function RailPreview({ seat, top, now, team, spend, agents }: { seat: Seat; top: number; now: number; team: TeamState; spend: number | undefined; agents: Agent[] }) {
  const { agent, run, wait, helpers } = seat;
  const nameOf = (handle: string) => (handle === "operator" ? "you" : (agents.find((other) => other.handle === handle)?.name ?? handle));
  const state = run.failure ? `stopped: ${run.failure.reason}` : run.busy ? run.state : "idle";
  const line = team.status[agent.handle];
  const waits = waitsOn(agent.handle, team);
  const rows: [string, string, string?][] = [
    ["run", state],
    ["helpers", helpers.length === 0 ? "none" : helpers.map((helper) => helper.name).join(", ")],
    ["queue", run.queued === 0 ? "empty" : `${run.queued} waiting`],
    ["context", seat.percent === null ? "unknown" : `${Math.round(seat.percent)}%`, seat.percent !== null && seat.percent > 75 ? "hot" : undefined],
    ["spend today", spend === undefined ? "unknown" : `$${spend.toFixed(2)}`],
  ];
  if (wait.decisions + wait.notes > 0) rows.push(["needs you", [wait.decisions ? `${wait.decisions} decision${wait.decisions > 1 ? "s" : ""}` : "", wait.notes ? `${wait.notes} note${wait.notes > 1 ? "s" : ""}` : ""].filter(Boolean).join(", "), "red"]);
  for (const item of waits) rows.push([`waiting on ${nameOf(item.who)}`, `${item.room.title} · ${short(item.at, now)}`]);
  const stale = line !== undefined && now - line.at > STALE_MS;
  return (
    <div className="rail-preview" style={{ top: Math.max(8, top - 4), ["--agent" as string]: agent.accent }} role="tooltip" data-rail-preview={agent.handle}>
      <div className="rail-preview-head">
        <b>{agent.name}</b> <span className="dim">{agent.role}</span>
      </div>
      <dl>
        {rows.map(([key, value, tone]) => (
          <div key={key} data-tone={tone}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {line ? (
        <div className="rail-preview-said" data-stale={stale || undefined}>
          says ({short(line.at, now)} ago{stale ? ", stale" : ""}): {line.state} · {line.text}
        </div>
      ) : null}
    </div>
  );
}
