import type { InboxState } from "@earendil-works/pi-durable";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { buildChatSubmit, createChatAttachmentId, planChatImage } from "../attachments.ts";
import { referenceCandidates, referencesIn, rankFiles, removeReference } from "../composer-refs.ts";
import type { ChatSubmitPayload } from "../../../shared/protocol.ts";
import { parseMentions, type RoomRecord } from "../../../shared/team.ts";
import { uploadWorkspaceFile, workspaceParentPath } from "../files.ts";
import { workspaceFileUrl } from "../markdown-parse.ts";
import { conversationRun, useRun } from "../run-state.ts";
import { composerReach, composerTarget, leadingMentions, mentionAt, mentionCandidates, openRoom, roomTitleFor, talkRoom, useTeamState, type ComposerReach } from "../rooms.ts";
import { type EntryRecord, store, useApp, useConfig, useConv } from "../store.ts";
import { userPromptText } from "../transcript/render-shared.tsx";
import { comboFor, showCombo } from "../hotkeys.ts";
import { useAutosize } from "./autosize.ts";
import { Icon } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { AgentRootModelChip } from "../model/AgentRootModelChip.tsx";
import { ComposerModelChip } from "../model/ComposerModelChip.tsx";
import { onAgentRootFocus, useOwningRoot } from "../conversation-nav.ts";
import { filterSkills, useSkills } from "../skills.ts";
import { operatorItems, useTeam } from "../team.ts";
import { RoomTag } from "./TalkRoom.tsx";
import { Floating, MenuList } from "../model/floating.tsx";

/** How a send is asked for: Enter, Alt-Enter (steer) or Cmd-Enter (aside). What it does depends on the run: see `sendIntent`. */
type SendMode = "default" | "steer" | "aside";
type SendIntent = "send" | "queue" | "steer" | "aside";

/** Aside needs a live run to fork from, so an idle agent just sends. A room never asides, steers or queues. */
function sendIntent(mode: SendMode, busy: boolean, room: boolean): SendIntent {
  if (room || !busy) return "send";
  return mode === "aside" ? "aside" : mode === "steer" ? "steer" : "queue";
}

function whenBusyOf(intent: SendIntent): "steer" | "followUp" | undefined {
  return intent === "steer" ? "steer" : intent === "queue" ? "followUp" : undefined;
}

/** The chord for a send mode, from the keys that were down on the Enter. Cmd is Cmd, or Ctrl off Mac. */
function modeOf(event: { altKey: boolean; metaKey: boolean; ctrlKey: boolean }): SendMode {
  return event.metaKey || event.ctrlKey ? "aside" : event.altKey ? "steer" : "default";
}

const INTENT_LABEL: Record<SendIntent, string> = { send: "Send", queue: "Send", steer: "Steer", aside: "Aside" };

/** The send mode the modifier keys held right now would pick, so the button can say what Enter would do. */
function useHeldMode(): SendMode {
  const [mode, setMode] = useState<SendMode>("default");
  useEffect(() => {
    const track = (event: KeyboardEvent) => setMode(modeOf(event));
    const reset = () => setMode("default");
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", track, true);
      window.removeEventListener("keyup", track, true);
      window.removeEventListener("blur", reset);
    };
  }, []);
  return mode;
}

/** A button label that shows the slow form only once the wait has lasted `delayMs`; quick waits just grey the button. */
function useAfterDelay(active: boolean, delayMs: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return late;
}

const SLOW_WAIT_MS = 500;
/** The caret menu's choices, with the chord that does the same from the keyboard. Aside only where it can fork. */
const MENU_CHOICES = [
  { mode: "steer", label: "Steer", combo: "Alt+Enter", note: "into this turn" },
  { mode: "aside", label: "Aside", combo: "Cmd+Enter", note: "branch off; this run goes on" },
] as const satisfies readonly { mode: SendMode; label: string; combo: string; note: string }[];

type ReadyImage = { path: string; name: string };
type MentionChoice = { kind: "agent"; handle: string; name: string } | { kind: "file"; path: string };

function promptHistoryFromEntries(entries: readonly EntryRecord[]): string[] {
  return entries
    .filter((entry) => entry.kind === "pi.user")
    .map((entry) => userPromptText(entry.model?.[0]?.content))
    .filter((prompt) => prompt !== "");
}

/** The chip of the agent you talk to writes its seat; a helper's root shows Lead's helpers preset instead. */
function ModelChip() {
  const app = useApp();
  const owning = useOwningRoot(app.activeId);
  return onAgentRootFocus(app.activeId, app.rootId, owning) ? <AgentRootModelChip /> : <ComposerModelChip />;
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

/** The box's target chip: a room, a leading-@ redirect or a new room. The conversation in the header needs no chip. */
function TargetChip({ reach, tag }: { reach: ComposerReach; tag: (handle: string) => JSX.Element }) {
  if (reach.kind === "here") return null;
  return (
    <div className="box-target">
      <span className="target-chip" data-target-chip={reach.kind}>
        {reach.kind === "room" && <># {reach.title}</>}
        {reach.kind === "agent" && <>to {tag(reach.agent)} <span className="dim">· this message</span></>}
        {reach.kind === "new-room" && <>new room · {reach.participants.map(tag)}</>}
      </span>
    </div>
  );
}

/**
 * What Send does that nothing else on screen says: whom a room post wakes. The conversation shown needs no line; its
 * header already says it, and a message addressed to one agent shows its own @mention.
 */
function ReachLine({ reach, nameOf, tag }: { reach: ComposerReach; nameOf: (handle: string) => string; tag: (handle: string) => JSX.Element }) {
  const names = (handles: readonly string[]) => handles.map(nameOf).join(", ");
  if (reach.kind === "here" || reach.kind === "agent") return null;
  if (reach.kind === "new-room") return <span className="box-forecast" data-forecast="new-room">opens a room and wakes {names(reach.participants)}</span>;
  if (reach.outside.length > 0) return <span className="box-forecast" data-forecast="outside" data-tone="danger">{names(reach.outside)} {reach.outside.length === 1 ? "is" : "are"} not in #{reach.title}</span>;
  if (reach.everyone) return <span className="box-forecast" data-forecast="everyone" data-tone="warn">wakes all {reach.wakes.length}: {names(reach.wakes)}</span>;
  return (
    <span className="box-forecast" data-forecast="room">
      wakes {reach.wakes.map(tag)}
      {reach.readLater.length > 0 && <span> · {names(reach.readLater)} read it later</span>}
    </span>
  );
}

export function Composer({ inputRef, room, roomId, asideBusy, setAsideBusy, asideError, setAsideError, roomBusy, setRoomBusy }: { inputRef: RefObject<HTMLTextAreaElement>; room: RoomRecord | undefined; roomId: string | undefined; asideBusy: boolean; setAsideBusy: (busy: boolean) => void; asideError: string; setAsideError: (err: string) => void; roomBusy: boolean; setRoomBusy: (busy: boolean) => void }) {
  const app = useApp();
  const ui = useUi();
  const { conversationId: activeId, busy } = useRun();
  const text = ui.composerDraft;
  const setText = (next: string) => uiState.setComposerDraft(next);
  const [images, setImages] = useState<ReadyImage[]>([]);
  const [uploading, setUploading] = useState(0);
  const [attachError, setAttachError] = useState("");
  const skills = useSkills();
  const { agents, selected, operator } = useTeam();
  const team = useTeamState();
  const tag = (handle: string) => <RoomTag key={handle} handle={handle} agents={agents} operator={operator} />;
  const owning = useOwningRoot(activeId);
  const helper = onAgentRootFocus(activeId, app.rootId, owning) ? owning : undefined;
  const onBranch = activeId !== (helper ? helper.conversationId : (selected.conv ?? app.rootId));
  const reach = composerReach(room, room ? parseMentions(text, agents) : leadingMentions(text, agents), agents, { here: helper || onBranch ? undefined : selected.handle });
  const nameOf = (handle: string) => agents.find((agent) => agent.handle === handle)?.name ?? handle;
  const busyOf = (handle: string) => {
    const conv = agents.find((agent) => agent.handle === handle)?.conv ?? (handle === "lead" ? app.rootId : undefined);
    return conv !== undefined && conversationRun(app, conv).busy;
  };

  const [pick, setPick] = useState(0);
  const [caret, setCaret] = useState(0);
  const slash = /^\/(\S*)$/.exec(text);
  const matches = slash && !room ? filterSkills(skills, slash[1]!).slice(0, 8) : [];
  const typing = matches.length === 0 ? mentionAt(text, caret) : undefined;
  const filePaths = useMemo(() => referenceCandidates(app.entries, app.fileMtimes), [app.entries, app.fileMtimes]);
  const shownFile = app.selection.kind === "file" ? app.selection.path : undefined;
  // One menu: agents first, then files (agent conversations only; a room's @ names people).
  const mentionChoices: MentionChoice[] = typing
    ? [
        ...mentionCandidates(room, agents)
          .filter((choice) => choice.handle.startsWith(typing.query) || choice.name.toLowerCase().startsWith(typing.query))
          .map((choice): MentionChoice => ({ kind: "agent", handle: choice.handle, name: choice.name })),
        ...(room ? [] : rankFiles(filePaths, typing.query, shownFile).map((path): MentionChoice => ({ kind: "file", path }))),
      ]
    : [];
  const references = room ? [] : referencesIn(text, filePaths);
  const picker =
    matches.length > 0
      ? { count: matches.length, pick: (index: number) => chosen(matches[index]!.name) }
      : mentionChoices.length > 0
        ? { count: mentionChoices.length, pick: (index: number) => pickChoice(mentionChoices[index]!) }
        : undefined;
  const pickChoice = (choice: MentionChoice) => (choice.kind === "agent" ? completeMention(choice.handle) : completeFile(choice.path));
  const replaceTyping = (insert: string) => {
    if (!typing) return;
    const next = `${text.slice(0, typing.start)}${insert} ${text.slice(caret)}`;
    const at = typing.start + insert.length + 1;
    placeCaret.current = at;
    setText(next);
    setCaret(at);
    setPick(0);
  };
  const completeMention = (handle: string) => replaceTyping(`@${handle}`);
  /** A picked file is its path in the text, a leading path never redirects. */
  const completeFile = (path: string) => replaceTyping(path);
  const chosen = (name: string) => {
    setText(`/${name} `);
    setPick(0);
  };
  const composing = useRef(false);
  const sendGroup = useRef<HTMLDivElement>(null);
  const [sendMenu, setSendMenu] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const placeCaret = useRef<number | undefined>(undefined);
  const history = useRef<{ list: string[]; index: number }>({ list: [], index: 0 });

  useAutosize(inputRef, text);
  useLayoutEffect(() => {
    const range = ui.composerSelect;
    const box = inputRef.current;
    if (!range || !box) return;
    box.focus();
    box.setSelectionRange(range.start, range.end);
    uiState.set({ composerSelect: undefined });
  }, [ui.composerSelect, inputRef]);
  useLayoutEffect(() => {
    if (placeCaret.current === undefined) return;
    inputRef.current?.setSelectionRange(placeCaret.current, placeCaret.current);
    placeCaret.current = undefined;
  }, [text, inputRef]);

  useEffect(() => {
    const entries = app.convs[activeId]?.value?.entries ?? [];
    history.current.list = promptHistoryFromEntries(entries);
    history.current.index = history.current.list.length;
  }, [app.convs[activeId]?.value?.entries.length, activeId]);

  const canSend = text.trim() !== "" || images.length > 0;
  // The send button's face: Post in a room; Stop when the shown run is busy and there is nothing to send; else Send.
  // A caret menu (Steer, Aside, and Stop for the shown run) appears only when there is text to send into a busy run:
  // the face is Send then, so the menu is where Stop stays a click away.
  const targetBusy = reach.kind === "agent" ? busyOf(reach.agent) : busy;
  const face: "send" | "stop" | "post" = room ? "post" : busy && !canSend && uploading === 0 && reach.kind === "here" ? "stop" : "send";
  const sendsIntoRun = face === "send" && canSend && targetBusy && (reach.kind === "here" || reach.kind === "agent");
  const stopCombo = comboFor("agent-stop", useConfig("ui")?.hotkeys);
  const heldMode = useHeldMode();
  // Aside forks the shown run, so a redirect to another agent has none: its Cmd is plain Enter.
  const intent = sendIntent(heldMode === "aside" && reach.kind !== "here" ? "default" : heldMode, targetBusy, room !== undefined);
  const working = uploading > 0 || roomBusy || asideBusy;
  const slowWait = useAfterDelay(working, SLOW_WAIT_MS);
  const intentMode: SendMode = intent === "steer" ? "steer" : intent === "aside" ? "aside" : "default";
  const label = slowWait ? (uploading > 0 ? "Uploading" : room ? "Posting" : roomBusy ? "Opening" : "Sending") : face === "stop" ? "Stop" : face === "post" ? "Post" : sendsIntoRun ? INTENT_LABEL[intent] : "Send";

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
    return buildChatSubmit(text, images.map((image) => image.path));
  };

  const clearComposer = () => {
    uiState.clearComposerDraft();
    setImages([]);
    setAttachError("");
    setAsideError("");
    setCaret(0);
  };

  /** A redirect or a new room is not a fork of this conversation: only a plain send here can be an aside. */
  const forkless = (mode: SendMode): SendMode => (mode === "aside" ? "default" : mode);

  const deliver = (content: ChatSubmitPayload, how: SendIntent, conv: number): boolean => {
    const sent = store.submit(content, whenBusyOf(how), conv);
    if (!sent) setAttachError("Not connected to the factory. Your message is still here.");
    return sent;
  };

  const send = async (mode: SendMode) => {
    if (roomBusy) return;
    try {
      const content = submitDraft();
      if (!content) return;
      const body = content.text;
      const mentions = roomId !== undefined ? parseMentions(body, agents) : leadingMentions(body, agents);
      if (roomId !== undefined) {
        if (images.length > 0) {
          setAttachError("Room posts are text only. Remove the images to post.");
          return;
        }
        setRoomBusy(true);
        try {
          await store.rpc("team_send", { room: roomId, text: body });
          clearComposer();
        } finally {
          setRoomBusy(false);
        }
        return;
      }
      const target = composerTarget(mentions, agents);
      if (target && "agent" in target) {
        const agentConv = agents.find((agent) => agent.handle === target.agent)?.conv;
        if (agentConv !== undefined && agentConv !== activeId) {
          if (deliver(content, sendIntent(forkless(mode), busyOf(target.agent), false), agentConv)) clearComposer();
          return;
        }
      }
      if (target && "participants" in target) {
        const { participants } = target;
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
          clearComposer();
        } finally {
          setRoomBusy(false);
        }
        return;
      }
      const how = sendIntent(target ? forkless(mode) : mode, busy, false);
      if (how === "aside") {
        await askAside(content);
        return;
      }
      if (deliver(content, how, activeId)) clearComposer();
    } catch (caught) {
      setAttachError((caught as Error).message);
    }
  };

  /** Forks the live turn into a branch with this text; the root run keeps going. Errors show under the box. */
  const askAside = async (content: ChatSubmitPayload) => {
    if (asideBusy) return;
    setAsideBusy(true);
    setAsideError("");
    try {
      await store.branch({ kind: "aside", conv: activeId, content });
      clearComposer();
    } catch (caught) {
      setAsideError((caught as Error).message);
    } finally {
      setAsideBusy(false);
    }
  };

  return (
    <>
      <footer className="composer" hidden={room?.open === false}>
        <div className="box">
          <TargetChip reach={reach} tag={tag} />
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
          {references.length > 0 && (
            <div className="attach-row" data-ref-row={references.length}>
              {references.map((path) => (
                <span className="ref-chip" key={path} data-ref-chip={path} title={path}>
                  <Icon name="file" size={12} />
                  <span className="mono">{path.slice(path.lastIndexOf("/") + 1)}</span>
                  <button type="button" className="btn sm ghost icon-btn" data-ref-remove={path} aria-label={`Remove ${path}`} onClick={() => setText(removeReference(text, path))}>
                    <Icon name="close" size={10} />
                  </button>
                </span>
              ))}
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
            <div className="skill-picker" role="listbox" aria-label="Teammates and files" data-field="mention-picker">
              {mentionChoices.map((choice, index) => {
                const selected = index === Math.min(pick, mentionChoices.length - 1);
                return choice.kind === "agent" ? (
                  <button
                    key={`agent:${choice.handle}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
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
                ) : (
                  <button
                    key={`file:${choice.path}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="hk-row"
                    data-file-choice={choice.path}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      completeFile(choice.path);
                    }}
                  >
                    <span className="mono">{choice.path}</span>
                    <span className="label dim">file</span>
                  </button>
                );
              })}
            </div>
          )}
          <textarea
            ref={inputRef}
            data-field="composer"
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
              if (pasted) setText(`${uiState.get().composerDraft}${pasted}`);
              void addFiles(files);
            }}
            onKeyDown={(event) => {
              if (picker && !composing.current) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setPick((current) => (current + (event.key === "ArrowDown" ? 1 : picker.count - 1)) % picker.count);
                  return;
                }
                if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
                  event.preventDefault();
                  picker.pick(Math.min(pick, picker.count - 1));
                  return;
                }
              }
              if (event.key === "Enter" && !event.shiftKey && !composing.current) {
                event.preventDefault();
                void send(modeOf(event));
              } else if (!room && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown") && (text === "" || history.current.index < history.current.list.length)) {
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
              {!room && <ModelChip />}
              <button type="button" className="btn sm icon-btn" hidden={room !== undefined} data-action="attach-pick" title="Attach an image" aria-label="Attach an image" onClick={() => fileRef.current?.click()}>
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
              <ReachLine reach={reach} nameOf={nameOf} tag={tag} />
            </div>
            <div className="row">
              <div ref={sendGroup} className="send-group">
                <button
                  className="btn primary"
                  data-action={face === "stop" ? "send-stop" : "send"}
                  data-face={face}
                  title={face === "stop" ? `Stop (${showCombo(stopCombo).join("")})` : undefined}
                  onClick={() => (face === "stop" ? store.abort() : void send(intentMode))}
                  disabled={face === "stop" ? !app.connected : !canSend || working || !app.connected}
                >
                  {label}
                </button>
                {sendsIntoRun && (
                  <button
                    type="button"
                    className="btn primary send-caret"
                    data-action="send-menu"
                    aria-haspopup="menu"
                    aria-expanded={sendMenu}
                    aria-label="Send another way"
                    onClick={() => setSendMenu(!sendMenu)}
                    disabled={working || !app.connected}
                  >
                    <Icon name="down" size={12} />
                  </button>
                )}
              </div>
              {sendMenu && sendsIntoRun && (
                <Floating anchor={sendGroup.current} placement="above" onClose={() => setSendMenu(false)} className="chip-menu" label="Send as">
                  <MenuList label="Send as">
                    {MENU_CHOICES.filter((choice) => choice.mode !== "aside" || reach.kind === "here").map((choice) => (
                      <button
                        key={choice.mode}
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        data-send-as={choice.mode}
                        title={choice.note}
                        onClick={() => {
                          setSendMenu(false);
                          void send(choice.mode);
                          inputRef.current?.focus();
                        }}
                      >
                        <span className="grow">{choice.label}</span>
                        <span className="dim small send-chord">{showCombo(choice.combo).join(" ")}</span>
                      </button>
                    ))}
                    {reach.kind === "here" && (
                      <>
                        <div className="menu-sep" />
                        <button
                          type="button"
                          role="menuitem"
                          className="menu-item"
                          data-action="menu-stop"
                          title="Stop this run; what you typed stays in the box"
                          onClick={() => {
                            setSendMenu(false);
                            store.abort();
                            inputRef.current?.focus();
                          }}
                        >
                          <span className="grow">Stop</span>
                          <span className="dim small send-chord">{showCombo(stopCombo).join(" ")}</span>
                        </button>
                      </>
                    )}
                  </MenuList>
                </Floating>
              )}
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
