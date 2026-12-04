import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript, type EntryLoader, type TranscriptItem } from "@earendil-works/pi-durable";
import { useSyncExternalStore } from "react";
import { DOMAINS, type Domain } from "../../shared/domains.ts";
import type { ConfigDomainMap, ConfigPush } from "../../shared/config-types.ts";
import { branchesOf, findBranch, owningRoot, parseBranchesPush, type BranchArgs, type BranchResult, type BranchTree, type ConversationId, type EntryId } from "../../shared/branches.ts";
import type { TeamState } from "../../shared/team.ts";
import {
  BRANCHES_TOPIC,
  parseFocusPush,
  type ClientMessage,
  type EnabledProvider,
  type KnownTopic,
  type PageListIndex,
  type PagesIndexPush,
  type RpcErrorCode,
  type ServerMessage,
  type SubmitWireContent,
  type TermServerMessage,
  type TopicMap,
  type WorkspaceEntry,
  type WorkspaceList,
} from "../../shared/protocol.ts";
import { workspaceParentPath } from "./files.ts";
import type { IntegrationOperationName, OperationName } from "../../shared/operation-names.ts";
import { browserFocusPersistence, browserStorage, type FocusPersistence } from "./focus/persistence.ts";
import { selectFocus, type FocusSelection, type FocusState } from "./focus/model.ts";
import type { TreeScope } from "./navigator/scope.ts";
import { markSeenInScope, pageIndexFromRows } from "./navigator/unread.ts";
import { isFirstVisit, loadActive, loadSeen, saveActive, saveConvSeen, saveLastSeen } from "./store-storage.ts";
import { uiState } from "./uistate.ts";

export type ModelMessage = {
  role?: string;
  content?: unknown;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  isError?: boolean;
  toolCallId?: string;
  durationMs?: number;
  details?: unknown;
  timestamp?: number;
};

export type EntryRecord = {
  id: number;
  kind: string;
  model?: readonly ModelMessage[];
  data?: Record<string, unknown>;
  byTaskId?: number;
};

export type ViewValue = {
  conversation: { id: number };
  entries: EntryRecord[];
  before?: number;
  docs: Record<string, unknown>;
};

export type ConvState = {
  value?: ViewValue;
  items: readonly TranscriptItem[];
  docs: Record<string, unknown>;
};

export type AppState = {
  connected: boolean;
  everConnected: boolean;
  rootId: number;
  /** Conversation the composer drives. */
  activeId: number;
  bootedAt: number;
  providers: readonly EnabledProvider[];
  convs: Record<number, ConvState>;
  /** Topic → last pushed data (pages, config domains, status, ...). */
  topics: Partial<TopicMap> & Record<string, unknown>;
  errors: { id: number; message: string }[];
  /** bumped whenever the server process changes, so the UI can show "reloaded" */
  serverEpoch: number;
  /** Workspace files and folders loaded by path-scoped listing. Paths are relative to the workspace root. */
  entries: WorkspaceEntry[];
  /** path -> modified time for unread and file refresh (pages index, reads, writes — not from listing). */
  fileMtimes: Record<string, number>;
  /** path -> mtime the user last viewed; a file newer than this shows an unread dot */
  lastSeen: Record<string, number>;
  convSeen: Record<ConversationId, EntryId>;
  selection: FocusSelection;
  /** Team handle to conversation id: `lead` and every projected member. */
  team: Record<string, number>;
};

/** Selected agent's handle, derived from `activeId`, `team`, and the branch tree (defaulting to `"lead"`). */
export function selectedAgentHandle(state: Pick<AppState, "activeId" | "team" | "topics">): string {
  const conv = state.activeId;
  const direct = Object.keys(state.team).find((handle) => state.team[handle] === conv);
  if (direct !== undefined) return direct;
  const tree: BranchTree | undefined = state.topics[BRANCHES_TOPIC];
  const owning = tree && owningRoot(tree, conv);
  if (owning?.handle !== undefined) return owning.handle;
  if (owning?.spawnParentId !== undefined && tree) {
    const parentHandle = owningRoot(tree, owning.spawnParentId)?.handle;
    if (parentHandle !== undefined) return parentHandle;
  }
  return "lead";
}

const EMPTY_CONV: ConvState = { items: [], docs: {} };

/** A failed RPC; `code` is set when the server refused the call for a reason the client acts on. */
export class RpcError extends Error {
  readonly code: RpcErrorCode | undefined;
  constructor(message: string, code?: RpcErrorCode) {
    super(message);
    this.code = code;
  }
}

/** One WebSocket store plus React context-free hooks. No state library: a listener set and useSyncExternalStore. */
class Store {
  state: AppState = {
    connected: false,
    everConnected: false,
    rootId: 0,
    activeId: 0,
    bootedAt: 0,
    providers: [],
    convs: {},
    topics: {},
    errors: [],
    serverEpoch: 0,
    entries: [],
    fileMtimes: {},
    lastSeen: {},
    convSeen: {},
    selection: { kind: "none" },
    team: {},
  };
  #listeners = new Set<() => void>();
  #focusPersistence: FocusPersistence = browserFocusPersistence(browserStorage());
  #focusHydrated = false;
  #ws: WebSocket | undefined;
  #transcripts = new Map<number, ConversationTranscript>();
  /** Persistent watches (root, team members); re-attached with `from` after every reconnect. */
  #watched = new Set<number | "root">();
  /** Live claims from mounted views (`hold`), counted so one view's unmount never drops another's watch. */
  #holds = new Map<number, number>();
  /** The claim on the conversation the Agent panel shows; moves with `setActive`. */
  #activeHold: (() => void) | undefined;
  #rpcId = 0;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #termListeners = new Set<(message: TermServerMessage) => void>();
  #errorId = 0;
  #retryMs = 500;
  #listGen = 0;
  #branchesRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** After the first successful list, unknown paths stay unread when they appear later. */
  #seenBaseline = false;
  #baselineUnmarked = false;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  getSnapshot = () => this.state;

  #set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  constructor() {
    const marks = loadSeen();
    this.state.lastSeen = marks.lastSeen;
    this.state.convSeen = marks.convSeen;
    this.#baselineUnmarked = marks.convBaselineUnmarked;
  }

  /** Load persisted focus once, before the first render. */
  hydrateFocus(defaults: FocusState) {
    if (this.#focusHydrated) return;
    this.#focusHydrated = true;
    try {
      const loaded = this.#focusPersistence.load(defaults);
      this.#set({ selection: loaded.selection });
    } catch {
      this.#set({ selection: defaults.selection });
    }
  }

  select(selection: FocusSelection) {
    this.#commitFocus(selectFocus(this.state, selection));
  }

  #commitFocus(next: FocusState) {
    try {
      this.#focusPersistence.save(next);
    } catch {
      // private mode
    }
    this.#set({ selection: next.selection });
  }

  /** Mark a page viewed at `mtimeMs` (clears its unread dot). */
  markSeen(path: string, mtimeMs: number) {
    const fileMtimes = { ...this.state.fileMtimes, [path]: mtimeMs };
    const lastSeen =
      this.state.lastSeen[path] !== undefined && this.state.lastSeen[path]! >= mtimeMs
        ? this.state.lastSeen
        : { ...this.state.lastSeen, [path]: mtimeMs };
    if (lastSeen !== this.state.lastSeen) saveLastSeen(lastSeen);
    this.#set({ fileMtimes, lastSeen });
  }

  /** Only moves forward. Marking an unmarked conversation 0 keeps it out of the first-load baseline. */
  markConvSeen(conv: number, entryId: number) {
    if (entryId <= (this.state.convSeen[conv] ?? -1)) return;
    const convSeen = { ...this.state.convSeen, [conv]: entryId };
    saveConvSeen(convSeen);
    this.#set({ convSeen });
  }

  /** Clear unread dots for files in `scope`. Leaves other scopes alone. */
  markAllSeen(scope: TreeScope) {
    const lastSeen = markSeenInScope(this.state.lastSeen, this.state.fileMtimes, this.state.entries, scope);
    saveLastSeen(lastSeen);
    this.#set({ lastSeen });
  }

  /** Fetch the four config domains; later edits arrive as `config:<domain>` pushes. */
  async refreshConfig() {
    for (const domain of DOMAINS) {
      const document = await this.rpc("config_get", { domain });
      this.#set({ topics: { ...this.state.topics, [`config:${domain}`]: { document } } });
    }
  }

  async refreshWorkspace(path = "") {
    const gen = ++this.#listGen;
    try {
      const result = await this.rpc<WorkspaceList>("workspace_list", { path, depth: 1 });
      if (gen !== this.#listGen) return;
      this.#mergeList(path, result.entries);
    } catch {
      // keep the list we have; the next refresh tries again
    }
  }

  async refreshPagesIndex() {
    try {
      const index = await this.rpc<PageListIndex>("pages_list", { index: true });
      const next = pageIndexFromRows(this.state.lastSeen, this.state.fileMtimes, index.pages, index.truncated === true, {
        firstVisit: isFirstVisit(),
        baselined: this.#seenBaseline,
      });
      if (next.changed) saveLastSeen(next.lastSeen);
      this.#seenBaseline = next.seenBaseline;
      this.#set({ fileMtimes: next.fileMtimes, lastSeen: next.lastSeen });
    } catch {
      // unread and shortcuts keep what they have
    }
  }

  #mergeList(parent: string, children: WorkspaceEntry[]) {
    const kept = this.state.entries.filter((entry) => workspaceParentPath(entry.path) !== parent);
    this.#set({ entries: [...kept, ...children] });
  }

  #mergePageIndexPush(push: PagesIndexPush) {
    const fileMtimes = { ...this.state.fileMtimes };
    const updated = new Set(push.updates.map((row) => row.path));
    for (const row of push.updates) fileMtimes[`pages/${row.path}`] = row.mtimeMs;
    for (const path of push.changed) {
      if (path === "") continue;
      if (!updated.has(path)) delete fileMtimes[`pages/${path}`];
    }
    this.#set({ fileMtimes, topics: { ...this.state.topics, pages: push } });
    const parents = new Set<string>([""]);
    if (push.changed.some((path) => path === "")) parents.add("pages");
    for (const path of push.changed) {
      if (path === "") continue;
      parents.add(workspaceParentPath(`pages/${path}`));
    }
    for (const parent of parents) void this.refreshWorkspace(parent);
  }

  connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.#ws = ws;
    ws.onopen = () => {
      this.#retryMs = 500;
      this.#set({ connected: true, everConnected: true });
      for (const conv of new Set<number | "root">([...this.#watched, ...this.#holds.keys()])) this.#sendWatch(conv);
      void this.refreshWorkspace("");
      void this.refreshPagesIndex();
      void this.refreshConfig().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.reportError(`Failed to load config: ${message}`);
      });
      void this.refreshTeam();
    };
    ws.onmessage = (event) => this.#onMessage(JSON.parse(event.data as string) as ServerMessage);
    ws.onclose = () => {
      for (const pending of this.#pending.values()) pending.reject(new Error("connection to the factory lost"));
      this.#pending.clear();
      this.#set({ connected: false });
      setTimeout(() => this.connect(), this.#retryMs);
      this.#retryMs = Math.min(this.#retryMs * 2, 4000);
    };
  }

  /** Force-drop the socket (used by the drill's browser-side reconnect and the UI's "reconnect" action). */
  drop() {
    this.#ws?.close();
  }

  #transcriptFor(conv: number | "root"): ConversationTranscript {
    const id = conv === "root" ? this.state.rootId : conv;
    let transcript = this.#transcripts.get(id);
    if (!transcript) {
      transcript = new ConversationTranscript(
        (query, limit) => this.rpc<Awaited<ReturnType<EntryLoader>>>("entries_list", { conv: id, query, limit }),
        { pageSize: 40 },
      );
      this.#transcripts.set(id, transcript);
    }
    return transcript;
  }

  #onMessage(message: ServerMessage) {
    switch (message.t) {
      case "term.ready":
      case "term.data":
      case "term.exit":
      case "term.error":
        for (const listener of this.#termListeners) listener(message);
        return;
      case "hello": {
        const restarted = this.state.bootedAt !== 0 && this.state.bootedAt !== message.bootedAt;
        let restore: number | undefined;
        if (this.state.activeId === 0) {
          restore = loadActive();
        }
        this.#set({
          rootId: message.rootId,
          activeId: this.state.activeId || restore || message.rootId,
          bootedAt: message.bootedAt,
          providers: message.providers,
          serverEpoch: restarted ? this.state.serverEpoch + 1 : this.state.serverEpoch,
        });
        if (!this.#watched.has("root")) this.watch("root");
        void this.#loadBranches(restore);
        return;
      }
      case "ops": {
        // a conversation this tab no longer watches may still have ops in flight; its run is not known any more
        if (message.conv !== this.state.rootId && !this.#wanted(message.conv)) return;
        const previous = this.state.convs[message.conv] ?? EMPTY_CONV;
        const value = applyImmutable<ViewValue>(previous.value, message.ops as unknown as Op[]);
        const view = this.#transcriptFor(message.conv).merge(value as never);
        this.#set({ convs: { ...this.state.convs, [message.conv]: { value, items: view.items, docs: value.docs } } });
        if (previous.value === undefined && this.#baselineUnmarked && this.state.convSeen[message.conv] === undefined) {
          const newest = view.items.findLast((item) => item.kind === "entry");
          if (newest?.kind === "entry") this.markConvSeen(message.conv, newest.entry.id);
        }
        return;
      }
      case "rpc": {
        const pending = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.ok) pending?.resolve(message.result);
        else pending?.reject(new RpcError(message.error, message.code));
        return;
      }
      case "push": {
        // pages_* tools still notify here. The file tree reads workspace_list.
        if (message.topic === "pages") {
          this.#mergePageIndexPush(message.data as PagesIndexPush);
        } else if (message.topic === BRANCHES_TOPIC) {
          const tree = parseBranchesPush(message.data);
          if (tree) {
            if (uiState.get().showArchived) this.#scheduleBranchesRefresh();
            else this.#applyBranches(tree);
          }
        } else if (message.topic === "error") {
          this.reportError((message.data as { message: string }).message);
        } else {
          this.#set({ topics: { ...this.state.topics, [message.topic]: message.data } });
          if (message.topic === "config:settings") void this.refreshTeam();
          const selection = parseFocusPush(message.topic, message.data);
          if (selection) this.select(selection);
        }
        return;
      }
    }
  }

  /** False when the socket is not open: nothing was sent. */
  #send(message: ClientMessage): boolean {
    if (this.#ws?.readyState !== WebSocket.OPEN) return false;
    this.#ws.send(JSON.stringify(message));
    return true;
  }

  #sendWatch(conv: number | "root") {
    const transcript = this.#transcriptFor(conv);
    this.#send({ t: "watch", conv, from: transcript.resume?.from });
  }

  #wanted(conv: number): boolean {
    return this.#watched.has(conv) || (this.#holds.get(conv) ?? 0) > 0;
  }

  watch(conv: number | "root") {
    this.#watched.add(conv);
    if (this.#ws?.readyState === WebSocket.OPEN) this.#sendWatch(conv);
  }

  /** A mounted view claims `conv` live. The returned release drops this claim; the last claim unwatches a conversation no persistent watch keeps. */
  hold(conv: number): () => void {
    const count = this.#holds.get(conv) ?? 0;
    this.#holds.set(conv, count + 1);
    if (count === 0 && !this.#watched.has(conv) && this.#ws?.readyState === WebSocket.OPEN) this.#sendWatch(conv);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#release(conv);
    };
  }

  #release(conv: number) {
    const count = (this.#holds.get(conv) ?? 0) - 1;
    if (count > 0) {
      this.#holds.set(conv, count);
      return;
    }
    this.#holds.delete(conv);
    if (this.#watched.has(conv)) return;
    this.#send({ t: "unwatch", conv });
    this.#transcripts.delete(conv);
    // the last snapshot may show a run that has since ended; with no watch, the tab cannot know, so it forgets it
    const convs = { ...this.state.convs };
    delete convs[conv];
    this.#set({ convs });
  }

  /** Switch the composer and agent transcript to `conv`. Only the shown conversation, Lead and the team members stay watched; the rest is watched while a view holds it. */
  setActive(conv: number) {
    // claim the new conversation before dropping the old, so re-selecting one never unwatches it
    const release = this.#activeHold;
    this.#activeHold = conv === this.state.rootId ? undefined : this.hold(conv);
    release?.();
    this.#set({ activeId: conv });
    saveActive(conv);
  }

  /** Show `handle`'s conversation in the Agent panel. Focus is untouched. */
  selectAgent(handle: string) {
    const conv = this.state.team[handle];
    if (conv !== undefined) this.setActive(conv);
  }

  /** Reload the team index and keep every member watched, so its live state is always at hand. */
  async refreshTeam() {
    try {
      const team = await this.rpc<Record<string, number>>("team_agents");
      for (const [handle, conv] of Object.entries(team)) if (handle !== "lead" && !this.#watched.has(conv)) this.watch(conv);
      const selected = selectedAgentHandle(this.state);
      this.#set({ team });
      if (team[selected] === undefined) this.setActive(this.state.rootId);
      const state = await this.rpc<TeamState>("team_state");
      this.#set({ topics: { ...this.state.topics, team: state } });
    } catch (error) {
      if (error instanceof RpcError && error.code === "extension-off") {
        const activeWasMember = selectedAgentHandle(this.state) !== "lead";
        this.#set({ team: { lead: this.state.rootId }, topics: { ...this.state.topics, team: { rooms: {}, status: {} } } });
        if (activeWasMember) this.setActive(this.state.rootId);
      }
      // other failures leave the team view as it was; the next push or connect refreshes it
    }
  }

  onTerminal(listener: (message: TermServerMessage) => void): () => void {
    this.#termListeners.add(listener);
    return () => this.#termListeners.delete(listener);
  }

  terminalOpen(cols: number, rows: number) {
    this.#send({ t: "term.open", cols, rows });
  }

  terminalInput(data: string) {
    this.#send({ t: "term.input", data });
  }

  terminalResize(cols: number, rows: number) {
    this.#send({ t: "term.resize", cols, rows });
  }

  terminalClose() {
    this.#send({ t: "term.close" });
  }

  /** False when the message was not sent (no connection), so the caller keeps what the user typed. */
  submit(content: SubmitWireContent, whenBusy?: "steer" | "followUp"): boolean {
    const conv = this.state.activeId;
    return this.#send({ t: "submit", content, whenBusy, ...(conv !== this.state.rootId ? { conv } : {}) });
  }
  /** Withdraw `conv`'s queued inputs and stop its run. Other conversations keep going. */
  abort(conv = this.state.activeId) {
    this.#send({ t: "abort", ...(conv !== this.state.rootId ? { conv } : {}) });
  }
  continue() {
    const conv = this.state.activeId;
    this.#send({ t: "continue", ...(conv !== this.state.rootId ? { conv } : {}) });
  }
  dismissFailure(conv = this.state.activeId) {
    const current = this.state.convs[conv];
    if (!current) return;
    const live = current.docs["pi.live"] as { runFailure?: { taskId: number } } | undefined;
    if (live?.runFailure === undefined) return;
    if (!this.#send({ t: "dismiss-failure", taskId: live.runFailure.taskId, ...(conv !== this.state.rootId ? { conv } : {}) })) return;
    const docs = { ...current.docs, "pi.live": { ...live, runFailure: undefined } };
    const value = current.value ? { ...current.value, docs } : undefined;
    this.#set({ convs: { ...this.state.convs, [conv]: { ...current, ...(value ? { value } : {}), docs } } });
  }

  /** Stop the current run (drops other inbox items), then submit `content` as a fresh turn. */
  interruptSend(content: SubmitWireContent) {
    const conv = this.state.activeId;
    this.#send({ t: "interrupt", content, ...(conv !== this.state.rootId ? { conv } : {}) });
  }

  async branch(args: BranchArgs): Promise<void> {
    const { conv } = await this.rpc<BranchResult>("conversation_branch", args);
    this.setActive(conv);
  }

  #scheduleBranchesRefresh() {
    if (this.#branchesRefreshTimer !== undefined) return;
    this.#branchesRefreshTimer = setTimeout(() => {
      this.#branchesRefreshTimer = undefined;
      void this.refreshBranches();
    }, 250);
  }

  async refreshBranches() {
    const before = this.state.topics[BRANCHES_TOPIC];
    try {
      const showArchived = uiState.get().showArchived;
      const tree = await this.rpc<BranchTree>("conversation_branches", showArchived ? { showArchived: true } : {});
      if (this.state.topics[BRANCHES_TOPIC] === before) this.#applyBranches(tree);
    } catch (error) {
      if (error instanceof RpcError) console.error("Could not load conversations", error);
    }
  }

  async #loadBranches(restore?: number) {
    await this.refreshBranches();
    if (restore === undefined || this.state.activeId !== restore) return;
    const tree: BranchTree | undefined = this.state.topics[BRANCHES_TOPIC];
    const onTree =
      tree !== undefined &&
      tree.roots.some((root) => root.conversationId === restore || findBranch(root, restore) !== undefined);
    this.setActive(onTree ? restore : this.state.rootId);
  }

  async archiveConversation(conv: ConversationId, archived = true) {
    const before: BranchTree | undefined = this.state.topics[BRANCHES_TOPIC];
    await this.rpc("conversation_archive", archived ? { conv } : { conv, archived: false });
    await this.refreshBranches();
    if (!archived || uiState.get().showArchived) return;
    const active = this.state.activeId;
    for (const root of before?.roots ?? []) {
      const found = findBranch(root, conv);
      if (found !== undefined) {
        if (active === conv || findBranch(found.branch, active) !== undefined) this.setActive(found.source.conversationId);
        return;
      }
      if (root.conversationId === conv) {
        if (active === conv || findBranch(root, active) !== undefined) this.setActive(root.spawnParentId ?? this.state.rootId);
        return;
      }
    }
  }

  focusSpawnOnLead(leadId: ConversationId, entryId: EntryId) {
    this.setActive(leadId);
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-entry="${entryId}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.classList.add("spawn-highlight");
      window.setTimeout(() => el?.classList.remove("spawn-highlight"), 2000);
    });
  }

  #applyBranches(tree: BranchTree) {
    const replaced = this.state.topics[BRANCHES_TOPIC] !== undefined;
    this.#set({ topics: { ...this.state.topics, [BRANCHES_TOPIC]: tree } });
    for (const root of tree.roots) {
      // Lead and team members keep live run state; helpers and branches are watched only while shown or held, and the tree's latestEntryId stands in for their unread marks
      if (root.handle !== undefined && !this.#watched.has(root.conversationId)) this.watch(root.conversationId);
      if (!this.#baselineUnmarked) continue;
      // first load counts what exists as seen; a branch that appears later starts unseen
      for (const branch of branchesOf(root)) this.markConvSeen(branch.conversationId, replaced ? 0 : (branch.latestEntryId ?? 0));
    }
  }

  async newSession(handoff?: string) {
    const target = this.state.team[selectedAgentHandle(this.state)] ?? this.state.rootId;
    const args = {
      ...(handoff === undefined ? {} : { handoff }),
      ...(target === this.state.rootId ? {} : { conv: target }),
    };
    await this.rpc("session_new", Object.keys(args).length === 0 ? undefined : args);
    this.setActive(target);
  }

  dismissError(id: number) {
    this.#set({ errors: this.state.errors.filter((error) => error.id !== id) });
  }

  /** Show a failed action in the error banners. */
  reportError(message: string) {
    this.#set({ errors: [...this.state.errors.slice(-4), { id: ++this.#errorId, message }] });
  }

  /** Rejects at once while disconnected, and on a lost connection, so no caller waits on a reply that cannot come. */
  rpc<T = unknown>(method: OperationName | IntegrationOperationName, params?: unknown): Promise<T> {
    if (this.#ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`${method}: not connected to the factory`));
    const id = ++this.#rpcId;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.#send({ t: "rpc", id, method, params });
    });
  }

  async loadEarlier(conv: number) {
    const view = await this.#transcriptFor(conv).loadEarlier(BACKGROUND_CONTEXT);
    this.#patchItems(conv, view.items);
  }
  async fillGap(conv: number, gap: Extract<TranscriptItem, { kind: "gap" }>) {
    const view = await this.#transcriptFor(conv).fillGap(gap, BACKGROUND_CONTEXT);
    this.#patchItems(conv, view.items);
  }
  #patchItems(conv: number, items: readonly TranscriptItem[]) {
    const previous = this.state.convs[conv] ?? EMPTY_CONV;
    this.#set({ convs: { ...this.state.convs, [conv]: { ...previous, items } } });
  }
}

declare global {
  interface Window {
    __swf?: Store;
  }
}

export const store = new Store();
if (typeof window !== "undefined") window.__swf = store;

export function useApp(): AppState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useConv(conv: number): ConvState {
  return useApp().convs[conv] ?? EMPTY_CONV;
}
export function useTopic<K extends KnownTopic>(topic: K): TopicMap[K] | undefined;
export function useTopic<T = unknown>(topic: string): T | undefined;
export function useTopic(topic: string): unknown {
  return useApp().topics[topic];
}
/** The current document of a .swf config domain (settings, cron, themes, ui), or undefined until fetched. */
export function useConfig<K extends Domain>(domain: K): ConfigDomainMap[K] | undefined {
  const push = useApp().topics[`config:${domain}`] as ConfigPush<K> | undefined;
  return push?.document;
}
