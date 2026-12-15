import { PillMenu } from "../deck/PillMenu.tsx";
import { CRON_KINDS, CRON_OUTCOMES, CRON_SORTS, type CronFilters, type CronKind, type CronOutcome, type CronSort } from "./cron-filters.ts";

/** The cron list's controls: a kind toggle, then seat, last-run and sort menus. */
export function CronFilterBar({
  filters,
  seats,
  onChange,
}: {
  filters: CronFilters;
  /** The Run as handles of the jobs, "" for none, with the name to show. */
  seats: readonly { handle: string; name: string }[];
  onChange: (next: CronFilters) => void;
}) {
  const set = (patch: Partial<CronFilters>) => onChange({ ...filters, ...patch });
  return (
    <div className="cron-filters" role="group" aria-label="Filter and sort jobs" data-cron-filters>
      {CRON_KINDS.map(({ id, label }) => (
        <button key={id} type="button" className="toggle-pill" data-cron-kind={id} aria-pressed={filters.kind === id} onClick={() => set({ kind: id as CronKind })}>
          {label}
        </button>
      ))}
      {seats.length > 1 ? (
        <PillMenu
          title="Run as"
          options={seats.map((seat) => ({ value: seat.handle, label: seat.name }))}
          value={filters.runAs}
          onPick={(runAs) => set({ runAs })}
          groupAttr="cron-menu"
          itemAttr="cron-seat"
        />
      ) : null}
      <PillMenu
        title="Last run"
        options={CRON_OUTCOMES.map(({ id, label }) => ({ value: id, label, chip: `Last run: ${label}` }))}
        value={filters.outcome}
        onPick={(outcome) => set({ outcome: outcome as CronOutcome })}
        groupAttr="cron-menu"
        itemAttr="cron-outcome"
        required
        pressed={filters.outcome !== "all"}
      />
      <PillMenu
        title="Sort"
        options={CRON_SORTS.map(({ id, label }) => ({ value: id, label, chip: `Sort: ${label}` }))}
        value={filters.sort}
        onPick={(sort) => set({ sort: sort as CronSort })}
        groupAttr="cron-menu"
        itemAttr="cron-sort"
        required
        pressed={filters.sort !== "seat"}
      />
    </div>
  );
}
