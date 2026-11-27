/** How far the `swf-good` tag (what `npm run doctor` restores) lags the code root's HEAD. */
export type SwfGoodLag = { sha: string; behind: number; ageMs: number; dirty: boolean };

/** One quiet sentence, or undefined when the tag is current and the tree is clean. */
export function describeLag(lag: SwfGoodLag | null | undefined): string | undefined {
  if (!lag || (lag.behind === 0 && !lag.dirty)) return undefined;
  const days = Math.floor(lag.ageMs / 86_400_000);
  const age = days >= 1 ? `${days}d` : `${Math.max(0, Math.floor(lag.ageMs / 3_600_000))}h`;
  const parts = [lag.behind > 0 ? `${lag.behind} commit${lag.behind === 1 ? "" : "s"} behind HEAD (${age} old)` : "", lag.dirty ? "uncommitted changes (the tag only moves on a clean tree)" : ""];
  return `swf-good ${lag.sha}: ${parts.filter(Boolean).join("; ")}. Doctor would restore it.`;
}
