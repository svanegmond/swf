import { useEffect, useState, type ReactNode } from "react";
import type { CronJob } from "../../../shared/config-types.ts";
import type { CronRun, CronStatus, CronStatusJob } from "../../../shared/protocol.ts";
import { Markdown } from "../markdown.tsx";
import { store } from "../store.ts";
import { useTeam } from "../team.ts";
import { ago, Card, Icon, Switch } from "../ui.tsx";
import { CronFilterBar } from "./CronFilterBar.tsx";
import { DEFAULT_CRON_FILTERS, filterJobs, isFiltered, sortJobs, type CronFilters } from "./cron-filters.ts";
import { ScheduleEditor } from "./ScheduleEditor.tsx";

const schedule = (job: CronJob) => (job.every ? `Every ${job.every}` : job.at ? `At ${new Date(job.at).toLocaleString()}` : `Cron ${job.cron}`);

/** What the Run as picker and the Jobs groups call a job with no runAs. */
export const NO_RUN_AS = "Nobody";

const runAs = (job: CronJob): string => job.runAs ?? "";

/** Show a job run in the Agent panel, under the agent it ran as, scrolled to the run's prompt. */
function openRun(run: CronRun) {
  store.selectAgent(run.runAs ?? "lead");
  store.setActive(run.conversationId!);
  const reveal = (tries: number) => {
    const prompt = document.querySelector(`[data-cron-run="${CSS.escape(run.requestId ?? "")}"]`);
    if (prompt) prompt.scrollIntoView({ block: "start" });
    else if (tries > 0) setTimeout(() => reveal(tries - 1), 100);
  };
  if (run.runAs !== undefined) reveal(30);
}

type CronJobsPanelProps = {
  jobs: Record<string, CronJob>;
  status?: CronStatus;
  editable?: boolean;
  onRefreshStatus?: () => void;
  onToggleEnabled?: (jobName: string, enabled: boolean) => void;
  onRun?: (jobName: string) => void;
  onEdit?: (jobName: string, job: CronJob) => void;
  /** Retime in place: the schedule chip opens an editor with a next-three preview in `status.timeZone`. */
  onRetime?: (jobName: string, job: CronJob) => void;
  onDelete?: (jobName: string) => void;
  empty?: ReactNode;
};

export function CronJobsPanel({
  jobs,
  status,
  editable = false,
  onRefreshStatus,
  onToggleEnabled,
  onRun,
  onEdit,
  onRetime,
  onDelete,
  empty,
}: CronJobsPanelProps) {
  const [viewing, setViewing] = useState<string>();
  const [retiming, setRetiming] = useState<string>();
  /** The runs read for one job; a read for another job is not this job's answer. */
  const [read, setRead] = useState<{ job: string; runs: CronRun[] | "failed" }>();
  const [now, setNow] = useState(Date.now());
  const [filters, setFilters] = useState<CronFilters>(DEFAULT_CRON_FILTERS);
  const { agents } = useTeam();
  const info: Record<string, CronStatusJob> = Object.fromEntries((status?.jobs ?? []).map((job) => [job.name, job]));
  const seatName = (handle: string) => (handle === "" ? NO_RUN_AS : (agents.find((agent) => agent.handle === handle)?.name ?? `${handle} (not on the roster)`));
  const handles = [...new Set(["", ...agents.map((agent) => agent.handle), ...Object.values(jobs).map(runAs)])];
  const seats = handles.filter((handle) => Object.values(jobs).some((job) => runAs(job) === handle)).map((handle) => ({ handle, name: seatName(handle) }));
  // before the status read lands a job's last run is unknown, so a Last run filter holds every job back
  const shown = sortJobs(filterJobs(Object.entries(jobs), status && info, filters), info, filters.sort);
  const bySeat = filters.sort === "seat";
  const groups = bySeat
    ? seats.map((seat) => ({ ...seat, jobs: shown.filter(([, job]) => runAs(job) === seat.handle) })).filter((group) => group.jobs.length > 0)
    : [{ handle: undefined, name: "", jobs: shown }];

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!viewing) {
      setRead(undefined);
      return;
    }
    let current = true;
    void store.read<CronRun[]>(`Could not load runs of ${viewing}`, "cron_history", { job: viewing }).then((runs) => current && setRead({ job: viewing, runs: runs ?? "failed" }));
    return () => {
      current = false;
    };
  }, [viewing, status]);
  /** Undefined while the shown job's runs are being read: not "no runs yet", and not another job's rows. */
  const history = read !== undefined && read.job === viewing ? read.runs : undefined;

  useEffect(() => {
    if (!onRefreshStatus) return;
    onRefreshStatus();
    const timer = setInterval(onRefreshStatus, 5000);
    return () => clearInterval(timer);
  }, [onRefreshStatus]);

  return (
    <div className="stack" data-cron-jobs>
      {Object.keys(jobs).length > 1 && <CronFilterBar filters={filters} seats={seats} onChange={setFilters} />}
      {groups.map((group) => (
        <div className="stack" key={group.handle ?? "all"} data-run-as-group={group.handle}>
          {group.handle !== undefined && groups.some((each) => each.handle !== "") && <div className="bar-label" data-run-as-heading={group.handle}>{group.name}</div>}
          {group.jobs.map(([jobName, job]) => {
            const last = info[jobName]?.lastRun;
            return (
              <Card key={jobName} data-job={jobName}>
                <div className="job">
                  <div className="row">
                    {editable ? (
                      <Switch checked={job.enabled !== false} data-job-enabled={jobName} onChange={(next) => onToggleEnabled?.(jobName, next)} />
                    ) : (
                      <span className="chip" data-tone={job.enabled === false ? undefined : "accent"}>{job.enabled === false ? "Off" : "On"}</span>
                    )}
                    <strong>{jobName}</strong>
                    {group.handle === undefined && job.runAs && <span className="chip tag" data-field="run-as">as {seatName(job.runAs)}</span>}
                    {editable && onRetime ? (
                      <button className="chip schedule-chip" data-action="retime-job" title="Change when this runs" onClick={() => setRetiming(retiming === jobName ? undefined : jobName)}>{schedule(job)} <Icon name="edit" size={11} /></button>
                    ) : (
                      <span className="chip">{schedule(job)}</span>
                    )}
                    {job.precondition && <span className="chip tag" title={job.precondition}>precondition</span>}
                    <span className="grow" />
                    <span className="dim small">{job.enabled === false ? "Off" : info[jobName]?.nextAt ? `next ${new Date(info[jobName].nextAt!).toLocaleTimeString()}` : ""}</span>
                  </div>
                  {retiming === jobName && onRetime && (
                    <ScheduleEditor job={job} lastFired={info[jobName]?.lastFired} timeZone={status?.timeZone} onCancel={() => setRetiming(undefined)} onSave={(next) => { onRetime(jobName, next); setRetiming(undefined); }} />
                  )}
                  {job.operation !== undefined ? (
                    <div className="small"><span className="bar-label">Operation </span><code>{job.operation} {JSON.stringify(job.args ?? {})}</code></div>
                  ) : (
                    <div><span className="bar-label">User prompt</span><div className="job-prompt"><Markdown source={job.prompt ?? ""} /></div></div>
                  )}
                  {job.precondition && <div className="small"><span className="bar-label">Precondition </span><code>{job.precondition}</code></div>}
                  {job.vars && <div className="row wrap small">{Object.entries(job.vars).map(([key, value]) => <span key={key} className="chip tag">{key}={String(value)}</span>)}</div>}
                  <div className="row small dim">
                    {job.cron && <span className="mono">Cron {job.cron}</span>}
                    <span data-field="last-run">{last ? `Last run ${ago(last.at, now)}, ${last.status}${last.manual ? " (manual)" : ""}` : status ? "Never run" : ""}</span>
                    {(info[jobName]?.skipStreak ?? 0) > 0 && <span className="chip" data-tone="danger">skipped ×{info[jobName].skipStreak}</span>}
                  </div>
                  <div className="row">
                    {editable && onRun && (
                      <button className="btn sm" data-action="run-job" onClick={() => onRun(jobName)}><Icon name="play" size={12} /> Run now</button>
                    )}
                    <button className="btn sm ghost" data-action="view-runs" onClick={() => setViewing(viewing === jobName ? undefined : jobName)}>{viewing === jobName ? "Hide runs" : "View all"}</button>
                    {editable && onEdit && (
                      <button className="btn sm ghost" data-action="edit-job" onClick={() => onEdit(jobName, job)}><Icon name="edit" size={12} /> Edit</button>
                    )}
                    {editable && onDelete && (
                      <button className="btn sm danger" data-action="delete-job" onClick={() => onDelete(jobName)}><Icon name="trash" size={12} /> Delete</button>
                    )}
                  </div>
                  {viewing === jobName && (
                    <table className="usage-table" data-field="run-history"><tbody>
                      {history === undefined && <tr><td colSpan={4} className="dim" data-run-history-state="loading">Loading…</td></tr>}
                      {history === "failed" && <tr><td colSpan={4} className="err">could not load runs</td></tr>}
                      {Array.isArray(history) && history.map((run, index) => (
                        <tr key={index} data-run={run.conversationId}>
                          <td>{new Date(run.at).toLocaleString()}</td>
                          <td><span className="chip" data-tone={run.status === "reported" ? "success" : run.status === "failed" || run.status === "skipped" || run.status === "error" ? "danger" : undefined}>{run.status}{run.manual ? " · manual" : ""}</span></td>
                          <td className="dim">{run.detail ?? ""}</td>
                          <td>{run.conversationId !== undefined && <button className="btn sm ghost" data-action="open-run" onClick={() => openRun(run)}>Open</button>}</td>
                        </tr>
                      ))}
                      {Array.isArray(history) && history.length === 0 && <tr><td colSpan={4} className="dim">no runs yet</td></tr>}
                    </tbody></table>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      ))}
      {shown.length === 0 && Object.keys(jobs).length > 0 && (
        <div className="empty" data-cron-state="no-match">
          <strong>No jobs match</strong>
          <button className="btn sm" data-action="clear-cron-filters" disabled={!isFiltered(filters)} onClick={() => setFilters(DEFAULT_CRON_FILTERS)}>Clear filters</button>
        </div>
      )}
      {Object.keys(jobs).length === 0 && (empty === undefined ? <div className="empty"><strong>No jobs</strong></div> : empty)}
    </div>
  );
}
