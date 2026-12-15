import type { ReactNode } from "react";
import { AgentTag } from "../AgentTag.tsx";
import { agentRoots, findBranchInTree, useBranchTree } from "../conversation-nav.ts";
import { useNarrow } from "../layout.ts";
import { store, useApp } from "../store.ts";
import { ago, Icon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { BoardFooter } from "./BoardFooter.tsx";
import type { BoardStatus } from "../../../shared/board-status.ts";
import { until, type BoardRow } from "./model.ts";

const STATUS_LABEL: Record<BoardStatus, string> = {
  "needs-you": "needs you",
  busy: "busy",
  failed: "stopped",
  idle: "idle",
  running: "running",
  done: "done",
  archived: "archived",
  scheduled: "scheduled",
  off: "off",
};

/** Opens what a row names: the agent or conversation in Talk, or the Cron tab for a job that has not run in one. */
function openRow(row: BoardRow, narrow: boolean) {
  if (row.kind === "agent" && row.agent) store.selectAgent(row.agent.handle);
  else if (row.conv !== undefined) store.setActive(row.conv);
  else if (row.kind === "cron") return uiState.openDeck("cron");
  if (narrow) {
    uiState.setDeck({ open: false });
    uiState.setNarrowPanel("agent");
  }
}

function Who({ row }: { row: BoardRow }): ReactNode {
  if (row.agent) return <AgentTag agent={row.agent} />;
  return <span className="board-who-label">{row.who}</span>;
}

type BoardProps = {
  rows: readonly BoardRow[];
  contexts: Readonly<Record<number, { percent: number | null }>>;
  spends: Readonly<Record<number, number>>;
  activeId: number;
  hasArchived: boolean;
  now: number;
};

/** Every conversation at work, with the finished and archived ones a toggle away: who, for whom, its state and what it does. */
export function Board({ rows, contexts, spends, activeId, hasArchived, now }: BoardProps) {
  const ui = useUi();
  const narrow = useNarrow();
  const app = useApp();
  const tree = useBranchTree();
  const hiddenFinished = !ui.showFinished;
  // hiding archived work while one of its conversations is open moves Talk to what owns it
  const leaveArchived = () => {
    const located = tree && findBranchInTree(tree, activeId);
    if (located && (located.branch.archived === true || located.root.archived === true)) {
      store.setActive(located.root.archived ? (located.root.spawnParentId ?? app.rootId) : located.source.conversationId);
      return;
    }
    const root = tree && agentRoots(tree, app.rootId, true).find((item) => item.conversationId === activeId);
    if (root?.archived) store.setActive(root.spawnParentId ?? app.rootId);
  };
  return (
    <div className="deck-view board" data-view="board">
      <table className="board-table" data-board>
        <thead>
          <tr>
            <th>Who</th>
            <th />
            <th className="board-for">For</th>
            <th>Status</th>
            <th className="num">Ctx</th>
            <th className="num">Today</th>
            <th className="board-doing">Doing</th>
            <th className="num">When</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const percent = row.conv === undefined ? undefined : contexts[row.conv]?.percent;
            const spend = row.conv === undefined ? undefined : spends[row.conv];
            const current = row.conv !== undefined && row.conv === activeId;
            const archivable = row.kind !== "agent" && row.kind !== "cron" && row.conv !== undefined;
            return (
              <tr
                key={row.key}
                className={`board-row${row.finished || row.archived ? " fade" : ""}${current ? " active" : ""}`}
                data-board-row={row.key}
                data-kind={row.kind}
                data-status={row.status}
                aria-current={current ? "true" : undefined}
                tabIndex={0}
                onClick={() => openRow(row, narrow)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openRow(row, narrow);
                  }
                }}
              >
                <td className="board-who">
                  <Who row={row} />
                  {row.unseen && !current && <span className="dot" data-unread={row.key} />}
                </td>
                <td>
                  <span className="board-kind">{row.kind}</span>
                </td>
                <td className="board-for">{row.owner ? <AgentTag agent={row.owner} /> : <span className="dim">—</span>}</td>
                <td>
                  <span className="board-status" data-status={row.status}>
                    {row.status === "busy" || row.status === "running" ? <span className="dot-live" /> : null}
                    {STATUS_LABEL[row.status]}
                  </span>
                </td>
                <td className="num dim">{percent === undefined || percent === null ? "" : `${Math.round(percent)}%`}</td>
                <td className="num dim">{spend === undefined ? "" : `$${spend.toFixed(2)}`}</td>
                <td className="board-doing" title={row.doing}>
                  {row.doing}
                </td>
                <td className="num dim">
                  {row.next !== undefined ? `next ${until(row.next, now)}` : row.at !== undefined ? ago(row.at, now) : ""}
                </td>
                <td className="board-actions">
                  {archivable && (
                    <button
                      type="button"
                      className="btn sm ghost icon-btn"
                      data-action={row.archived ? "unarchive-conversation" : "archive-conversation"}
                      data-archive-target={row.conv}
                      title={row.archived ? "Unarchive" : "Archive"}
                      aria-label={`${row.archived ? "Unarchive" : "Archive"} ${row.who}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void store.archiveConversation(row.conv!, !row.archived);
                      }}
                    >
                      <Icon name={row.archived ? "refresh" : "inbox"} size={13} />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="board-foot row">
        <label className="row small dim" style={{ gap: 6 }}>
          <input type="checkbox" data-action="show-finished" checked={!hiddenFinished} onChange={(event) => uiState.setShowFinished(event.target.checked)} />
          Show finished
        </label>
        {(hasArchived || ui.showArchived) && (
          <label className="row small dim" style={{ gap: 6 }}>
            <input
              type="checkbox"
              data-action="show-archived"
              checked={ui.showArchived}
              onChange={(event) => {
                uiState.setShowArchived(event.target.checked);
                void store.refreshBranches();
                if (!event.target.checked) leaveArchived();
              }}
            />
            Show archived
          </label>
        )}
        <BoardFooter />
      </div>
    </div>
  );
}
