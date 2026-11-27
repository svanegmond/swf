import type { Block } from "./render-shared.tsx";
import { isInstrumentationOnly } from "./render-shared.tsx";

/** Tool groups stay collapsed until a person opens them. */
export function toolGroupShown(userOpen: boolean | null): boolean {
  return userOpen ?? false;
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

type AssistantEntry = { id: number; kind: string; model?: unknown[]; data?: unknown };

/** True when this assistant turn is tools/thinking only (no user-facing text) and did not fail. */
export function isToolOnlyAssistantEntry(entry: AssistantEntry | { kind?: string; model?: unknown[] }): boolean {
  if (entry.kind !== "pi.assistant") return false;
  const message = entry.model?.[0] as AssistantMessage | undefined;
  if (message?.role !== "assistant") return false;
  if (message.stopReason === "error" || message.stopReason === "aborted") return false;
  const content = Array.isArray(message.content) ? message.content : [];
  if (content.length === 0) return false;
  return isInstrumentationOnly(content);
}

export type TranscriptItem =
  | { kind: "entry"; entry: AssistantEntry }
  | { kind: "earlier" }
  | { kind: "gap"; after: number }
  | { kind: string; [key: string]: unknown };

function asEntryItem(item: TranscriptItem): item is { kind: "entry"; entry: AssistantEntry } {
  return item.kind === "entry" && item.entry !== null && typeof item.entry === "object";
}

export type CoalescedRow =
  | { kind: "item"; item: TranscriptItem }
  | {
      kind: "assistant-run";
      /** First entry id; used as React key and data-entry. */
      id: number;
      entries: AssistantEntry[];
      blocks: Block[];
      model: string | undefined;
      showWho: boolean;
    };

/**
 * Fold consecutive tool-only `pi.assistant` entries (skipping hidden `pi.tool-result`)
 * into one row so the UI shows a single thinking disclosure and one tool group.
 */
export function coalesceTranscriptItems(
  items: readonly TranscriptItem[],
  showWho: ReadonlyMap<number, boolean>,
): CoalescedRow[] {
  const rows: CoalescedRow[] = [];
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
    const firstMessage = entries[0]!.model?.[0] as AssistantMessage | undefined;
    rows.push({
      kind: "assistant-run",
      id: entries[0]!.id,
      entries,
      blocks,
      model: firstMessage?.model !== undefined ? String(firstMessage.model) : undefined,
      showWho: entries.some((entry) => showWho.get(entry.id) === true),
    });
    index = cursor;
  }
  return rows;
}
