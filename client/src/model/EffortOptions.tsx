import { MenuList } from "./floating.tsx";

/**
 * The reasoning efforts a model offers, as a menu. `current` is marked; `presetEffort`, when it differs, gets a
 * "preset" pill so one click returns to the preset. Picking applies at once.
 */
export function EffortOptions({ efforts, current, presetEffort, onPick, onBack }: { efforts: readonly string[]; current: string; presetEffort?: string; onPick: (effort: string) => void; onBack?: () => void }) {
  return (
    <MenuList label="Reasoning effort" onBack={onBack}>
      {efforts.map((effort) => (
        <button key={effort} type="button" role="menuitemradio" aria-checked={effort === current} className="menu-item" data-effort={effort} onClick={() => onPick(effort)}>
          <span className="menu-mark">{effort === current ? "●" : ""}</span>
          <span className="grow">{effort}</span>
          {presetEffort === effort && presetEffort !== current ? <span className="pill">preset</span> : null}
        </button>
      ))}
    </MenuList>
  );
}
