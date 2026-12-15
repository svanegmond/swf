import { useCallback, useEffect, useState } from "react";
import type { UnionSnippet } from "../../../shared/protocol.ts";
import { filterSkills, useSkills } from "../skills.ts";
import { store, useConfig } from "../store.ts";
import { useTeam } from "../team.ts";
import { Card, Icon, SectionHead, Switch } from "../ui.tsx";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

/** Pinning is the same config_set call the agent makes. */
const setPinned = (names: string[]) => store.rpc("config_set", { domain: "settings", key: "pinnedSkills", value: names });

function SnippetCard({ snippet, handle, enabled, onToggle, onChanged, run }: { snippet: { name: string; source: string; text: string }; handle: string; enabled: boolean; onToggle: (next: boolean) => void; onChanged: () => void; run: (promise: Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(snippet.text);
  useEffect(() => setText(snippet.text), [snippet.text]);
  const editable = snippet.source === "file";
  return (
    <Card
      data-snippet-card={snippet.name}
      title={snippet.name}
      tag={editable ? "snippet" : `in ${handle}'s SYSTEM_PROMPT.md`}
      right={
        <span className="row">
          {editable && <button className="btn sm ghost" data-action="edit-snippet" onClick={() => setOpen(!open)}><Icon name="edit" size={12} /> {open ? "Close" : "Edit"}</button>}
          {editable && <button className="btn sm ghost danger" data-action="delete-snippet" onClick={() => void run(store.rpc("snippets_delete", { name: snippet.name }).then(onChanged))}><Icon name="trash" size={12} /></button>}
          <Switch checked={enabled} data-snippet={snippet.name} onChange={onToggle} />
        </span>
      }
    >
      <div className="dim small" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>{snippet.text.length > 220 && !open ? `${snippet.text.slice(0, 220)}…` : open ? "" : snippet.text}</div>
      {open && (
        <div className="stack" style={{ marginTop: 8 }}>
          <textarea className="textarea" rows={8} value={text} data-field="snippet-text" onChange={(event) => setText(event.target.value)} />
          <div className="row"><button className="btn primary sm" data-action="save-snippet" disabled={text === snippet.text} onClick={() => void run(store.rpc("snippets_set", { name: snippet.name, text }).then(onChanged))}>Save snippet</button></div>
        </div>
      )}
    </Card>
  );
}

/**
 * Snippets are named pieces of system prompt, switched on or off for every agent. The files in .swf/snippets/ are the
 * same for all; the inline ones live in one agent's SYSTEM_PROMPT.md, so the list is the selected agent's.
 */
function Snippets() {
  const settings = useConfig("settings");
  const { selected } = useTeam();
  const handle = selected.handle;
  const [snippets, setSnippets] = useState<UnionSnippet[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const { error, run } = useRpcError();
  const load = useCallback(() => run(store.rpc<{ snippets: UnionSnippet[] }>("snippets_list", { handle }).then((data) => setSnippets(data.snippets))), [run, handle]);
  useEffect(() => void load(), [load, settings?.snippets]);
  return (
    <>
      <div className="row" style={{ margin: "22px 0 12px" }}>
        <span className="bar-label grow">Snippets</span>
        <button className="btn sm" data-action="new-snippet" onClick={() => setCreating(!creating)}><Icon name="plus" size={12} /> New snippet</button>
      </div>
      <div className="stack">
        {creating && (
          <Card title="New snippet">
            <div className="stack" style={{ marginTop: 8 }}>
              <input className="input mono" data-field="snippet-name" placeholder="name" value={name} onChange={(event) => setName(event.target.value)} aria-label="Snippet name" />
              <textarea className="textarea" rows={5} data-field="snippet-new-text" placeholder="" value={body} onChange={(event) => setBody(event.target.value)} aria-label="Snippet text" />
              <div className="row"><button className="btn primary" data-action="create-snippet" disabled={!name || !body} onClick={() => void run(store.rpc("snippets_set", { name, text: body }).then(() => { setName(""); setBody(""); setCreating(false); return load(); }))}>Create snippet</button></div>
            </div>
          </Card>
        )}
        {snippets.map((snippet) => (
          <SnippetCard key={`${snippet.source}:${snippet.name}`} snippet={snippet} handle={handle} enabled={settings?.snippets?.[snippet.name] !== false} onToggle={(next) => void run(setSetting(`snippets.${snippet.name}`, next))} onChanged={() => void load()} run={run} />
        ))}
        {snippets.length === 0 && !creating && <div className="empty"><strong>No snippets</strong></div>}
      </div>
      <Err text={error} />
    </>
  );
}

export function SkillsSection() {
  const settings = useConfig("settings");
  const skills = useSkills();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const pinned = settings?.pinnedSkills ?? [];
  const shown = filterSkills(skills, query);
  const pinnedTokens = skills.filter((skill) => pinned.includes(skill.name)).reduce((sum, skill) => sum + skill.tokens, 0);
  const toggle = (name: string, on: boolean) => {
    setError("");
    setPinned(on ? [...new Set([...pinned, name])] : pinned.filter((entry) => entry !== name)).catch((caught: Error) => setError(caught.message));
  };
  return (
    <>
      <SectionHead title="Skills & snippets">
        Pinned skills join the system prompt on every request (about {pinnedTokens} tokens now). Type /name in the composer to run one for a single turn. Library: <code>{settings?.skillsDir}</code>
      </SectionHead>
      <input className="input" data-field="skills-filter" placeholder="Filter skills" aria-label="Filter skills" value={query} onChange={(event) => setQuery(event.target.value)} />
      {error && <div className="err">{error}</div>}
      <div data-skills-list>
        {shown.map((skill) => (
          <label key={skill.name} className="hk-row" data-skill={skill.name}>
            <input type="checkbox" data-field="skill-pin" checked={pinned.includes(skill.name)} onChange={(event) => toggle(skill.name, event.target.checked)} />
            <span className="mono">{skill.name}</span>
            <span className="label dim">{skill.description}</span>
            <span className="dim small">~{skill.tokens} tok</span>
          </label>
        ))}
        {shown.length === 0 && <div className="empty"><strong>{skills.length === 0 ? "No skills found in the library directory" : "No skills match"}</strong></div>}
      </div>
      <Snippets />
    </>
  );
}
