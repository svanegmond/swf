/**
 * Collections: a set of operations the Navigator and Detail render (pages/ui/collections-contract.md). The shapes, and the
 * defensive parsers that check what a module's operation returned before the browser or an agent sees it. A parser throws a
 * `CollectionError` that names the path of the first fault; an unknown block kind is not a fault, it becomes a callout.
 */

import { isRecord, parseBlock, SURFACE_TONES, type SurfaceBlock, type SurfaceTone } from "./protocol.ts";

export type Tone = SurfaceTone;

/** The payload of the `collections` push topic: ids only, batched, never replayed. */
export type CollectionsPush = { readonly changed: readonly { readonly id: string; readonly item?: string }[] };

export const COLLECTION_CAPS = {
  blocks: 200,
  rows: 500,
  cards: 500,
  cell: 2000,
  summary: 200,
  resultBytes: 256 * 1024,
  minEveryMs: 1000,
} as const;

const COLLECTION_ID = /^[a-z][a-z0-9_-]{0,30}$/;

type Pill = { label: string; tone?: Tone };

export type Action = {
  id: string;
  label: string;
  tone?: Tone;
  /** Any operation the caller could call. */
  operation: string;
  /** Fixed args; "$item" in a string value is replaced by the item id the action is called with. "free": the caller supplies them. */
  args?: Record<string, unknown> | "free";
  /** The question text. Required when the operation is destructive. */
  confirm?: string;
};

export type Collection = {
  id: string;
  title: string;
  icon: string;
  owner?: string;
  list: string;
  get: string;
  actions?: Action[];
  watch?: string[];
};

type Header = { title?: string; pills?: Pill[]; actions?: Action[] };

type Card = {
  id: string;
  title: string;
  status?: { label: string; tone: Tone };
  summary?: string;
  fields?: { label: string; value: string }[];
  unread?: boolean;
  open?: "popover";
};

export type ListResult = { header?: Header; cards: Card[] };

export type Segment = { label: string; value: number; tone: Tone };
export type Cell = string | { text: string; tone?: Tone } | { bar: Segment[] };
type Column = { id: string; label: string; align?: "left" | "right" | "center"; sort?: boolean };
export type TableRow = { id: string; cells: Record<string, Cell>; dim?: boolean; open?: "popover" };
export type Sort = { column: string; label: string; dir: "asc" | "desc" };

/** Numbers that move without an event: the renderer calls this read operation every `everMs` while the block is visible. */
export type Source = { operation: string; args?: Record<string, unknown>; everMs: number };

type Live = { id?: string; source?: Source };
export type StatBlock = Live & { kind: "stat"; label: string; value: string; unit?: string; tone?: Tone };
export type TableBlock = Live & { kind: "table"; columns: Column[]; rows: TableRow[]; sorts?: Sort[] };
export type BarBlock = Live & { kind: "bar"; label?: string; segments: Segment[] };
export type TranscriptBlock = { kind: "transcript"; id?: string; conv: number };
export type LogBlock = Live & { kind: "log"; text: string; follow?: boolean };
export type CollectionBlock = (StatBlock | TableBlock | BarBlock | TranscriptBlock | LogBlock) | (SurfaceBlock & { id?: string });

export type GetResult = { header?: Header; updatedAt?: string; blocks: CollectionBlock[] };

export class CollectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CollectionError";
  }
}

const fail = (path: string, why: string): never => {
  throw new CollectionError(`${path}: ${why}`);
};

type Rec = Record<string, unknown>;

function record(value: unknown, path: string, allowed: readonly string[]): Rec {
  if (!isRecord(value)) return fail(path, "must be an object");
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) fail(path, `unknown field "${extra}"`);
  return value;
}

function text(value: unknown, path: string, max: number = COLLECTION_CAPS.cell): string {
  if (typeof value !== "string") return fail(path, "must be a string");
  if (value.length > max) fail(path, `is longer than ${max} characters`);
  return value;
}

function optText(value: unknown, path: string, max?: number): string | undefined {
  return value === undefined ? undefined : text(value, path, max);
}

function list(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) return fail(path, "must be a list");
  if (value.length > max) fail(path, `has more than ${max} entries`);
  return value;
}

function tone(value: unknown, path: string): Tone {
  if (!SURFACE_TONES.some((each) => each === value)) fail(path, `must be one of ${SURFACE_TONES.join(", ")}`);
  return value as Tone;
}

function optTone(value: unknown, path: string): Tone | undefined {
  return value === undefined ? undefined : tone(value, path);
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") return fail(path, "must be true or false");
  return value;
}

/** Assign only the fields that are defined, so a parsed object carries no `undefined` keys. */
function pick<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined)) as T;
}

function parseActionArgs(value: unknown, path: string): Action["args"] {
  if (value === undefined || value === "free") return value;
  if (!isRecord(value)) return fail(path, 'must be an object or "free"');
  return value;
}

function parseAction(value: unknown, path: string): Action {
  const row = record(value, path, ["id", "label", "tone", "operation", "args", "confirm"]);
  return pick({
    id: text(row.id, `${path}.id`, 64),
    label: text(row.label, `${path}.label`, 80),
    tone: optTone(row.tone, `${path}.tone`),
    operation: text(row.operation, `${path}.operation`, 80),
    args: parseActionArgs(row.args, `${path}.args`),
    confirm: optText(row.confirm, `${path}.confirm`, 400),
  });
}

function parseActions(value: unknown, path: string): Action[] {
  return list(value, path, 20).map((each, index) => parseAction(each, `${path}[${index}]`));
}

function parsePills(value: unknown, path: string): Pill[] {
  return list(value, path, 20).map((each, index) => {
    const row = record(each, `${path}[${index}]`, ["label", "tone"]);
    return pick({ label: text(row.label, `${path}[${index}].label`, 80), tone: optTone(row.tone, `${path}[${index}].tone`) });
  });
}

function parseHeader(value: unknown, path: string): Header {
  const row = record(value, path, ["title", "pills", "actions"]);
  return pick({
    title: optText(row.title, `${path}.title`, 200),
    pills: row.pills === undefined ? undefined : parsePills(row.pills, `${path}.pills`),
    actions: row.actions === undefined ? undefined : parseActions(row.actions, `${path}.actions`),
  });
}

/** A collection a module declares. The checks that need the operation table (does `list` exist, is it a read) are core's. */
export function parseCollection(value: unknown, path = "collection"): Collection {
  const row = record(value, path, ["id", "title", "icon", "owner", "list", "get", "actions", "watch"]);
  const id = text(row.id, `${path}.id`, 31);
  if (!COLLECTION_ID.test(id)) fail(`${path}.id`, `must match ${COLLECTION_ID}`);
  const watch = row.watch === undefined ? undefined : list(row.watch, `${path}.watch`, 20).map((each, index) => parseGlob(each, `${path}.watch[${index}]`));
  return pick({
    id,
    title: text(row.title, `${path}.title`, 80),
    icon: text(row.icon, `${path}.icon`, 40),
    owner: optText(row.owner, `${path}.owner`, 64),
    list: text(row.list, `${path}.list`, 80),
    get: text(row.get, `${path}.get`, 80),
    actions: row.actions === undefined ? undefined : parseActions(row.actions, `${path}.actions`),
    watch,
  });
}

function parseGlob(value: unknown, path: string): string {
  const glob = text(value, path, 200);
  if (glob === "" || glob.startsWith("/") || glob.includes("\\") || glob.split("/").some((part) => part === ".." || part === ".")) {
    fail(path, "must be a workspace-relative glob with no . or .. segment");
  }
  if (/^(\.git|\.swf)(\/|$)/.test(glob)) fail(path, "may not watch .git or .swf");
  return glob;
}

function parseCard(value: unknown, path: string): Card {
  const row = record(value, path, ["id", "title", "status", "summary", "fields", "unread", "open"]);
  let status: Card["status"];
  if (row.status !== undefined) {
    const each = record(row.status, `${path}.status`, ["label", "tone"]);
    status = { label: text(each.label, `${path}.status.label`, 80), tone: tone(each.tone, `${path}.status.tone`) };
  }
  if (row.open !== undefined && row.open !== "popover") fail(`${path}.open`, 'must be "popover"');
  return pick({
    id: text(row.id, `${path}.id`, 200),
    title: text(row.title, `${path}.title`, 200),
    status,
    summary: optText(row.summary, `${path}.summary`, COLLECTION_CAPS.summary),
    fields: row.fields === undefined ? undefined : list(row.fields, `${path}.fields`, 20).map((each, index) => {
      const field = record(each, `${path}.fields[${index}]`, ["label", "value"]);
      return { label: text(field.label, `${path}.fields[${index}].label`, 80), value: text(field.value, `${path}.fields[${index}].value`, 400) };
    }),
    unread: row.unread === undefined ? undefined : bool(row.unread, `${path}.unread`),
    open: row.open as "popover" | undefined,
  });
}

export function parseListResult(value: unknown): ListResult {
  const row = record(value, "list result", ["header", "cards"]);
  const cards = list(row.cards, "list result.cards", COLLECTION_CAPS.cards).map((each, index) => parseCard(each, `cards[${index}]`));
  const seen = new Set<string>();
  for (const card of cards) {
    if (seen.has(card.id)) fail("cards", `two cards have the id "${card.id}"`);
    seen.add(card.id);
  }
  return pick({ header: row.header === undefined ? undefined : parseHeader(row.header, "header"), cards });
}

function parseSegments(value: unknown, path: string): Segment[] {
  return list(value, path, 50).map((each, index) => {
    const row = record(each, `${path}[${index}]`, ["label", "value", "tone"]);
    if (typeof row.value !== "number" || !Number.isFinite(row.value) || row.value < 0) fail(`${path}[${index}].value`, "must be a number, zero or more");
    return { label: text(row.label, `${path}[${index}].label`, 80), value: row.value as number, tone: tone(row.tone, `${path}[${index}].tone`) };
  });
}

function parseCell(value: unknown, path: string): Cell {
  if (typeof value === "string") return text(value, path);
  if (!isRecord(value)) return fail(path, "must be a string, {text, tone?} or {bar}");
  if ("bar" in value) return { bar: parseSegments(record(value, path, ["bar"]).bar, `${path}.bar`) };
  const row = record(value, path, ["text", "tone"]);
  return pick({ text: text(row.text, `${path}.text`), tone: optTone(row.tone, `${path}.tone`) });
}

function parseSource(value: unknown, path: string): Source {
  const row = record(value, path, ["operation", "args", "everMs"]);
  if (typeof row.everMs !== "number" || !Number.isInteger(row.everMs) || row.everMs < COLLECTION_CAPS.minEveryMs) fail(`${path}.everMs`, `must be a whole number of at least ${COLLECTION_CAPS.minEveryMs}`);
  if (row.args !== undefined && !isRecord(row.args)) fail(`${path}.args`, "must be an object");
  return pick({ operation: text(row.operation, `${path}.operation`, 80), args: row.args as Rec | undefined, everMs: row.everMs as number });
}

const LIVE_KINDS = ["stat", "table", "bar", "log"];

function parseNew(kind: string, row: Rec, path: string): CollectionBlock {
  const live = (): Live => pick({ id: optText(row.id, `${path}.id`, 100), source: row.source === undefined ? undefined : parseSource(row.source, `${path}.source`) });
  const only = (...fields: string[]) => record(row, path, ["kind", "id", ...(LIVE_KINDS.includes(kind) ? ["source"] : []), ...fields]);
  if (kind === "stat") {
    only("label", "value", "unit", "tone");
    return pick({ kind, ...live(), label: text(row.label, `${path}.label`, 80), value: text(row.value, `${path}.value`, 80), unit: optText(row.unit, `${path}.unit`, 40), tone: optTone(row.tone, `${path}.tone`) }) as StatBlock;
  }
  if (kind === "bar") {
    only("label", "segments");
    return pick({ kind, ...live(), label: optText(row.label, `${path}.label`, 80), segments: parseSegments(row.segments, `${path}.segments`) }) as BarBlock;
  }
  if (kind === "transcript") {
    only("conv");
    if (typeof row.conv !== "number" || !Number.isInteger(row.conv) || row.conv < 0) fail(`${path}.conv`, "must be a conversation id");
    return pick({ kind, id: optText(row.id, `${path}.id`, 100), conv: row.conv as number }) as TranscriptBlock;
  }
  if (kind === "log") {
    only("text", "follow");
    return pick({ kind, ...live(), text: text(row.text, `${path}.text`, COLLECTION_CAPS.resultBytes), follow: row.follow === undefined ? undefined : bool(row.follow, `${path}.follow`) }) as LogBlock;
  }
  only("columns", "rows", "sorts");
  const columns = list(row.columns, `${path}.columns`, 30).map((each, index): Column => {
    const col = record(each, `${path}.columns[${index}]`, ["id", "label", "align", "sort"]);
    if (col.align !== undefined && !["left", "right", "center"].includes(col.align as string)) fail(`${path}.columns[${index}].align`, "must be left, right or center");
    return pick({ id: text(col.id, `${path}.columns[${index}].id`, 40), label: text(col.label, `${path}.columns[${index}].label`, 80), align: col.align as Column["align"], sort: col.sort === undefined ? undefined : bool(col.sort, `${path}.columns[${index}].sort`) });
  });
  const known = new Set(columns.map((column) => column.id));
  const rows = list(row.rows, `${path}.rows`, COLLECTION_CAPS.rows).map((each, index): TableRow => {
    const at = `${path}.rows[${index}]`;
    const entry = record(each, at, ["id", "cells", "dim", "open"]);
    const cells = record(entry.cells, `${at}.cells`, [...known]);
    if (entry.open !== undefined && entry.open !== "popover") fail(`${at}.open`, 'must be "popover"');
    return pick({
      id: text(entry.id, `${at}.id`, 200),
      cells: Object.fromEntries(Object.entries(cells).map(([column, cell]) => [column, parseCell(cell, `${at}.cells.${column}`)])),
      dim: entry.dim === undefined ? undefined : bool(entry.dim, `${at}.dim`),
      open: entry.open as "popover" | undefined,
    });
  });
  const sorts = row.sorts === undefined ? undefined : list(row.sorts, `${path}.sorts`, 10).map((each, index): Sort => {
    const sort = record(each, `${path}.sorts[${index}]`, ["column", "label", "dir"]);
    const column = text(sort.column, `${path}.sorts[${index}].column`, 40);
    if (!known.has(column)) fail(`${path}.sorts[${index}].column`, `names no column "${column}"`);
    if (sort.dir !== "asc" && sort.dir !== "desc") fail(`${path}.sorts[${index}].dir`, "must be asc or desc");
    return { column, label: text(sort.label, `${path}.sorts[${index}].label`, 80), dir: sort.dir as Sort["dir"] };
  });
  return pick({ kind: "table", ...live(), columns, rows, sorts }) as TableBlock;
}

const SURFACE_KINDS = ["text", "heading", "fields", "markdown", "status", "callout", "section"];
const NEW_KINDS = ["stat", "table", "bar", "transcript", "log"];

/** One block. A known kind with a bad shape throws; a kind this server does not know becomes a callout. */
export function parseCollectionBlock(value: unknown, path = "block"): CollectionBlock {
  if (!isRecord(value) || typeof value.kind !== "string") return fail(path, "must be an object with a kind");
  const { kind } = value;
  if (NEW_KINDS.includes(kind)) return parseNew(kind, value, path);
  if (!SURFACE_KINDS.includes(kind)) {
    return { kind: "callout", tone: "neutral", title: "Unsupported block", markdown: `This view cannot show a "${kind.slice(0, 40)}" block.` };
  }
  const { id, ...rest } = value;
  const parsed = parseBlock(rest);
  if (!parsed) return fail(path, `is not a valid ${kind} block`);
  if (id !== undefined && typeof id !== "string") fail(`${path}.id`, "must be a string");
  return id === undefined ? parsed : { ...parsed, id: id as string };
}

export function parseGetResult(value: unknown): GetResult {
  const row = record(value, "get result", ["header", "updatedAt", "blocks"]);
  const blocks = list(row.blocks, "get result.blocks", COLLECTION_CAPS.blocks).map((each, index) => parseCollectionBlock(each, `blocks[${index}]`));
  const ids = new Set<string>();
  for (const block of blocks) {
    if (block.id === undefined) continue;
    if (ids.has(block.id)) fail("blocks", `two blocks have the id "${block.id}"`);
    ids.add(block.id);
  }
  const updatedAt = optText(row.updatedAt, "updatedAt", 40);
  if (updatedAt !== undefined && Number.isNaN(Date.parse(updatedAt))) fail("updatedAt", "must be an ISO date");
  return pick({ header: row.header === undefined ? undefined : parseHeader(row.header, "header"), updatedAt, blocks });
}

/** Replace "$item" in every string value of an action's fixed args. */
export function substituteItem(args: Record<string, unknown>, item: string | undefined): Record<string, unknown> {
  const swap = (value: unknown): unknown => {
    if (typeof value === "string" && value.includes("$item")) {
      if (item === undefined) throw new CollectionError("this action uses $item and needs an item");
      return value.replaceAll("$item", item);
    }
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(swap);
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, swap(each)]));
    return value;
  };
  return swap(args) as Record<string, unknown>;
}
