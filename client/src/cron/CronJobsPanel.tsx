import { useEffect, useState, type ReactNode } from "react";
import { Markdown } from "../markdown.tsx";
import { store } from "../store.ts";
import { useTeam } from "../team.ts";
import { ago, Card, Icon, Switch } from "../ui.tsx";

type CronJobConfig = Record<string, any>;
type CronStatusJob = {
  name: string;
  nextAt?: number;
  lastRun?: { at: number; status: string; manual?: boolean };
  skipStreak?: number;
};
type CronRun = { at: number; status: string; manual?: boolean; detail?: string; runAs?: string; conversationId?: number; requestId?: string };

const schedule = (job: any) => (job.every ? `Every ${job.every}` : job.at ? `At ${new Date(job.at).toLocaleString()}` : `Cron ${job.cron}`);

/** What the Run as picker and the Jobs groups call a job with no runAs. */
export const NO_RUN_AS = "Nobody";

const runAs = (job: CronJobConfig): string => job.runAs ?? "";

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

export type CronJobsPanelProps = {
  jobs: CronJobConfig;
  status?: { schedulerTasks?: number; jobs?: CronStatusJob[] };
  editable?: boolean;
  onRefreshStatus?: () => void;
  onToggleEnabled?: (jobName: string, enabled: boolean) => void;
  onRun?: (jobName: string) => void;
  onEdit?: (jobName: string, job: any) => void;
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
  onDelete,
  empty,
}: CronJobsPanelProps) {
  const [viewing, setViewing] = useState<string>();
  const [history, setHistory] = useState<CronRun[]>([]);
  const [now, setNow] = useState(Date.now());
  const { agents } = useTeam();
  const info: Record<string, CronStatusJob> = Object.fromEntries((status?.jobs ?? []).map((job) => [job.name, job]));
  const handles = [...new Set(["", ...agents.map((agent) => agent.handle), ...Object.values(jobs).map(runAs)])];
  const groups = handles
    .map((handle) => ({
      handle,
      name: handle === "" ? NO_RUN_AS : (agents.find((agent) => agent.handle === handle)?.name ?? `${handle} (not on the roster)`),
      jobs: Object.entries(jobs).filter(([, job]) => runAs(job) === handle),
    }))
    .filter((group) => group.jobs.length > 0);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!viewing) {
      setHistory([]);
      return;
    }
    store.rpc<CronRun[]>("cron_history", { job: viewing, limit: 50 }).then(setHistory).catch(() => setHistory([]));
  }, [viewing, status]);

  useEffect(() => {
    if (!onRefreshStatus) return;
    onRefreshStatus();
    const timer = setInterval(onRefreshStatus, 5000);
    return () => clearInterval(timer);
  }, [onRefreshStatus]);

  return (
    <div className="stack" data-cron-jobs>
      {groups.map((group) => (
        <div className="stack" key={group.handle} data-run-as-group={group.handle}>
          {groups.some((each) => each.handle !== "") && <div className="bar-label" data-run-as-heading={group.handle}>{group.name}</div>}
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
                    <span className="chip">{schedule(job)}</span>
                    {job.precondition && <span className="chip tag" title={job.precondition}>precondition</span>}
                    <span className="grow" />
                    <span className="dim small">{job.enabled === false ? "Off" : info[jobName]?.nextAt ? `next ${new Date(info[jobName].nextAt!).toLocaleTimeString()}` : ""}</span>
                  </div>
                  <div><span className="bar-label">User prompt</span><div className="job-prompt"><Markdown source={job.prompt} /></div></div>
                  {job.precondition && <div className="small"><span className="bar-label">Precondition </span><code>{job.precondition}</code></div>}
                  {job.vars && <div className="row wrap small">{Object.entries(job.vars).map(([key, value]) => <span key={key} className="chip tag">{key}={String(value)}</span>)}</div>}
                  <div className="row small dim">
                    {job.cron && <span className="mono">Cron {job.cron}</span>}
                    <span data-field="last-run">{last ? `Last run ${ago(last.at, now)}, ${last.status}${last.manual ? " (manual)" : ""}` : "Never run"}</span>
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
                      {history.map((run, index) => (
                        <tr key={index} data-run={run.conversationId}>
                          <td>{new Date(run.at).toLocaleString()}</td>
                          <td><span className="chip" data-tone={run.status === "sent" ? "success" : "danger"}>{run.status}{run.manual ? " · manual" : ""}</span></td>
                          <td className="dim">{run.detail ?? ""}</td>
                          <td>{run.conversationId !== undefined && <button className="btn sm ghost" data-action="open-run" onClick={() => openRun(run)}>Open</button>}</td>
                        </tr>
                      ))}
                      {history.length === 0 && <tr><td colSpan={4} className="dim">no runs yet</td></tr>}
                    </tbody></table>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      ))}
      {Object.keys(jobs).length === 0 && (empty === undefined ? <div className="empty"><strong>No jobs</strong></div> : empty)}
    </div>
  );
}
