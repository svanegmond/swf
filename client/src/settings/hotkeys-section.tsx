import { useEffect, useState } from "react";
import { ACTIONS, comboFor, comboOf, FIXED_KEYS, showCombo, type HotkeyGroup } from "../hotkeys.ts";
import { store, useConfig } from "../store.ts";
import { type Agent } from "../team.ts";
import { Icon, Kbd, SectionHead } from "../ui.tsx";
import { uiState, useUi } from "../uistate.ts";
import { setUi, useRpcError, Err } from "./settings-helpers.tsx";

export function KeysSection() {
  return (
    <>
      <SectionHead title="Keys" />
      <HotkeysEditor />
    </>
  );
}

function HotkeysEditor() {
  const ui = useConfig("ui");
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
  const groups: HotkeyGroup[] = ["Panels", "Agents", "Settings"];
  return (
    <>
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
            {FIXED_KEYS.filter((fixed) => fixed.group === group).map((fixed) => (
              <div className="hk-row" key={fixed.label} data-fixed-key={fixed.label}>
                <span className="label">{fixed.label}</span>
                <span className="row" style={{ gap: 3 }}>{fixed.keys.map((key) => <Kbd key={key}>{key}</Kbd>)}</span>
                <span className="dim small" style={{ width: 62, textAlign: "right" }}>fixed</span>
              </div>
            ))}
          </FragmentGroup>
        ))}
      </div>
      {message && <div className="err" style={{ marginTop: 10 }}>{message}</div>}
      <Err text={error} />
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
