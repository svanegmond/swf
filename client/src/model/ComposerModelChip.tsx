import { useRef, useState } from "react";
import { allowedEfforts } from "../../../shared/catalog-filter.ts";
import { uiState } from "../uistate.ts";
import { Icon } from "../ui.tsx";
import { agentModel, useTeam } from "../team.ts";
import { openBrowse } from "./browse-state.ts";
import { modelLabel, useCatalog } from "./catalog.ts";
import { EffortSegments } from "./EffortSegments.tsx";
import { Floating, MenuList, usePointerTip } from "./floating.tsx";
import { ModelTip } from "./ModelFacts.tsx";
import { saveEffortToPreset, seatKeyOf, setSeatEffort, setSeatPreset, useModelSettings } from "./model-settings.ts";

/**
 * The model of the agent you are talking to, in the composer. Its menu writes that agent's seat, so a change lasts for
 * every conversation of the agent: a preset, then an effort; an effort other than the preset's is an override, shown
 * in the accent, with Reset and Save to <preset>. Picking a preset puts the seat on it at its own effort: on the preset
 * it already runs, that clears the override, as Reset does.
 */
export function ComposerModelChip() {
  const models = useModelSettings();
  const { selected, lead } = useTeam();
  const catalog = useCatalog();
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const resolved = models && models.presets.length > 0 ? agentModel(selected, models, lead) : undefined;
  const row = resolved ? catalog.byRef.get(resolved.preset.ref) : undefined;
  const { handlers, tip } = usePointerTip(() => (resolved ? <ModelTip modelRef={resolved.preset.ref} row={row} effort={resolved.reasoningEffort} /> : null), !open);
  if (!models || !resolved) return null;

  const { preset, reasoningEffort } = resolved;
  const key = seatKeyOf(selected);
  const seat = selected.member ?? lead;
  const overridden = reasoningEffort !== preset.reasoningEffort;
  const missing = catalog.rows !== null && !row;
  const run = (work: Promise<unknown>) => {
    setError("");
    work.catch((e: Error) => setError(e.message));
  };
  const go = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className={missing ? "model-chip missing" : "model-chip"}
        data-action="model-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setError("");
          setOpen(!open);
        }}
        {...handlers}
      >
        <span className="mono">{preset.slug}</span>
        {reasoningEffort !== "none" && overridden ? (
          <>
            <span className="dim">·</span>
            <span className="differs">{reasoningEffort}</span>
          </>
        ) : null}
        {missing ? <span className="dim">· not in catalog</span> : null}
        <Icon name="down" size={12} />
      </button>
      {tip}
      {error ? <span className="small err-text">{error}</span> : null}
      {open && chip.current ? (
        <Floating anchor={chip.current} placement="above" onClose={() => setOpen(false)} className="chip-menu" label="Model">
          <MenuList label={`${selected.name} runs on`}>
            <div className="menu-head" data-seat={key}>{selected.name} runs on</div>
            {models.presets.map((entry, index) => {
              const current = entry.slug === preset.slug;
              return (
                <button key={entry.slug} type="button" role="menuitemradio" aria-checked={current} className="menu-item" data-preset={entry.slug} onClick={() => run(current ? (overridden ? setSeatEffort(key, seat, preset, preset.reasoningEffort) : Promise.resolve()) : setSeatPreset(key, seat, entry.slug))}>
                  <span className="menu-mark">{current ? <Icon name="check" size={12} /> : ""}</span>
                  <span className="mono grow" title={entry.slug}>{entry.slug}</span>
                  <span className="dim small">{modelLabel(catalog, entry.ref)}</span>
                  {index === 0 ? <span className="pill">default</span> : null}
                </button>
              );
            })}
            <div className="menu-sep" />
            <div className="menu-row" data-row="effort">
              <span className="grow">Effort</span>
              <EffortSegments efforts={allowedEfforts(row)} current={reasoningEffort} presetEffort={preset.reasoningEffort} label={`${selected.name}'s reasoning effort`} onPick={(effort) => run(setSeatEffort(key, seat, preset, effort))} />
            </div>
            {overridden ? (
              <div className="menu-row" data-row="override">
                <span className="grow small dim">
                  {preset.slug} says <b>{preset.reasoningEffort}</b>; {selected.name} runs <span className="differs">{reasoningEffort}</span>
                </span>
                <button type="button" className="btn sm" data-action="effort-reset" onClick={() => run(setSeatEffort(key, seat, preset, preset.reasoningEffort))}>Reset</button>
                <button type="button" className="btn sm" data-action="effort-save" onClick={() => run(saveEffortToPreset(models, key, seat, preset, reasoningEffort))}>Save to {preset.slug}</button>
              </div>
            ) : null}
            <div className="menu-sep" />
            <button type="button" role="menuitem" className="menu-item" data-action="new-preset" onClick={go(() => openBrowse({ kind: "new-preset" }))}>
              <span className="grow">New preset from a model…</span>
            </button>
            <button type="button" role="menuitem" className="menu-item" data-action="manage-presets" onClick={go(() => uiState.openSettings("model"))}>
              <span className="grow">Manage presets and seats…</span>
            </button>
          </MenuList>
        </Floating>
      ) : null}
    </>
  );
}
