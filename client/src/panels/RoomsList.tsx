import { useEffect, useState } from "react";
import { isSelectedView } from "../focus/model.ts";
import type { RoomRecord } from "../../../shared/team.ts";
import { listRooms, openRoom, ROOM_VIEW_ID, stoppedChains, useTeamState, waitingDecisions, type RoomFilter } from "../rooms.ts";
import { useApp } from "../store.ts";
import { useTeam } from "../team.ts";
import { AgentTag } from "../TeamPicker.tsx";
import { ago } from "../ui.tsx";
import { useUi } from "../uistate.ts";

const FILTERS: { id: RoomFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "waiting", label: "Waiting on you" },
];

/** Lead's list: every room, newest activity first, with its latest post and participants. */
export function RoomsList() {
  const app = useApp();
  const ui = useUi();
  const { rooms } = useTeamState();
  const { agents, operator } = useTeam();
  const [filter, setFilter] = useState<RoomFilter>("all");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const last = (room: RoomRecord) => room.activity?.latest;
  const name = (handle: string) => (handle === "operator" ? operator : (agents.find((agent) => agent.handle === handle)?.name ?? handle));
  const decide = (room: RoomRecord) => waitingDecisions(room).length > 0;
  const stopped = (room: RoomRecord) => stoppedChains(room).length > 0;
  const waiting = (room: RoomRecord) => decide(room) || stopped(room);
  const activeAt = (room: RoomRecord) => last(room)?.at ?? room.created;
  const rows = listRooms(rooms, filter, activeAt, waiting);
  const count = (id: RoomFilter) => listRooms(rooms, id, () => 0, waiting).length;
  return (
    <div className="list-body" data-rooms-list>
      <div className="room-filters">
        {FILTERS.map(({ id, label }) => (
          <button key={id} type="button" className={`room-filter${filter === id ? " active" : ""}`} data-room-filter={id} onClick={() => setFilter(id)}>
            {label} <span className="dim">{count(id)}</span>
          </button>
        ))}
      </div>
      {rows.length === 0 && <div className="empty">{filter === "waiting" ? "Nothing waits on you." : `No ${filter === "all" ? "" : `${filter} `}rooms.`}</div>}
      {rows.map(([id, room]) => {
        const post = last(room);
        return (
          <button
            key={id}
            type="button"
            className={`page-row room-row${ui.room === id && isSelectedView(app.selection, ROOM_VIEW_ID) ? " active" : ""}`}
            data-room-row={id}
            data-open={room.open}
            onClick={() => openRoom(id)}
          >
            <span className="top">
              <span className="page-title">{room.title}</span>
              {!room.open && <span className="page-meta">closed</span>}
              {decide(room) && <span className="page-meta" data-room-waiting>Decide</span>}
              {stopped(room) && <span className="page-meta" data-room-waiting="stopped">Stopped</span>}
              <span className="page-meta" data-room-age>{ago(activeAt(room), now)}</span>
            </span>
            {room.open && post && <span className="room-last small dim">{name(post.author)}: {post.text}</span>}
            {!room.open && room.summary && <span className="room-last small dim">{room.summary}</span>}
            <span className="room-tags">
              {room.participants.map((handle) => {
                const agent = agents.find((each) => each.handle === handle);
                return agent && <AgentTag key={handle} agent={agent} />;
              })}
            </span>
          </button>
        );
      })}
    </div>
  );
}
