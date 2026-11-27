import type { Message } from "@earendil-works/pi-ai";
import type { Cursor, EntryId, EntryRecord, Page } from "@earendil-works/pi-durable";

const PREVIEW_MAX = 160;
const ARGS_MAX = 80;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Bound on how many raw entries a filtered scan may walk before yielding a continuation cursor. */
export const MAX_SCAN = 2000;
const PAGE = 200;

export type EntrySummary = {
  id: number;
  at?: number;
  kind: string;
  role?: string;
  /** Primary tool name (first toolCall on assistant rows; toolResult.toolName otherwise). */
  toolName?: string;
  /** Every toolCall name on an assistant row; used so `toolName` filters match any call in the turn. */
  toolNames?: string[];
  isError?: boolean;
  bytes: number;
  preview: string;
  childConvId?: number;
  taskId?: number;
};

export type EntriesSummaryArgs = {
  conv?: number | "root";
  kinds?: string[];
  toolName?: string;
  errorsOnly?: boolean;
  search?: string;
  minEntryId?: number;
  maxEntryId?: number;
  order?: "ascending" | "descending";
  limit?: number;
  cursor?: unknown;
};

type BoundQuery = { minEntryId?: EntryId; maxEntryId?: EntryId; order: "ascending" | "descending" };

export type SummarizeEntriesOptions = {
  /** Override the filtered-scan bound (tests). Default {@link MAX_SCAN}. */
  maxScan?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clip(text: string, max = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Compact argument snippet for a toolCall so preview/search see what was invoked. */
function formatToolCallArgs(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return clip(args, ARGS_MAX);
  if (isRecord(args) && typeof args.command === "string") return clip(args.command, ARGS_MAX);
  try {
    return clip(JSON.stringify(args), ARGS_MAX);
  } catch {
    return "";
  }
}

function formatToolCall(part: Record<string, unknown>): string {
  if (typeof part.name !== "string") return "";
  const args = formatToolCallArgs(part.arguments);
  return args.length > 0 ? `tool:${part.name}(${args})` : `tool:${part.name}`;
}

function textParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!isRecord(part)) return "";
      if (part.type === "text" && typeof part.text === "string") return part.text;
      if (part.type === "toolCall") return formatToolCall(part);
      if (part.type === "thinking" && typeof part.thinking === "string") return part.thinking;
      return "";
    })
    .filter((part) => part.length > 0)
    .join(" ");
}

function toolCallNames(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part.type === "toolCall" && typeof part.name === "string") names.push(part.name);
  }
  return names;
}

/** Compact one-line row for one transcript entry. Full detail stays on `entries_list`. */
export function summarizeEntry(entry: EntryRecord): EntrySummary {
  const message = entry.model?.[0] as Message | undefined;
  const bytes = Buffer.byteLength(JSON.stringify({ model: entry.model, data: entry.data }));
  const row: EntrySummary = {
    id: entry.id as number,
    kind: entry.kind,
    bytes,
    preview: "",
  };
  if (entry.byTaskId !== undefined) row.taskId = entry.byTaskId as number;

  if (message) {
    row.role = message.role;
    if ("timestamp" in message && typeof message.timestamp === "number") row.at = message.timestamp;

    if (message.role === "toolResult") {
      row.toolName = message.toolName;
      if (message.isError) row.isError = true;
      row.preview = clip(textParts(message.content));
      const details = message.details;
      if (isRecord(details) && typeof details.conversationId === "number") {
        row.childConvId = details.conversationId;
      }
    } else if (message.role === "assistant") {
      row.preview = clip(textParts(message.content));
      const names = toolCallNames(message.content);
      if (names.length > 0) {
        row.toolName = names[0];
        row.toolNames = names;
      }
    } else {
      row.preview = clip(textParts(message.content));
    }
  } else if (entry.data !== undefined) {
    row.preview = clip(typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data));
  }

  return row;
}

function matches(row: EntrySummary, args: EntriesSummaryArgs): boolean {
  if (args.kinds && args.kinds.length > 0 && !args.kinds.includes(row.kind)) return false;
  if (args.toolName !== undefined) {
    const names = row.toolNames ?? (row.toolName !== undefined ? [row.toolName] : []);
    if (!names.includes(args.toolName)) return false;
  }
  if (args.errorsOnly && row.isError !== true) return false;
  if (args.search) {
    const needle = args.search.toLowerCase();
    const hay = [row.kind, row.role, row.toolName, ...(row.toolNames ?? []), row.preview, row.isError ? "error" : ""]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join("\n")
      .toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

type EntryPage = Page<EntryRecord, Cursor>;
type LoadEntries = (query: BoundQuery, limit: number, cursor: Cursor | undefined) => Promise<EntryPage>;

function filtering(args: EntriesSummaryArgs): boolean {
  return Boolean(args.kinds?.length || args.toolName !== undefined || args.errorsOnly || args.search);
}

function parseFilterCursor(cursor: unknown): BoundQuery | undefined {
  if (!isRecord(cursor) || !isRecord(cursor.swfSummary)) return undefined;
  const body = cursor.swfSummary;
  const order = body.order === "ascending" ? "ascending" : "descending";
  return {
    order,
    ...(typeof body.minEntryId === "number" ? { minEntryId: body.minEntryId as EntryId } : {}),
    ...(typeof body.maxEntryId === "number" ? { maxEntryId: body.maxEntryId as EntryId } : {}),
  };
}

function continueAfter(lastId: number, query: BoundQuery): BoundQuery {
  return query.order === "ascending"
    ? { ...query, minEntryId: (lastId + 1) as EntryId }
    : { ...query, maxEntryId: (lastId - 1) as EntryId };
}

async function continuation(
  load: LoadEntries,
  lastId: number,
  query: BoundQuery,
): Promise<{ next?: Cursor }> {
  const nextQuery = continueAfter(lastId, query);
  const more = await load(nextQuery, 1, undefined);
  return more.items.length > 0 ? { next: { swfSummary: nextQuery } as Cursor } : {};
}

/**
 * Page compact entry rows. Without post-filters, mirrors `entries_list` pagination.
 * With filters, scans until `limit` matches (bounded) and continues via a `swfSummary` cursor.
 */
export async function summarizeEntries(
  load: LoadEntries,
  args: EntriesSummaryArgs,
  options: SummarizeEntriesOptions = {},
): Promise<{ items: EntrySummary[]; next?: Cursor }> {
  const limit = Math.min(Math.max(1, args.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const maxScan = options.maxScan ?? MAX_SCAN;
  const order = args.order ?? "descending";
  const baseQuery: BoundQuery = {
    order,
    ...(args.minEntryId !== undefined ? { minEntryId: args.minEntryId as EntryId } : {}),
    ...(args.maxEntryId !== undefined ? { maxEntryId: args.maxEntryId as EntryId } : {}),
  };

  if (!filtering(args)) {
    const page = await load(baseQuery, limit, args.cursor as Cursor | undefined);
    return {
      items: page.items.map(summarizeEntry),
      ...(page.next !== undefined ? { next: page.next } : {}),
    };
  }

  const fromCursor = parseFilterCursor(args.cursor);
  const query = fromCursor ?? baseQuery;
  const items: EntrySummary[] = [];
  let cursor: Cursor | undefined;
  let scanned = 0;
  let lastScannedId: number | undefined;

  while (items.length < limit && scanned < maxScan) {
    const page = await load(query, Math.min(PAGE, maxScan - scanned), cursor);
    if (page.items.length === 0) break;
    for (const entry of page.items) {
      scanned += 1;
      lastScannedId = entry.id as number;
      const row = summarizeEntry(entry);
      if (!matches(row, args)) continue;
      items.push(row);
      if (items.length >= limit) {
        return { items, ...(await continuation(load, row.id, query)) };
      }
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }

  // Filtered scan hit the bound: probe for older/newer entries and emit a cursor when any remain.
  if (items.length < limit && scanned >= maxScan && lastScannedId !== undefined) {
    return { items, ...(await continuation(load, lastScannedId, query)) };
  }

  return { items };
}
