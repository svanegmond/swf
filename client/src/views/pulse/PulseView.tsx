import { Card } from "../../ui.tsx";
import { cacheHitRatio } from "../../../../shared/cache-hit.ts";
import type { UsageModelRow } from "../../usage.ts";
import { describeLag } from "../../../../shared/swf-good.ts";
import { defineView } from "../../focus/model.ts";
import { taskOwnerDepth } from "./stats.ts";
import { usePulseModel, type PulseTask, type ScopeLabel } from "./model.ts";

function scopeText(scope: ScopeLabel): string {
  switch (scope.kind) {
    case "active-conversation":
      return scope.conversationId ? `Active conversation #${scope.conversationId}` : "Active conversation";
    case "workspace":
      return "Workspace";
  }
}

function money(value: number | undefined, digits = 2): string {
  if (value === undefined) return "—";
  return `$${value.toFixed(value < 1 ? 3 : digits)}`;
}

function cacheHitLabel(row: UsageModelRow): string {
  const ratio = cacheHitRatio(row);
  return ratio === undefined ? "—" : `${Math.round(ratio * 100)}%`;
}

function taskDetail(task: PulseTask): string {
  return [
    task.phase,
    task.waitingOn.length ? `waiting on ${task.waitingOn.map((id) => `#${id}`).join(", ")}` : "",
    task.blocked ? `blocked: ${task.blocked}` : "",
    task.background ? "background" : "",
  ].filter(Boolean).join(" · ");
}

function runTone(state: string): "accent" | "danger" | undefined {
  if (state === "offline" || state === "stopped") return "danger";
  if (state === "idle") return undefined;
  return "accent";
}

export function PulseView() {
  const model = usePulseModel();
  const taskRows = model.tasks.rows;
  const percent = model.context.percent ?? 0;
  const lag = describeLag(model.swfGood);
  return (
    <div className="focus-inner" data-view="pulse">
      <div className="stack">
        {lag && <div className="dim small" data-pulse-swf-good>{lag}</div>}
        <Card title="Run">
          <div className="dim small" data-pulse-scope="active-conversation">{scopeText(model.run.scope)}</div>
          <div style={{ marginTop: 8 }}>
            <span className="chip" data-tone={runTone(model.run.state)} data-pulse-run={model.run.state}>
              <span className="dot-live" />
              {model.run.state}
            </span>
          </div>
        </Card>
        <Card title="In flight" tag={String(model.tasks.rows.length)}>
          <div className="dim small" data-pulse-scope="workspace">{scopeText(model.tasks.scope)}</div>
          <table className="usage-table" data-pulse-tasks>
            <tbody>
              {taskRows.map((task) => {
                const depth = taskOwnerDepth(taskRows, task);
                return (
                <tr
                  key={task.id}
                  data-task={task.kind}
                  data-task-id={task.id}
                  data-task-owner={task.owner ?? ""}
                  data-task-depth={depth}
                  data-background={task.background ? "true" : "false"}
                >
                  <td style={depth ? { paddingLeft: `${8 + depth * 14}px` } : undefined}>
                    <strong>{task.label}</strong>
                    <span className="pulse-task-meta dim small mono">
                      #{task.id}
                      {task.owner ? ` ← #${task.owner}` : ""}
                      {task.conversationId > 0 ? ` · conv #${task.conversationId}` : ""}
                    </span>
                  </td>
                  <td><span className="chip" data-tone={task.status === "running" ? "accent" : undefined}>{task.status}</span></td>
                  <td className="dim small">{taskDetail(task)}</td>
                </tr>
                );
              })}
              {taskRows.length === 0 && <tr><td className="dim">Nothing in flight</td></tr>}
            </tbody>
          </table>
        </Card>
        <Card title="Spend">
          <div className="dim small" data-pulse-scope="workspace">{scopeText(model.spend.scope)}</div>
          <div className="row" style={{ marginTop: 8, alignItems: "baseline" }}>
            <span className="pulse-spend" data-pulse-spend data-field="usage-total">{money(model.spend.sessionDollars)}</span>
            <span className="dim" data-pulse-rate>
              {model.spend.recentDollarsPerMinute === undefined ? "— / min" : `${money(model.spend.recentDollarsPerMinute, 3)} / min`}
            </span>
          </div>
          {model.spend.models.length > 0 && (
            <table className="usage-table" style={{ marginTop: 12 }}>
              <thead><tr><th>Model</th><th className="num">In</th><th className="num">Out</th><th className="num" title="Prompt tokens read from the provider cache">Cache hit</th><th className="num">Cost</th></tr></thead>
              <tbody>
                {model.spend.models.map((row) => (
                  <tr key={row.model} data-usage-model={row.model}>
                    <td>{row.model}</td>
                    <td className="num">{row.input.toLocaleString()}</td>
                    <td className="num">{row.output.toLocaleString()}</td>
                    <td className="num" data-cache-hit>{cacheHitLabel(row)}</td>
                    <td className="num">{money(row.cost?.total, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {model.spend.tools.length > 0 && (
            <table className="usage-table" style={{ marginTop: 12 }}>
              <thead><tr><th>Tool</th><th className="num">Calls</th><th className="num">Tokens</th><th className="num">Cost</th></tr></thead>
              <tbody>
                {model.spend.tools.map((row) => (
                  <tr key={row.tool} data-usage-tool={row.tool}>
                    <td>{row.tool}</td>
                    <td className="num">{row.calls.toLocaleString()}</td>
                    <td className="num">{row.totalTokens.toLocaleString()}</td>
                    <td className="num">{money(row.cost.total, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Context">
          <div className="dim small" data-pulse-scope="active-conversation">{scopeText(model.context.scope)}</div>
          <div className="ctx-track" data-pulse-context style={{ marginTop: 8 }}>
            {model.context.percent !== undefined && <div className="ctx-fill" style={{ width: `${Math.min(100, percent)}%` }} />}
          </div>
          <div className="mono small" data-pulse-context-tokens>
            {model.context.tokens === undefined ? "—" : `${model.context.tokens.toLocaleString()} / ${model.context.window?.toLocaleString() ?? "?"} tokens (${percent}%)`}
          </div>
        </Card>
      </div>
    </div>
  );
}

export const PULSE_VIEW = defineView({
  id: "pulse",
  castLabel: "Pulse",
  title: "Factory pulse",
  Component: PulseView,
});
