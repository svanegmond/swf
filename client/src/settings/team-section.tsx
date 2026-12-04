import { useEffect, useState } from "react";
import { useModelSettings } from "../model/model-settings.ts";
import { store, useConfig } from "../store.ts";
import { useTeam, type Agent } from "../team.ts";
import { AgentTag } from "../TeamPicker.tsx";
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
  const key = `team.members.${agent.handle}.accent`;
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

export function AgentSection() {
  const { selected } = useTeam();
  const { error, run } = useRpcError();
  const member = selected.member;
  if (!member) return <SectionHead title="Agent">Lead is the root conversation. Its name is fixed.</SectionHead>;
  const set = (field: string) => (next: string) => void run(setSetting(`team.members.${selected.handle}.${field}`, next));
  return (
    <>
      <SectionHead title="Agent" />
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
        <Err text={error} />
      </div>
    </>
  );
}

type MemberDraft = { handle: string; name: string; role: string; preset: string };
const EMPTY_MEMBER: MemberDraft = { handle: "", name: "", role: "", preset: "" };

function AddMember({ run }: { run: (promise: Promise<unknown>) => Promise<void> }) {
  const models = useModelSettings();
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const set = (patch: Partial<MemberDraft>) => setDraft({ ...draft, ...patch });
  const input = (field: keyof MemberDraft, placeholder: string) => (
    <input className="input" data-field={`new-member-${field}`} placeholder={placeholder} value={draft[field]} onChange={(event) => set({ [field]: event.target.value })} aria-label={placeholder} />
  );
  const add = () => {
    const { handle, preset, ...fields } = draft;
    void run(setSetting(`team.members.${handle}`, { ...fields, ...(preset ? { preset } : {}) }).then(() => setDraft(EMPTY_MEMBER)));
  };
  return (
    <div className="stack" data-add-member style={{ marginTop: 8 }}>
      <div className="row wrap">
        {input("handle", "handle")}
        {input("name", "name")}
        <select className="select" data-field="new-member-preset" value={draft.preset} onChange={(event) => set({ preset: event.target.value })} aria-label="Preset">
          <option value="">Same model as Lead</option>
          {models?.presets.map((preset) => <option key={preset.slug} value={preset.slug}>{preset.slug}</option>)}
        </select>
      </div>
      {input("role", "role, one line")}
      <div className="row"><button className="btn primary" data-action="create-member" disabled={!draft.handle || !draft.name || !draft.role} onClick={add}><Icon name="plus" size={13} /> Add member</button></div>
    </div>
  );
}

export function TeamSection() {
  const settings = useConfig("settings");
  const { agents, operator } = useTeam();
  const { error, run } = useRpcError();
  if (!settings) return null;
  return (
    <>
      <SectionHead title="Members">Shared by the whole team.</SectionHead>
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
            <AddMember run={run} />
          </div>
        </Card>
        <Err text={error} />
      </div>
    </>
  );
}
