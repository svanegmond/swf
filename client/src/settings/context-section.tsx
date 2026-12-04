import { useEffect, useState } from "react";
import type { ContextInfo } from "../../../shared/protocol.ts";
import { useRun } from "../run-state.ts";
import { store, useApp, useConfig } from "../store.ts";
import { Card, Icon, SectionHead, Segmented, Switch } from "../ui.tsx";
import { AFTER_FAILED_RUN } from "../../../shared/ui-ids.ts";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

const AFTER_FAILED_RUN_LABELS: Record<string, string> = { keep: "Keep queued", continue: "Run next", withdraw: "Drop queued" };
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
  const settings = useConfig("settings");
  const [info, setInfo] = useState<ContextInfo>();
  const [failed, setFailed] = useState(false);
  const { conversationId, entries, busy, compacting } = useRun();
  const [instructions, setInstructions] = useState("");
  const { error, run } = useRpcError();
  const compactActive = () => run(store.rpc("context_compact", { conv: conversationId, instructions: instructions.trim() || undefined }).then(() => setInstructions("")));
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => store.rpc<ContextInfo>("context_info", { conv: conversationId }).then((next) => {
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
  const settings = useConfig("settings");
  const { error, run } = useRpcError();
  const policy = settings?.compaction;
  const num = (key: "reserveTokens" | "keepRecentTokens" | "backgroundTokens", label: string) => (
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
