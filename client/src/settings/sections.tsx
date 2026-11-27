import { useCallback, useEffect, useState } from "react";
import type { AgentPromptLayers, PromptLayer, UnionSnippet } from "../../../shared/protocol.ts";
import { CronJobsPanel, NO_RUN_AS } from "../cron/CronJobsPanel.tsx";
import { ACTIONS, comboFor, comboOf, showCombo } from "../hotkeys.ts";
import { useModelSettings } from "../model/model-settings.ts";
import { useRun } from "../run-state.ts";
import { store, useApp, useConfig } from "../store.ts";
import { useTeam, type Agent } from "../team.ts";
import { AgentTag } from "../TeamPicker.tsx";
import { Card, Icon, Kbd, SectionHead, Segmented, Switch } from "../ui.tsx";
import { DEFAULT_BARS, PIECES, type BarName } from "../bars.tsx";
import { AFTER_FAILED_RUN, BAR_LANES, BAR_PIECE_IDS, type BarPieceId } from "../../../shared/ui-ids.ts";
import { uiState, useUi } from "../uistate.ts";
import { applyPreset, matchToolPreset, TOOL_PRESETS, type ToolPreset } from "../../../shared/tool-presets.ts";
import { AllSettingsDetails } from "./AllSettingsDetails.tsx";
import { ModelSection } from "./model-panel.tsx";

export { ModelSection };

/* eslint-disable @typescript-eslint/no-explicit-any */
const AFTER_FAILED_RUN_LABELS: Record<string, string> = { keep: "Keep queued", continue: "Run next", withdraw: "Drop queued" };
/** Each setting is the same config_set call the agent makes: both write .swf/settings.json through one store. */
const setSetting = (key: string, value: unknown) => store.rpc("config_set", { domain: "settings", key, value });
const setUi = (key: string, value: unknown) => store.rpc("config_set", { domain: "ui", key, value });

function useRpcError() {
  const [error, setError] = useState("");
  const run = useCallback(async (promise: Promise<unknown>) => {
    try {
      setError("");
      await promise;
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return { error, run };
}
const Err = ({ text }: { text: string }) => (text ? <div className="err">{text}</div> : null);
const k = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** Ready-made compaction instructions; one click fills the field, which stays editable. */
const COMPACT_FOCUS = [
  "Keep decisions and why they were made",
  "Keep open tasks and next steps",
  "Keep files and code that changed",
  "Keep errors and how they were fixed",
  "Keep my instructions word for word",
  "Keep the current plan, drop exploration",
  "Drop tool output, keep conclusions",
  "Brief a fresh agent taking over",
];

export function ContextCard({ compact }: { compact?: boolean }) {
  const app = useApp();
  const settings = useConfig<any>("settings");
  const [info, setInfo] = useState<any>();
  const [failed, setFailed] = useState(false);
  const { conversationId, entries, busy, compacting } = useRun();
  const [instructions, setInstructions] = useState("");
  const { error, run } = useRpcError();
  const compactActive = () => run(store.rpc("context_compact", { conv: conversationId, instructions: instructions.trim() || undefined }).then(() => setInstructions("")));
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => store.rpc("context_info", { conv: conversationId }).then((next) => {
      if (!current) return;
      setInfo(next);
      setFailed(false);
    }).catch(() => current && setFailed(true)), 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [conversationId, entries, busy, compacting, app.connected, settings?.compaction]);
  const window = info?.contextWindow as number | null | undefined;
  const policy = settings?.compaction ?? info?.compaction;
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / (window ?? 1)) * 100))}%`;
  const blocking = window && policy ? window - policy.reserveTokens : undefined;
  const background = window && policy && policy.backgroundTokens > 0 && blocking ? blocking - policy.backgroundTokens : undefined;
  return (
    <Card
      title="Context"
      right={
        <button className="btn sm" data-action="compact" disabled={compacting} onClick={() => void compactActive()}>
          <Icon name="refresh" size={13} /> {compacting ? "Compacting…" : "Compaction"}
        </button>
      }
    >
      <div className="ctx-track" data-testid="context-bar">
        {blocking !== undefined && <div className="ctx-zone" style={{ left: pct(blocking) }} />}
        {info && window && info.tokens > 0 && <div className="ctx-fill" style={{ width: pct(info.tokens) }} />}
        {background !== undefined && <div className="ctx-mark" style={{ left: pct(background) }}><span>{k(background)}</span></div>}
        {blocking !== undefined && <div className="ctx-mark" style={{ left: pct(blocking) }}><span>{k(blocking)}</span></div>}
      </div>
      <div className="row">
        <span className="mono" data-field="context-usage">
          {info ? `${info.tokens.toLocaleString()} / ${window?.toLocaleString() ?? "?"} tokens (${info.percent ?? 0}%)` : failed ? "Context could not be read." : "Reading context…"}
        </span>
        <span className="grow" />
        <span className="dim small">{info?.model ? `${info.model.provider}/${info.model.modelId}` : ""}</span>
      </div>
      {!compact && (
        <form
          className="compact-focus"
          onSubmit={(event) => {
            event.preventDefault();
            void compactActive();
          }}
        >
          <div className="pills">
            {COMPACT_FOCUS.map((focus) => (
              <button key={focus} type="button" className="toggle-pill" aria-pressed={instructions === focus} data-compact-focus={focus} onClick={() => setInstructions(focus)}>
                {focus}
              </button>
            ))}
          </div>
          <input
            className="input"
            placeholder="Compact with focus on… (optional; Enter or Compaction above)"
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            aria-label="Compaction instructions"
            data-field="compact-instructions"
          />
        </form>
      )}
      <Err text={error} />
    </Card>
  );
}

export function ContextSection() {
  const settings = useConfig<any>("settings");
  const { error, run } = useRpcError();
  const policy = settings?.compaction;
  const num = (key: string, label: string) => (
    <label className="field" key={key}>
      <span>{label}</span>
      <input key={`${key}-${policy?.[key]}`} className="input mono" type="number" data-field={`compaction-${key}`} defaultValue={policy?.[key]} onBlur={(event) => Number(event.target.value) !== policy?.[key] && void run(setSetting(`compaction.${key}`, Number(event.target.value)))} />
    </label>
  );
  return (
    <>
      <SectionHead title="Context" />
      <div className="stack">
        <ContextCard />
        {policy && (
          <Card title="Compaction policy" right={<Switch checked={policy.enabled} data-field="compaction-enabled" onChange={(next) => void run(setSetting("compaction.enabled", next))} />}>
            <div className="row wrap" style={{ alignItems: "flex-start", gap: 18 }}>
              {num("reserveTokens", "Reserve tokens")}
              {num("keepRecentTokens", "Keep recent")}
              {num("backgroundTokens", "Background lead")}
            </div>
            <Err text={error} />
          </Card>
        )}
        {settings?.afterFailedRun && (
          <Card title="After a failed run">
            <Segmented
              attr="data-after-failed-run"
              value={settings.afterFailedRun}
              options={[...AFTER_FAILED_RUN]}
              labels={AFTER_FAILED_RUN_LABELS}
              onChange={(value) => void run(setSetting("afterFailedRun", value))}
            />
            <Err text={error} />
          </Card>
        )}
      </div>
    </>
  );
}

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
  const settings = useConfig<any>("settings");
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
  const settings = useConfig<any>("settings");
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

const PRESET_LABELS: Record<ToolPreset | "custom", string> = {
  chat: "Chat only",
  pages: "Pages",
  full: "Full",
  custom: "Custom",
};

const PRESET_BLURB: Record<ToolPreset | "custom", string> = {
  chat: "Talk only. Coding tools, pages, cron, subagents, typecheck, and factory control are off.",
  pages: "Markdown pages, including create and edit. No shell, no source edits, and no factory control.",
  full: "Coding tools, pages, cron, subagents, typecheck, and factory control are on.",
  custom: "The switches below do not match Chat only, Pages, or Full.",
};

function useSwitches(): Record<string, boolean> | undefined {
  const settings = useConfig<any>("settings");
  return settings?.extensions;
}

function ToolPresetCard({ enabled }: { enabled: Record<string, boolean> }) {
  const extensions = useSwitches();
  const { error, run } = useRpcError();
  if (!extensions) return null;
  const matched = matchToolPreset(enabled);
  const options: readonly (ToolPreset | "custom")[] = matched ? TOOL_PRESETS : [...TOOL_PRESETS, "custom"];
  return (
    <Card title="Preset" data-tool-preset-card>
      <div className="row" style={{ marginTop: 8 }}>
        <Segmented
          attr="data-tool-preset"
          value={matched ?? "custom"}
          options={options}
          labels={PRESET_LABELS}
          onChange={(next) => {
            if (next === "custom") return;
            void run(setSetting("extensions", applyPreset(extensions, next)));
          }}
        />
      </div>
      <div className="dim small" style={{ marginTop: 8 }}>{PRESET_BLURB[matched ?? "custom"]} Factory stays on. Switches below are the same extensions.</div>
      <Err text={error} />
    </Card>
  );
}

type McpRow = { name: string; headers?: Record<string, { env?: string; credential?: string }> };

/** One remote MCP row: paste a new header value when the row reads a credential, then check it with mcp_connect. */
function McpConnectRow({ row }: { row: McpRow }) {
  const takesValue = Object.values(row.headers ?? {}).some((spec) => spec.credential !== undefined);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const connect = async () => {
    setBusy(true);
    try {
      let text: string;
      if (value) {
        const res = await fetch("/x/mcp/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ server: row.name, value }),
        });
        const raw = await res.text();
        let parsed: { text?: string; error?: string } | undefined;
        try { parsed = JSON.parse(raw); } catch { /* plain text error */ }
        if (!res.ok) throw new Error(parsed?.error || raw || `HTTP ${res.status}`);
        text = parsed?.text ?? raw;
      } else {
        text = await store.rpc<string>("mcp_connect", { server: row.name });
      }
      setStatus({ ok: true, text });
      setValue("");
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-mcp-row={row.name} style={{ marginTop: 8 }}>
      <div className="row">
        <span className="mono small">{row.name}</span>
        {takesValue && (
          <input className="input mono grow" type="password" autoComplete="off" aria-label={`${row.name} header value`} placeholder="Paste header value, e.g. Bearer …" value={value} onChange={(event) => setValue(event.target.value)} />
        )}
        <button className="btn" data-action="mcp-connect" disabled={busy} onClick={() => void connect()}>{busy ? "Connecting…" : "Connect"}</button>
      </div>
      {status && <div className={status.ok ? "dim small" : "err"} data-mcp-status={status.ok ? "ok" : "error"}>{status.text}</div>}
    </div>
  );
}

export function HarnessSection() {
  const settings = useConfig<any>("settings");
  const [data, setData] = useState<{ extensions: any[]; errors: { file: string; message: string }[]; directory: string }>({ extensions: [], errors: [], directory: "harness_engineering/" });
  const list = data.extensions;
  const { error, run } = useRpcError();
  const [checking, setChecking] = useState(false);
  const restart = () => {
    setChecking(true);
    void run(store.rpc("factory_reload", { reason: "restart from the UI" })).finally(() => setChecking(false));
  };
  useEffect(() => {
    let active = true;
    setData({ extensions: [], errors: [], directory: "harness_engineering/" });
    store.rpc("harness_list", {}).then((result) => { if (active) setData(result); }).catch(() => {});
    return () => { active = false; };
  }, [settings]);
  return (
    <>
      <SectionHead title="Tools" />
      <div className="stack">
        {list.length > 0 && <ToolPresetCard enabled={Object.fromEntries(list.map((extension) => [extension.name, extension.enabled]))} />}
        {data.errors.map((failure) => (
          <Card key={failure.file} data-harness-error={failure.file} title={failure.file} tag="failed to load" right={<Icon name="warn" />}>
            <div className="err" style={{ marginTop: 6 }}>{failure.message}</div>
          </Card>
        ))}
        {list.map((extension) => {
          const enabled = extension.enabled;
          return (
            <Card
              key={extension.name}
              locked={extension.locked || !enabled}
              title={extension.title}
              tag={extension.source === "built in" ? extension.name : `${extension.name} · ${extension.source}`}
              right={extension.locked ? <Icon name="lock" /> : <Switch checked={enabled} data-ext={extension.name} onChange={(next) => void run(setSetting(`extensions.${extension.name}`, next))} />}
            >
              <div className="dim small" style={{ marginTop: 6 }}>{extension.description}</div>
              {extension.tools.length > 0 && <div className="tool-chips">{extension.tools.map((tool: string) => <span key={tool} className="chip tag">{tool}</span>)}</div>}
              {extension.name === "mcp" && enabled && ((settings?.extensionSettings?.mcp?.servers ?? []) as McpRow[]).map((row) => <McpConnectRow key={row.name} row={row} />)}
            </Card>
          );
        })}
        <Card title="Restart" tag="factory_reload" right={<button className="btn" data-action="reload" disabled={checking} onClick={restart}><Icon name="refresh" size={13} /> {checking ? "Checking source…" : <>Rebuild &amp; restart server</>}</button>} />
        <AllSettingsDetails run={run} />
        <Err text={error} />
      </div>
    </>
  );
}

type JobDraft = { name: string; kind: "every" | "at" | "cron"; when: string; prompt: string; precondition: string; vars: string; runAs: string };
const EMPTY_JOB: JobDraft = { name: "", kind: "every", when: "5m", prompt: "", precondition: "", vars: "", runAs: "" };

function draftOf(name: string, job: any): JobDraft {
  const kind = job.every ? "every" : job.at ? "at" : "cron";
  return { name, kind, when: job[kind], prompt: job.prompt, precondition: job.precondition ?? "", vars: job.vars ? JSON.stringify(job.vars) : "", runAs: job.runAs ?? "" };
}

function JobForm({ initial, editing, onDone }: { initial: JobDraft; editing: boolean; onDone: () => void }) {
  const [draft, setDraft] = useState(initial);
  const { agents } = useTeam();
  const { error, run } = useRpcError();
  const set = (patch: Partial<JobDraft>) => setDraft({ ...draft, ...patch });
  const save = () =>
    run(
      (async () => {
        const value: Record<string, unknown> = { prompt: draft.prompt, [draft.kind]: draft.when };
        if (draft.runAs) value.runAs = draft.runAs;
        if (draft.precondition.trim()) value.precondition = draft.precondition.trim();
        if (draft.vars.trim()) value.vars = JSON.parse(draft.vars);
        if (editing) value.enabled = true;
        await store.rpc("config_set", { domain: "cron", key: draft.name, value });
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
        <label className="field">
          <span>Prompt</span>
          <textarea className="textarea" rows={6} data-field="job-prompt" value={draft.prompt} onChange={(event) => set({ prompt: event.target.value })} aria-label="Prompt" />
        </label>
        <label className="field">
          <span>Precondition</span>
          <input className="input mono" data-field="job-precondition" placeholder="shell command, exit 0 runs the job" value={draft.precondition} onChange={(event) => set({ precondition: event.target.value })} aria-label="Precondition" />
        </label>
        <label className="field">
          <span>Variables</span>
          <input className="input mono" data-field="job-vars" placeholder='{"NAME": "value"}' value={draft.vars} onChange={(event) => set({ vars: event.target.value })} aria-label="Variables" />
        </label>
        <div className="row">
          <button className="btn primary" data-action="add-job" disabled={!draft.name || !draft.when || !draft.prompt} onClick={() => void save()}>{editing ? "Save job" : "Create job"}</button>
          <button className="btn" onClick={onDone}>Cancel</button>
        </div>
        <Err text={error} />
      </div>
    </Card>
  );
}

export function CronSection() {
  const cron = useConfig<any>("cron");
  const ui = useConfig<any>("ui");
  const [status, setStatus] = useState<any>();
  const [form, setForm] = useState<{ draft: JobDraft; editing: boolean } | undefined>();
  const { error, run } = useRpcError();
  const refresh = useCallback(() => store.rpc("cron_status").then(setStatus).catch(() => setStatus(undefined)), []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh, cron]);
  const jobs: Record<string, any> = cron?.jobs ?? {};
  return (
    <>
      <SectionHead title="Cron" />
      <div className="row" style={{ marginBottom: 14 }}>
        <span className="dim small grow">{status?.schedulerTasks ?? "?"} scheduler · {Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
        <button className="btn primary" data-action="new-job" onClick={() => setForm(form && !form.editing ? undefined : { draft: EMPTY_JOB, editing: false })}><Icon name="plus" size={13} /> New job</button>
      </div>
      <div className="stack">
        <Card title="Show skipped cron runs" right={<Switch checked={ui?.showCronRuns === true} data-field="show-cron-runs" onChange={(next) => void run(setUi("showCronRuns", next))} />} />
        {form && <JobForm key={form.draft.name || "new"} initial={form.draft} editing={form.editing} onDone={() => setForm(undefined)} />}
        <CronJobsPanel
          jobs={jobs}
          status={status}
          editable
          onToggleEnabled={(jobName, next) => void run(store.rpc("config_set", { domain: "cron", key: `jobs.${jobName}.enabled`, value: next }))}
          onRun={(jobName) => void run(store.rpc("cron_run", { key: jobName }))}
          onEdit={(jobName, job) => setForm({ draft: draftOf(jobName, job), editing: true })}
          onDelete={(jobName) => void run(store.rpc("config_delete", { domain: "cron", key: jobName }))}
          empty={form ? null : undefined}
        />
        <Err text={error} />
      </div>
    </>
  );
}

export function ThemeSection() {
  const themes = useConfig<Record<string, any>>("themes") ?? {};
  const ui = useConfig<any>("ui");
  const { error, run } = useRpcError();
  return (
    <>
      <SectionHead title="Theme" />
      <div className="stack">
        {Object.entries(themes).map(([themeName, theme]) => (
          <Card key={themeName} data-theme-row={themeName} title={themeName} tag={ui?.theme === themeName ? "active" : undefined}
            right={
              <span className="row">
                <span className="swatches theme-card" style={{ display: "flex", gap: 4 }}>
                  {["--bg", "--bg-card", "--accent", "--fg"].map((variable) => <i key={variable} style={{ width: 20, height: 20, borderRadius: 6, border: "1px solid var(--border)", background: theme.vars?.[variable] ?? "transparent" }} />)}
                </span>
                {ui?.theme === themeName ? <span className="chip" data-tone="accent">active</span> : <button className="btn sm primary" data-action="activate-theme" onClick={() => void run(setUi("theme", themeName))}>Activate</button>}
                {ui?.theme !== themeName && themeName !== "default" && <button className="btn sm danger" onClick={() => void run(store.rpc("config_delete", { domain: "themes", key: themeName }))}>Delete</button>}
              </span>
            }
          >
            {theme.description && <div className="dim small">{theme.description}</div>}
          </Card>
        ))}
        <Err text={error} />
      </div>
    </>
  );
}

function BarsEditor({ ui }: { ui: any }) {
  const bars: Record<BarName, BarPieceId[]> = { ...DEFAULT_BARS, ...(ui.bars ?? {}) };
  const [drag, setDrag] = useState<{ bar: BarName; index: number } | undefined>();
  const [over, setOver] = useState<string>();
  const { error, run } = useRpcError();
  const save = (next: Record<BarName, BarPieceId[]>) => run(setUi("bars", next));
  const move = (from: { bar: BarName; index: number }, to: { bar: BarName; index: number }) => {
    const next = Object.fromEntries(BAR_LANES.map((name) => [name, [...bars[name]]])) as Record<BarName, BarPieceId[]>;
    const [item] = next[from.bar]!.splice(from.index, 1);
    if (!item) return;
    const target = to.bar === from.bar && to.index > from.index ? to.index - 1 : to.index;
    next[to.bar]!.splice(target, 0, item);
    void save(next);
  };
  const used = new Set(BAR_LANES.flatMap((name) => bars[name]!));
  const labels: Record<string, string> = { global: "Global nav", pages: "Files", center: "Center", agent: "Agent" };
  return (
    <>
      <div className="row" style={{ margin: "22px 0 8px" }}>
        <span className="bar-label grow">Bars</span>
        <button className="btn sm ghost" data-action="reset-bars" onClick={() => void run(store.rpc("config_delete", { domain: "ui", key: "bars" }))}><Icon name="refresh" size={12} /> Reset</button>
      </div>
      <div className="stack">
        {BAR_LANES.map((name) => (
          <div key={name}>
            <div className="row" style={{ marginBottom: 4 }}>
              <span className="bar-label grow">{labels[name]}</span>
              <select className="select" data-field={`bar-add-${name}`} value="" onChange={(event) => { const id = BAR_PIECE_IDS.find((piece) => piece === event.target.value); if (id) void save({ ...bars, [name]: [...bars[name], id] }); }}>
                <option value="">+ Add</option>
                {BAR_PIECE_IDS.filter((id) => id === "spacer" || !used.has(id)).map((id) => <option key={id} value={id}>{PIECES[id].label}</option>)}
              </select>
            </div>
            <div
              className={`barlane${over === name ? " over" : ""}`}
              data-lane={name}
              onDragOver={(event) => { event.preventDefault(); setOver(name); }}
              onDragLeave={() => setOver(undefined)}
              onDrop={(event) => { event.preventDefault(); setOver(undefined); if (drag) move(drag, { bar: name, index: bars[name]!.length }); setDrag(undefined); }}
            >
              {bars[name]!.map((id, index) => (
                <span
                  key={`${id}-${index}`}
                  className={`piece${id === "spacer" ? " spacer" : ""}`}
                  data-piece={id}
                  draggable
                  onDragStart={() => setDrag({ bar: name, index })}
                  onDragEnd={() => setDrag(undefined)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setOver(undefined); if (drag) move(drag, { bar: name, index }); setDrag(undefined); }}
                >
                  {PIECES[id].label}
                  <button className="x" data-move="left" disabled={index === 0} onClick={() => move({ bar: name, index }, { bar: name, index: index - 1 })} title="Move left">‹</button>
                  <button className="x" data-move="right" disabled={index === bars[name]!.length - 1} onClick={() => move({ bar: name, index }, { bar: name, index: index + 2 })} title="Move right">›</button>
                  <button className="x" data-remove={id} onClick={() => void save({ ...bars, [name]: bars[name]!.filter((_, n) => n !== index) })} title="Remove">×</button>
                </span>
              ))}
              {bars[name]!.length === 0 && <span className="dim small">Empty</span>}
            </div>
          </div>
        ))}
      </div>
      <Err text={error} />
    </>
  );
}

function NavBars() {
  const ui = useConfig<any>("ui");
  const [label, setLabel] = useState("");
  const [page, setPage] = useState("");
  const { error, run } = useRpcError();
  if (!ui) return null;
  const nav: { label: string; page: string }[] = ui.nav;
  const setNav = (next: unknown) => run(setUi("nav", next));
  return (
    <>
      <div className="stack">
        <Card title="Title">
          <input key={ui.title} className="input" style={{ marginTop: 8, width: "100%" }} data-field="ui-title" defaultValue={ui.title} onBlur={(event) => event.target.value !== ui.title && void run(setUi("title", event.target.value))} />
        </Card>
        <Card title="Panels">
          <div className="row wrap" style={{ marginTop: 8, gap: 18 }}>
            {(["lists", "focus", "agent"] as const).map((panel) => (
              <label key={panel} className="row"><Switch checked={ui.panels[panel]} data-ui-panel={panel} onChange={(next) => void run(setUi(`panels.${panel}`, next))} /> {panel === "lists" ? "Files" : panel === "focus" ? "File" : "Agent"} panel</label>
            ))}
          </div>
        </Card>
        <Card title="Page shortcuts">
          <div className="stack" style={{ marginTop: 8 }}>
            {nav.map((item, index) => (
              <div className="row" key={`${item.label}-${index}`}>
                <span className="chip">{item.label}</span><span className="dim small mono grow">{item.page}</span>
                <button className="btn sm danger" onClick={() => void setNav(nav.filter((_, n) => n !== index))}>Remove</button>
              </div>
            ))}
            <div className="row">
              <input className="input" data-field="nav-label" placeholder="label" value={label} onChange={(event) => setLabel(event.target.value)} style={{ width: 130 }} />
              <input className="input grow" data-field="nav-page" placeholder="pages/…" value={page} onChange={(event) => setPage(event.target.value)} />
              <button className="btn primary" data-action="add-nav" disabled={!label || !page} onClick={() => void setNav([...nav, { label, page }]).then(() => { setLabel(""); setPage(""); })}>Add</button>
            </div>
          </div>
        </Card>
      </div>
      <BarsEditor ui={ui} />
      <Err text={error} />
    </>
  );
}

function HotkeysEditor() {
  const ui = useConfig<any>("ui");
  const state = useUi();
  const { error, run } = useRpcError();
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!state.capturing) return;
    const id = state.capturing;
    const onKey = (event: KeyboardEvent) => {
      const combo = comboOf(event);
      if (combo === "") return;
      event.preventDefault();
      event.stopPropagation();
      uiState.set({ capturing: undefined });
      if (combo === "Escape") return;
      const taken = ACTIONS.find((action) => action.id !== id && comboFor(action.id, ui?.hotkeys) === combo);
      if (taken) return setMessage(`${showCombo(combo).join("")} is already used by "${taken.label}".`);
      setMessage("");
      void run(setUi(`hotkeys.${id}`, combo));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [state.capturing, ui?.hotkeys]);
  const groups = ["Panels", "Agent", "Settings"] as const;
  return (
    <>
      <div className="bar-label" style={{ margin: "22px 0 8px" }}>Hotkeys</div>
      <div className="row" style={{ marginBottom: 6 }}>
        <span className="grow" />
        <button className="btn sm ghost" data-action="reset-hotkeys" onClick={() => void run(store.rpc("config_delete", { domain: "ui", key: "hotkeys" }))}><Icon name="refresh" size={12} /> Reset all</button>
      </div>
      <div className="hk-grid">
        {groups.map((group) => (
          <FragmentGroup key={group} group={group}>
            {ACTIONS.filter((action) => action.group === group).map((action) => (
              <div className="hk-row" key={action.id} data-hotkey={action.id}>
                <span className="label">{action.label}</span>
                <span className={`row${state.capturing === action.id ? " hk-capture" : ""}`} style={{ gap: 3 }} data-combo={comboFor(action.id, ui?.hotkeys)}>
                  {state.capturing === action.id ? <span className="dim small">press a key…</span> : showCombo(comboFor(action.id, ui?.hotkeys)).map((part, index) => <Kbd key={index}>{part}</Kbd>)}
                </span>
                <button className="btn sm ghost" data-hotkey-edit={action.id} onClick={() => uiState.set({ capturing: state.capturing === action.id ? undefined : action.id })}>Edit</button>
              </div>
            ))}
            {group === "Panels" && (
              <div className="hk-row"><span className="label">Open page 1 to 9 in the list</span><Kbd>1</Kbd><span className="dim small">to</span><Kbd>9</Kbd></div>
            )}
            {group === "Agent" && (
              <div className="hk-row"><span className="label">Earlier and later prompts, in the message box</span><Kbd>↑</Kbd><Kbd>↓</Kbd></div>
            )}
          </FragmentGroup>
        ))}
      </div>
      {message && <div className="err" style={{ marginTop: 10 }}>{message}</div>}
      <Err text={error} />
    </>
  );
}

export function ChromeSection() {
  return (
    <>
      <SectionHead title="Interface" />
      <NavBars />
      <HotkeysEditor />
    </>
  );
}

function FragmentGroup({ group, children }: { group: string; children: React.ReactNode }) {
  return (
    <>
      <div className="hk-group">{group}</div>
      {children}
    </>
  );
}
