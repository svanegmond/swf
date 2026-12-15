import type { Context } from "@earendil-works/chord/context";
import {
  defineDoc,
  defineTask,
  InboxDoc,
  LiveDoc,
  type ConversationId,
  type DocumentReader,
  type EntryQuery,
  type EntryRecord,
  type Conversation,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable";
import { addressees, ANSWER_ENTRY, circuitBreakerRefusal, DELIVERY_ENTRY, POST_ENTRY, ROOM_MIN_AGENTS, roomActivity, TEAM_ROOM, type AnswerData, type OperatorItem, type PostData, type PostRow, type RoomRecord, type StatusLine, type TeamState } from "../shared/team.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import type { Settings } from "./config.ts";
import { roster, TeamAgents } from "./team.ts";

const TeamRooms = defineDoc<Record<string, RoomRecord>>({ kind: "team.rooms", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
export const TeamStatus = defineDoc<Record<string, StatusLine>>({ kind: "team.status", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
/** Last post id each participant has been given for a room (`${room}:${handle}` → `pN`). */
const TeamCursors = defineDoc<Record<string, string>>({ kind: "team.cursors", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
/** What agents put to the operator in their own conversations: open decisions and unseen notes. `seq` numbers the ids. */
const TeamOperator = defineDoc<{ seq: number; items: Record<string, OperatorItem> }>({ kind: "team.operator", version: 1, scope: "session", initial: () => ({ seq: 0, items: {} }), checkpointWhen: () => true });

const CATCH_UP_CAP = 20;

/** Per room post counter behind post ids. */
const RoomLog = defineDoc<{ posts: number }>({
  kind: "team.room",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ posts: 0 }),
  checkpointWhen: () => false,
});

/** Harness commits for the browser, a tool call's commits for an agent. */
type Access = DocumentReader & { commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T> };

type DeliveryInput = { room: string; post: string; author: string; conv: ConversationId; recipient?: string; content: string; hop: number; since?: string; multiple?: boolean };
/** The room post and hop this entry delivered to one participant. `since` is the participant's cursor before this delivery, for bulk-landing coalescing; `multiple` marks >1 post addressing this participant. */
type DeliveryData = { room: string; post: string; author: string; hop: number; since?: string; multiple?: boolean };
/** Hop and the delivery that started this run, when the generation was woken by a room post. `post` is omitted when >1 post addressed the agent; `delivery` is omitted when >1 room woke the same turn. */
export type InRun = { hop: number; delivery?: { room: string; post?: string } };

type AbortSubmission = (id: SubmissionId, context: Context, conversationId: ConversationId) => Promise<string>;

async function* scan(tx: Tx, query: EntryQuery): AsyncGenerator<EntryRecord> {
  let cursor;
  do {
    const page = await tx.scanEntries(query, 200, cursor);
    yield* page.items;
    cursor = page.next;
  } while (cursor !== undefined);
}

function formatTimestamp(at: number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function postNum(id: string): number {
  return Number(id.slice(1));
}

function addressNoteFor(post: PostData, recipient: string | undefined, timeline: PostData[]): string {
  if (recipient === undefined || post.author === recipient) return "";
  if (post.mentions.includes(recipient)) return "mentions you";
  if (post.mentions.includes("all")) return "mentions all";
  const target = post.replyTo === undefined ? undefined : timeline.find((each) => each.id === post.replyTo);
  if (target?.author === recipient) return "reply to you";
  return "";
}

/** The parenthesised qualifiers of a post header: what it replies to, and why it reached the recipient. Each fact once. */
function qualifiersOf(post: PostData, recipient: string | undefined, timeline: PostData[]): string[] {
  const note = addressNoteFor(post, recipient, timeline);
  if (post.replyTo === undefined) return note ? [note] : [];
  if (note === "reply to you") return [`reply to your ${post.replyTo}`];
  return [`reply to ${post.replyTo}`, note].filter(Boolean);
}

function addressedSummary(post: PostData, name: (handle: string) => string, timeline: PostData[], recipient?: string): string {
  const to = addressees(post, timeline).map(name);
  const qualifiers = qualifiersOf(post, recipient, timeline);
  const paren = qualifiers.length ? ` (${qualifiers.join(", ")})` : "";
  return `${name(post.author)}${to.length ? ` → ${to.join(", ")}` : ""}${paren}`;
}

function postLine(post: PostData, name: (handle: string) => string, timeline: PostData[], recipient?: string): string {
  return `${post.id} ${addressedSummary(post, name, timeline, recipient)} [${formatTimestamp(post.at)}]\n${post.text}`;
}

function roomDelivery(item: { mode?: string; entry?: unknown }, room: string): DeliveryData | undefined {
  const entry = item.entry as { kind?: string; data?: DeliveryData } | undefined;
  return item.mode !== "write" && entry?.kind === DELIVERY_ENTRY && entry.data?.room === room ? entry.data : undefined;
}

function roomStateText(room: RoomRecord): string {
  return room.open ? "open" : `closed: ${room.summary ?? ""}`;
}

/** Rooms, posts, delivery and status lines: the one writer behind the team tools and the team RPCs. */
export class Rooms {
  readonly effective: EffectiveSettings;
  #abortSubmission?: AbortSubmission;
  #deliveryChains = new Map<string, Promise<void>>();

  /** Bind `harness.abortSubmission` after Harness.open so queued deliveries for the same room can be bulk-landed. */
  bindAbortSubmission(abort: AbortSubmission): void {
    this.#abortSubmission = abort;
  }

  /** Serialize concurrent delivery tasks for the same `(conv, room)` so burst mentions always coalesce cleanly. */
  async #serialized(key: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.#deliveryChains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = () => {
      if (this.#deliveryChains.get(key) === tail) this.#deliveryChains.delete(key);
    };
    const tail = next.then(cleanup, cleanup);
    this.#deliveryChains.set(key, tail);
    await next;
  }

  /** One post reaching one participant's own conversation. Request ids make a restart deliver it once. */
  readonly Delivery = defineTask<DeliveryInput, { phase: "deliver" }, null>({
    name: "team.delivery",
    version: 1,
    initial: () => ({ phase: "deliver" }),
    phases: {
      deliver: async (task, runtime, taskContext) => {
        const { room, post, author, conv, hop } = task.input;
        await this.#serialized(`${conv}:${room}`, async () => {
          if (this.effective.settings.team.paused === true) {
            if (task.input.recipient !== undefined) {
              const key = `${room}:${task.input.recipient}`;
              await runtime.commit(async (tx) => {
                const cursors = await tx.doc(TeamCursors);
                const current = cursors[key];
                if (current !== undefined && postNum(current) >= postNum(post)) {
                  if (task.input.since === undefined) delete cursors[key];
                  else cursors[key] = task.input.since;
                }
                return undefined;
              }, taskContext);
            }
            return;
          }
          const record = (await runtime.snapshot(TeamRooms, taskContext))?.[room];
          const agent = (await runtime.conversation(conv, taskContext))!;
          if (record?.open) {
            let content = task.input.content;
            let effectiveSince = task.input.since;
            let multiple = task.input.multiple === true;
            let coalesced = false;
            if (this.#abortSubmission) {
              const items = (await runtime.snapshot(InboxDoc, conv, taskContext))?.items ?? [];
              for (const item of items) {
                const delivery = roomDelivery(item, room);
                if (!delivery) continue;
                const res = await this.#abortSubmission(item.id, taskContext, conv);
                if (res === "aborted" && !coalesced) {
                  effectiveSince = delivery.since;
                  coalesced = true;
                }
              }
            }
            if (coalesced) {
              let timeline: PostData[] = [];
              await runtime.commit(async (tx) => {
                timeline = await this.#posts(tx, record.conv);
                return undefined;
              }, taskContext);
              const upto = timeline.findIndex((p) => p.id === post);
              const slice = upto === -1 ? timeline : timeline.slice(0, upto + 1);
              const built = this.#deliveryFromCursor(room, record.title, task.input.recipient, effectiveSince, slice);
              content = built.content;
              multiple = built.multiple;
            }
            const data: DeliveryData = {
              room,
              post,
              author,
              hop,
              ...(effectiveSince !== undefined ? { since: effectiveSince } : {}),
              ...(multiple ? { multiple: true } : {}),
            };
            await agent.submit(
              { type: "input", content, whenBusy: "followUp", requestId: `team:${task.id}`, entry: { kind: DELIVERY_ENTRY, data } },
              taskContext,
            );
          }
        });
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext);
      },
    },
    abort: (_task, runtime, taskContext) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
  });

  /** Told after each post is committed (room id and author handle, nothing of the text): the exporter counts them. */
  readonly postListeners: ((room: string, author: string) => void)[] = [];

  constructor(effective: EffectiveSettings) {
    this.effective = effective;
  }

  name(handle: string): string {
    const { settings } = this.effective;
    if (handle === "operator") return settings.team.operator ?? "Operator";
    if (handle === "all") return "all";
    return roster(settings).find((agent) => agent.handle === handle)?.name ?? handle;
  }

  /**
   * Append a post and deliver it. Caller must finish every read (`TeamRooms`, `TeamCursors`, `TeamAgents`, `#posts`)
   * before the first write in this transaction; `prior` / `cursors` / `index` are those reads.
   */
  async #append(
    tx: Tx,
    room: string,
    record: RoomRecord,
    author: string,
    text: string,
    mentions: string[],
    hop: number,
    replyTo: string | undefined,
    prior: PostData[],
    cursors: Record<string, string>,
    index: Record<string, ConversationId>,
  ): Promise<{ post: PostData; paused: boolean }> {
    if (!record.open) throw new Error(`room ${room} is closed`);
    if (text.trim() === "") throw new Error("a post needs text");
    const agents = roster(this.effective.settings);
    const handleOf = (mention: string) => {
      const word = mention.replace(/^@/, "").toLowerCase();
      return agents.find((agent) => agent.handle === word || agent.name.toLowerCase() === word)?.handle ?? (word === "all" ? word : mention);
    };
    const addressed = author === "operator" && mentions.length === 0 && replyTo === undefined ? ["all"] : mentions.map(handleOf);
    for (const mention of addressed) {
      if (mention !== "all" && !record.participants.includes(mention)) throw new Error(`${mention} is not in room ${room}; its participants are ${record.participants.join(", ")}`);
    }
    const target = replyTo === undefined ? undefined : prior.find((each) => each.id === replyTo);
    if (replyTo !== undefined && target === undefined) throw new Error(`no post "${replyTo}" in room ${room}`);
    const log = await tx.doc(RoomLog, record.conv as ConversationId);
    const post: PostData = { id: `p${log.posts + 1}`, author, text, mentions: [...new Set(addressed)], ...(replyTo ? { replyTo } : {}), hop, at: Date.now() };
    const paused = this.effective.settings.team.paused === true;
    const refusal = paused ? undefined : circuitBreakerRefusal(room, prior, post, this.effective.settings.team.circuitBreaker);
    if (refusal !== undefined) throw new Error(refusal);
    log.posts += 1;
    await tx.appendEntry(record.conv as ConversationId, { kind: POST_ENTRY, data: post });
    const timeline = [...prior, post];
    record.activity = roomActivity(timeline);
    if (author !== "operator" && !paused) cursors[`${room}:${author}`] = post.id;
    if (paused) return { post, paused: true };
    const listed = new Set(agents.map((agent) => agent.handle));
    for (const handle of record.participants) {
      const conv = index[handle];
      if (handle === author || !listed.has(handle) || conv === undefined) continue;
      const mentioned = post.mentions.includes(handle) || post.mentions.includes("all");
      if (!mentioned && target?.author !== handle) continue;
      const since = cursors[`${room}:${handle}`];
      const { content, multiple } = this.#deliveryFromCursor(room, record.title, handle, since, timeline);
      cursors[`${room}:${handle}`] = post.id;
      await tx.createTask(
        this.Delivery,
        { room, post: post.id, author, conv, recipient: handle, content, hop, ...(since !== undefined ? { since } : {}), ...(multiple ? { multiple: true } : {}) },
        { ownership: { kind: "conversation" }, conversationId: record.conv as ConversationId, background: true },
      );
    }
    return { post, paused: false };
  }

  /**
   * Hop and the waking delivery come from the delivery entries placed in this generation.
   * `team_send` defaults room/replyTo when unambiguous: a single addressing post defaults both,
   * multiple posts in one room default only `room`, and deliveries across >1 room default neither.
   */
  async inRun(access: Access, context: Context, conv: ConversationId): Promise<InRun> {
    const first = (await access.snapshot(LiveDoc, conv, context))?.run?.first;
    if (first === undefined) return { hop: 0 };
    return access.commit(async (tx) => {
      const deliveries: DeliveryData[] = [];
      for await (const entry of scan(tx, { conversationId: conv, minEntryId: first, order: "descending" })) {
        if (entry.kind === DELIVERY_ENTRY) deliveries.push(entry.data as DeliveryData);
      }
      if (deliveries.length === 0) return { hop: 0 };
      const hop = Math.max(...deliveries.map((d) => d.hop)) + 1;
      const rooms = new Set(deliveries.map((d) => d.room));
      if (rooms.size > 1) return { hop };
      const newest = deliveries[0]!;
      const ambiguousPost = deliveries.length > 1 || newest.multiple === true;
      return { hop, delivery: ambiguousPost ? { room: newest.room } : { room: newest.room, post: newest.post } };
    }, context);
  }

  /** A room needs a title and its participants. The author joins unless they are the operator; Lead joins only when named. */
  async send(
    access: Access,
    context: Context,
    author: string,
    args: { room?: string; title?: string; participants?: string[]; mentions: string[]; text: string; replyTo?: string; hop: number },
  ): Promise<{ room: string; post: PostData; opened: boolean; paused?: true }> {
    const handles = roster(this.effective.settings).map((agent) => agent.handle);
    const sent = await access.commit(async (tx) => {
      const rooms = await tx.doc(TeamRooms);
      const cursors = await tx.doc(TeamCursors);
      const index = await tx.doc(TeamAgents);
      let room = args.room;
      const opened = room === undefined;
      let record: RoomRecord;
      let prior: PostData[] = [];
      if (room === undefined) {
        if (!args.title?.trim() || !args.participants) throw new Error("a new room needs title and participants; an existing one needs room");
        const unknown = args.participants.filter((handle) => !handles.includes(handle));
        if (unknown.length > 0) throw new Error(`not on the team: ${unknown.join(", ")}; handles are ${handles.join(", ")}`);
        let n = Object.keys(rooms).length;
        while (Object.hasOwn(rooms, `r${n}`)) n += 1;
        room = `r${n}`;
        if (args.replyTo !== undefined) throw new Error("a new room has no posts to reply to; omit replyTo when opening a room");
        const participants = [...new Set([...(author === "operator" ? [] : [author]), ...args.participants])];
        if (participants.length < ROOM_MIN_AGENTS) {
          throw new Error(`a room needs ${ROOM_MIN_AGENTS} or more agents; one agent and the operator talk in that agent's own conversation (team_ask, or team_send to @operator alone)`);
        }
        const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
        record = rooms[room] = { title: args.title.trim(), participants, open: true, conv: conv.id as number, created: Date.now() };
      } else {
        const existing = rooms[room];
        if (!existing) throw new Error(`no room "${room}"`);
        record = existing;
        prior = await this.#posts(tx, existing.conv);
      }
      const { post, paused } = await this.#append(tx, room, record, author, args.text, args.mentions, args.hop, args.replyTo, prior, cursors, index);
      return { room, post, opened, ...(paused ? { paused: true as const } : {}) };
    }, context);
    for (const listener of this.postListeners) listener(sent.room, author);
    return sent;
  }

  /** A decision for the operator, recorded against the asker's own conversation `conv`. */
  async ask(access: Access, context: Context, asker: string, conv: ConversationId, args: { question: string; choices: string[] }): Promise<OperatorItem> {
    const question = args.question.trim();
    const choices = args.choices.map((choice) => choice.trim()).filter((choice) => choice !== "");
    if (question === "") throw new Error("a decision needs a question");
    if (choices.length < 2 || choices.length > 5) throw new Error("a decision needs two to five choices");
    const text = [question, ...choices.map((choice, index) => `${index + 1}. ${choice}`)].join("\n");
    return this.#putToOperator(access, context, { agent: asker, conv, text, decision: { question, choices } });
  }

  /** A note for the operator alone, recorded against the author's own conversation `conv`; open until the operator has seen it. */
  async note(access: Access, context: Context, author: string, conv: ConversationId, text: string): Promise<OperatorItem> {
    if (text.trim() === "") throw new Error("a note needs text");
    return this.#putToOperator(access, context, { agent: author, conv, text });
  }

  async #putToOperator(access: Access, context: Context, item: Omit<OperatorItem, "id" | "at">): Promise<OperatorItem> {
    return access.commit(async (tx) => {
      const queue = await tx.doc(TeamOperator);
      queue.seq += 1;
      const placed: OperatorItem = { id: `o${queue.seq}`, ...item, conv: item.conv as number, at: Date.now() };
      queue.items[placed.id] = placed;
      return placed;
    }, context);
  }

  /**
   * The operator's answer to decision `id`: input to the asker's conversation, then the decision closes. The request id
   * makes a retry after a crash between the two place the answer once. A decision takes one answer.
   */
  async answer(access: Access, context: Context, conversation: (id: ConversationId) => Promise<Conversation>, id: string, text: string): Promise<OperatorItem> {
    if (text.trim() === "") throw new Error("an answer needs text");
    const item = (await access.snapshot(TeamOperator, context))?.items[id];
    if (item?.decision === undefined) throw new Error(`${id} is not an open decision`);
    const data: AnswerData = { item: id, question: item.decision.question, text };
    const content = `${this.name("operator")} answered your decision ${id} (${item.decision.question}):\n${text}`;
    await (await conversation(item.conv as ConversationId)).submit({ type: "input", content, whenBusy: "followUp", requestId: `team-answer:${id}`, entry: { kind: ANSWER_ENTRY, data } }, context);
    await access.commit(async (tx) => {
      delete (await tx.doc(TeamOperator)).items[id];
    }, context);
    return item;
  }

  /** The operator wrote in conversation `conv` themself: its open decisions close, since the answer was given in chat. The asker already has the message as input. */
  async answeredInChat(access: Access, context: Context, conv: ConversationId): Promise<number> {
    return access.commit(async (tx) => {
      const { items } = await tx.doc(TeamOperator);
      const open = Object.values(items).filter((item) => item.conv === conv && item.decision !== undefined);
      for (const item of open) delete items[item.id];
      return open.length;
    }, context);
  }

  /** The operator has seen `agent`'s conversation: its notes close and a needs-operator status drops to waiting. Its decisions stay open until answered. */
  async seen(access: Access, context: Context, agent: string): Promise<number> {
    return access.commit(async (tx) => {
      const { items } = await tx.doc(TeamOperator);
      const notes = Object.values(items).filter((item) => item.agent === agent && item.decision === undefined);
      for (const note of notes) delete items[note.id];
      const status = await tx.doc(TeamStatus);
      const line = status[agent];
      if (line?.state === "needs-operator") status[agent] = { ...line, state: "waiting", at: Date.now() };
      return notes.length;
    }, context);
  }

  /** The Team room holds Lead and every listed member, no one else (a removed member leaves it); it opens with the first member. */
  async syncTeamRoom(tx: Tx, settings: Settings): Promise<void> {
    const members = Object.keys(settings.team.members);
    if (members.length === 0) return;
    const rooms = await tx.doc(TeamRooms);
    const team = rooms[TEAM_ROOM];
    if (team === undefined) {
      const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
      rooms[TEAM_ROOM] = { title: "Team", participants: ["lead", ...members], open: true, conv: conv.id as number, created: Date.now() };
      return;
    }
    team.participants = ["lead", ...members];
    team.open = true;
    delete team.summary;
  }

  /** Deliveries of `room`'s posts still queued in a participant's inbox, which a closed room must not turn into turns. */
  async queuedDeliveries(read: DocumentReader, context: Context, room: string): Promise<{ conv: ConversationId; id: SubmissionId }[]> {
    const record = (await read.snapshot(TeamRooms, context))?.[room];
    if (!record) return [];
    const index = (await read.snapshot(TeamAgents, context)) ?? {};
    const queued: { conv: ConversationId; id: SubmissionId }[] = [];
    for (const handle of record.participants) {
      const conv = index[handle];
      if (conv === undefined) continue;
      for (const item of (await read.snapshot(InboxDoc, conv, context))?.items ?? []) {
        if (roomDelivery(item, room)) queued.push({ conv, id: item.id });
      }
    }
    return queued;
  }

  async state(read: DocumentReader, context: Context): Promise<TeamState> {
    return { rooms: (await read.snapshot(TeamRooms, context)) ?? {}, status: (await read.snapshot(TeamStatus, context)) ?? {}, operator: (await read.snapshot(TeamOperator, context))?.items ?? {} };
  }

  async list(read: DocumentReader, context: Context, viewer: string): Promise<string> {
    const rooms = Object.entries((await read.snapshot(TeamRooms, context)) ?? {}).filter(([, room]) => viewer === "operator" || room.participants.includes(viewer));
    if (rooms.length === 0) return "You are in no rooms.";
    const lines: string[] = [];
    for (const [id, room] of rooms) {
      const posts = (await read.snapshot(RoomLog, room.conv as ConversationId, context))?.posts ?? 0;
      lines.push(`${id} "${room.title}" ${roomStateText(room)} · conv ${room.conv} · ${room.participants.map((handle) => this.name(handle)).join(", ")} · ${posts} posts`);
    }
    return lines.join("\n");
  }

  /** Every post in every room the viewer may read, from `since` (epoch ms), oldest first, without the text: who wrote to whom and when. */
  async postRows(access: Access, context: Context, viewer: string, since: number): Promise<PostRow[]> {
    const rows: PostRow[] = [];
    const rooms = Object.entries((await access.snapshot(TeamRooms, context)) ?? {}).filter(([, room]) => viewer === "operator" || room.participants.includes(viewer));
    for (const [room, record] of rooms) {
      for (const post of await access.commit((tx) => this.#posts(tx, record.conv), context)) {
        if (post.at >= since) rows.push({ room, id: post.id, author: post.author, mentions: post.mentions, ...(post.replyTo === undefined ? {} : { replyTo: post.replyTo }), at: post.at });
      }
    }
    return rows.sort((a, b) => a.at - b.at);
  }

  /** Posts after `after` (a post id), oldest first; without it, the newest `limit`. */
  async read(access: Access, context: Context, room: string, after: string | undefined, limit = 20): Promise<string> {
    const record = (await access.snapshot(TeamRooms, context))?.[room];
    if (!record) throw new Error(`no room "${room}"`);
    const posts = await access.commit((tx) => this.#posts(tx, record.conv), context);
    const found = after === undefined ? -1 : posts.findIndex((post) => post.id === after);
    if (after !== undefined && found === -1) throw new Error(`no post "${after}" in room ${room}`);
    const start = after === undefined ? Math.max(0, posts.length - limit) : found + 1;
    const page = posts.slice(start, start + limit);
    const more = start + page.length < posts.length ? `\n(more after ${page.at(-1)?.id})` : "";
    const head = `${room} "${record.title}" ${roomStateText(record)}`;
    return [head, ...page.map((post) => postLine(post, (handle) => this.name(handle), posts))].join("\n\n") + more;
  }

  async rename(access: Access, context: Context, actor: string, room: string, title: string): Promise<void> {
    if (!title.trim()) throw new Error("rename needs a title");
    await access.commit(async (tx) => {
      (await this.#writable(tx, actor, room)).title = title.trim();
    }, context);
  }

  async close(access: Access, context: Context, actor: string, room: string, summary: string): Promise<void> {
    if (!summary.trim()) throw new Error("close needs a one-line summary");
    if (room === TEAM_ROOM) throw new Error("the Team room stays open; close only a room opened for a task");
    await access.commit(async (tx) => {
      const record = await this.#writable(tx, actor, room);
      record.open = false;
      record.summary = summary.trim();
    }, context);
  }

  async setStatus(access: Access, context: Context, handle: string, line: Omit<StatusLine, "at">): Promise<void> {
    await access.commit(async (tx) => {
      (await tx.doc(TeamStatus))[handle] = { ...line, at: Date.now() };
    }, context);
  }

  async members(access: Access, context: Context): Promise<string> {
    const { settings } = this.effective;
    const index = (await access.snapshot(TeamAgents, context)) ?? {};
    const status = (await access.snapshot(TeamStatus, context)) ?? {};
    const lines: string[] = [];
    for (const agent of roster(settings)) {
      const conv = index[agent.handle];
      const run = conv === undefined ? undefined : (await access.snapshot(LiveDoc, conv, context))?.run;
      const queued = conv === undefined ? 0 : ((await access.snapshot(InboxDoc, conv, context))?.items.length ?? 0);
      const first = run?.first === undefined ? undefined : await access.commit((tx) => tx.entry(run.first!), context);
      const input = (first?.model?.[0] as { content?: unknown } | undefined)?.content;
      const opening = (typeof input === "string" ? input : Array.isArray(input) ? input.map((part: { text?: string }) => part.text ?? "").join("") : "").split("\n")[0];
      const line = status[agent.handle];
      lines.push(
        [
          `${agent.handle} ${agent.name}: ${agent.role}.`,
          `  status: ${line ? `${line.state} · ${line.text} (${new Date(line.at).toISOString()})` : "none set"}`,
          `  now: ${run ? `working${opening ? ` on: ${opening}` : ""}` : "idle"}; queue: ${queued}`,
        ].join("\n"),
      );
    }
    return lines.join("\n");
  }

  /** Unified chronological catch-up from `last` cursor through the newest post in `timeline`, preserving addressee markers on every post. */
  #deliveryFromCursor(room: string, title: string, recipient: string | undefined, last: string | undefined, timeline: PostData[]): { content: string; multiple: boolean } {
    const index = last === undefined ? -1 : timeline.findIndex((post) => post.id === last);
    const from = last === undefined ? 0 : index === -1 ? Math.max(0, timeline.length - 1) : index + 1;
    const all = timeline.slice(from);
    if (all.length === 0) return { content: "", multiple: false };

    if (all.length === 1) {
      const only = all[0]!;
      const header = `#${title} [room ${room}, post ${only.id}, ${formatTimestamp(only.at)}] · ${addressedSummary(only, (h) => this.name(h), timeline, recipient)}`;
      return { content: `${header}\n${only.text}`, multiple: false };
    }

    const maxShown = CATCH_UP_CAP + 1;
    const omitted = Math.max(0, all.length - maxShown);
    const shown = omitted > 0 ? all.slice(-maxShown) : all;
    const first = shown[0]!;
    const latest = shown[shown.length - 1]!;
    const addressingCount = shown.filter((post) => addressNoteFor(post, recipient, timeline) !== "").length;
    const summary = `#${title} [room ${room}, posts ${first.id}..${latest.id}, ${formatTimestamp(first.at)}..${formatTimestamp(latest.at)}] · ${shown.length} posts (${addressingCount} addressing you)`;
    const parts: string[] = [summary];
    if (omitted > 0) parts.push(`(${omitted} earlier posts omitted)`);
    parts.push(...shown.map((post) => postLine(post, (h) => this.name(h), timeline, recipient)));
    if (addressingCount > 1) parts.push("(Multiple posts addressed you; pass explicit replyTo or @mentions when replying.)");
    return { content: parts.join("\n\n"), multiple: addressingCount > 1 };
  }

  async #posts(tx: Tx, conv: number): Promise<PostData[]> {
    const found: PostData[] = [];
    for await (const entry of scan(tx, { conversationId: conv as ConversationId, order: "ascending" })) if (entry.kind === POST_ENTRY) found.push(entry.data as PostData);
    return found;
  }

  async #writable(tx: Tx, actor: string, room: string): Promise<RoomRecord> {
    const record = (await tx.doc(TeamRooms))[room];
    if (!record) throw new Error(`no room "${room}"`);
    if (actor !== "operator" && !record.participants.includes(actor)) throw new Error(`you are not in room ${room}`);
    return record;
  }
}
