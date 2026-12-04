import { agentRoots, isAgentRoot, unseen, useBranchTree, useOwningRoot } from "../conversation-nav.ts";
import { useTeamState } from "../rooms.ts";
import { conversationRun } from "../run-state.ts";
import { store, useApp } from "../store.ts";
import { useTeam, waitingOn } from "../team.ts";
import { useUi } from "../uistate.ts";

export function AgentRootsStrip() {
  const app = useApp();
  const ui = useUi();
  const tree = useBranchTree();
  const owning = useOwningRoot(app.activeId);
  const { agents, selected } = useTeam();
  const { rooms } = useTeamState();
  if (!ui.agentRootsStripOpen) return null;
  const helpers = tree === undefined ? [] : agentRoots(tree, app.rootId, ui.showArchived);
  if (agents.length < 2 && helpers.length === 0) return null;
  const waiting = waitingOn(agents, rooms);
  const onHelper = owning !== undefined && isAgentRoot(owning, app.rootId);

  return (
    <div className="bar agent-roots-strip" data-agent-roots-strip="">
      {agents.map((agent) => {
        const conv = agent.conv ?? (agent.handle === "lead" ? app.rootId : undefined);
        const run = conversationRun(app, conv ?? -1);
        const decisions = waiting[agent.handle]?.decisions ?? 0;
        const stopped = waiting[agent.handle]?.stopped ?? 0;
        const current = !onHelper && selected.handle === agent.handle;
        return (
          <button
            key={agent.handle}
            type="button"
            className={`chip${current ? " active" : ""}`}
            data-root-chip={conv ?? agent.handle}
            data-roster-chip={agent.handle}
            aria-current={current ? "true" : undefined}
            onClick={() => store.selectAgent(agent.handle)}
          >
            <span className="team-dot" data-running={run.busy || undefined} style={{ color: agent.accent }} />
            <span>{agent.name}</span>
            {decisions > 0 && <span className="team-badge" data-badge="decision" title="Open decisions">!{decisions}</span>}
            {stopped > 0 && <span className="team-badge muted" data-badge="stopped" title="Stopped chain (hop limit)">paused</span>}
            {!current && conv !== undefined && unseen(app, conv) && <span className="dot" />}
          </button>
        );
      })}
      {helpers.map((root) => {
        const run = conversationRun(app, root.conversationId);
        const current = owning?.conversationId === root.conversationId;
        return (
          <button
            key={root.conversationId}
            type="button"
            className={`chip${current ? " active" : ""}${root.archived ? " dim" : ""}`}
            data-root-chip={root.conversationId}
            aria-current={current ? "true" : undefined}
            title={root.label}
            onClick={() => store.setActive(root.conversationId)}
          >
            {run.busy && <span className="dot-live" />}
            <span className="truncate">{root.label}</span>
            {!current && unseen(app, root.conversationId) && <span className="dot" />}
          </button>
        );
      })}
    </div>
  );
}