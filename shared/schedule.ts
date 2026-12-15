import type { CronJob } from "./config-types.ts";

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** "30s", "5m", "2h", "1d" to milliseconds. */
function parseEvery(text: string): number {
  const match = /^(\d+)(s|m|h|d)$/.exec(text);
  if (!match) throw new Error(`bad interval "${text}" (use 30s, 5m, 2h, 1d)`);
  const ms = Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
  if (ms < 1000) throw new Error("interval must be at least 1s");
  return ms;
}

type Field = { any: boolean; values: Set<number> };

function parseField(text: string, min: number, max: number): Field {
  if (text === "*") return { any: true, values: new Set() };
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`bad step in "${text}"`);
    let lo = min;
    let hi = max;
    if (range !== "*") {
      const [a, b] = range!.split("-");
      lo = Number(a);
      hi = b === undefined ? (stepText === undefined ? lo : max) : Number(b);
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) throw new Error(`bad field "${text}"`);
    for (let value = lo; value <= hi; value += step) values.add(value);
  }
  return { any: false, values };
}

type CronExpr = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field };

/** Five-field cron: minute hour day-of-month month day-of-week (0-7, 7 is Sunday). Evaluated in the calendar's zone (the server's local time by default). */
function parseCron(text: string): CronExpr {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs 5 fields, got "${text}"`);
  const dow = parseField(parts[4]!, 0, 7);
  if (dow.values.has(7)) dow.values.add(0);
  return {
    minute: parseField(parts[0]!, 0, 59),
    hour: parseField(parts[1]!, 0, 23),
    dom: parseField(parts[2]!, 1, 31),
    month: parseField(parts[3]!, 1, 12),
    dow,
  };
}

/** Why the scheduler could not run this job, or undefined. The one rule behind cron.json validation and the scheduler. */
export function scheduleProblem(job: CronJob): string | undefined {
  const schedules = [job.every, job.at, job.cron].filter((value) => value !== undefined).length;
  if (schedules !== 1) return "needs exactly one of every, at, cron";
  try {
    if (job.every !== undefined) parseEvery(job.every);
    if (job.cron !== undefined) parseCron(job.cron);
  } catch (error) {
    return (error as Error).message;
  }
  if (job.at !== undefined && Number.isNaN(Date.parse(job.at))) return "at is not a date";
  return undefined;
}

const has = (field: Field, value: number) => field.any || field.values.has(value);

/** Wall-clock fields of an instant in some zone. month is 1-12, dow 0-6 (Sunday is 0). */
type Calendar = (time: number) => { minute: number; hour: number; dom: number; month: number; dow: number };

/** The server's local time (the process zone). */
export const localCalendar: Calendar = (time) => {
  const date = new Date(time);
  return { minute: date.getMinutes(), hour: date.getHours(), dom: date.getDate(), month: date.getMonth() + 1, dow: date.getDay() };
};

const OFFSET_BUCKET_MS = 15 * 60_000;

/** Wall-clock fields in an IANA zone. The zone's UTC offset is looked up once per 15-minute bucket, then fields are read with getUTC*. */
export function zoneCalendar(timeZone: string): Calendar {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const offsets = new Map<number, number>();
  const offsetAt = (time: number): number => {
    const bucket = Math.floor(time / OFFSET_BUCKET_MS);
    const known = offsets.get(bucket);
    if (known !== undefined) return known;
    const start = bucket * OFFSET_BUCKET_MS;
    const parts = Object.fromEntries(format.formatToParts(start).map((part) => [part.type, Number(part.value)]));
    const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
    const offset = wall - Math.floor(start / 1000) * 1000;
    offsets.set(bucket, offset);
    return offset;
  };
  return (time) => {
    const date = new Date(time + offsetAt(time));
    return { minute: date.getUTCMinutes(), hour: date.getUTCHours(), dom: date.getUTCDate(), month: date.getUTCMonth() + 1, dow: date.getUTCDay() };
  };
}

function cronMatches(expr: CronExpr, time: number, calendar: Calendar): boolean {
  const fields = calendar(time);
  const domOk = has(expr.dom, fields.dom);
  const dowOk = has(expr.dow, fields.dow);
  // standard cron: when both day fields are restricted, either may match
  const dayOk = !expr.dom.any && !expr.dow.any ? domOk || dowOk : domOk && dowOk;
  return has(expr.minute, fields.minute) && has(expr.hour, fields.hour) && has(expr.month, fields.month) && dayOk;
}

const MINUTE = 60_000;
const floorMinute = (time: number) => Math.floor(time / MINUTE) * MINUTE;

/** Anchor for jobs written without one: when the scheduler first saw the job. */
type JobClock = { anchor: number | undefined; lastFired: number | undefined };

/** First `at` or `cron` time strictly after `after`, or undefined. (`every` jobs sit on anchor + n * interval: see nextDue.) */
export function nextSlot(job: CronJob, after: number, calendar: Calendar = localCalendar): number | undefined {
  if (job.at !== undefined) {
    const at = Date.parse(job.at);
    return at > after ? at : undefined;
  }
  if (job.cron !== undefined) {
    const expr = parseCron(job.cron);
    const limit = after + 366 * 86_400_000;
    for (let time = floorMinute(after) + MINUTE; time <= limit; time += MINUTE) if (cronMatches(expr, time, calendar)) return time;
  }
  return undefined;
}

/**
 * The slot a job is due at, if any: the most recent scheduled time at or before `now` that is later than the job's last
 * fire (or, never fired, later than its anchor). Missed slots collapse into one fire, so a restart never replays a backlog.
 */
export function dueSlot(job: CronJob, clock: JobClock, now: number, calendar: Calendar = localCalendar): number | undefined {
  const after = clock.lastFired ?? clock.anchor;
  if (after === undefined) return undefined;
  if (job.at !== undefined) {
    const at = Date.parse(job.at);
    return at <= now && at > after ? at : undefined;
  }
  if (job.every !== undefined) {
    const anchor = clock.anchor ?? after;
    const interval = parseEvery(job.every);
    const k = Math.floor((now - anchor) / interval);
    if (k < 1) return undefined;
    const slot = anchor + k * interval;
    return slot > after ? slot : undefined;
  }
  if (job.cron !== undefined) {
    const expr = parseCron(job.cron);
    const oldest = Math.max(floorMinute(after) + MINUTE, floorMinute(now) - 7 * 86_400_000);
    for (let time = floorMinute(now); time >= oldest; time -= MINUTE) if (cronMatches(expr, time, calendar)) return time;
  }
  return undefined;
}

/** When the job next becomes due, for sleeping and for the UI. */
export function nextDue(job: CronJob, clock: JobClock, calendar: Calendar = localCalendar): number | undefined {
  const after = clock.lastFired ?? clock.anchor;
  if (after === undefined) return undefined;
  if (job.every !== undefined) {
    const anchor = clock.anchor ?? after;
    const interval = parseEvery(job.every);
    const k = Math.floor((after - anchor) / interval) + 1;
    return anchor + Math.max(k, 1) * interval;
  }
  return nextSlot(job, after, calendar);
}

/** The next `count` fire times from the clock, earliest first. Empty when the job is invalid or has no next run. */
export function nextRuns(job: CronJob, clock: JobClock, count: number, calendar: Calendar = localCalendar): number[] {
  if (count < 1) return [];
  try {
    const first = nextDue(job, clock, calendar);
    if (first === undefined) return [];
    const runs = [first];
    if (job.at !== undefined) return runs;
    const interval = job.every !== undefined ? parseEvery(job.every) : undefined;
    while (runs.length < count) {
      const previous = runs[runs.length - 1]!;
      const next = interval !== undefined ? previous + interval : nextSlot(job, previous, calendar);
      if (next === undefined) break;
      runs.push(next);
    }
    return runs;
  } catch {
    return [];
  }
}
