import { useEffect, useState } from "react";
import { useModelSettings } from "../model/model-settings.ts";
import { store, useConfig } from "../store.ts";
import { memberHandleProblem } from "../../../shared/team.ts";
import { agentModelLabel, useTeam, type Agent } from "../team.ts";
import { uiState } from "../uistate.ts";
import { AgentTag } from "../AgentTag.tsx";
import { Card, Icon, SectionHead } from "../ui.tsx";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

function TextField({ label, field, value, onSave }: { label: string; field: string; value: string; onSave: (next: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input key={value} className="input" data-field={field} defaultValue={value} onBlur={(event) => event.target.value.trim() !== value && onSave(event.target.value.trim())} />
    </label>
  );
}

function AccentField({ agent, run }: { agent: Agent; run: (promise: Promise<unknown>) => Promise<void> }) {
  const own = agent.member?.accent;
  const shown = own ?? getComputedStyle(document.documentElement).getPropertyValue(agent.accent.replace(/^var\((.*)\)$/, "$1")).trim();
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const key = `team.members.${agent.handle}.accent` as const;
  return (
    <div className="row" style={{ marginTop: 8 }}>
      <input type="color" data-field="member-accent" value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Accent" />
      <span className="mono small">{draft}</span>
      <span className="dim small grow">{own ? "own colour" : "theme slot"}</span>
      <button className="btn sm primary" data-action="set-accent" disabled={draft === shown} onClick={() => void run(setSetting(key, draft))}>Set</button>
      {own && <button className="btn sm ghost" data-action="reset-accent" onClick={() => void run(store.rpc("config_delete", { domain: "settings", key }))}>Use slot</button>}
    </div>
  );
}

/** Where the selected agent's model is set: one link to Settings → Model, the only editor of seat fields. */
function ModelLink() {
  const { selected, lead } = useTeam();
  const models = useModelSettings();
  const label = models && models.presets.length > 0 ? agentModelLabel(selected, models, lead) : undefined;
  return (
    <Card title="Model" data-identity-model right={<button className="btn sm" data-action="open-model" onClick={() => uiState.set({ section: "model" })}>Change in Model <Icon name="chevron" size={12} /></button>}>
      <div className="dim small" style={{ marginTop: 6 }}>{label ? <>Runs on <span className="mono">{label}</span>.</> : "No presets yet."}</div>
    </Card>
  );
}

export function AgentSection() {
  const { selected } = useTeam();
  const { error, run } = useRpcError();
  const member = selected.member;
  if (!member) {
    return (
      <>
        <SectionHead title="Identity">Lead is the root conversation. Its name is fixed.</SectionHead>
        <ModelLink />
      </>
    );
  }
  const set = (field: string) => (next: string) => void run(setSetting(`team.members.${selected.handle}.${field}`, next));
  return (
    <>
      <SectionHead title="Identity" />
      <div className="stack">
        <Card title={<AgentTag agent={selected} />} tag={selected.handle}>
          <div className="stack" style={{ marginTop: 8 }}>
            <TextField label="Name" field="member-name" value={member.name} onSave={set("name")} />
            <TextField label="Role" field="member-role" value={member.role} onSave={set("role")} />
          </div>
        </Card>
        <Card title="Accent">
          <AccentField agent={selected} run={run} />
        </Card>
        <ModelLink />
        <Err text={error} />
      </div>
    </>
  );
}

type MemberDraft = { handle: string; name: string; role: string; preset: string };
const EMPTY_MEMBER: MemberDraft = { handle: "", name: "", role: "", preset: "" };

/** Why `handle` cannot be added to a roster whose handles are `members`, or undefined when it can. */
function handleProblem(handle: string, members: readonly string[]): string | undefined {
  return memberHandleProblem(handle) ?? (members.includes(handle) ? `"${handle}" is already a member` : undefined);
}

/** Why Add member is disabled for `draft`, in the order the boxes read, or undefined when it can be added. `members` are the current roster's handles. */
function addMemberBlocker(draft: MemberDraft, members: readonly string[]): string | undefined {
  const problem = handleProblem(draft.handle.trim(), members);
  if (problem !== undefined) return problem;
  if (draft.name.trim() === "") return "a name is required";
  if (draft.role.trim() === "") return "a one-line role is required";
  return undefined;
}

function AddMember({ run, members }: { run: (promise: Promise<unknown>) => Promise<void>; members: readonly string[] }) {
  const models = useModelSettings();
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const set = (patch: Partial<MemberDraft>) => setDraft({ ...draft, ...patch });
  const blocker = addMemberBlocker(draft, members);
  // the handle is checked as it is typed; an untouched form shows no reason, so it reads calmly
  const handleBad = draft.handle !== "" && handleProblem(draft.handle.trim(), members) !== undefined;
  const touched = draft.handle !== "" || draft.name !== "" || draft.role !== "";
  const input = (field: keyof MemberDraft, placeholder: string, invalid = false) => (
    <input
      className="input"
      data-field={`new-member-${field}`}
      placeholder={placeholder}
      value={draft[field]}
      onChange={(event) => set({ [field]: event.target.value })}
      aria-label={placeholder}
      aria-invalid={invalid || undefined}
    />
  );
  const add = () => {
    if (blocker !== undefined) return;
    const { handle, preset, name, role } = draft;
    void run(setSetting(`team.members.${handle.trim()}`, { name: name.trim(), role: role.trim(), ...(preset ? { preset } : {}) }).then(() => setDraft(EMPTY_MEMBER)));
  };
  return (
    <form
      className="stack add-member"
      data-add-member
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <div className="row wrap">
        {input("handle", "handle", handleBad)}
        {input("name", "name")}
        {input("role", "role, one line")}
        <select className="select" data-field="new-member-preset" value={draft.preset} onChange={(event) => set({ preset: event.target.value })} aria-label="Preset">
          <option value="">Default preset</option>
          {models?.presets.map((preset) => <option key={preset.slug} value={preset.slug}>{preset.slug}</option>)}
        </select>
      </div>
      <div className="row">
        <button type="submit" className="btn primary" data-action="create-member" disabled={blocker !== undefined} title={blocker}><Icon name="plus" size={13} /> Add member</button>
        {touched && blocker !== undefined && <span className={handleBad ? "err" : "dim small"} data-add-member-hint>{blocker[0]!.toUpperCase() + blocker.slice(1)}.</span>}
      </div>
    </form>
  );
}

export function TeamSection() {
  const settings = useConfig("settings");
  const { agents, operator } = useTeam();
  const { error, run } = useRpcError();
  if (!settings) return null;
  return (
    <>
      <SectionHead title="Members" />
      <div className="stack">
        <Card title="You">
          <TextField label="Your name, as agents address you" field="operator-name" value={operator} onSave={(next) => void run(next ? setSetting("team.operator", next) : store.rpc("config_delete", { domain: "settings", key: "team.operator" }))} />
        </Card>
        <Card title="Members" tag={String(agents.length - 1)}>
          <div className="stack" style={{ marginTop: 8 }}>
            {agents.filter((agent) => agent.member).map((agent) => (
              <div className="row" key={agent.handle} data-member={agent.handle}>
                <AgentTag agent={agent} />
                <span className="mono small">{agent.handle}</span>
                <span className="dim small grow">{agent.role}</span>
                <button className="btn sm danger" data-action="retire-member" title="Remove from the roster. Its conversation is kept; adding the same handle resumes it." onClick={() => void run(store.rpc("config_delete", { domain: "settings", key: `team.members.${agent.handle}` }))}>Retire</button>
              </div>
            ))}
            <AddMember run={run} members={agents.filter((agent) => agent.member).map((agent) => agent.handle)} />
          </div>
        </Card>
        <Err text={error} />
      </div>
    </>
  );
}
