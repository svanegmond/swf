import type { CronJob } from "./config-types.ts";
/** Why the scheduler could not run this job, or undefined. The one rule behind cron.json validation and the scheduler. */
export declare function scheduleProblem(job: CronJob): string | undefined;
/** Wall-clock fields of an instant in some zone. month is 1-12, dow 0-6 (Sunday is 0). */
type Calendar = (time: number) => {
    minute: number;
    hour: number;
    dom: number;
    month: number;
    dow: number;
};
/** The server's local time (the process zone). */
export declare const localCalendar: Calendar;
/** Wall-clock fields in an IANA zone. The zone's UTC offset is looked up once per 15-minute bucket, then fields are read with getUTC*. */
export declare function zoneCalendar(timeZone: string): Calendar;
/** Anchor for jobs written without one: when the scheduler first saw the job. */
type JobClock = {
    anchor: number | undefined;
    lastFired: number | undefined;
};
/** First `at` or `cron` time strictly after `after`, or undefined. (`every` jobs sit on anchor + n * interval: see nextDue.) */
export declare function nextSlot(job: CronJob, after: number, calendar?: Calendar): number | undefined;
/**
 * The slot a job is due at, if any: the most recent scheduled time at or before `now` that is later than the job's last
 * fire (or, never fired, later than its anchor). Missed slots collapse into one fire, so a restart never replays a backlog.
 */
export declare function dueSlot(job: CronJob, clock: JobClock, now: number, calendar?: Calendar): number | undefined;
/** When the job next becomes due, for sleeping and for the UI. */
export declare function nextDue(job: CronJob, clock: JobClock, calendar?: Calendar): number | undefined;
/** The next `count` fire times from the clock, earliest first. Empty when the job is invalid or has no next run. */
export declare function nextRuns(job: CronJob, clock: JobClock, count: number, calendar?: Calendar): number[];
export {};
