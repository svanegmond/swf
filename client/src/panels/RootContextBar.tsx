import { findBranch, owningRoot } from "../../../shared/branches.ts";
import { unseen, useBranchTree, useOwningRoot } from "../conversation-nav.ts";
import { useRun } from "../run-state.ts";
import { store, useApp } from "../store.ts";
import { Icon } from "../ui.tsx";

/** Composite back bar on a helper agent root (not on Lead, a roster member, or a branch). */
export function RootContextBar() {
  const app = useApp();
  const tree = useBranchTree();
  const owning = useOwningRoot(app.activeId);
  const run = useRun(app.activeId);
  if (tree === undefined || owning === undefined || owning.spawnParentId === undefined) return null;
  if (app.activeId === app.rootId) return null;
  if (findBranch(owning, app.activeId) !== undefined) return null;
  if (app.activeId !== owning.conversationId) return null;
  const parentId = owning.spawnParentId;
  const parentLabel = owningRoot(tree, parentId)?.label ?? "Lead";
  const anchor = owning.spawnAnchorLabel?.trim();
  return (
    <div className="bar root-context-bar" data-root-context={owning.conversationId}>
      <button
        type="button"
        className="btn sm ghost"
        data-action="back-to-spawn"
        onClick={() =>
          owning.spawnEntryId !== undefined
            ? store.focusSpawnOnLead(parentId, owning.spawnEntryId)
            : store.setActive(parentId)
        }
      >
        ‹ {parentLabel}{unseen(app, parentId) && <span className="dot" />}
      </button>
      {anchor !== undefined && anchor !== "" && (
        <span className="dim small root-context-anchor" data-spawn-anchor="">
          @{anchor}
        </span>
      )}
      <span className="page-title grow">{owning.label}</span>
      {run.busy ? (
        <span className="chip accent" data-status="busy">
          running
        </span>
      ) : run.state === "stopped" ? (
        <span className="chip" data-status="stopped">
          stopped
        </span>
      ) : null}
      <button
        type="button"
        className="btn sm ghost icon-btn"
        data-action="archive-conversation"
        title={owning.archived ? "Unarchive conversation" : "Archive conversation"}
        aria-label={owning.archived ? "Unarchive conversation" : "Archive conversation"}
        onClick={() => void store.archiveConversation(owning.conversationId, !owning.archived)}
      >
        <Icon name="inbox" size={14} />
      </button>
    </div>
  );
}