import { useEffect, useState } from "react";
import { markIsLive, type BarMark } from "../../shared/bar-marks.ts";
import type { UiConfig } from "../../shared/config-types.ts";
import { store } from "./store.ts";

/** The longest a timer waits: setTimeout overflows past 2^31 ms and fires at once. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** The marks that are live now; re-evaluated when the soonest `until` passes, so an expired mark clears itself. */
function useLiveMarks(marks: Record<string, BarMark> | undefined): Record<string, BarMark> {
  const [now, setNow] = useState(() => Date.now());
  const live = Object.entries(marks ?? {}).filter(([, mark]) => markIsLive(mark, now));
  const soonest = Math.min(...live.map(([, mark]) => mark.until ?? Infinity));
  useEffect(() => {
    if (soonest === Infinity) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(soonest - Date.now(), 0) + 50, MAX_WAIT_MS));
    return () => clearTimeout(timer);
  }, [soonest]);
  return Object.fromEntries(live);
}

/** The top bar's page shortcuts. A pill that `bar_mark` has marked shows its tone dot, count and sub-pills; an unmarked one is a plain button. */
export function NavPills({ ui }: { ui: UiConfig | undefined }) {
  const marks = useLiveMarks(ui?.marks);
  return (
    <>
      {(ui?.nav ?? []).map((item) => {
        const mark = marks[item.label];
        const button = (
          <button key={`${item.label}:${item.page}`} className="btn ghost nav-pill" data-nav={item.label} data-marked={mark ? "" : undefined} onClick={() => store.open({ kind: "file", path: item.page })}>
            {mark?.tone && <span className="mark-dot" data-mark-dot data-tone={mark.tone} />}
            {item.label}
            {(mark?.count ?? 0) > 0 && <span className="team-badge" data-mark-count data-tone={mark?.tone ?? "neutral"}>{mark?.count}</span>}
          </button>
        );
        if (!mark?.pills?.length) return button;
        return (
          <span key={`${item.label}:${item.page}`} className="nav-pill-group" style={{ display: "contents" }}>
            {button}
            {mark.pills.map((pill) => (
              <span key={pill.text} className="chip" data-mark-pill data-tone={pill.tone}>{pill.text}</span>
            ))}
          </span>
        );
      })}
    </>
  );
}
