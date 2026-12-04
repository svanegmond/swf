import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { addressees, answerOf, parseMentions, stopsChain, type PostData, type RoomRecord } from "../../../../shared/team.ts";
import { defineView } from "../../focus/model.ts";
import { Markdown } from "../../markdown.tsx";
import { mentionAt, openRoom, postMarkdown, postsOf, ROOM_VIEW_ID, useTeamState, waitingDecisions } from "../../rooms.ts";
import { store, useApp, useConv } from "../../store.ts";
import { useTeam, type Agent } from "../../team.ts";
import { AgentTag } from "../../TeamPicker.tsx";
import { ago } from "../../ui.tsx";
import { useUi } from "../../uistate.ts";

export function RoomTag({ handle, agents, operator }: { handle: string; agents: readonly Agent[]; operator: string }) {
  const agent = agents.find((each) => each.handle === handle);
  if (agent) return <AgentTag agent={agent} />;
  return <span className="agent-tag" data-agent-tag={handle} style={{ color: "var(--fg)" }}>{handle === "operator" ? operator : handle}</span>;
}

export function RoomView() {
  const id = useUi().room;
  const rooms = useTeamState().rooms;
  const room = id === undefined ? undefined : rooms[id];
  if (id === undefined || room === undefined) {
    return (
      <div className="focus-inner">
        <div className="empty">
          <strong>No room open</strong>
          Pick one from Rooms.
        </div>
      </div>
    );
  }
  return <Room key={id} id={id} room={room} />;
}

function Room({ id, room }: { id: string; room: RoomRecord }) {
  const app = useApp();
  const posts = postsOf(useConv(room.conv));
  const { agents, operator } = useTeam();
  const tag = (handle: string) => <RoomTag key={handle} handle={handle} agents={agents} operator={operator} />;
  const files = useMemo(() => new Set(app.entries.filter((entry) => entry.kind === "file").map((entry) => entry.path)), [app.entries]);
  const pendingDecisions = useMemo(() => waitingDecisions(room), [room]);
  const pendingIds = useMemo(() => new Set(pendingDecisions.map((post) => post.id)), [pendingDecisions]);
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
    store.select({ kind: "file", path: href.slice(1) });
  };

  return (
    <div className="room-view" data-view={ROOM_VIEW_ID} data-room={id}>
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
        {posts.map((post) =>
          post.decision ? (
            pendingIds.has(post.id) ? (
              <div key={post.id} className="marker" data-decision-marker={post.id}>
                {tag(post.author)} asked {operator} a decision — pinned below ↓
              </div>
            ) : (
              <DecisionPost key={post.id} room={id} open={room.open} post={post} answer={answerOf(post, posts)} tag={tag} operator={operator} />
            )
          ) : (
            <Post key={post.id} post={post} to={addressees(post, posts)} stopped={stopsChain(post)} tag={tag} now={now} files={files} onClick={followPageLink} />
          ),
        )}
      </div>
      {unseen > 0 && (
        <button type="button" className="room-new-posts" data-action="new-posts" onClick={toBottom}>
          {unseen} new {unseen === 1 ? "post" : "posts"} ↓
        </button>
      )}
      {pendingDecisions.length > 0 && (
        <div className="decision-dock" data-decision-dock>
          {pendingDecisions.map((post) => (
            <DecisionPost key={post.id} room={id} open={room.open} post={post} answer={undefined} tag={tag} operator={operator} />
          ))}
        </div>
      )}
      {room.open ? (
        <RoomComposer id={id} room={room} tag={tag} />
      ) : (
        <div className="room-closed dim" data-room-closed>
          Closed · {room.summary}
        </div>
      )}
    </div>
  );
}

/** A post, and under it the run-failure line when its chain stopped there. */
export function Post({ post, to, stopped, tag, now, files, onClick }: { post: PostData; to: string[]; stopped: boolean; tag: (handle: string) => JSX.Element; now: number; files: ReadonlySet<string>; onClick: (event: MouseEvent) => void }) {
  return (
    <>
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
      {stopped && (
        <div className="msg failed" data-chain-stopped={post.id}>
          <div className="note">{post.stopped ?? "Circuit breaker paused wakes"}; post to continue.</div>
        </div>
      )}
    </>
  );
}

/** A decision for the operator: numbered choices and Other while open, the pick once the first operator reply exists. */
export function DecisionPost({
  room,
  open,
  post,
  answer,
  tag,
  operator,
  roomLink,
}: {
  room: string;
  open: boolean;
  post: PostData;
  answer: PostData | undefined;
  tag: (handle: string) => JSX.Element;
  operator: string;
  roomLink?: { id: string; title: string };
}) {
  const { question, choices } = post.decision!;
  const [other, setOther] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async (text: string) => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await store.rpc("team_answer", { room, post: post.id, text });
      setOther(undefined);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="room-post decision" data-post={post.id} data-author={post.author} data-decision={post.id} data-decision-state={answer ? "answered" : "pending"}>
      <div className="room-post-head">
        {tag(post.author)}
        <span className="dim">→</span>
        {tag("operator")}
        <span className="dim small">·</span>
        <span className="decision-label">Decision</span>
        {roomLink && (
          <>
            <span className="grow" />
            <button type="button" className="btn sm ghost" data-action="open-decision-room" onClick={() => openRoom(roomLink.id)}>
              #{roomLink.title} ↗
            </button>
          </>
        )}
      </div>
      <div className="decision-question">{question}</div>
      {answer ? (
        <div className="small" data-decision-answer>
          ✓ {operator} {choices.includes(answer.text) ? "chose" : "answered"} “{answer.text}”
        </div>
      ) : other === undefined ? (
        <div className="decision-choices">
          {choices.map((choice, index) => (
            <button key={index} type="button" className="btn sm" data-decision-choice={index + 1} disabled={!open || sending} onClick={() => void send(choice)}>
              <span className="dim">{index + 1}</span>
              {choice}
            </button>
          ))}
          <button type="button" className="btn sm ghost" data-action="decision-other" disabled={!open || sending} onClick={() => setOther("")}>
            + Other
          </button>
        </div>
      ) : (
        <div className="decision-other">
          <textarea
            className="input"
            rows={2}
            autoFocus
            value={other}
            placeholder="Your answer"
            data-field="decision-other"
            onChange={(event) => setOther(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send(other);
              }
              if (event.key === "Escape") setOther(undefined);
            }}
          />
          <button type="button" className="btn sm primary" data-action="decision-send" disabled={!other.trim() || sending} onClick={() => void send(other)}>
            Send
          </button>
          <button type="button" className="btn sm ghost" data-action="decision-cancel" onClick={() => setOther(undefined)}>
            Cancel
          </button>
        </div>
      )}
      {error && <div className="err" data-decision-error>{error}</div>}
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
      <div className="row wrap">
        <h2 className="room-title" data-room-title>{room.title}</h2>
        <span className="room-state" data-room-state={room.open ? "open" : "closed"}>{room.open ? "open" : "closed"}</span>
        <span className="room-tags">{room.participants.map(tag)}</span>
        <span className="grow" />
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

function RoomComposer({ id, room, tag }: { id: string; room: RoomRecord; tag: (handle: string) => JSX.Element }) {
  const { agents, operator } = useTeam();
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const placeCaret = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (placeCaret.current === undefined) return;
    input.current?.setSelectionRange(placeCaret.current, placeCaret.current);
    placeCaret.current = undefined;
  }, [text]);
  const mentions = parseMentions(text, agents);
  const typing = mentionAt(text, caret);
  const choices = typing
    ? [...room.participants.map((handle) => agents.find((agent) => agent.handle === handle)).filter((agent): agent is Agent => agent !== undefined).map((agent) => ({ handle: agent.handle, name: agent.name })), { handle: "all", name: "all" }].filter(
        (choice) => choice.handle.startsWith(typing.query) || choice.name.toLowerCase().startsWith(typing.query),
      )
    : [];
  const complete = (handle: string) => {
    if (!typing) return;
    const next = `${text.slice(0, typing.start)}@${handle} ${text.slice(caret)}`;
    const at = typing.start + handle.length + 2;
    placeCaret.current = at;
    setText(next);
    setCaret(at);
  };
  const post = async () => {
    if (!text.trim()) return;
    try {
      await store.rpc("team_send", { room: id, text });
      setText("");
      setCaret(0);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (choices.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setPick((pick + (event.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
    } else if (choices.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      complete(choices[Math.min(pick, choices.length - 1)]!.handle);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void post();
    }
  };
  return (
    <footer className="composer room-composer">
      <div className="room-reaches small dim" data-room-reaches>
        Wakes
        {room.participants.map((handle) => (
          <span key={handle} className="room-reach" data-reach={handle} data-mentioned={mentions.length === 0 || mentions.includes(handle) || mentions.includes("all") || undefined}>
            {tag(handle)}
          </span>
        ))}
      </div>
      {choices.length > 0 && (
        <div className="room-complete" role="listbox" data-mention-choices>
          {choices.map((choice, index) => (
            <button
              key={choice.handle}
              type="button"
              role="option"
              aria-selected={index === Math.min(pick, choices.length - 1)}
              data-mention-choice={choice.handle}
              onMouseDown={(event) => {
                event.preventDefault();
                complete(choice.handle);
              }}
            >
              @{choice.handle} <span className="dim">{choice.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <div className="box grow">
          <textarea
            ref={input}
            rows={2}
            value={text}
            placeholder={`Post as ${operator} · @ asks to reply`}
            data-field="room-post"
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setPick(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKey}
          />
        </div>
        <button type="button" className="btn primary" data-action="post" disabled={!text.trim()} onClick={() => void post()}>
          Post
        </button>
      </div>
      {error && <div className="err" data-room-error>{error}</div>}
    </footer>
  );
}

export const ROOM_VIEW = defineView({
  id: ROOM_VIEW_ID,
  castLabel: "Room",
  title: "Room",
  Component: RoomView,
});
