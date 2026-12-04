import { useCallback, useEffect, useState } from "react";
import type { AgentPromptLayers, PromptLayer, UnionSnippet } from "../../../shared/protocol.ts";
import { store, useConfig } from "../store.ts";
import { useTeam, type Agent } from "../team.ts";
import { Card, Icon, SectionHead, Switch } from "../ui.tsx";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

function SnippetCard({ snippet, enabled, onToggle, onChanged, run }: { snippet: { name: string; source: string; text: string }; enabled: boolean; onToggle: (next: boolean) => void; onChanged: () => void; run: (promise: Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(snippet.text);
  useEffect(() => setText(snippet.text), [snippet.text]);
  const editable = snippet.source === "file";
  return (
    <Card
      data-snippet-card={snippet.name}
      title={snippet.name}
      tag={editable ? "snippet" : "in SYSTEM_PROMPT.md"}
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

const LAYER_KIND: Record<PromptLayer["kind"], string> = { base: "Factory", agent: "Agent", snippet: "Snippet", skills: "Skills", extension: "Extension", conversation: "Team", project: "Project" };
const LAYER_TITLE: Record<string, string> = { base: "Base", system: "System prompt", skills: "Pinned skills", project: "Project facts", conversation: "Conversation prompt" };

/** One layer of the selected agent's prompt: rendered for this agent, Edit shows the raw template. */
function LayerCard({ layer, handle, onSaved, run }: { layer: PromptLayer; handle: string; onSaved: () => void; run: (promise: Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(layer.rawTemplate);
  useEffect(() => setText(layer.rawTemplate), [layer.rawTemplate]);
  const title = LAYER_TITLE[layer.name] ?? layer.name.replace(/^snippet:/, "").replace(/^./, (first) => first.toUpperCase());
  const resettable = layer.editable && layer.overridden && layer.kind !== "agent";
  return (
    <Card
      data-layer={layer.name}
      title={<><span className="dim">{LAYER_KIND[layer.kind]}</span> {title}</>}
      tag={layer.editable ? (resettable ? "overridden" : undefined) : "read only"}
      right={
        <span className="row">
          {resettable && <button className="btn sm ghost" data-action="reset-layer" onClick={() => void run(store.rpc("prompts_reset", { handle, name: layer.name }).then(onSaved))}><Icon name="refresh" size={12} /> Reset</button>}
          {layer.editable && <button className="btn sm ghost" data-action="edit-layer" onClick={() => setOpen(!open)}><Icon name="edit" size={12} /> {open ? "Close" : "Edit"}</button>}
        </span>
      }
    >
      {layer.sourcePath && <div className="dim small mono">{layer.sourcePath}</div>}
      {open ? (
        <div className="stack" style={{ marginTop: 8 }}>
          <textarea className="textarea" style={{ height: 300 }} data-field="layer-text" value={text} onChange={(event) => setText(event.target.value)} aria-label={`${title} template`} />
          <div className="row"><button className="btn primary sm" data-action="save-layer" disabled={text === layer.rawTemplate} onClick={() => void run(store.rpc("prompts_set", { handle, name: layer.name, text }).then(onSaved))}>Save</button></div>
        </div>
      ) : (
        <div className="dim small" style={{ marginTop: 6, whiteSpace: "pre-wrap" }} data-layer-text>{layer.renderedText.length > 220 ? `${layer.renderedText.slice(0, 220)}…` : layer.renderedText}</div>
      )}
    </Card>
  );
}

export function PromptSection() {
  const settings = useConfig("settings");
  const { selected } = useTeam();
  const [layers, setLayers] = useState<AgentPromptLayers>();
  const [snippets, setSnippets] = useState<UnionSnippet[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const { error, run } = useRpcError();
  const load = useCallback(
    () =>
      run(
        Promise.all([
          store.rpc<AgentPromptLayers>("prompts_list", { handle: selected.handle, detail: true }),
          store.rpc<{ snippets: UnionSnippet[] }>("snippets_list", { handle: selected.handle }),
        ]).then(([layerData, snippetData]) => {
          setLayers(layerData);
          setSnippets(snippetData.snippets);
        }),
      ),
    [selected.handle, run],
  );
  useEffect(() => void load(), [load, settings?.snippets]);
  return (
    <>
      <SectionHead title="Prompt">What {selected.name} reads on every request, in order.</SectionHead>
      <div className="stack" data-prompt-layers={layers?.handle}>
        {layers?.layers.map((layer) => <LayerCard key={layer.name} layer={layer} handle={layers.handle} onSaved={() => void load()} run={run} />)}
        <Err text={error} />
      </div>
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
          <SnippetCard key={`${snippet.source}:${snippet.name}`} snippet={snippet} enabled={settings?.snippets?.[snippet.name] !== false} onToggle={(next) => void run(setSetting(`snippets.${snippet.name}`, next))} onChanged={() => void load()} run={run} />
        ))}
        {snippets.length === 0 && !creating && <div className="empty"><strong>No snippets</strong></div>}
      </div>
    </>
  );
}
