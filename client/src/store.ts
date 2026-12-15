import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript, type EntryLoader, type TranscriptItem } from "@earendil-works/pi-durable";
import { useSyncExternalStore } from "react";
import { DOMAINS, type Domain } from "../../shared/domains.ts";
import type { ConfigDomainMap, ConfigPush } from "../../shared/config-types.ts";
import { branchesOf, findBranch, owningRoot, parseBranchesPush, type BranchArgs, type BranchResult, type BranchTree, type RewriteResult, type ConversationId, type EntryId } from "../../shared/branches.ts";
import type { TeamState } from "../../shared/team.ts";
import {
  BRANCHES_TOPIC,
  parseFocusPush,
  AGENT_SURFACE_TOPIC,
  parseAgentSurfacePush,
  AGENT_SURFACE_VIEW_ID,
  type EnabledProvider,
  type KnownTopic,
  type PageListIndex,
  type PagesIndexPush,
  type SubmitWireContent,
  type TopicMap,
  type WorkspaceEntry,
  type WorkspaceList,
} from "../../shared/protocol.ts";
import { workspaceParentPath } from "./files.ts";
import type { IntegrationOperationName, OperationName } from "../../shared/operation-names.ts";
import type { CollectionsPush } from "../../shared/collections.ts";
import { CollectionsFeed } from "./collections/feed.ts";
import { NO_SELECTION, parseSelectionHash, selectionHash, selectionKey, type ViewerDoc, type ViewerSelection } from "./viewer/model.ts";
import type { TreeScope } from "./navigator/scope.ts";
import { markSeenInScope, pageIndexFromRows } from "./navigator/unread.ts";
import { markCardSeen, syncCardSeen, type CardSeen, type ListCard } from "./collections/card-seen.ts";
import { isFirstVisit, loadActive, loadCardSeen, loadSeen, saveActive, saveCardSeen, saveConvSeen, saveLastSeen } from "./store-storage.ts";
import { uiState } from "./uistate.ts";
import { WsClient, RpcError } from "./ws-client.ts";

type ModelMessage = {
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

const warnedEntryData = new Set<number>();

/** An entry row whose data is an object or absent, the shape every pi and swf entry kind writes. */
export function isEntryItem(item: TranscriptItem): item is Extract<TranscriptItem, { kind: "entry" }> & { readonly entry: EntryRecord } {
  if (item.kind !== "entry") return false;
  const { data, id, kind } = item.entry;
  if (data === undefined || (typeof data === "object" && data !== null && !Array.isArray(data))) return true;
  if (!warnedEntryData.has(id)) {
    warnedEntryData.add(id);
    console.warn(`[swf] skipping transcript entry ${id} (${kind}): data must be an object, got ${data === null ? "null" : Array.isArray(data) ? "array" : typeof data}`);
  }
  return false;
}

type ViewValue = {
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
  /** What each collection card said when this browser last saw it; a card that differs now is unseen. */
  cardSeen: CardSeen;
  /** The document the Detail shows, or none. */
  selection: ViewerSelection;
  /** The Agent surface was pushed while it was not shown: its row in the Navigator carries a dot. */
  surfaceUnread: boolean;
  /** When the Agent surface was last pushed this session. */
  surfaceAt: number | undefined;
  /** Team handle to conversation id: `lead` and every projected member. */
  team: Record<string, number>;
};

/** Selected agent's handle, derived from `activeId`, `team`, and the branch tree (defaulting to `"lead"`). */
export function selectedAgentHandle(state: Pick<AppState, "activeId" | "team" | "topics">): string {
  const conv = state.activeId;
  const direct = Object.keys(state.team).find((handle) => state.team[handle] === conv);
  if (direct !== undefined) return direct;
  const tree = state.topics[BRANCHES_TOPIC];
  if (!tree) return "lead";
  const owning = owningRoot(tree, conv);
  if (owning?.handle !== undefined) return owning.handle;
  return owning?.spawnParentId !== undefined ? (owningRoot(tree, owning.spawnParentId)?.handle ?? "lead") : "lead";
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const EMPTY_CONV: ConvState = { items: [], docs: {} };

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
    cardSeen: loadCardSeen(),
    selection: NO_SELECTION,
    surfaceUnread: false,
    surfaceAt: undefined,
    team: {},
  };
  #listeners = new Set<() => void>();
  /** The agent-declared collections: registry, lists and open details (client/src/collections). */
  readonly collections = new CollectionsFeed((method, params) => this.rpc(method, params));
  #detailHydrated = false;
  #wsClient: WsClient;
  #transcripts = new Map<number, ConversationTranscript>();
  #activeHold: (() => void) | undefined;
  #errorId = 0;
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
    this.collections.subscribe(() => this.#syncCardSeen());

    this.#wsClient = new WsClient({
      onOpen: () => {
        this.#set({ connected: true, everConnected: true });
        void this.refreshWorkspace("");
        void this.refreshPagesIndex();
        void this.refreshConfig().catch((error) => this.reportError(`Failed to load config: ${errorMessage(error)}`));
        void this.refreshTeam();
      },
      onConnectedChange: (connected) => {
        this.#set({ connected });
      },
      onMessage: (message) => {
        switch (message.t) {
          case "hello": {
            const restarted = this.state.bootedAt !== 0 && this.state.bootedAt !== message.bootedAt;
            const restore = this.state.activeId === 0 ? loadActive() : undefined;
            this.#set({
              rootId: message.rootId,
              activeId: this.state.activeId || restore || message.rootId,
              bootedAt: message.bootedAt,
              providers: message.providers,
              serverEpoch: restarted ? this.state.serverEpoch + 1 : this.state.serverEpoch,
            });
            if (!this.#wsClient.hasWatch("root")) this.watch("root");
            void this.#loadBranches(restore);
            this.collections.load().catch((error) => this.reportError(`Could not load collections: ${errorMessage(error)}`));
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
            if (message.ok) {
              this.#wsClient.resolveRpc(message.id, message.ok, message.result, undefined, undefined);
            } else {
              this.#wsClient.resolveRpc(message.id, message.ok, undefined, message.error, message.code);
            }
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
            } else if (message.topic === "collections") {
              this.collections.applyPush(message.data as CollectionsPush);
            } else if (message.topic === "error") {
              this.reportError((message.data as { message: string }).message);
            } else {
              this.#set({
                topics: { ...this.state.topics, [message.topic]: message.data },
                ...(message.topic === AGENT_SURFACE_TOPIC
                  ? { surfaceUnread: this.state.surfaceUnread || !this.#showsSurface(this.state.selection), surfaceAt: Date.now() }
                  : {}),
              });
              if (message.topic === "config:settings") void this.refreshTeam();
              // an agent's push shows only when the Detail shows nothing; otherwise it waits in the Navigator
              const pushed = parseFocusPush(message.topic, message.data);
              if (pushed && this.state.selection.kind === "none") this.open(pushed);
            }
            return;
          }
        }
      },
    });
  }

  /** Read the document in the URL (`#open=...`) and follow browser Back/Forward, once, before the first render. */
  hydrateDetail() {
    if (this.#detailHydrated) return;
    this.#detailHydrated = true;
    if (typeof window === "undefined") return;
    const syncFromUrl = () => this.#show(parseSelectionHash(window.location.hash), false);
    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    window.addEventListener("hashchange", syncFromUrl);
  }

  /** Show a document in the Detail. */
  open(doc: ViewerDoc) {
    this.#show(doc, true);
  }

  /** Show nothing: the Detail's close button. */
  close() {
    this.#show(NO_SELECTION, true);
  }

  #showsSurface(selection: ViewerSelection): boolean {
    return selection.kind === "view" && selection.id === AGENT_SURFACE_VIEW_ID;
  }

  #show(selection: ViewerSelection, push: boolean) {
    if (selectionKey(selection) === selectionKey(this.state.selection)) return;
    if (push && typeof window !== "undefined") {
      try {
        const url = `${window.location.pathname}${window.location.search}${selectionHash(selection)}`;
        window.history.pushState(null, "", url);
      } catch {
        // a sandboxed frame may refuse pushState; in-memory selection still updates
      }
    }
    this.#set({ selection, surfaceUnread: this.state.surfaceUnread && !this.#showsSurface(selection) });
  }

  /** Mark a page viewed at `mtimeMs` (clears its unread dot). */
  markSeen(path: string, mtimeMs: number) {
    const fileMtimes = { ...this.state.fileMtimes, [path]: mtimeMs };
    const seen = this.state.lastSeen[path];
    const lastSeen = seen !== undefined && seen >= mtimeMs ? this.state.lastSeen : { ...this.state.lastSeen, [path]: mtimeMs };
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

  /** `card` of collection `id` has been looked at: it stops being unseen until it changes again. */
  markCardSeen(id: string, card: ListCard) {
    this.#setCardSeen(markCardSeen(this.state.cardSeen, id, card));
  }

  /** Each time a list loads: new collections count as seen, gone cards drop their mark, and the card open in the Detail stays seen. */
  #syncCardSeen() {
    const { lists } = this.collections.getSnapshot();
    let cardSeen = syncCardSeen(this.state.cardSeen, lists);
    const open = this.state.selection;
    const card = open.kind === "collection" && open.item !== undefined ? lists[open.id]?.value?.cards.find((each) => each.id === open.item) : undefined;
    if (open.kind === "collection" && card) cardSeen = markCardSeen(cardSeen, open.id, card);
    this.#setCardSeen(cardSeen);
  }

  #setCardSeen(cardSeen: CardSeen) {
    if (cardSeen === this.state.cardSeen) return;
    saveCardSeen(cardSeen);
    this.#set({ cardSeen });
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
    const parents = new Set<string>([""]);
    for (const path of push.changed) {
      if (path === "") {
        parents.add("pages");
        continue;
      }
      if (!updated.has(path)) delete fileMtimes[`pages/${path}`];
      parents.add(workspaceParentPath(`pages/${path}`));
    }
    this.#set({ fileMtimes, topics: { ...this.state.topics, pages: push } });
    for (const parent of parents) void this.refreshWorkspace(parent);
  }

  connect() {
    this.#wsClient.connect();
  }

  #transcriptFor(conv: number | "root"): ConversationTranscript {
    const id = conv === "root" ? this.state.rootId : conv;
    let transcript = this.#transcripts.get(id);
    if (!transcript) {
      transcript = new ConversationTranscript(
        (query, limit) => this.rpc<Awaited<ReturnType<EntryLoader>>>("entries_list", { conv: id, ...query, limit }),
        { pageSize: 40 },
      );
      this.#transcripts.set(id, transcript);
    }
    return transcript;
  }

  /** Lead's conversation is watched as "root"; a second watch by its id would be the same stream again. */
  #isWatched(conv: number): boolean {
    return this.#wsClient.hasWatch(conv) || (conv === this.state.rootId && this.#wsClient.hasWatch("root"));
  }

  #wanted(conv: number): boolean {
    return this.#wsClient.hasWatch(conv) || this.#wsClient.hasHold(conv);
  }

  watch(conv: number | "root") {
    this.#wsClient.watch(conv, (c) => this.#transcriptFor(c).resume?.from);
  }

  /** A mounted view claims `conv` live. The returned release drops this claim; the last claim unwatches a conversation no persistent watch keeps. */
  hold(conv: number): () => void {
    return this.#wsClient.addHold(conv, (c) => this.#transcriptFor(c).resume?.from);
  }

  #release(conv: number) {
    const fullyReleased = this.#wsClient.releaseHold(conv);
    if (fullyReleased) {
      this.#transcripts.delete(conv);
      // the last snapshot may show a run that has since ended; with no watch, the tab cannot know, so it forgets it
      const convs = { ...this.state.convs };
      delete convs[conv];
      this.#set({ convs });
    }
  }

  /** Switch the composer and agent transcript to `conv`. Only the shown conversation, Lead and the team members stay watched; the rest is watched while a view holds it. */
  setActive(conv: number) {
    // moving to another conversation closes a room open in the Talk column; restoring the shown one keeps it
    if (conv !== this.state.activeId) uiState.setRoom(undefined);
    // claim the new conversation before dropping the old, so re-selecting one never unwatches it
    const release = this.#activeHold;
    this.#activeHold = conv === this.state.rootId ? undefined : this.hold(conv);
    release?.();
    this.#set({ activeId: conv });
    saveActive(conv);
  }

  /** Show `handle`'s conversation in the Agent panel, closing any room open there. Focus is untouched. */
  selectAgent(handle: string) {
    const conv = this.state.team[handle];
    if (conv === undefined) return;
    uiState.setRoom(undefined);
    this.setActive(conv);
  }

  /**
   * Reload the team index and keep every member watched, so its live state is always at hand. With the team extension
   * switched off, Lead is the whole index, but team_state still answers: Lead's decisions and notes wait there.
   */
  async refreshTeam() {
    let team: Record<string, number>;
    try {
      team = await this.rpc<Record<string, number>>("team_agents");
    } catch (error) {
      // other failures leave the team view as it was; the next push or connect refreshes it
      if (!(error instanceof RpcError && error.code === "extension-off")) return;
      team = { lead: this.state.rootId };
    }
    for (const [handle, conv] of Object.entries(team)) if (handle !== "lead" && !this.#isWatched(conv)) this.watch(conv);
    const selected = selectedAgentHandle(this.state);
    this.#set({ team });
    if (team[selected] === undefined) this.setActive(this.state.rootId);
    try {
      const state = await this.rpc<TeamState>("team_state");
      this.#set({ topics: { ...this.state.topics, team: state } });
    } catch {
      // the next team push carries it
    }
  }

  #convScope(conv: number): { conv?: number } {
    return conv !== this.state.rootId ? { conv } : {};
  }

  /**
   * Send input to `conv`, the conversation on screen unless the composer addressed another agent. False when the message
   * was not sent (no connection), so the caller keeps what the user typed.
   */
  submit(content: SubmitWireContent, whenBusy?: "steer" | "followUp", conv = this.state.activeId): boolean {
    return this.#wsClient.send({ t: "submit", content, whenBusy, ...this.#convScope(conv) });
  }
  /** Stop `conv`'s current run; its queued inputs stay queued (swf-xoaz). Other conversations keep going. */
  abort(conv = this.state.activeId) {
    this.#wsClient.send({ t: "abort", ...this.#convScope(conv) });
  }
  continue() {
    this.#wsClient.send({ t: "continue", ...this.#convScope(this.state.activeId) });
  }
  dismissFailure(conv = this.state.activeId) {
    const current = this.state.convs[conv];
    if (!current) return;
    const live = current.docs["pi.live"] as { runFailure?: { taskId: number } } | undefined;
    if (live?.runFailure === undefined) return;
    if (!this.#wsClient.send({ t: "dismiss-failure", taskId: live.runFailure.taskId, ...this.#convScope(conv) })) return;
    const docs = { ...current.docs, "pi.live": { ...live, runFailure: undefined } };
    this.#set({ convs: { ...this.state.convs, [conv]: { ...current, ...(current.value ? { value: { ...current.value, docs } } : {}), docs } } });
  }

  async branch(args: BranchArgs): Promise<void> {
    const { conv } = await this.rpc<BranchResult>("conversation_branch", args);
    this.setActive(conv);
  }

  /**
   * Rewind the seat that holds `activeId` to before `prompt` and continue with `content` as its mainline. The server
   * keeps the old conversation as an archived branch; the seat's id changes, so every id this store holds for it moves.
   */
  async rewrite(args: { prompt: EntryId; content: SubmitWireContent }): Promise<void> {
    const result = await this.rpc<RewriteResult>("conversation_rewrite", { conv: this.state.activeId, ...args });
    this.#adoptSeat(result.handle, result.conv);
    this.setActive(result.conv);
    void this.refreshBranches();
  }

  /** A seat's mainline is now `conv` (a rewrite, here or in another tab): follow it, since Lead's id is also the "root" this store watches. */
  #adoptSeat(handle: string, conv: number) {
    const lead = handle === "lead";
    const old = lead ? this.state.rootId : this.state.team[handle];
    if (old === conv) return;
    if (lead) this.#wsClient.forgetRoot();
    this.#set({ ...(lead ? { rootId: conv } : {}), team: { ...this.state.team, [handle]: conv } });
    this.watch(conv);
    if (old === undefined) return;
    if (this.state.activeId === old) this.setActive(conv);
    this.#wsClient.unwatch(old);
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
    const tree = this.state.topics[BRANCHES_TOPIC];
    const onTree = tree?.roots.some((root) => root.conversationId === restore || findBranch(root, restore) !== undefined) ?? false;
    this.setActive(onTree ? restore : this.state.rootId);
  }

  /** Archive or restore a conversation; a failure shows in the error banners. */
  async archiveConversation(conv: ConversationId, archived = true) {
    const before = this.state.topics[BRANCHES_TOPIC];
    const done = await this.#reported(archived ? "Could not archive" : "Could not restore", this.rpc("conversation_archive", archived ? { conv } : { conv, archived: false }));
    if (!done) return;
    await this.refreshBranches();
    if (!archived || uiState.get().showArchived) return;
    const active = this.state.activeId;
    for (const root of before?.roots ?? []) {
      const found = findBranch(root, conv);
      const target =
        found !== undefined
          ? { node: found.branch, fallback: found.source.conversationId }
          : root.conversationId === conv
            ? { node: root, fallback: root.spawnParentId ?? this.state.rootId }
            : undefined;
      if (!target) continue;
      if (active === conv || findBranch(target.node, active) !== undefined) this.setActive(target.fallback);
      return;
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
      // a seat whose mainline another tab rewrote: its root here is the new conversation
      if (root.handle !== undefined && this.state.rootId !== 0 && (root.handle === "lead" ? this.state.rootId : this.state.team[root.handle]) !== undefined) {
        this.#adoptSeat(root.handle, root.conversationId);
      }
      // Lead and team members keep live run state; helpers and branches are watched only while shown or held, and the tree's latestEntryId stands in for their unread marks
      if (root.handle !== undefined && !this.#isWatched(root.conversationId)) this.watch(root.conversationId);
      if (!this.#baselineUnmarked) continue;
      // first load counts what exists as seen; a branch that appears later starts unseen
      for (const branch of branchesOf(root)) this.markConvSeen(branch.conversationId, replaced ? 0 : (branch.latestEntryId ?? 0));
    }
  }

  /** Compact a conversation's context; a failure shows in the error banners. */
  async compact(conv: ConversationId) {
    await this.#reported("Could not compact", this.rpc("context_compact", { conv }));
  }

  /** A read whose failure shows in the error banners as `what: reason`; resolves to undefined then, so no caller mistakes a failure for an empty result. */
  async read<T>(what: string, method: OperationName | IntegrationOperationName, params?: unknown): Promise<T | undefined> {
    try {
      return await this.rpc<T>(method, params);
    } catch (error) {
      this.reportError(`${what}: ${errorMessage(error)}`);
      return undefined;
    }
  }

  async #reported(what: string, call: Promise<unknown>): Promise<boolean> {
    try {
      await call;
      return true;
    } catch (error) {
      this.reportError(`${what}: ${errorMessage(error)}`);
      return false;
    }
  }

  dismissError(id: number) {
    this.#set({ errors: this.state.errors.filter((error) => error.id !== id) });
  }

  /** Show a failed action in the error banners. */
  reportError(message: string) {
    // a polled read that keeps failing shows one banner, not one per poll
    if (this.state.errors.at(-1)?.message === message) return;
    this.#set({ errors: [...this.state.errors.slice(-4), { id: ++this.#errorId, message }] });
  }

  /** Rejects at once while disconnected, and on a lost connection, so no caller waits on a reply that cannot come. */
  rpc<T = unknown>(method: OperationName | IntegrationOperationName, params?: unknown): Promise<T> {
    return this.#wsClient.rpc<T>(method, params);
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

export const store = new Store();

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
/** The current document of a .swf config domain (settings, cron, ui), or undefined until fetched. */
export function useConfig<K extends Domain>(domain: K): ConfigDomainMap[K] | undefined {
  const push = useApp().topics[`config:${domain}`] as ConfigPush<K> | undefined;
  return push?.document;
}
