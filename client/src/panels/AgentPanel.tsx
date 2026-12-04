import type { InboxState } from "@earendil-works/pi-durable";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { buildChatSubmit, createChatAttachmentId, planChatImage } from "../attachments.ts";
import { isEmptySubmitWire } from "../../../shared/protocol.ts";
import { parseMentions } from "../../../shared/team.ts";
import { Bar } from "../bars.tsx";
import { uploadWorkspaceFile, workspaceParentPath } from "../files.ts";
import { workspaceFileUrl } from "../markdown-parse.ts";
import { useRun } from "../run-state.ts";
import { mentionAt, openRoom, roomParticipantsFromMentions, roomTitleFor, useTeamState, waitingDecisions } from "../rooms.ts";
import { type EntryRecord, store, useApp, useConv } from "../store.ts";
import { Transcript } from "../transcript/Transcript.tsx";
import { userPromptText } from "../transcript/render-shared.tsx";
import { Icon, Kbd } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { AgentRootModelChip } from "../model/AgentRootModelChip.tsx";
import { ComposerModelChip } from "../model/ComposerModelChip.tsx";
import { useModelSettings } from "../model/model-settings.ts";
import { onAgentRootFocus, useOwningRoot } from "../conversation-nav.ts";
import { filterSkills, useSkills } from "../skills.ts";
import { modelLabel, useTeam } from "../team.ts";
import { DecisionPost, RoomTag } from "../views/room/RoomView.tsx";
import { AgentRootsStrip } from "./AgentRootsStrip.tsx";
import { BranchBar } from "./BranchBar.tsx";
import { RootContextBar } from "./RootContextBar.tsx";
import { failureSummary } from "./failure-summary.ts";

type ReadyImage = { path: string; name: string };

const URL_PATTERN = /(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/;
const MAX_URL_PATH = 32;

export function urlLabel(raw: string): string {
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

export function LinkedText({ text }: { text: string }) {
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

export function promptHistoryFromEntries(entries: readonly EntryRecord[]): string[] {
  return entries
    .filter((entry) => entry.kind === "pi.user")
    .map((entry) => userPromptText(entry.model?.[0]?.content))
    .filter((prompt) => prompt !== "");
}

/** A member's model is its preset, chosen in Settings; the composer chip edits Lead's active config. */
function ModelChip() {
  const app = useApp();
  const owning = useOwningRoot(app.activeId);
  const { selected } = useTeam();
  const models = useModelSettings();
  if (owning && onAgentRootFocus(app.activeId, app.rootId, owning)) return <AgentRootModelChip />;
  if (!selected.member) return <ComposerModelChip />;
  return (
    <button type="button" className="model-chip" data-action="member-model" title={`${selected.name}'s model, in Settings`} onClick={() => uiState.openSettings("model")}>
      <span>{models ? modelLabel(selected, models) : "…"}</span>
    </button>
  );
}

function clipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const listed = [...data.files];
  if (listed.length > 0) return listed;
  const out: File[] = [];
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

export function AgentPanel({ inputRef }: { inputRef: React.RefObject<HTMLTextAreaElement> }) {
  const app = useApp();
  const ui = useUi();
  const { conversationId: activeId, busy, failure, retry } = useRun();
  const { docs } = useConv(activeId);
  const text = ui.composerDraft;
  const setText = (value: string | ((current: string) => string)) => {
    const next = typeof value === "function" ? value(uiState.get().composerDraft) : value;
    uiState.setComposerDraft(next);
  };
  const [images, setImages] = useState<ReadyImage[]>([]);
  const [uploading, setUploading] = useState(0);
  const [attachError, setAttachError] = useState("");
  const [asideError, setAsideError] = useState("");
  const [asideBusy, setAsideBusy] = useState(false);
  const [roomBusy, setRoomBusy] = useState(false);
  const skills = useSkills();
  const { agents, selected, operator } = useTeam();
  const { rooms } = useTeamState();
  const owning = useOwningRoot(activeId);
  const ownerHandle = owning?.handle ?? selected.handle;
  const openDecisions = Object.entries(rooms).flatMap(([roomId, room]) =>
    waitingDecisions(room)
      .filter((post) => post.author === ownerHandle)
      .map((post) => ({ roomId, room, post })),
  );
  const [pick, setPick] = useState(0);
  const [caret, setCaret] = useState(0);
  const slash = /^\/(\S*)$/.exec(text);
  const matches = slash ? filterSkills(skills, slash[1]!).slice(0, 8) : [];
  const typing = matches.length === 0 ? mentionAt(text, caret) : undefined;
  const mentionChoices = typing
    ? [
        ...agents.map((agent) => ({ handle: agent.handle, name: agent.name })),
        { handle: "all", name: "all" },
      ].filter((choice) => choice.handle.startsWith(typing.query) || choice.name.toLowerCase().startsWith(typing.query))
    : [];
  const chosen = (name: string) => {
    setText(`/${name} `);
    setPick(0);
  };
  const completeMention = (handle: string) => {
    if (!typing) return;
    const next = `${text.slice(0, typing.start)}@${handle} ${text.slice(caret)}`;
    const at = typing.start + handle.length + 2;
    placeCaret.current = at;
    setText(next);
    setCaret(at);
    setPick(0);
  };
  const composing = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const placeCaret = useRef<number | undefined>(undefined);
  const history = useRef<{ list: string[]; index: number }>({ list: [], index: 0 });

  useLayoutEffect(() => {
    if (placeCaret.current === undefined) return;
    inputRef.current?.setSelectionRange(placeCaret.current, placeCaret.current);
    placeCaret.current = undefined;
  }, [text, inputRef]);

  useEffect(() => {
    // prompt history for the up/down arrows comes from what you sent in this transcript
    const entries = app.convs[activeId]?.value?.entries ?? [];
    history.current.list = promptHistoryFromEntries(entries);
    history.current.index = history.current.list.length;
  }, [app.convs[activeId]?.value?.entries.length, activeId]);

  const canSend = text.trim() !== "" || images.length > 0;

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setUploading((count) => count + files.length);
    setAttachError("");
    const ready: ReadyImage[] = [];
    let error = "";
    try {
      for (const file of files) {
        try {
          const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
          const id = createChatAttachmentId();
          const plan = planChatImage({ name: file.name, size: file.size, head }, id);
          if (!plan.ok) {
            error = plan.reason;
            continue;
          }
          await uploadWorkspaceFile(plan.path, file);
          ready.push({ path: plan.path, name: plan.name });
        } catch (caught) {
          error = (caught as Error).message;
        }
      }
      if (ready.length > 0) {
        await store.refreshWorkspace(workspaceParentPath(ready[0]!.path));
        setImages((current) => [...current, ...ready]);
      }
      if (error) setAttachError(error);
    } finally {
      setUploading((count) => count - files.length);
    }
  };

  const submitDraft = () => {
    if (uploading > 0 || !canSend) return;
    const content = buildChatSubmit(text, images.map((image) => image.path));
    if (isEmptySubmitWire(content)) return;
    return content;
  };

  const send = async () => {
    if (roomBusy) return;
    try {
      const content = submitDraft();
      if (!content) return;
      const body = typeof content === "string" ? content : content.text;
      const mentions = parseMentions(body, agents);
      const participants = roomParticipantsFromMentions(mentions, agents);
      if (participants !== undefined) {
        if (images.length > 0) {
          setAttachError("Room posts are text only. Remove the images, or send without @.");
          return;
        }
        setRoomBusy(true);
        try {
          const sent = (await store.rpc("team_send", {
            title: roomTitleFor(participants, agents),
            participants,
            text: body,
            mentions: mentions.includes("all") ? ["all"] : participants,
          })) as { room: string };
          openRoom(sent.room);
          uiState.clearComposerDraft();
          setImages([]);
          setAttachError("");
          setAsideError("");
          setCaret(0);
        } finally {
          setRoomBusy(false);
        }
        return;
      }
      if (!store.submit(content, busy ? ui.mode : undefined)) {
        setAttachError("Not connected to the factory. Your message is still here.");
        return;
      }
      uiState.clearComposerDraft();
      setImages([]);
      setAttachError("");
      setAsideError("");
    } catch (caught) {
      setAttachError((caught as Error).message);
    }
  };

  const askAside = async () => {
    if (uploading > 0 || !canSend || !busy || asideBusy) return;
    setAsideBusy(true);
    setAsideError("");
    try {
      const content = submitDraft();
      if (!content) return;
      await store.branch({ kind: "aside", conv: activeId, content });
      uiState.clearComposerDraft();
      setImages([]);
      setAttachError("");
    } catch (caught) {
      setAsideError((caught as Error).message);
    } finally {
      setAsideBusy(false);
    }
  };

  return (
    <section className="panel agent" data-panel="agent" style={{ width: ui.widths.agent }}>
      <Bar name="agent" />
      <AgentRootsStrip />
      <RootContextBar key={`root-context-${activeId}`} />
      <BranchBar key={`branch-${activeId}`} />
      <Transcript conv={activeId} editable />
      {failure && !busy && failure.reason !== "aborted" && (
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
      {retry && <div className="banner soft">retrying: {retry.error}</div>}
      {app.errors.map((error) => (
        <div className="banner soft" key={error.id} onClick={() => store.dismissError(error.id)}>
          {error.message}
        </div>
      ))}
      {(() => {
        const inbox = docs["pi.inbox"] as InboxState | undefined;
        if (!inbox || inbox.items.length === 0) return null;
        return (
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
                    title="Stop and send now (drops other queued messages)"
                    aria-label="Stop and send now"
                    onClick={() => store.interruptSend(content)}
                  >
                    <Icon name="bolt" size={12} />
                  </button>
                  <button
                    className="btn sm ghost icon-btn"
                    data-inbox-withdraw={item.id}
                    title="Withdraw"
                    aria-label="Withdraw"
                    onClick={() => store.rpc("inbox_withdraw", { id: item.id, conv: activeId }).catch((error: Error) => store.reportError(error.message))}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
        );
      })()}
      {openDecisions.length > 0 && (
        <div className="decision-dock" data-decision-dock>
          {openDecisions.map(({ roomId, room, post }) => (
            <DecisionPost
              key={`${roomId}:${post.id}`}
              room={roomId}
              open={room.open}
              post={post}
              answer={undefined}
              tag={(handle) => <RoomTag key={handle} handle={handle} agents={agents} operator={operator} />}
              operator={operator}
              roomLink={{ id: roomId, title: room.title }}
            />
          ))}
        </div>
      )}
      <footer className="composer">
        <div className="box">
          {images.length > 0 && (
            <div className="attach-row" data-attach-pending={images.length}>
              {images.map((image) => {
                const src = workspaceFileUrl(image.path);
                return (
                  <div className="attach-chip" key={image.path}>
                    {src && <img className="attach-thumb" src={src} alt={image.path} data-attach-thumb={image.path} />}
                    <button
                      type="button"
                      className="btn sm ghost icon-btn"
                      data-attach-remove={image.path}
                      aria-label={`Remove ${image.name}`}
                      onClick={() => setImages((current) => current.filter((item) => item.path !== image.path))}
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {attachError && (
            <div className="err" data-attach-error>
              {attachError}
            </div>
          )}
          {asideError && (
            <div className="err" data-aside-error>
              {asideError}
            </div>
          )}
          {!app.connected && (
            <div className="dim small" data-field="composer-offline">
              Offline. Send is off until the factory reconnects.
            </div>
          )}
          {matches.length > 0 && (
            <div className="skill-picker" role="listbox" aria-label="Skills" data-field="skill-picker">
              {matches.map((skill, index) => (
                <button key={skill.name} type="button" role="option" aria-selected={index === pick} className="hk-row" data-skill={skill.name} onMouseDown={(event) => { event.preventDefault(); chosen(skill.name); }}>
                  <span className="mono">/{skill.name}</span>
                  <span className="label dim">{skill.description}</span>
                </button>
              ))}
            </div>
          )}
          {mentionChoices.length > 0 && (
            <div className="skill-picker" role="listbox" aria-label="Teammates" data-field="mention-picker">
              {mentionChoices.map((choice, index) => (
                <button
                  key={choice.handle}
                  type="button"
                  role="option"
                  aria-selected={index === Math.min(pick, mentionChoices.length - 1)}
                  className="hk-row"
                  data-mention-choice={choice.handle}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    completeMention(choice.handle);
                  }}
                >
                  <span className="mono">@{choice.handle}</span>
                  <span className="label dim">{choice.name}</span>
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            value={text}
            placeholder=""
            rows={2}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => (composing.current = false)}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setPick(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onPaste={(event) => {
              const files = clipboardFiles(event.clipboardData);
              if (files.length === 0) return;
              event.preventDefault();
              const pasted = event.clipboardData.getData("text/plain");
              if (pasted) setText((current) => `${current}${pasted}`);
              void addFiles(files);
            }}
            onKeyDown={(event) => {
              if (matches.length > 0 && !composing.current) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setPick((current) => (current + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                  return;
                }
                if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
                  event.preventDefault();
                  chosen(matches[Math.min(pick, matches.length - 1)]!.name);
                  return;
                }
              }
              if (mentionChoices.length > 0 && !composing.current) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setPick((current) => (current + (event.key === "ArrowDown" ? 1 : mentionChoices.length - 1)) % mentionChoices.length);
                  return;
                }
                if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
                  event.preventDefault();
                  completeMention(mentionChoices[Math.min(pick, mentionChoices.length - 1)]!.handle);
                  return;
                }
              }
              if (event.key === "Enter" && !event.shiftKey && !composing.current) {
                event.preventDefault();
                void send();
              } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && (text === "" || history.current.index < history.current.list.length)) {
                const h = history.current;
                const next = Math.max(0, Math.min(h.list.length, h.index + (event.key === "ArrowUp" ? -1 : 1)));
                if (event.key === "ArrowUp" && h.list.length === 0) return;
                event.preventDefault();
                h.index = next;
                setText(next >= h.list.length ? "" : (h.list[next] ?? ""));
              }
            }}
          />
          <div className="row">
            <div className="tools">
              <ModelChip />
              <button type="button" className="btn sm icon-btn" data-action="attach-pick" title="Attach an image" aria-label="Attach an image" onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={14} />
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp"
                multiple
                data-field="chat-attach"
                style={{ display: "none" }}
                onChange={(event) => {
                  const picked = event.target.files ? [...event.target.files] : [];
                  event.target.value = "";
                  void addFiles(picked);
                }}
              />
              <button className="btn sm" data-mode={ui.mode} onClick={() => uiState.set({ mode: ui.mode === "steer" ? "followUp" : "steer" })} title="B toggles queue / steer for the next message">
                {ui.mode === "steer" ? "steer" : "queue"} <Kbd>b</Kbd>
              </button>
            </div>
            <div className="row">
              {busy && (
                <button
                  className="btn sm"
                  data-action="ask-aside"
                  title="Fork this turn and ask there. This run keeps going."
                  disabled={!canSend || uploading > 0 || asideBusy || roomBusy}
                  onClick={() => void askAside()}
                >
                  {asideBusy ? "Asking aside…" : "Ask aside"}
                </button>
              )}
              <button className="btn primary" onClick={() => void send()} disabled={!canSend || uploading > 0 || !app.connected || roomBusy}>
                {uploading > 0 ? "Uploading" : roomBusy ? "Opening" : "Send"}
              </button>
            </div>
          </div>
        </div>
      </footer>
    </section>
  );
}
