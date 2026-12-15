import { useMemo, useState } from "react";
import type { CronJob } from "../../../shared/config-types.ts";
import { Segmented } from "../ui.tsx";
import { nextRuns, scheduleProblem, zoneCalendar } from "../../../shared/schedule.ts";

type Kind = "every" | "cron" | "at";
const KINDS: Kind[] = ["every", "cron", "at"];
const KIND_LABEL: Record<Kind, string> = { every: "every", cron: "cron", at: "at (once)" };

const kindOf = (job: CronJob): Kind => (job.every !== undefined ? "every" : job.at !== undefined ? "at" : "cron");

/** `job` retimed to `kind` and `when`: the other schedule fields are dropped so exactly one remains. */
function retimed(job: CronJob, kind: Kind, when: string): CronJob {
  const { every: _every, at: _at, cron: _cron, ...rest } = job;
  return { ...rest, [kind]: when };
}

const STARTER: Record<Kind, () => string> = {
  every: () => "5m",
  cron: () => "*/5 * * * *",
  at: () => new Date(Date.now() + 3_600_000).toISOString(),
};

/**
 * Change when a job runs without the whole job form. The next three runs come from the scheduler's own parser, in the
 * server's time zone (`timeZone`), so what is shown is what will fire.
 */
export function ScheduleEditor({ job, lastFired, timeZone, onSave, onCancel }: { job: CronJob; lastFired?: number | null; timeZone: string | undefined; onSave: (next: CronJob) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<Kind>(kindOf(job));
  const [when, setWhen] = useState(job[kindOf(job)] ?? "");
  const draft = retimed(job, kind, when);
  const problem = scheduleProblem(draft);
  const runs = useMemo(() => {
    if (problem) return [];
    const calendar = timeZone ? zoneCalendar(timeZone) : undefined;
    return nextRuns(draft, { anchor: job.anchor ?? Date.now(), lastFired: lastFired ?? undefined }, 3, calendar);
  }, [problem, kind, when, timeZone, job.anchor, lastFired]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (time: number) => new Intl.DateTimeFormat(undefined, { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", second: kind === "every" ? "2-digit" : undefined }).format(time);
  return (
    <div className="schedule-editor stack" data-schedule-editor>
      <div className="row wrap">
        <Segmented attr="data-kind" value={kind} options={KINDS} labels={KIND_LABEL} onChange={(each) => { setKind(each); setWhen(STARTER[each]()); }} />
        <input className="input mono grow" data-field="schedule-when" value={when} aria-label="Schedule" onChange={(event) => setWhen(event.target.value)} />
      </div>
      <div className="small" data-schedule-preview>
        {problem ? <span className="err">{problem}</span> : runs.length === 0 ? <span className="dim">Never fires</span> : <><span className="dim">Next three{timeZone ? ` (${timeZone})` : ""}: </span>{runs.map(show).join(" · ")}</>}
      </div>
      <div className="row">
        <button className="btn primary sm" data-action="save-schedule" disabled={problem !== undefined || when === (job[kindOf(job)] ?? "") && kind === kindOf(job)} onClick={() => onSave(draft)}>Save</button>
        <button className="btn sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
