import type { Block } from "./render-shared.tsx";
import { isInstrumentationOnly } from "./render-shared.tsx";

/**
 * How the in-flight generation is drawn. The plan follows the rules the saved entry will follow
 * (folded into the run above it), so nothing appears and then vanishes when the entry lands:
 * `absorb` folds it into the last run, `render` draws a row of its own. Blocks with nothing visible (an empty thinking stub) draw nothing.
 */
export function partialPlan(input: {
  blocks: readonly Block[];
  lastRowIsRun: boolean;
}): { absorb: boolean; render: boolean } {
  const visible = consolidateAssistantBlocks(input.blocks).length > 0;
  const absorb = visible && input.lastRowIsRun && isInstrumentationOnly([...input.blocks]);
  const render = visible && !absorb;
  return { absorb, render };
}

/**
 * Rebuild assistant content so thinking does not split tool groups: one merged
 * thinking block (when any), then every toolCall, then text blocks. Empty
 * thinking/text are dropped. Order of tools and of texts is preserved.
 */
export function consolidateAssistantBlocks(blocks: readonly Block[]): Block[] {
  const tools: Block[] = [];
  const texts: Block[] = [];
  const thoughts: string[] = [];
  for (const block of blocks) {
    if (block.type === "toolCall") tools.push(block);
    else if (block.type === "thinking") {
      const text = String(block.thinking ?? "").trim();
      if (text !== "") thoughts.push(text);
    } else if (block.type === "text") {
      const text = String(block.text ?? "").trim();
      if (text !== "") texts.push({ ...block, text });
    }
  }
  const out: Block[] = [];
  if (thoughts.length > 0) out.push({ type: "thinking", thinking: thoughts.join("\n\n") });
  out.push(...tools);
  out.push(...texts);
  return out;
}

type AssistantMessage = {
  role?: string;
  content?: Block[];
  stopReason?: string;
  model?: string;
  errorMessage?: string;
};

type AssistantEntry = { id: number; kind: string; model?: readonly unknown[]; data?: unknown };

/** True when this assistant turn is tools/thinking only (no user-facing text) and did not fail. */
function isToolOnlyAssistantEntry(entry: AssistantEntry | { kind?: string; model?: readonly unknown[] }): boolean {
  if (entry.kind !== "pi.assistant") return false;
  const message = entry.model?.[0] as AssistantMessage | undefined;
  if (message?.role !== "assistant") return false;
  if (message.stopReason === "error" || message.stopReason === "aborted") return false;
  const content = Array.isArray(message.content) ? message.content : [];
  if (content.length === 0) return false;
  return isInstrumentationOnly(content);
}

/** What an assistant entry's stop or error mark does beyond the plain note. */
export type MessageMark =
  /** A repeat of the error just above (the provider retried): drawn once, by the first. */
  | { hidden: true }
  /** The first of `count` identical errors in a row. */
  | { count: number }
  /** Stopped by the person, who has a "stopped by you" marker next: the note would say it twice. */
  | { quiet: true };

/**
 * Marks that depend on the neighbours of an entry. Consecutive failed messages with no content and the
 * same error body fold into one; an aborted message followed by the interrupt marker drops its own note.
 */
export function messageMarks(items: readonly TranscriptItem[]): Map<number, MessageMark> {
  const entries = items.flatMap((item) => (asEntryItem(item) && item.entry.kind !== "pi.tool-result" ? [item.entry] : []));
  const marks = new Map<number, MessageMark>();
  let first: { id: number; body: string; count: number } | undefined;
  entries.forEach((entry, index) => {
    const message = entry.model?.[0] as AssistantMessage | undefined;
    const bare = entry.kind === "pi.assistant" && message?.role === "assistant" && message.stopReason === "error" && consolidateAssistantBlocks(Array.isArray(message.content) ? message.content : []).length === 0;
    if (!bare) {
      first = undefined;
      if (entry.kind === "pi.assistant" && message?.stopReason === "aborted" && entries[index + 1]?.kind === "swf.interrupted") marks.set(entry.id, { quiet: true });
      return;
    }
    const body = String(message?.errorMessage ?? "");
    if (first?.body === body) {
      first.count += 1;
      marks.set(entry.id, { hidden: true });
      marks.set(first.id, { count: first.count });
    } else first = { id: entry.id, body, count: 1 };
  });
  return marks;
}

type TranscriptItem =
  | { kind: "entry"; entry: AssistantEntry }
  | { kind: "earlier" }
  | { kind: "gap"; after: number }
  | { kind: string; [key: string]: unknown };

function asEntryItem(item: TranscriptItem): item is { kind: "entry"; entry: AssistantEntry } {
  return item.kind === "entry" && item.entry !== null && typeof item.entry === "object";
}

type CoalescedRow<T extends TranscriptItem = TranscriptItem> =
  | { kind: "item"; item: T }
  | {
      kind: "assistant-run";
      /** First entry id; used as React key and data-entry. */
      id: number;
      entries: AssistantEntry[];
      blocks: Block[];
    };

/**
 * Fold consecutive tool-only `pi.assistant` entries (skipping hidden `pi.tool-result`)
 * into one row so the UI shows a single thinking disclosure and one tool group.
 */
export function coalesceTranscriptItems<T extends TranscriptItem>(
  items: readonly T[],
): CoalescedRow<T>[] {
  const rows: CoalescedRow<T>[] = [];
  for (let index = 0; index < items.length; ) {
    const item = items[index]!;
    if (!asEntryItem(item) || !isToolOnlyAssistantEntry(item.entry)) {
      rows.push({ kind: "item", item });
      index += 1;
      continue;
    }
    const entries: AssistantEntry[] = [item.entry];
    let cursor = index + 1;
    while (cursor < items.length) {
      const next = items[cursor]!;
      if (asEntryItem(next) && next.entry.kind === "pi.tool-result") {
        cursor += 1;
        continue;
      }
      if (asEntryItem(next) && isToolOnlyAssistantEntry(next.entry)) {
        entries.push(next.entry);
        cursor += 1;
        continue;
      }
      break;
    }
    const blocks = consolidateAssistantBlocks(
      entries.flatMap((entry) => {
        const message = entry.model?.[0] as AssistantMessage | undefined;
        return Array.isArray(message?.content) ? message.content : [];
      }),
    );
    rows.push({
      kind: "assistant-run",
      id: entries[0]!.id,
      entries,
      blocks,
    });
    index = cursor;
  }
  return rows;
}
