import { useEffect, useMemo } from "react";
import type { BranchNode, RootNode } from "../../../../shared/branches.ts";
import { agentRoots, findBranchInTree, unseen, useBranchTree } from "../../conversation-nav.ts";
import { conversationRun } from "../../run-state.ts";
import { defineView } from "../../focus/model.ts";
import { store, useApp } from "../../store.ts";
import { Icon } from "../../ui.tsx";
import { uiState, useUi } from "../../uistate.ts";

function ConversationGraphNodes({
  node,
  activeId,
  depth,
  onSelect,
}: {
  node: RootNode | BranchNode;
  activeId: number;
  depth: number;
  onSelect: (conversationId: number) => void;
}) {
  const app = useApp();
  const current = node.conversationId === activeId;
  const run = conversationRun(app, node.conversationId);
  const archivable = node.kind !== "root" || node.spawnParentId !== undefined;
  return (
    <li className="task-item" style={depth === 0 ? undefined : { paddingLeft: 14 }}>
      <div className="row" style={{ gap: 2 }}>
        <button
          type="button"
          className={`nav-item grow${current ? " active" : ""}${node.archived ? " dim" : ""}`}
          data-conversation={node.conversationId}
          data-kind={node.kind}
          data-depth={depth}
          aria-current={current ? "true" : undefined}
          onClick={() => onSelect(node.conversationId)}
        >
          {run.busy && <span className="dot-live" />}
          <span className="label page-title">{node.label}</span>
          {node.kind !== "root" && <span className="dim small">{node.kind}</span>}
          {!current && unseen(app, node.conversationId) && <span className="dot" />}
        </button>
        {archivable && (
          <button
            type="button"
            className="btn sm ghost icon-btn"
            data-action={node.archived ? "unarchive-conversation" : "archive-conversation"}
            data-archive-target={node.conversationId}
            title={node.archived ? "Unarchive" : "Archive"}
            aria-label={`${node.archived ? "Unarchive" : "Archive"} ${node.label}`}
            onClick={() => void store.archiveConversation(node.conversationId, !node.archived)}
          >
            <Icon name={node.archived ? "refresh" : "inbox"} size={13} />
          </button>
        )}
      </div>
      {node.children.length > 0 && (
        <ul className="task-list" data-children={node.conversationId}>
          {node.children.map((child) => (
            <ConversationGraphNodes key={child.conversationId} node={child} activeId={activeId} depth={depth + 1} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

function AgentsGroup({ roots, activeId, expanded, attention, onSelect, onToggle }: {
  roots: readonly RootNode[];
  activeId: number;
  expanded: boolean;
  attention: boolean;
  onSelect: (conversationId: number) => void;
  onToggle: () => void;
}) {
  if (roots.length === 0) return null;
  return (
    <li className="task-item" data-agents-group="">
      <button type="button" className="nav-item group-head" data-agents-toggle="" aria-expanded={expanded} onClick={onToggle}>
        <span className="label">Agents</span>
        {!expanded && attention && <span className="dot-live" />}
        <span className="dim small">{roots.length}</span>
      </button>
      {expanded && (
        <ul className="task-list" data-agent-roots="">
          {roots.map((root) => (
            <ConversationGraphNodes key={root.conversationId} node={root} activeId={activeId} depth={0} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ConversationGraphView() {
  const app = useApp();
  const ui = useUi();
  const activeId = app.activeId;
  const tree = useBranchTree();
  const lead = tree?.roots[0];

  const memberRoots = useMemo(
    () =>
      tree === undefined || lead === undefined
        ? []
        : tree.roots.filter(
            (root) =>
              root.conversationId !== lead.conversationId &&
              (root.handle !== undefined || (root.spawnParentId === undefined && root.children.length > 0)),
          ),
    [tree, lead],
  );

  const visibleAgents = useMemo(
    () => (tree === undefined ? [] : agentRoots(tree, app.rootId, ui.showArchived)),
    [tree, app.rootId, ui.showArchived],
  );

  const agentsAttention = useMemo(() => {
    if (visibleAgents.length === 0) return false;
    return visibleAgents.some((root) => {
      const run = conversationRun(app, root.conversationId);
      return run.busy || unseen(app, root.conversationId);
    });
  }, [app, visibleAgents]);

  const agentsExpanded = !ui.agentsGroupCollapsed || agentsAttention;

  useEffect(() => {
    if (lead === undefined) return;
    document.querySelector(`[data-view="conversation-graph"] [data-conversation="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId, lead]);

  const hasArchived = tree?.hasArchived === true;

  return (
    <div className="focus-inner" data-view="conversation-graph">
      {lead === undefined ? (
        <div className="empty">Loading conversations</div>
      ) : (
        <ul className="task-list" data-conversation-graph>
          <ConversationGraphNodes node={lead} activeId={activeId || lead.conversationId} depth={0} onSelect={(conversationId) => store.setActive(conversationId)} />
          {memberRoots.map((root) => (
            <ConversationGraphNodes key={root.conversationId} node={root} activeId={activeId} depth={0} onSelect={(conversationId) => store.setActive(conversationId)} />
          ))}
          <AgentsGroup
            roots={visibleAgents}
            activeId={activeId}
            expanded={agentsExpanded}
            attention={agentsAttention}
            onSelect={(conversationId) => store.setActive(conversationId)}
            onToggle={() => uiState.setAgentsGroupCollapsed(agentsExpanded && !agentsAttention)}
          />
          {hasArchived && !ui.showArchived && (
            <li className="task-item">
              <button
                type="button"
                className="nav-item dim"
                data-action="show-archived"
                onClick={() => {
                  uiState.setShowArchived(true);
                  void store.refreshBranches();
                }}
              >
                Show archived…
              </button>
            </li>
          )}
          {ui.showArchived && hasArchived && (
            <li className="task-item">
              <button
                type="button"
                className="nav-item dim"
                data-action="hide-archived"
                onClick={() => {
                  uiState.setShowArchived(false);
                  void store.refreshBranches();
                  const located = tree && findBranchInTree(tree, activeId);
                  const onArchivedBranch = located?.branch.archived === true || located?.root.archived === true;
                  const activeIsArchivedRoot = visibleAgents.find((root) => root.conversationId === activeId)?.archived;
                  if (onArchivedBranch) store.setActive(located!.root.archived ? (located!.root.spawnParentId ?? app.rootId) : located!.source.conversationId);
                  else if (activeIsArchivedRoot) {
                    const root = visibleAgents.find((item) => item.conversationId === activeId);
                    store.setActive(root?.spawnParentId ?? app.rootId);
                  }
                }}
              >
                Hide archived
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export const CONVERSATION_GRAPH_VIEW = defineView({
  id: "conversation-graph",
  castLabel: "Conversations",
  title: "Conversations",
  Component: ConversationGraphView,
});