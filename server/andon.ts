import { InboxDoc, LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TEAM_ROOM, type StatusLine } from "../shared/team.ts";
import type { Settings } from "./config.ts";
import { runPrecondition } from "./extensions/cron.ts";
import { context, type Factory } from "./factory.ts";
import { analyze, type ColdRewrite } from "./cache-report.ts";
import { contextTokens } from "./context.ts";
import { atomicWriteJson, readStateFile } from "./fsutil.ts";
import { readFollowMain, type FollowMainState } from "./follow-main.ts";
import { TeamStatus } from "./rooms.ts";
import type { TaskRow } from "./tasks.ts";
import { roster, TeamAgents } from "./team.ts";

/**
 * The andon: a mechanical check of the team that costs no model tokens while it is green. Each pass reads swf's own
 * state (status lines, live tasks, queues) and runs the factory's check commands, then posts each seat's clues in the
 * Team room when that seat's clue set changed. A factory check prints `andon: green`, or
 * `andon: tripped` and one `- KIND | subject | detail | next:` line per clue.
 */

type AndonSettings = NonNullable<Settings["team"]["andon"]>;
/**
 * `owner`: the seat the clue names, who gets it directly; a clue with none (or whose seat is not on the roster) goes to Lead.
 * `whenIdle`: the clue stands while its condition holds, but is posted only while its owner is idle, so it never interrupts a run.
 */
export type Clue = { kind: string; subject: string; detail: string; next: string; owner?: string; whenIdle?: true; after?: number; idle?: "seat" | "all" };

/** The author of andon posts. It is not a seat, so it is never woken and never in the roster. */
const ANDON_AUTHOR = "andon";
const CRON_SCHEDULER = "swf.cron";
/** A factory check's stdout is parsed whole up to this size, so a long clue list keeps its status line. */
const CHECK_STDOUT_LIMIT = 1_000_000;

const ANDON_DEFAULTS = { everySeconds: 1800, workingMinutes: 20, toolCallMinutes: 10, queueMinutes: 5, contextTokens: 150_000, coldRewrites: 3, followMinutes: 10, padChars: 4000 } as const;

export function formatAndon(clues: readonly Clue[]): string {
  if (clues.length === 0) return "andon: green";
  return [`andon: tripped (${clues.length} clues)`, ...clues.map((clue) => `- ${clue.kind} | ${clue.subject} | ${clue.detail} | next: ${clue.next}`)].join("\n");
}

/**
 * Read a check command's stdout in andon.py's format. `andon: green` and `andon: unchanged (...)` carry no clues;
 * `andon: tripped (N clues)` is followed by `- KIND | subject | detail | next: step` lines. A check may end a line with
 * `| seat: handle` (the seat that gets the clue), `| after: Nm` (the condition must stand N minutes before it is a clue)
 * and `| idle: seat|all` (only while that seat, or every seat, is idle). Anything else is an error.
 */
export function parseAndon(stdout: string): { clues: Clue[] } | { error: string } {
  const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const head = lines[0] ?? "";
  if (head === "andon: green" || head.startsWith("andon: unchanged")) return { clues: [] };
  const tripped = /^andon: tripped \((\d+) clues?\)$/.exec(head);
  if (!tripped) return { error: `no andon status line: ${JSON.stringify(head.slice(0, 120))}` };
  const clues: Clue[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.replace(/^- /, "").split(" | ");
    const extra: Pick<Clue, "owner" | "after" | "idle"> = {};
    for (let field = /^(seat|after|idle): (.+)$/.exec(parts.at(-1) ?? ""); field && parts.length > 4; field = /^(seat|after|idle): (.+)$/.exec(parts.at(-1) ?? "")) {
      const [, name, value] = field;
      if (name === "seat") extra.owner = value;
      else if (name === "after" && /^\d+(\.\d+)?m$/.test(value!)) extra.after = Number.parseFloat(value!);
      else if (name === "idle" && (value === "seat" || value === "all")) extra.idle = value;
      else return { error: `unreadable clue line: ${JSON.stringify(line.slice(0, 120))}` };
      parts.pop();
    }
    const last = parts.at(-1) ?? "";
    if (!line.startsWith("- ") || parts.length < 4 || !last.startsWith("next: ")) return { error: `unreadable clue line: ${JSON.stringify(line.slice(0, 120))}` };
    clues.push({ kind: parts[0]!, subject: parts[1]!, detail: parts.slice(2, -1).join(" | "), next: last.slice("next: ".length), ...extra });
  }
  if (clues.length !== Number(tripped[1])) return { error: `the status line counts ${tripped[1]} clues but ${clues.length} follow` };
  return { clues };
}

/**
 * One seat as the andon sees it. `live`: a task other than the cron scheduler runs in its conversation (a run, a tool
 * call, a helper). `tokens`: what context_info reports for its conversation. `padChars`: the length of its `pages/<handle>/pad.md`, when it has one.
 */
type SeatView = { handle: string; status?: StatusLine; live: boolean; running: boolean; queued: number; tokens?: number; padChars?: number };
type ToolView = { task: number; name: string; subject: string };
export type Observation = { seats: SeatView[]; tools: ToolView[]; blind: { subject: string; detail: string }[]; factory: Clue[];
  /** Each seat's cold cache rewrites in the last hour, read when the database is. */
  cache?: Record<string, ColdRewrite[]>;
  /** What `.swf/follow-main.json` last recorded, when followMain is on. */
  follow?: FollowMainState;
};

const minutes = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))}m`;
/** Idle: no run, no live task (tool call, helper), nothing queued. */
const idle = (seat: SeatView) => !seat.running && !seat.live && seat.queued === 0;

/**
 * The built-in checks over one observation. `firstSeen` holds when each timed condition was first seen; the result
 * keeps only conditions that still hold, so a condition that clears starts over.
 */
export function evaluate(observation: Observation, firstSeen: Readonly<Record<string, number>>, settings: AndonSettings, now: number): { clues: Clue[]; firstSeen: Record<string, number> } {
  const limits = { ...ANDON_DEFAULTS, ...settings };
  const seen: Record<string, number> = {};
  const clues: Clue[] = [];
  const named = (handle: string): { owner?: string } => (observation.seats.some((seat) => seat.handle === handle) ? { owner: handle } : {});
  const timed = (key: string, limitMinutes: number, clue: (age: number) => Clue) => {
    const since = firstSeen[key] ?? now;
    seen[key] = since;
    if (now - since >= limitMinutes * 60_000) clues.push(clue(now - since));
  };
  for (const blind of observation.blind) clues.push({ kind: "ANDON_BLIND", subject: blind.subject, detail: blind.detail, next: "fix the source so the andon can see again" });
  for (const seat of observation.seats) {
    if (seat.status?.state === "working" && !seat.live && seat.queued === 0) {
      timed(`STALE_WORKING|${seat.handle}`, limits.workingMinutes, (age) => ({
        kind: "STALE_WORKING",
        subject: seat.handle,
        detail: `status says working (${JSON.stringify(seat.status!.text.slice(0, 80))}) with no live task and an empty queue for ${minutes(age)}`,
        next: `ask ${seat.handle} to resume the work, or to set its status to what it is doing`,
        ...named(seat.handle),
      }));
    }
    if (!seat.running && seat.queued > 0) {
      timed(`IDLE_WITH_QUEUE|${seat.handle}`, limits.queueMinutes, (age) => ({
        kind: "IDLE_WITH_QUEUE",
        subject: seat.handle,
        detail: `${seat.queued} queued input${seat.queued === 1 ? "" : "s"} and no run for ${minutes(age)}`,
        next: `open ${seat.handle}'s conversation and see why its queue does not drain (a failed run keeps it)`,
        ...named(seat.handle),
      }));
    }
  }
  for (const seat of observation.seats) {
    if (seat.tokens !== undefined && seat.tokens > limits.contextTokens) {
      clues.push({
        kind: "CONTEXT_OVER_BUDGET",
        subject: seat.handle,
        detail: `${Math.round(seat.tokens / 1000)}k tokens in context, budget ${Math.round(limits.contextTokens / 1000)}k`,
        next: `${seat.handle}: with this item's artifact written and nothing pending, write your pad and call session_new(handoff, idle=true); mid-item, finish it first`,
        whenIdle: true,
        ...named(seat.handle),
      });
    }
  }
  for (const seat of observation.seats) {
    if (seat.padChars !== undefined && seat.padChars > limits.padChars) {
      clues.push({
        kind: "PAD_OVER_SIZE",
        subject: seat.handle,
        detail: `pages/${seat.handle}/pad.md is ${seat.padChars} characters, limit ${limits.padChars}`,
        next: `${seat.handle}: trim the pad to Laurels and Notes only, and put work state in your handoff`,
        whenIdle: true,
        ...named(seat.handle),
      });
    }
  }
  for (const [handle, rewrites] of Object.entries(observation.cache ?? {})) {
    if (rewrites.length < limits.coldRewrites) continue;
    const causes = new Map<string, number>();
    for (const rewrite of rewrites) causes.set(rewrite.cause, (causes.get(rewrite.cause) ?? 0) + 1);
    const tokens = rewrites.reduce((sum, rewrite) => sum + rewrite.tokens, 0);
    clues.push({
      kind: "CACHE_REWRITE",
      subject: handle,
      detail: `${rewrites.length} cold cache rewrites in the last hour, ${Math.round(tokens / 1000)}k tokens (${[...causes].map(([cause, count]) => `${cause} ${count}x`).join(", ")}); at ${rewrites.map((rewrite) => rewrite.at.slice(11, 16)).join(", ")}Z`,
      next: `find what changed before each cold rewrite (a prompt, tool or model change mid-conversation, or a reset) and remove the top cause`,
      ...named(handle),
    });
  }
  const follow = observation.follow;
  if (follow && follow.state !== "following" && follow.state !== "waiting" && follow.state !== "reloading" && now - follow.at >= limits.followMinutes * 60_000) {
    clues.push({
      kind: "FOLLOW_MAIN_STUCK",
      subject: "followMain",
      detail: `${follow.state} for ${minutes(now - follow.at)}: ${follow.detail.split("\n")[0]!.slice(0, 300)}`,
      next: follow.state === "refused" ? "the newest commit on origin/main failed the reload gate; fix forward in a PR" : `${follow.checkout} is not following origin/main, so its merges are not picked up; fix what the detail names`,
    });
  }
  for (const tool of observation.tools) {
    timed(`LONG_TOOL_CALL|${tool.task}`, limits.toolCallMinutes, (age) => ({
      kind: "LONG_TOOL_CALL",
      subject: tool.subject,
      detail: `${tool.name} (task ${tool.task}) has run ${minutes(age)}`,
      next: `ask ${tool.subject} whether the call is hung; if it is, stop it (tasks_list shows it)`,
      ...named(tool.subject),
    }));
  }
  // A check's clue: `seat` names who gets it (a seat off the roster is Lead's), `idle` holds it until that seat or every seat is idle, and `after` makes it stand that long first.
  const allIdle = observation.seats.length > 0 && observation.seats.every(idle);
  for (const { owner, idle: gate, after, ...clue } of observation.factory) {
    const seat = observation.seats.find((each) => each.handle === owner);
    if (gate === "seat" ? !seat || !idle(seat) : gate === "all" && !allIdle) continue;
    const held: Clue = { ...clue, ...(seat ? { owner: seat.handle } : {}) };
    if (after === undefined) clues.push(held);
    else timed(`CHECK|${clue.kind}|${clue.subject}`, after, () => held);
  }
  return { clues, firstSeen: seen };
}

/** Identity of a clue set: kinds and subjects only, so a growing age does not look like a change (andon.py's rule). */
function fingerprint(clues: readonly Clue[]): string {
  return createHash("sha256").update(clues.map((clue) => `${clue.kind}|${clue.subject}`).sort().join("\n")).digest("hex");
}

/** `.swf/andon.json`: timed conditions, the last report to each seat (keyed by handle), and the last pass's output. */
type AndonState = { at: number; output: string; firstSeen: Record<string, number>; reported?: Record<string, Reported> };

/** What a seat was last told: `run` is the fingerprint of its ordinary clues (all a running seat is told), `all` that of its whole standing set once every one has been posted. */
type Reported = { run: string; all: string };

export function readAndon(file: string): AndonState | null {
  return (readStateFile(file) as AndonState | undefined) ?? null;
}

type AndonDeps = {
  factory: Pick<Factory, "harness" | "rooms" | "effective">;
  tasks: () => TaskRow[];
  stateFile: string;
  cwd: () => string;
  /** The factory database the cache clue reads, read-only; without it there is no CACHE_REWRITE. */
  dbFile?: string;
  /** `.swf/follow-main.json`; without it, or with `followMain` unset in settings, there is no FOLLOW_MAIN_STUCK. */
  followFile?: string;
  /** Called once for each clue that was not standing on the previous pass: the trip, not each pass it stays tripped. */
  onTrip?: (clue: Clue) => void;
  now?: () => number;
};

/** The length of a pad in characters; a seat with no pad file has none, and any other failure to read it is the caller's blind clue. */
function padLength(file: string): number | undefined {
  try {
    return readFileSync(file, "utf8").length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Each seat's cold rewrites in the hour before `now`, from a read-only handle on the factory database. */
function recentColdRewrites(dbFile: string, now: number): Record<string, ColdRewrite[]> {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const { seats } = analyze(db, { since: now - 3_600_000 });
    return Object.fromEntries(Object.entries(seats).map(([handle, seat]) => [handle, seat.rewrites]));
  } finally {
    db.close();
  }
}

export class Andon {
  #deps: AndonDeps;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(deps: AndonDeps) {
    this.#deps = deps;
  }

  start(firstMs = 30_000): void {
    this.#schedule(firstMs);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  #settings(): AndonSettings | undefined {
    const { team } = this.#deps.factory.effective.settings;
    if (Object.keys(team.members).length === 0 || team.paused === true || team.andon?.enabled === false) return undefined;
    return team.andon ?? {};
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => void this.#loop(), ms);
    this.#timer.unref();
  }

  async #loop(): Promise<void> {
    try {
      await this.tick();
    } catch (error) {
      console.error(`[andon] ${(error as Error).message}`);
    }
    this.#schedule(Math.max(60, this.#settings()?.everySeconds ?? ANDON_DEFAULTS.everySeconds) * 1000);
  }

  /** Read swf's state and run the factory checks. A source that cannot be read becomes a blind clue, never a silent green. */
  async observe(settings: AndonSettings): Promise<Observation> {
    const { harness, effective } = this.#deps.factory;
    const blind: Observation["blind"] = [];
    const read = async <T>(subject: string, what: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (error) {
        blind.push({ subject, detail: `reading ${what} failed: ${(error as Error).message}` });
        return undefined;
      }
    };
    const graph = (await read("swf", "the task graph", async () => this.#deps.tasks())) ?? [];
    const status = (await read("swf", "status lines", () => harness.snapshot(TeamStatus, context))) ?? {};
    const index = (await read("swf", "the team's conversations", () => harness.snapshot(TeamAgents, context))) ?? {};
    const handleOf = new Map<number, string>();
    const seats: SeatView[] = [];
    for (const { handle } of roster(effective.settings)) {
      const conv = index[handle];
      if (conv === undefined) continue;
      handleOf.set(conv as number, handle);
      const live = await read(handle, "its run", () => harness.snapshot(LiveDoc, conv, context));
      const inbox = await read(handle, "its queue", () => harness.snapshot(InboxDoc, conv, context));
      if (live === undefined && inbox === undefined) continue;
      const tokens = await read(handle, "its context", async () => {
        const conversation = await harness.conversation(conv, context);
        return conversation ? contextTokens(conversation) : undefined;
      });
      const pad = await read(handle, "its pad", async () => padLength(join(this.#deps.cwd(), "pages", handle, "pad.md")));
      seats.push({
        handle,
        ...(status[handle] ? { status: status[handle] } : {}),
        live: graph.some((task) => task.conversationId === conv && task.kind !== CRON_SCHEDULER),
        running: live?.run !== undefined,
        queued: inbox?.items.length ?? 0,
        ...(tokens !== undefined ? { tokens } : {}),
        ...(pad !== undefined ? { padChars: pad } : {}),
      });
    }
    const tools: ToolView[] = [];
    for (const task of graph) {
      if (task.kind !== "pi.tool") continue;
      const subject = handleOf.get(task.conversationId) ?? `conversation ${task.conversationId}`;
      const slots = (await read(subject, "its tool calls", () => harness.snapshot(LiveDoc, task.conversationId as ConversationId, context)))?.tools ?? [];
      const name = slots.find((slot) => (slot.taskId as number | undefined) === task.id)?.name ?? "a tool call";
      tools.push({ task: task.id, name, subject });
    }
    const cwd = this.#deps.cwd();
    const cache = this.#deps.dbFile === undefined ? undefined : await read("swf", "cache usage", async () => recentColdRewrites(this.#deps.dbFile!, (this.#deps.now ?? Date.now)()));
    const follow = this.#deps.followFile === undefined || !effective.settings.followMain ? undefined : readFollowMain(this.#deps.followFile);
    const factory: Clue[] = [];
    for (const command of settings.checks ?? []) {
      const run = await runPrecondition(command, cwd, undefined, CHECK_STDOUT_LIMIT);
      const parsed = parseAndon(run.stdout);
      if ("clues" in parsed) factory.push(...parsed.clues);
      else blind.push({ subject: command, detail: run.pass ? parsed.error : `${run.detail}; ${parsed.error}` });
    }
    return { seats, tools, blind, factory, ...(cache ? { cache } : {}), ...(follow ? { follow } : {}) };
  }

  /** One pass; the timer calls it. Returns the clues, and whether they were posted. */
  async tick(): Promise<{ clues: Clue[]; posted: boolean } | undefined> {
    const settings = this.#settings();
    if (!settings) return undefined;
    const now = (this.#deps.now ?? Date.now)();
    const previous = readAndon(this.#deps.stateFile);
    const observation = await this.observe(settings);
    const { clues, firstSeen } = evaluate(observation, previous?.firstSeen ?? {}, settings, now);
    const output = formatAndon(clues);
    if (this.#deps.onTrip) {
      const before = parseAndon(previous?.output ?? "andon: green");
      const standing = new Set("clues" in before ? before.clues.map((clue) => `${clue.kind}|${clue.subject}`) : []);
      for (const clue of clues) if (!standing.has(`${clue.kind}|${clue.subject}`)) this.#deps.onTrip(clue);
    }
    // Each clue goes to the seat it names, and to Lead when it names none: one post per seat, in the Team room, mentioning only that seat.
    const owners = new Map<string, Clue[]>();
    for (const clue of clues) owners.set(clue.owner ?? "lead", [...(owners.get(clue.owner ?? "lead") ?? []), clue]);
    // A seat's last posted fingerprint is kept while its clues stand; a seat whose clues cleared drops out, so its next trip posts.
    const reported: NonNullable<AndonState["reported"]> = {};
    for (const [owner, kept] of Object.entries(previous?.reported ?? {})) if (owners.has(owner) && typeof kept === "object" && typeof kept?.run === "string" && typeof kept.all === "string") reported[owner] = kept;
    let posted = false;
    for (const [owner, all] of owners) {
      // A whenIdle clue waits for its seat's run to end, then posts once. A running seat is told only its ordinary clues, so each idle flip would otherwise change the
      // fingerprint: a running seat is judged against what it was last told while running, an idle one against its whole standing set.
      const seat = observation.seats.find((each) => each.handle === owner);
      const idleNow = seat !== undefined && idle(seat);
      const group = all.filter((clue) => !clue.whenIdle || idleNow);
      if (group.length === 0) continue;
      const last = reported[owner];
      // `all` moves only when the post covered every standing clue, so a clue held back for the run still posts when the seat idles.
      const print = { run: fingerprint(all.filter((clue) => !clue.whenIdle)), all: group.length === all.length ? fingerprint(all) : (last?.all ?? "") };
      if (idleNow ? last?.all === print.all : last?.run === print.run) continue;
      try {
        await this.#deps.factory.rooms.send(this.#deps.factory.harness, context, ANDON_AUTHOR, { room: TEAM_ROOM, mentions: [owner], text: formatAndon(group), hop: 0 });
        reported[owner] = print;
        posted = true;
      } catch (error) {
        console.error(`[andon] posting to ${owner} in the Team room failed: ${(error as Error).message}`);
      }
    }
    atomicWriteJson(this.#deps.stateFile, { at: now, output, firstSeen, ...(Object.keys(reported).length > 0 ? { reported } : {}) } satisfies AndonState);
    return { clues, posted };
  }
}
