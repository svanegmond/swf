import { useCallback, useEffect, useState } from "react";
import type { AgentPromptLayers, PromptLayer } from "../../../shared/protocol.ts";
import { store, useConfig } from "../store.ts";
import { useTeam, type Agent } from "../team.ts";
import { Card, Icon, SectionHead } from "../ui.tsx";
import { useRpcError, Err } from "./settings-helpers.tsx";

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
  const { error, run } = useRpcError();
  const load = useCallback(
    () =>
      run(store.rpc<AgentPromptLayers>("prompts_list", { handle: selected.handle, detail: true }).then(setLayers)),
    [selected.handle, run],
  );
  useEffect(() => void load(), [load, settings?.snippets]);
  return (
    <>
      <SectionHead title="Prompt" />
      <div className="stack" data-prompt-layers={layers?.handle}>
        {layers?.layers.map((layer) => <LayerCard key={layer.name} layer={layer} handle={layers.handle} onSaved={() => void load()} run={run} />)}
        <Err text={error} />
      </div>
    </>
  );
}
