import type { CompactionPolicy } from "../../shared/config-types.ts";
import type { ContextInfo } from "../../shared/protocol.ts";

/** Token counts as the context gauge says them: 800, 12k, 1.2M. */
export const tokenLabel = (n: number): string => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** The token counts where compaction starts: in the background, and blocking the next turn. Undefined without a window or a policy. */
export function compactionMarks(window: number | null | undefined, policy: CompactionPolicy | undefined): { blocking: number | undefined; background: number | undefined } {
  const blocking = window && policy ? window - policy.reserveTokens : undefined;
  const background = window && policy && policy.backgroundTokens > 0 && blocking ? blocking - policy.backgroundTokens : undefined;
  return { blocking, background };
}

/** What the gauge menu says about a conversation's context, one line each. */
export function contextLines(info: Pick<ContextInfo, "tokens" | "contextWindow" | "percent" | "compaction">): string[] {
  const { blocking, background } = compactionMarks(info.contextWindow, info.compaction);
  const lines = [`${info.tokens.toLocaleString()} / ${info.contextWindow?.toLocaleString() ?? "?"} tokens (${info.percent ?? 0}%)`];
  if (background !== undefined) lines.push(`Compacts in the background at ${tokenLabel(background)}`);
  if (blocking !== undefined) lines.push(`Holds the next turn to compact at ${tokenLabel(blocking)}`);
  return lines;
}
