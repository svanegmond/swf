import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { addressees, type PostData, type RoomRecord } from "../../../shared/team.ts";
import { AgentTag } from "../AgentTag.tsx";
import { Markdown } from "../markdown.tsx";
import { postMarkdown, postsOf } from "../rooms.ts";
import { store, useApp, useConv } from "../store.ts";
import { useTeam, type Agent } from "../team.ts";
import { ago } from "../ui.tsx";

export function RoomTag({ handle, agents, operator }: { handle: string; agents: readonly Agent[]; operator: string }) {
  const agent = agents.find((each) => each.handle === handle);
  if (agent) return <AgentTag agent={agent} />;
  return <span className="agent-tag" data-agent-tag={handle} style={{ color: "var(--fg)" }}>{handle === "operator" ? operator : handle}</span>;
}

/** A room in the Talk column: its bar (in place of the agent bar), its posts and, once closed, its summary. The agent composer posts to it. */
export function TalkRoom({ id, room }: { id: string; room: RoomRecord }) {
  const app = useApp();
  const posts = postsOf(useConv(room.conv));
  const { agents, operator } = useTeam();
  const tag = (handle: string) => <RoomTag key={handle} handle={handle} agents={agents} operator={operator} />;
  const files = useMemo(() => new Set(app.entries.filter((entry) => entry.kind === "file").map((entry) => entry.path)), [app.entries]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const release = store.hold(room.conv);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      release();
      clearInterval(timer);
    };
  }, [room.conv]);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [seen, setSeen] = useState(posts.length);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) {
      element.scrollTop = element.scrollHeight;
      setSeen(posts.length);
    }
  }, [posts.length]);
  const toBottom = () => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    setSeen(posts.length);
  };
  const unseen = posts.length - seen;

  const followPageLink = (event: MouseEvent) => {
    const href = (event.target as HTMLElement).closest("a")?.getAttribute("href");
    if (!href?.startsWith("#pages/")) return;
    event.preventDefault();
    store.open({ kind: "file", path: href.slice(1) });
  };

  return (
    <div className="room-view" data-talk-room={id}>
      <RoomHeader id={id} room={room} tag={tag} />
      <div
        className="room-timeline"
        ref={scroller}
        data-room-timeline
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          if (pinned.current && unseen > 0) setSeen(posts.length);
        }}
      >
        {posts.length === 0 && <div className="empty">No posts yet.</div>}
        {posts.map((post) => (
          <Post key={post.id} post={post} to={addressees(post, posts)} tag={tag} now={now} files={files} onClick={followPageLink} />
        ))}
      </div>
      {unseen > 0 && (
        <button type="button" className="room-new-posts" data-action="new-posts" onClick={toBottom}>
          {unseen} new {unseen === 1 ? "post" : "posts"} ↓
        </button>
      )}
      {!room.open && (
        <div className="room-closed dim" data-room-closed>
          Closed · {room.summary}
        </div>
      )}
    </div>
  );
}

/** One post: its author, addressees, age and text. */
function Post({ post, to, tag, now, files, onClick }: { post: PostData; to: string[]; tag: (handle: string) => JSX.Element; now: number; files: ReadonlySet<string>; onClick: (event: MouseEvent) => void }) {
  return (
    <div className="room-post" data-post={post.id} data-author={post.author} data-reply-to={post.replyTo} data-hop={post.hop}>
      <div className="room-post-head">
        {tag(post.author)}
        {to.length > 0 && <span className="dim">→</span>}
        {to.map(tag)}
        <span className="dim small">· {ago(post.at, now)}</span>
      </div>
      <div className="room-post-text" onClick={onClick}>
        <Markdown source={postMarkdown(post.text, files)} />
      </div>
    </div>
  );
}

function RoomHeader({ id, room, tag }: { id: string; room: RoomRecord; tag: (handle: string) => JSX.Element }) {
  const [editing, setEditing] = useState<"rename" | "close" | undefined>();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const start = (mode: "rename" | "close") => {
    setEditing(mode);
    setValue(mode === "rename" ? room.title : "");
    setError("");
  };
  const save = async () => {
    try {
      if (editing === "rename") await store.rpc("room_rename", { room: id, title: value });
      else await store.rpc("room_close", { room: id, summary: value });
      setEditing(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <header className="room-header">
      <div className="bar room-bar" data-bar="room">
        <span className="room-title" data-room-title># {room.title}</span>
        <span className="room-state" data-room-state={room.open ? "open" : "closed"}>{room.open ? "open" : "closed"}</span>
        <span className="room-tags">{room.participants.map(tag)}</span>
        <span className="spacer" />
        {!editing && (
          <>
            <button type="button" className="btn sm" data-action="rename-room" onClick={() => start("rename")}>Rename</button>
            {room.open && <button type="button" className="btn sm" data-action="close-room" onClick={() => start("close")}>Close</button>}
          </>
        )}
      </div>
      {editing && (
        <div className="row room-edit">
          <input
            className="input grow"
            autoFocus
            value={value}
            placeholder={editing === "rename" ? "Room title" : "One-line summary"}
            data-field={editing === "rename" ? "room-title" : "room-summary"}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void save();
              if (event.key === "Escape") setEditing(undefined);
            }}
          />
          <button type="button" className="btn sm primary" data-action={`save-${editing}`} disabled={!value.trim()} onClick={() => void save()}>
            {editing === "rename" ? "Rename" : "Close room"}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setEditing(undefined)}>Cancel</button>
        </div>
      )}
      {error && <div className="err">{error}</div>}
    </header>
  );
}
