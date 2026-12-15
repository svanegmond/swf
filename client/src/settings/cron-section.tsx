import { useCallback, useEffect, useState } from "react";
import type { CronJob } from "../../../shared/config-types.ts";
import type { CronStatus } from "../../../shared/protocol.ts";
import { CronJobsPanel, NO_RUN_AS } from "../cron/CronJobsPanel.tsx";
import { store, useConfig } from "../store.ts";
import { useTeam } from "../team.ts";
import { Card, Icon, SectionHead, Switch } from "../ui.tsx";
import { setUi, useRpcError, Err } from "./settings-helpers.tsx";

type JobDraft = { name: string; kind: "every" | "at" | "cron"; when: string; prompt: string; precondition: string; vars: string; runAs: string };
const EMPTY_JOB: JobDraft = { name: "", kind: "every", when: "5m", prompt: "", precondition: "", vars: "", runAs: "" };

function draftOf(name: string, job: CronJob): JobDraft {
  const kind = job.every ? "every" : job.at ? "at" : "cron";
  return { name, kind, when: job[kind] ?? "", prompt: job.prompt ?? "", precondition: job.precondition ?? "", vars: job.vars ? JSON.stringify(job.vars) : "", runAs: job.runAs ?? "" };
}

/** The job a save writes: the draft's fields over the fields of `original` the form does not edit (`enabled`, `anchor`, `operation`, `args`). */
function jobOf(draft: JobDraft, original?: CronJob): CronJob {
  const { every: _every, at: _at, cron: _cron, precondition: _precondition, vars: _vars, runAs: _runAs, prompt: _prompt, ...kept } = original ?? {};
  const job: CronJob = { ...kept, [draft.kind]: draft.when };
  if (kept.operation === undefined) job.prompt = draft.prompt;
  if (draft.runAs) job.runAs = draft.runAs;
  if (draft.precondition.trim()) job.precondition = draft.precondition.trim();
  if (draft.vars.trim()) job.vars = JSON.parse(draft.vars);
  return job;
}

function JobForm({ initial, original, onDone }: { initial: JobDraft; original?: CronJob; onDone: () => void }) {
  const editing = original !== undefined;
  const [draft, setDraft] = useState(initial);
  const { agents } = useTeam();
  const { error, run } = useRpcError();
  const set = (patch: Partial<JobDraft>) => setDraft({ ...draft, ...patch });
  const save = () =>
    run(
      (async () => {
        await store.rpc("cron_set", { key: draft.name, value: jobOf(draft, original) });
        onDone();
      })(),
    );
  return (
    <Card title={editing ? `Edit ${draft.name}` : "New job"} data-job-form>
      <div className="stack" style={{ marginTop: 8 }}>
        <div className="row wrap">
          <input className="input" data-field="job-name" placeholder="name" value={draft.name} disabled={editing} onChange={(event) => set({ name: event.target.value })} style={{ width: 160 }} />
          <select className="select" data-field="job-kind" value={draft.kind} onChange={(event) => set({ kind: event.target.value as JobDraft["kind"], when: event.target.value === "every" ? "5m" : event.target.value === "cron" ? "*/5 * * * *" : new Date(Date.now() + 3_600_000).toISOString() })}>
            <option value="every">every</option>
            <option value="cron">cron</option>
            <option value="at">at (once)</option>
          </select>
          <input className="input mono grow" data-field="job-every" value={draft.when} onChange={(event) => set({ when: event.target.value })} placeholder="" aria-label="Schedule" />
        </div>
        <label className="field">
          <span>Run as</span>
          <select className="select" data-field="job-run-as" value={draft.runAs} onChange={(event) => set({ runAs: event.target.value })} aria-label="Run as">
            <option value="">{NO_RUN_AS}</option>
            {agents.map((agent) => <option key={agent.handle} value={agent.handle}>{agent.name}</option>)}
            {draft.runAs !== "" && !agents.some((agent) => agent.handle === draft.runAs) && <option value={draft.runAs}>{draft.runAs} (not on the roster)</option>}
          </select>
        </label>
        {original?.operation !== undefined ? (
          <div className="field">
            <span>Operation</span>
            <code data-field="job-operation">{original.operation}</code>
          </div>
        ) : (
          <label className="field">
            <span>Prompt</span>
            <textarea className="textarea" rows={6} data-field="job-prompt" value={draft.prompt} onChange={(event) => set({ prompt: event.target.value })} aria-label="Prompt" />
          </label>
        )}
        <label className="field">
          <span>Precondition</span>
          <input className="input mono" data-field="job-precondition" placeholder="shell command, exit 0 runs the job" value={draft.precondition} onChange={(event) => set({ precondition: event.target.value })} aria-label="Precondition" />
        </label>
        <label className="field">
          <span>Variables</span>
          <input className="input mono" data-field="job-vars" placeholder='{"NAME": "value"}' value={draft.vars} onChange={(event) => set({ vars: event.target.value })} aria-label="Variables" />
        </label>
        <div className="row">
          <button className="btn primary" data-action="add-job" disabled={!draft.name || !draft.when || (!draft.prompt && original?.operation === undefined)} onClick={() => void save()}>{editing ? "Save job" : "Create job"}</button>
          <button className="btn" onClick={onDone}>Cancel</button>
        </div>
        <Err text={error} />
      </div>
    </Card>
  );
}

export function CronSection() {
  const cron = useConfig("cron");
  const ui = useConfig("ui");
  const [status, setStatus] = useState<CronStatus | "failed">();
  const [form, setForm] = useState<{ draft: JobDraft; original?: CronJob } | undefined>();
  const { error, run } = useRpcError();
  const refresh = useCallback(() => store.read<CronStatus>("Could not read cron status", "cron_status").then((next) => setStatus(next ?? "failed")), []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh, cron]);
  const jobs: Record<string, CronJob> = cron?.jobs ?? {};
  const names = Object.keys(jobs);
  const parked = names.filter((name) => jobs[name]!.enabled === false).length;
  const zone = status && status !== "failed" ? status.timeZone : undefined;
  const upcoming = status && status !== "failed" ? (status.jobs ?? []).filter((job) => job.nextAt).map((job) => ({ name: job.name, at: job.nextAt! })) : [];
  const next = upcoming.sort((a, b) => a.at - b.at)[0];
  return (
    <>
      <SectionHead title="Cron" />
      <div className="row" style={{ marginBottom: 14 }} data-cron-summary>
        <span className="dim small grow">
          {status === "failed" ? <span className="err">scheduler status unavailable</span> : (
            <>
              <strong>{names.length}</strong> jobs · <strong>{names.length - parked}</strong> on · <strong>{parked}</strong> parked
              {next ? <> · next fire {new Date(next.at).toLocaleTimeString(undefined, { timeZone: zone, hour: "2-digit", minute: "2-digit" })} <span className="mono">{next.name}</span></> : null}
              {" · "}runs in <span className="mono" data-cron-zone>{zone ?? "the server's time zone"}</span>
            </>
          )}
        </span>
        <button className="btn primary" data-action="new-job" onClick={() => setForm(form && !form.original ? undefined : { draft: EMPTY_JOB })}><Icon name="plus" size={13} /> New job</button>
      </div>
      <div className="stack">
        <Card title="Show skipped cron runs" right={<Switch checked={ui?.showCronRuns === true} data-field="show-cron-runs" onChange={(next) => void run(setUi("showCronRuns", next))} />} />
        {form && <JobForm key={form.draft.name || "new"} initial={form.draft} original={form.original} onDone={() => setForm(undefined)} />}
        <CronJobsPanel
          jobs={jobs}
          status={status === "failed" ? undefined : status}
          editable
          onToggleEnabled={(jobName, next) => void run(store.rpc("cron_set", { key: `jobs.${jobName}.enabled`, value: next }))}
          onRun={(jobName) => void run(store.rpc("cron_run", { key: jobName }))}
          onEdit={(jobName, job) => setForm({ draft: draftOf(jobName, job), original: job })}
          onRetime={(jobName, job) => void run(store.rpc("cron_set", { key: jobName, value: job }))}
          onDelete={(jobName) => void run(store.rpc("cron_delete", { key: jobName }))}
          empty={form ? null : undefined}
        />
        <Err text={error} />
      </div>
    </>
  );
}
