import type { DatabaseSync } from "node:sqlite";

/**
 * Cache writes by cause, per seat per hour, read-only from the entries table. A cold rewrite is an
 * assistant request that wrote more than 20k tokens to the cache and read under 20% of that back. Each is tagged with
 * what changed since the conversation's previous request: reset (session_new), compaction, a prompt section or tool
 * change in the transcript (a load by tool_search is told apart), a model switch, a gap past the cache TTL; anything
 * else is "unknown". Also each reset's context size and the turns the context ran. The andon reads it for CACHE_REWRITE.
 */
const COLD_MIN_WRITE = 20_000;
const COLD_MAX_READ_SHARE = 0.2;
const TTL_5M = 300_000;
const TTL_1H = 3_600_000;
/** Entries this long before `since` are read too, so the first request in the window knows what came before it. */
const LOOKBACK_MS = 2 * TTL_1H;

type Usage = { input: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number };
type Message = { model?: string; timestamp?: number; usage?: Usage; toolName?: string; sections?: unknown };
type Entry = { kind: string; message: Message };
type Tally = { count: number; tokens: number };
export type ColdRewrite = { at: string; tokens: number; cause: string };
type SeatReport = {
  written: number;
  cold: number;
  hours: Record<string, { written: number; cold: number; causes: Record<string, Tally> }>;
  causes: Record<string, Tally>;
  rewrites: ColdRewrite[];
  /** `contextTokens` and `turns`: the context the reset ended; `firstRequestTokens`: the first request of the fresh one (charter, tools, whatever the seat read), once it has made one. */
  resets: { at: string; conversation: number; contextTokens: number; turns: number; firstRequestTokens?: number }[];
};
type CacheReport = { seats: Record<string, SeatReport> };

/** Seat handle of each conversation: the team index, the root (1) as lead, and an owned conversation as `<seat>/child`. */
function seatNames(db: DatabaseSync): (id: number) => string {
  const row = db.prepare(`select r.content from document_revisions r join documents d on d.id = r.document_id where d.kind = 'team.agents' and r.kind = 'base' order by r.seq desc limit 1`).get() as { content: string } | undefined;
  const team = row === undefined ? {} : (JSON.parse(row.content) as Record<string, number>);
  const byConv = new Map<number, string>([[1, "lead"], ...Object.entries(team).map(([handle, id]) => [id, handle] as [number, string])]);
  const owner = new Map((db.prepare("select id, owner_conversation_id from conversations").all() as { id: number; owner_conversation_id: number | null }[]).map((c) => [c.id, c.owner_conversation_id]));
  return (id) => {
    let at: number | null | undefined = id;
    for (let hops = 0; at != null && hops < 20; at = owner.get(at), hops++) {
      const seat = byConv.get(at);
      if (seat !== undefined) return at === id ? seat : `${seat}/child`;
    }
    return `conv ${id}`;
  };
}

const isCold = (usage: Usage) => usage.cacheWrite > COLD_MIN_WRITE && usage.cacheRead < usage.cacheWrite * COLD_MAX_READ_SHARE;

/** What changed between two requests of one conversation, from the entries written in between. */
function causeOf(prev: Entry | undefined, current: Entry, between: Entry[]): string {
  if (prev === undefined) return "first-request";
  if (between.some((e) => e.kind === "pi.reset")) return "session_new";
  if (between.some((e) => e.kind === "pi.compaction")) return "compaction";
  const system = between.filter((e) => e.kind === "pi.system");
  if (system.some((e) => e.message.sections !== undefined)) return "prompt-change";
  if (system.length > 0) return between.some((e) => e.kind === "pi.tool-result" && e.message.toolName === "tool_search") ? "tool_search-load" : "tools-change";
  if (prev.message.model !== current.message.model) return "model-switch";
  const ttl = (prev.message.usage?.cacheWrite1h ?? 0) > 0 ? TTL_1H : TTL_5M;
  if ((current.message.timestamp ?? 0) - (prev.message.timestamp ?? 0) > ttl) return "ttl-gap";
  return "unknown";
}

const contextTokens = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite;
const add = (table: Record<string, Tally>, key: string, tokens: number) => {
  const row = (table[key] ??= { count: 0, tokens: 0 });
  row.count += 1;
  row.tokens += tokens;
};

/**
 * The id from which to read so that every request at or after `before` is covered. Ids grow with time, so a binary
 * search over the assistants' timestamps finds it without reading the whole table.
 */
function firstIdSince(db: DatabaseSync, before: number): number {
  if (before <= 0) return 0;
  const stamp = db.prepare(`select id, json_extract(record, '$.model[0].timestamp') as at from entries where id >= ? and json_extract(record, '$.kind') = 'pi.assistant' order by id limit 1`);
  const last = (db.prepare("select max(id) as id from entries").get() as { id: number | null }).id ?? 0;
  let low = 0;
  let high = last + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const row = stamp.get(mid) as { id: number; at: number | null } | undefined;
    if (row === undefined || (row.at ?? 0) >= before) high = mid;
    else low = row.id + 1;
  }
  return low;
}

/** The report for requests at or after `since` (epoch ms). */
export function analyze(db: DatabaseSync, { since = 0 }: { since?: number } = {}): CacheReport {
  const seatOf = seatNames(db);
  const from = firstIdSince(db, since - LOOKBACK_MS);
  const rows = db.prepare(`select id, conversation_id, json_extract(record, '$.kind') as kind, json_extract(record, '$.model[0]') as message from entries where id >= ? and kind in ('pi.assistant','pi.tool-result','pi.reset','pi.compaction','pi.system') order by conversation_id, id`).iterate(from) as Iterable<{ conversation_id: number; kind: string; message: string | null }>;
  const seats: Record<string, SeatReport> = {};
  let conv: number | undefined;
  let prev: Entry | undefined;
  let between: Entry[] = [];
  let turns = 0;
  let lastContext = 0;
  let afterReset: SeatReport["resets"][number] | undefined;
  for (const row of rows) {
    if (row.conversation_id !== conv) {
      conv = row.conversation_id;
      prev = undefined;
      between = [];
      turns = 0;
      lastContext = 0;
      afterReset = undefined;
    }
    const entry: Entry = { kind: row.kind, message: row.message === null ? {} : (JSON.parse(row.message) as Message) };
    const seat = (seats[seatOf(conv)] ??= { written: 0, cold: 0, hours: {}, causes: {}, rewrites: [], resets: [] });
    if (entry.kind !== "pi.assistant") {
      const at = entry.message.timestamp ?? prev?.message.timestamp ?? 0;
      if (entry.kind === "pi.reset") {
        afterReset = prev !== undefined && at >= since ? { at: new Date(at).toISOString(), conversation: conv, contextTokens: lastContext, turns } : undefined;
        if (afterReset) seat.resets.push(afterReset);
        turns = 0;
      }
      between.push(entry);
      continue;
    }
    const usage = entry.message.usage;
    if (usage !== undefined) {
      const cause = causeOf(prev, entry, between);
      const at = entry.message.timestamp ?? 0;
      if (at >= since) {
        const hour = new Date(at).toISOString().slice(0, 13);
        const cell = (seat.hours[hour] ??= { written: 0, cold: 0, causes: {} });
        cell.written += usage.cacheWrite;
        seat.written += usage.cacheWrite;
        if (isCold(usage)) {
          cell.cold += usage.cacheWrite;
          seat.cold += usage.cacheWrite;
          add(cell.causes, cause, usage.cacheWrite);
          add(seat.causes, cause, usage.cacheWrite);
          seat.rewrites.push({ at: new Date(at).toISOString(), tokens: usage.cacheWrite, cause });
        }
      }
      lastContext = contextTokens(usage);
      if (afterReset !== undefined) afterReset.firstRequestTokens = lastContext;
      afterReset = undefined;
    }
    turns += 1;
    prev = entry;
    between = [];
  }
  return { seats };
}

export function table(report: CacheReport): string {
  const lines: string[] = [];
  for (const [seat, data] of Object.entries(report.seats).sort()) {
    if (data.written === 0 && data.resets.length === 0) continue;
    const share = data.written === 0 ? 0 : Math.round((100 * data.cold) / data.written);
    lines.push(`${seat}: ${data.written} tokens written, ${data.cold} cold (${share}%)`);
    for (const [cause, v] of Object.entries(data.causes).sort((a, b) => b[1].tokens - a[1].tokens)) lines.push(`  cold by cause  ${cause.padEnd(17)} ${String(v.count).padStart(4)} rewrites ${String(v.tokens).padStart(9)} tokens`);
    for (const [hour, cell] of Object.entries(data.hours).sort()) {
      const causes = Object.entries(cell.causes).map(([cause, v]) => `${cause} ${v.count}x`).join(", ");
      lines.push(`  ${hour}Z  written ${String(cell.written).padStart(8)}  cold ${String(cell.cold).padStart(8)}  ${causes}`);
    }
    for (const reset of data.resets) lines.push(`  reset ${reset.at} (conv ${reset.conversation}): context ${reset.contextTokens} tokens, ${reset.turns} turns${reset.firstRequestTokens === undefined ? "" : `; the fresh one began at ${reset.firstRequestTokens}`}`);
  }
  return lines.join("\n");
}
