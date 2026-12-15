import type { Cell, CollectionBlock, Segment, Sort, StatBlock, TableRow, Tone } from "../../../shared/collections.ts";

/** What the Detail draws: a run of consecutive stats is one strip, every other block stands alone. `key` is stable across a refetch. */
export type BlockGroup =
  | { readonly kind: "stats"; readonly key: string; readonly stats: readonly StatBlock[] }
  | { readonly kind: "block"; readonly key: string; readonly block: CollectionBlock };

const KNOWN = new Set(["text", "heading", "fields", "markdown", "status", "callout", "section", "stat", "table", "bar", "transcript", "log"]);

const keyOf = (block: CollectionBlock, index: number): string => (block.id === undefined ? `#${index}` : `id:${block.id}`);

/** A kind this client does not know (a newer server) becomes a small callout, never a failure. */
function known(block: CollectionBlock): CollectionBlock {
  if (KNOWN.has(block.kind)) return block;
  return { kind: "callout", tone: "neutral", title: "Unsupported block", markdown: `This view cannot show a "${String(block.kind).slice(0, 40)}" block.`, ...(block.id === undefined ? {} : { id: block.id }) };
}

export function groupBlocks(blocks: readonly CollectionBlock[]): BlockGroup[] {
  const groups: BlockGroup[] = [];
  blocks.forEach((raw, index) => {
    const block = known(raw);
    const last = groups.at(-1);
    if (block.kind === "stat") {
      if (last?.kind === "stats") groups[groups.length - 1] = { ...last, stats: [...last.stats, block] };
      else groups.push({ kind: "stats", key: keyOf(block, index), stats: [block] });
      return;
    }
    groups.push({ kind: "block", key: keyOf(block, index), block });
  });
  return groups;
}

/** The text a cell shows; a bar cell reads as its total so a column of bars sorts by size. */
export function cellText(cell: Cell | undefined): string {
  if (cell === undefined) return "";
  if (typeof cell === "string") return cell;
  if ("bar" in cell) return String(cell.bar.reduce((sum, segment) => sum + segment.value, 0));
  return cell.text;
}

const numberOf = (text: string): number => {
  const match = /^\s*(-?\d+(?:\.\d+)?)/.exec(text);
  return match ? Number(match[1]) : Number.NaN;
};

/** Rows ordered by one column: numbers by value (a leading number, so "0.8 s" works), text by letters, an empty cell always last. */
export function sortRows(rows: readonly TableRow[], sort: Pick<Sort, "column" | "dir"> | undefined): TableRow[] {
  if (sort === undefined) return [...rows];
  const sign = sort.dir === "asc" ? 1 : -1;
  const keyed = rows.map((row, index) => ({ row, index, text: cellText(row.cells[sort.column]).trim() }));
  keyed.sort((a, b) => {
    if ((a.text === "") !== (b.text === "")) return a.text === "" ? 1 : -1;
    const x = numberOf(a.text);
    const y = numberOf(b.text);
    let order: number;
    if (!Number.isNaN(x) && !Number.isNaN(y)) order = x - y;
    else if (!Number.isNaN(x) !== !Number.isNaN(y)) return Number.isNaN(x) ? 1 : -1;
    else order = a.text.localeCompare(b.text);
    return order === 0 ? a.index - b.index : order * sign;
  });
  return keyed.map((each) => each.row);
}

/** A click on a sort pill or sortable header: the same sort again clears it. */
export function nextSort(current: Pick<Sort, "column" | "dir"> | undefined, pick: Pick<Sort, "column" | "dir">): Pick<Sort, "column" | "dir"> | undefined {
  return current?.column === pick.column && current.dir === pick.dir ? undefined : pick;
}

/** A column header click: asc, then desc, then the order the server gave. */
export function cycleSort(current: Pick<Sort, "column" | "dir"> | undefined, column: string): Pick<Sort, "column" | "dir"> | undefined {
  if (current?.column !== column) return { column, dir: "asc" };
  return current.dir === "asc" ? { column, dir: "desc" } : undefined;
}

type Share = { readonly label: string; readonly tone: Tone; readonly value: number; readonly percent: number };

/** Each segment's share of the bar's total, in whole-number percent; an empty bar has no shares. */
export function segmentShares(segments: readonly Segment[]): Share[] {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return [];
  return segments.map((segment) => ({ ...segment, percent: (segment.value / total) * 100 }));
}

/** Whether a scroller sits at its bottom (within a few pixels); streaming blocks follow only then. */
export function atBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = 8): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
}
