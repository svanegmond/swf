import { useEffect, useRef, useState } from "react";
import { Floating } from "./model/floating.tsx";
import { useModelSettings } from "./model/model-settings.ts";
import { store, useApp, useTopic } from "./store.ts";
import { conversationRun } from "./run-state.ts";
import { useBranchTree } from "./conversation-nav.ts";
import { liveLine, modelLabel, runningHelpers, useTeam, waitingOn, type Agent, type TaskLike } from "./team.ts";
import { useTeamState } from "./rooms.ts";
import { Kbd } from "./ui.tsx";
import { uiState, useUi } from "./uistate.ts";

export function AgentTag({ agent }: { agent: Agent }) {
  return (
    <span className="agent-tag" data-agent-tag={agent.handle} style={{ color: agent.accent }}>
      {agent.name}
    </span>
  );
}

/** Top-left chip: the selected agent's tag and a dot per other agent, filled while it runs. Absent with no members. */
export function TeamChip() {
  const app = useApp();
  const ui = useUi();
  const { agents, selected } = useTeam();
  const { rooms } = useTeamState();
  const anchor = useRef<HTMLButtonElement>(null);
  if (agents.length < 2) return null;
  const waitingByAgent = waitingOn(agents, rooms);
  const decisions = Object.values(waitingByAgent).reduce((sum, each) => sum + each.decisions, 0);
  const stopped = Object.values(waitingByAgent).reduce((sum, each) => sum + each.stopped, 0);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="team-chip"
        data-team-chip={selected.handle}
        aria-haspopup="dialog"
        aria-expanded={ui.teamOpen}
        title="Switch agent (~)"
        onClick={() => uiState.set({ teamOpen: !ui.teamOpen })}
      >
        <AgentTag agent={selected} />
        {agents
          .filter((agent) => agent !== selected)
          .map((agent) => (
            <span key={agent.handle} className="team-dot" data-agent-dot={agent.handle} data-running={conversationRun(app, agent.conv ?? -1).busy || undefined} style={{ color: agent.accent }} />
          ))}
        {decisions > 0 && (
          <span className="team-badge" data-waiting={decisions} title="Open decisions">
            !{decisions}
          </span>
        )}
        {decisions === 0 && stopped > 0 && (
          <span className="team-badge muted" data-stopped={stopped} title="Stopped chains (hop limit)">
            paused
          </span>
        )}
      </button>
      {ui.teamOpen && anchor.current && <TeamPicker anchor={anchor.current} />}
    </>
  );
}

function useTasks(): TaskLike[] {
  const pushed = useTopic<TaskLike[]>("tasks");
  const [boot, setBoot] = useState<TaskLike[]>([]);
  useEffect(() => {
    store.rpc<TaskLike[]>("tasks_list").then(setBoot).catch(() => {});
  }, []);
  return pushed ?? boot;
}

function TeamPicker({ anchor }: { anchor: HTMLElement }) {
  const app = useApp();
  const models = useModelSettings();
  const { agents, selected } = useTeam();
  const helpers = runningHelpers(useTasks(), agents, useBranchTree()?.roots ?? []);
  const { status, rooms } = useTeamState();
  const waiting = waitingOn(agents, rooms);
  const [cursor, setCursor] = useState(agents.indexOf(selected));
  const close = () => uiState.set({ teamOpen: false });
  const pick = (agent: Agent | undefined) => {
    if (!agent) return;
    close();
    store.selectAgent(agent.handle);
  };
  const keys = useRef({ agents, cursor, pick });
  keys.current = { agents, cursor, pick };
  useEffect(() => {
    // Capture on window so the app's own keys (1-9 open pages) never see these while the picker is open.
    const onKey = (event: KeyboardEvent) => {
      const { agents, cursor, pick } = keys.current;
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) setCursor((cursor + step + agents.length) % agents.length);
      else if (event.key === "Enter") pick(agents[cursor]);
      else if (/^[1-9]$/.test(event.key)) pick(agents[Number(event.key) - 1]);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <Floating anchor={anchor} placement="below" onClose={close} className="team-picker" label="Team">
      <div role="listbox" aria-label="Agents" className="team-rows">
        {agents.map((agent, index) => {
          const run = conversationRun(app, agent.conv ?? -1);
          const { decisions, stopped } = waiting[agent.handle]!;
          return (
            <div key={agent.handle} role="option" aria-selected={index === cursor} className="team-row" data-team-row={agent.handle} onMouseEnter={() => setCursor(index)} onClick={() => pick(agent)}>
              <span className="team-row-head">
                <span className="team-dot" data-running={run.busy || undefined} style={{ color: agent.accent }} />
                <AgentTag agent={agent} />
                <Kbd>{index + 1}</Kbd>
                {decisions > 0 && <span className="team-badge" data-row-badge="decision">!decision</span>}
                {stopped > 0 && <span className="team-badge" data-row-badge="stopped">!stopped</span>}
                {models && <span className="dim small">{modelLabel(agent, models)}</span>}
              </span>
              <span className="team-row-line dim small" data-live-line>
                {liveLine(run, status[agent.handle])}
              </span>
              {(run.busy || run.queued > 0) && agent.conv !== undefined && (
                <span className="team-row-actions">
                  <button
                    type="button"
                    className="btn sm danger"
                    data-action="stop-agent"
                    onClick={(event) => {
                      event.stopPropagation();
                      store.abort(agent.conv);
                    }}
                  >
                    Stop and clear queue
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {helpers.length > 0 && (
        <div className="team-helpers" data-team-helpers>
          <div className="nav-group">HELPERS (running)</div>
          {helpers.map((helper) => (
            <div
              key={helper.conv}
              className="team-row"
              data-helper={helper.conv}
              onClick={() => {
                close();
                store.setActive(helper.conv);
              }}
            >
              <span className="team-row-head">
                <span className="team-dot" data-running style={{ color: helper.parent?.accent ?? "var(--fg-dim)" }} />
                <span className="grow small">
                  {helper.name} · helper{helper.parent ? ` of ${helper.parent.name}` : ""}
                </span>
                <button
                  type="button"
                  className="btn sm danger"
                  data-action="stop-helper"
                  onClick={(event) => {
                    event.stopPropagation();
                    store.abort(helper.conv);
                  }}
                >
                  Stop
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="team-foot">
        <button
          type="button"
          className="btn sm"
          data-action="add-member"
          onClick={() => {
            close();
            uiState.openSettings("team");
          }}
        >
          + Add member
        </button>
        <span className="dim small">↑↓ move · Enter open · 1–9 jump · Esc</span>
      </div>
    </Floating>
  );
}
