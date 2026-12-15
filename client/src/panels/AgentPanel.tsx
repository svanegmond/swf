import type { InboxState } from "@earendil-works/pi-durable";
import { useEffect, useState } from "react";
import { Bar } from "../bars.tsx";
import { useRun } from "../run-state.ts";
import { talkRoom, useTeamState } from "../rooms.ts";
import { store, useApp, useConv } from "../store.ts";
import { Transcript } from "../transcript/Transcript.tsx";
import { Icon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { useOwningRoot } from "../conversation-nav.ts";
import { operatorItems, useTeam } from "../team.ts";
import { DecisionCard } from "./DecisionCard.tsx";
import { RoomTag, TalkRoom } from "./TalkRoom.tsx";
import { BranchBar } from "./BranchBar.tsx";
import { RootContextBar } from "./RootContextBar.tsx";
import { failureSummary } from "./failure-summary.ts";
import { Composer } from "./Composer.tsx";
import { draftWithQueued } from "./queued-edit.ts";

const URL_PATTERN = /(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/;
const MAX_URL_PATH = 32;

function urlLabel(raw: string): string {
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path === "") return parsed.host;
    const shortPath = path.length > MAX_URL_PATH ? `${path.slice(0, MAX_URL_PATH - 1)}…` : path;
    return `${parsed.host}${shortPath}`;
  } catch {
    return raw;
  }
}

function LinkedText({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_PATTERN).map((part, index) =>
        index % 2 === 1 ? (
          <a key={index} href={part} target="_blank" rel="noreferrer">
            {urlLabel(part)}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function AgentPanel({ inputRef }: { inputRef: React.RefObject<HTMLTextAreaElement> }) {
  const app = useApp();
  const ui = useUi();
  const { conversationId: activeId, busy, failure, retry } = useRun();
  const { docs } = useConv(activeId);
  const [asideError, setAsideError] = useState("");
  const [asideBusy, setAsideBusy] = useState(false);
  const [roomBusy, setRoomBusy] = useState(false);
  const { agents, selected, operator } = useTeam();
  const team = useTeamState();
  const roomId = talkRoom(ui.room, team);
  const room = roomId === undefined ? undefined : team.rooms[roomId];
  const tag = (handle: string) => <RoomTag key={handle} handle={handle} agents={agents} operator={operator} />;
  const owning = useOwningRoot(activeId);
  const ownerHandle = owning?.handle ?? selected.handle;
  const items = operatorItems(team, ownerHandle);
  const openDecisions = items.filter((item: any) => item.decision !== undefined);
  const notes = items.length - openDecisions.length;
  const [seenError, setSeenError] = useState("");
  const flagged = team.status[ownerHandle]?.state === "needs-operator";
  useEffect(() => {
    if (notes === 0 && !flagged) return;
    store.rpc("team_seen", { agent: ownerHandle }).then(
      () => setSeenError(""),
      (error: unknown) => setSeenError(`Could not mark ${ownerHandle}'s notes as seen: ${(error as Error).message}`),
    );
  }, [notes, flagged, ownerHandle]);

  // Edit withdraws the queued message, then hands its text to the composer, selected. A withdraw that fails means the run
  // already placed it: nothing moves.
  const editQueued = (id: number, text: string) => {
    store.rpc("inbox_withdraw", { id, conv: activeId }).then(
      () => {
        const next = draftWithQueued(uiState.get().composerDraft, text);
        uiState.setComposerDraft(next.draft, { start: next.start, end: next.end });
      },
      (error: Error) => store.reportError(error.message),
    );
  };

  const inbox = !room ? (docs["pi.inbox"] as InboxState | undefined) : undefined;

  return (
    <section className="panel agent" data-panel="agent" style={{ width: ui.widths.agent }}>
      {!room && (
        <>
          <Bar name="agent" />
          <RootContextBar key={`root-context-${activeId}`} />
          <BranchBar key={`branch-${activeId}`} />
        </>
      )}
      {room && roomId !== undefined ? <TalkRoom key={roomId} id={roomId} room={room} /> : <Transcript conv={activeId} editable />}
      {!room && failure && !busy && failure.reason !== "aborted" && (
        <div className="banner" data-failure={failure.reason}>
          <Icon name="warn" />
          <div className="grow">
            <strong>Run stopped: {failure.reason}</strong>
            {failure.detail && (
              <>
                <div className="dim failure-summary"><LinkedText text={failureSummary(failure.detail)} /></div>
                <details className="small">
                  <summary>Details</summary>
                  <pre className="failure-detail">{failure.detail}</pre>
                </details>
              </>
            )}
          </div>
          <div className="banner-actions">
            <button className="btn primary" data-action="continue" onClick={() => store.continue()}>
              Retry
            </button>
            <button className="btn ghost" data-action="dismiss-failure" onClick={() => store.dismissFailure()}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {!room && retry && <div className="banner soft">retrying: {retry.error}</div>}
      {app.errors.map((error) => (
        <div className="banner" data-error key={error.id}>
          <Icon name="warn" />
          <div className="grow">{error.message}</div>
          <button className="btn ghost" data-action="dismiss-error" onClick={() => store.dismissError(error.id)}>
            Dismiss
          </button>
        </div>
      ))}
      {inbox && inbox.items.length > 0 && (
        <div className="inbox" data-field="inbox">
          <div className="bar-label">Queued ({inbox.items.length})</div>
          {inbox.items.map((item) => {
            const content =
              item.mode === "write"
                ? JSON.stringify(item.entry)
                : typeof item.content === "string"
                  ? item.content
                  : JSON.stringify(item.content);
            return (
              <div className="row inbox-item" key={item.id} data-inbox-item={item.id}>
                <span className="chip">{item.mode === "steer" ? "steer" : item.mode === "write" ? "note" : "next"}</span>
                <span className="grow small" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{content}</span>
                <span className="item-actions">
                  <button
                    className="btn sm ghost icon-btn"
                    data-inbox-interrupt={item.id}
                    title="Stop the run; every queued message is sent now, in order"
                    aria-label="Stop and send queued messages now"
                    onClick={() => store.abort(activeId)}
                  >
                    <Icon name="bolt" size={12} />
                  </button>
                  {item.mode !== "write" && typeof item.content === "string" ? (
                    <button
                      className="btn sm ghost icon-btn"
                      data-inbox-edit={item.id}
                      title="Edit: take it out of the queue and into the composer"
                      aria-label="Edit"
                      onClick={() => editQueued(item.id as number, item.content as string)}
                    >
                      <Icon name="edit" size={12} />
                    </button>
                  ) : (
                    <button
                      className="btn sm ghost icon-btn"
                      data-inbox-withdraw={item.id}
                      title="Withdraw"
                      aria-label="Withdraw"
                      onClick={() => store.rpc("inbox_withdraw", { id: item.id, conv: activeId }).catch((error: Error) => store.reportError(error.message))}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {seenError && (
        <div className="err" data-seen-error>
          {seenError}
        </div>
      )}
      {!room && openDecisions.length > 0 && (
        <div className="decision-dock" data-decision-dock>
          {openDecisions.map((item: any) => (
            <DecisionCard key={item.id} item={item} tag={tag} />
          ))}
        </div>
      )}
      <Composer
        inputRef={inputRef}
        room={room}
        roomId={roomId}
        asideBusy={asideBusy}
        setAsideBusy={setAsideBusy}
        asideError={asideError}
        setAsideError={setAsideError}
        roomBusy={roomBusy}
        setRoomBusy={setRoomBusy}
      />
    </section>
  );
}
