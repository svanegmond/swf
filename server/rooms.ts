import type { Context } from "@earendil-works/chord";
import {
  defineDoc,
  defineTask,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID,
  type ConversationId,
  type DocumentReader,
  type EntryQuery,
  type EntryRecord,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable";
import { addressees, answerOf, circuitBreakerReason, DELIVERY_ENTRY, POST_ENTRY, roomActivity, TEAM_ROOM, type Decision, type PostData, type RoomRecord, type StatusLine, type TeamState } from "../shared/team.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import type { Settings } from "./config.ts";
import { roster, TeamAgents } from "./team.ts";

export const TeamRooms = defineDoc<Record<string, RoomRecord>>({ kind: "team.rooms", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
export const TeamStatus = defineDoc<Record<string, StatusLine>>({ kind: "team.status", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });
/** Last post id each participant has been given for a room (`${room}:${handle}` → `pN`). */
export const TeamCursors = defineDoc<Record<string, string>>({ kind: "team.cursors", version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => true });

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
export type Access = DocumentReader & { commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T> };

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

function addressNoteFor(post: PostData, recipient: string | undefined, timeline: PostData[]): string {
  if (recipient === undefined || post.author === recipient) return "";
  if (post.mentions.includes(recipient)) return "mentions you";
  if (post.mentions.includes("all")) return "mentions all";
  const target = post.replyTo === undefined ? undefined : timeline.find((each) => each.id === post.replyTo);
  if (target?.author === recipient) return "reply to you";
  return "";
}

function postLine(post: PostData, name: (handle: string) => string, timeline: PostData[], recipient?: string): string {
  const to = addressees(post, timeline).map((handle) => (post.decision && handle === "operator" ? `${name(handle)} (decision)` : name(handle)));
  const qualifiers = [post.replyTo ? `reply to ${post.replyTo}` : "", addressNoteFor(post, recipient, timeline)].filter(Boolean);
  const paren = qualifiers.length ? ` (${qualifiers.join(", ")})` : "";
  return `${post.id} ${name(post.author)}${to.length ? ` → ${to.join(", ")}` : ""}${paren} [${formatTimestamp(post.at)}]\n${post.text}`;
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
          const record = (await runtime.snapshot(TeamRooms, taskContext))?.[room];
          const open = record?.open === true;
          const agent = (await runtime.conversation(conv, taskContext))!;
          if (open) {
            let content = task.input.content;
            let effectiveSince = task.input.since;
            let multiple = task.input.multiple === true;
            let coalesced = false;
            if (this.#abortSubmission) {
              const items = (await runtime.snapshot(InboxDoc, conv, taskContext))?.items ?? [];
              for (const item of items) {
                const entry = item.entry as { kind?: string; data?: DeliveryData } | undefined;
                if (item.mode === "write" || entry?.kind !== DELIVERY_ENTRY || entry.data?.room !== room) continue;
                const res = await this.#abortSubmission(item.id, taskContext, conv);
                if (res === "aborted") {
                  if (!coalesced) {
                    effectiveSince = entry.data.since;
                    coalesced = true;
                  }
                }
              }
            }
            if (coalesced && record) {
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
    decision?: Decision,
    decisionAnswer = false,
  ): Promise<PostData> {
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
    log.posts += 1;
    const post: PostData = { id: `p${log.posts}`, author, text, mentions: [...new Set(addressed)], ...(replyTo ? { replyTo } : {}), ...(decision ? { decision } : {}), ...(decisionAnswer ? { decisionAnswer: true as const } : {}), hop, at: Date.now() };
    const stopped = circuitBreakerReason(prior, post, this.effective.settings.team.circuitBreaker);
    if (stopped !== undefined) post.stopped = stopped;
    await tx.appendEntry(record.conv as ConversationId, { kind: POST_ENTRY, data: post });
    const timeline = [...prior, post];
    record.activity = roomActivity(timeline);
    if (author !== "operator") cursors[`${room}:${author}`] = post.id;
    if (decision || stopped !== undefined) return post;
    const listed = roster(this.effective.settings).map((agent) => agent.handle);
    for (const handle of record.participants) {
      const conv = handle === "lead" ? ROOT_CONVERSATION_ID : index[handle];
      if (handle === author || !listed.includes(handle) || conv === undefined) continue;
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
    return post;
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
  ): Promise<{ room: string; post: PostData; opened: boolean }> {
    const handles = roster(this.effective.settings).map((agent) => agent.handle);
    return access.commit(async (tx) => {
      const rooms = await tx.doc(TeamRooms);
      const cursors = await tx.doc(TeamCursors);
      const index = await tx.doc(TeamAgents);
      let room = args.room;
      const opened = room === undefined;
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
        if (participants.length === 0) throw new Error("a new room needs at least one participant");
        const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
        rooms[room] = { title: args.title.trim(), participants, open: true, conv: conv.id as number, created: Date.now() };
      } else {
        const existing = rooms[room];
        if (!existing) throw new Error(`no room "${room}"`);
        prior = await this.#posts(tx, existing.conv);
      }
      const post = await this.#append(tx, room, rooms[room]!, author, args.text, args.mentions, args.hop, args.replyTo, prior, cursors, index);
      return { room, post, opened };
    }, context);
  }

  /** A decision for the operator, posted by an agent in a room it is in. */
  async ask(access: Access, context: Context, asker: string, args: { room: string; question: string; choices: string[] } & Pick<InRun, "hop">): Promise<PostData> {
    const question = args.question.trim();
    const choices = args.choices.map((choice) => choice.trim()).filter((choice) => choice !== "");
    if (question === "") throw new Error("a decision needs a question");
    if (choices.length < 2 || choices.length > 5) throw new Error("a decision needs two to five choices");
    return access.commit(async (tx) => {
      const rooms = await tx.doc(TeamRooms);
      const cursors = await tx.doc(TeamCursors);
      const index = await tx.doc(TeamAgents);
      const record = rooms[args.room];
      if (!record) throw new Error(`no room "${args.room}"`);
      if (asker !== "operator" && !record.participants.includes(asker)) throw new Error(`you are not in room ${args.room}`);
      const prior = await this.#posts(tx, record.conv);
      const text = [question, ...choices.map((choice, index) => `${index + 1}. ${choice}`)].join("\n");
      return this.#append(tx, args.room, record, asker, text, [], args.hop, undefined, prior, cursors, index, { question, choices });
    }, context);
  }

  /** The operator's answer to a decision: a reply that mentions the asker. A decision takes one answer. */
  async answer(access: Access, context: Context, room: string, decisionId: string, text: string): Promise<PostData> {
    return access.commit(async (tx) => {
      const rooms = await tx.doc(TeamRooms);
      const cursors = await tx.doc(TeamCursors);
      const index = await tx.doc(TeamAgents);
      const record = rooms[room];
      if (!record) throw new Error(`no room "${room}"`);
      const prior = await this.#posts(tx, record.conv);
      const decision = prior.find((post) => post.id === decisionId);
      if (!decision?.decision) throw new Error(`${decisionId} in room ${room} is not a decision`);
      if (answerOf(decision, prior)) throw new Error(`decision ${decisionId} is already answered`);
      return this.#append(tx, room, record, "operator", text, [decision.author], 0, decision.id, prior, cursors, index, undefined, true);
    }, context);
  }

  /** The Team room holds Lead and every listed member; it opens with the first member. */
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
    for (const handle of members) if (!team.participants.includes(handle)) team.participants.push(handle);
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
      const conv = handle === "lead" ? ROOT_CONVERSATION_ID : index[handle];
      if (conv === undefined) continue;
      for (const item of (await read.snapshot(InboxDoc, conv, context))?.items ?? []) {
        const entry = item.entry as { kind?: string; data?: { room?: string } } | undefined;
        if (item.mode !== "write" && entry?.kind === DELIVERY_ENTRY && entry.data?.room === room) queued.push({ conv, id: item.id });
      }
    }
    return queued;
  }

  async state(read: DocumentReader, context: Context): Promise<TeamState> {
    return { rooms: (await read.snapshot(TeamRooms, context)) ?? {}, status: (await read.snapshot(TeamStatus, context)) ?? {} };
  }

  async list(read: DocumentReader, context: Context, viewer: string): Promise<string> {
    const rooms = Object.entries((await read.snapshot(TeamRooms, context)) ?? {}).filter(([, room]) => viewer === "operator" || room.participants.includes(viewer));
    if (rooms.length === 0) return "You are in no rooms.";
    const lines: string[] = [];
    for (const [id, room] of rooms) {
      const posts = (await read.snapshot(RoomLog, room.conv as ConversationId, context))?.posts ?? 0;
      const state = room.open ? "open" : `closed: ${room.summary ?? ""}`;
      lines.push(`${id} "${room.title}" ${state} · ${room.participants.map((handle) => this.name(handle)).join(", ")} · ${posts} posts`);
    }
    return lines.join("\n");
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
    const head = `${room} "${record.title}" ${record.open ? "open" : `closed: ${record.summary ?? ""}`}`;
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
      const conv = agent.handle === "lead" ? ROOT_CONVERSATION_ID : index[agent.handle];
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
      const to = addressees(only, timeline).map((handle) => (only.decision && handle === "operator" ? `${this.name(handle)} (decision)` : this.name(handle)));
      const qualifiers = [only.replyTo ? `reply to ${only.replyTo}` : "", addressNoteFor(only, recipient, timeline)].filter(Boolean);
      const paren = qualifiers.length ? ` (${qualifiers.join(", ")})` : "";
      const header = `#${title} [room ${room}, post ${only.id}, ${formatTimestamp(only.at)}] · ${this.name(only.author)}${to.length ? ` → ${to.join(", ")}` : ""}${paren}`;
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
