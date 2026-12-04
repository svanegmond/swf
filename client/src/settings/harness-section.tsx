import { useEffect, useState } from "react";
import type { HarnessListResult } from "../../../shared/protocol.ts";
import { store, useConfig } from "../store.ts";
import { Card, Icon, SectionHead, Segmented, Switch } from "../ui.tsx";
import { applyPreset, matchToolPreset, TOOL_PRESETS, type ToolPreset } from "../../../shared/tool-presets.ts";
import { AllSettingsDetails } from "./AllSettingsDetails.tsx";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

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
  const settings = useConfig("settings");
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
  const settings = useConfig("settings");
  const [data, setData] = useState<HarnessListResult>({ extensions: [], errors: [], directory: "harness_engineering/" });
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
    store.rpc<HarnessListResult>("harness_list", {}).then((result) => { if (active) setData(result); }).catch(() => {});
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
          const mcpServers = (settings?.extensionSettings?.mcp as { servers?: McpRow[] } | undefined)?.servers ?? [];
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
              {extension.name === "mcp" && enabled && mcpServers.map((row) => <McpConnectRow key={row.name} row={row} />)}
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
