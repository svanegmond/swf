/** How an effort slug reads on a segment: `none` is "off", `medium` is "med". */
const SHORT: Record<string, string> = { none: "off", medium: "med" };

/**
 * The efforts a model offers as one row of segments; `current` is pressed and `presetEffort`, the preset's own effort,
 * is underlined, so an override shows at a glance. Disabled, with no segments, for a model that does not reason.
 */
export function EffortSegments({ efforts, current, presetEffort, label, onPick }: { efforts: readonly string[]; current: string; presetEffort?: string; label: string; onPick: (effort: string) => void }) {
  if (efforts.length === 0) return <span className="small dim" data-effort-none>no reasoning</span>;
  return (
    <span className="segmented effort-segments" role="group" aria-label={label}>
      {efforts.map((effort) => (
        <button
          key={effort}
          type="button"
          data-effort={effort}
          aria-pressed={effort === current}
          className={effort === presetEffort ? "preset-effort" : undefined}
          title={effort === presetEffort ? `${effort} (the preset's effort)` : effort}
          onClick={() => effort !== current && onPick(effort)}
        >
          {SHORT[effort] ?? effort}
        </button>
      ))}
    </span>
  );
}
