import { useEffect, useRef, useState } from "react";
import type { Action } from "../../../shared/collections.ts";
import { store } from "../store.ts";
import { Dialog } from "./Dialog.tsx";

/** The typed arguments of a free-form action: an object, or the reason it is not one. */
function parseArgs(text: string): Record<string, unknown> | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return `Not JSON: ${(error as Error).message}`;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : "Arguments must be a JSON object";
}

type Toast = { readonly ok: boolean; readonly text: string };

/**
 * A collection's actions as buttons. Each runs through `collection_act`; one that declares a confirm asks first and sends
 * `confirmed`. The button is disabled while its call runs, the outcome shows beside the buttons (errors stay until the
 * next action), and the collection refetches on success.
 */
export function ActionBar({ id, item, actions }: { id: string; item?: string; actions: readonly Action[] }) {
  const [running, setRunning] = useState<string>();
  const [asking, setAsking] = useState<Action>();
  const [form, setForm] = useState<{ action: Action; text: string; error?: string }>();
  const [toast, setToast] = useState<Toast>();
  const pending = useRef<Record<string, unknown>>();
  useEffect(() => {
    if (toast?.ok !== true) return;
    const timer = setTimeout(() => setToast(undefined), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  if (actions.length === 0) return null;

  const run = async (action: Action, confirmed: boolean, args?: Record<string, unknown>) => {
    setAsking(undefined);
    setForm(undefined);
    setRunning(action.id);
    setToast(undefined);
    const outcome = await store.collections.act(id, action.id, item, confirmed, args);
    setRunning(undefined);
    setToast(outcome.ok ? { ok: true, text: outcome.text } : { ok: false, text: outcome.error });
  };

  return (
    <span className="coll-actions" data-collection-actions>
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className={`btn sm${action.tone === "accent" ? " primary" : action.tone === "danger" ? " danger" : ""}`}
          data-action-id={action.id}
          disabled={running === action.id}
          aria-busy={running === action.id || undefined}
          onClick={() => (action.args === "free" ? setForm({ action, text: "{}" }) : action.confirm === undefined ? void run(action, false) : ((pending.current = undefined), setAsking(action)))}
        >
          {action.label}
        </button>
      ))}
      {toast && (
        <span className={toast.ok ? "dim small" : "err small"} role={toast.ok ? "status" : "alert"} data-collection-toast={toast.ok ? "ok" : "error"}>
          {toast.text}
        </span>
      )}
      {form && (
        <Dialog label={form.action.label} onClose={() => setForm(undefined)} className="coll-confirm">
          <label className="stack">
            <span className="dim small">Arguments for {form.action.operation} (JSON object)</span>
            <textarea className="textarea mono" data-field="action-args" rows={5} value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value, error: undefined })} />
          </label>
          {form.error !== undefined && <div className="err small" role="alert" data-args-error>{form.error}</div>}
          <div className="row coll-confirm-buttons">
            <button type="button" className="btn" onClick={() => setForm(undefined)}>Cancel</button>
            <button
              type="button"
              className="btn primary"
              data-action="args-run"
              onClick={() => {
                const parsed = parseArgs(form.text);
                if (typeof parsed === "string") setForm({ ...form, error: parsed });
                else if (form.action.confirm === undefined) void run(form.action, false, parsed);
                else {
                  setForm(undefined);
                  setAsking(form.action);
                  pending.current = parsed;
                }
              }}
            >
              {form.action.label}
            </button>
          </div>
        </Dialog>
      )}
      {asking && (
        <Dialog label={asking.label} onClose={() => setAsking(undefined)} className="coll-confirm">
          <p data-confirm-question>{asking.confirm}</p>
          <div className="row coll-confirm-buttons">
            <button type="button" className="btn" data-action="confirm-cancel" onClick={() => setAsking(undefined)}>Cancel</button>
            <button type="button" className={`btn${asking.tone === "danger" ? " danger" : " primary"}`} data-action="confirm-yes" onClick={() => void run(asking, true, pending.current)}>
              {asking.label}
            </button>
          </div>
        </Dialog>
      )}
    </span>
  );
}
