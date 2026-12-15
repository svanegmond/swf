import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { parseCollectionBlock, type BarBlock, type Cell, type CollectionBlock, type LogBlock, type StatBlock, type TableBlock, type TranscriptBlock } from "../../../shared/collections.ts";
import type { SurfaceBlock } from "../../../shared/protocol.ts";
import { store } from "../store.ts";
import { Transcript } from "../transcript/Transcript.tsx";
import { SurfaceBlockView } from "../views/agent-surface/SurfaceDocument.tsx";
import { atBottom, cellText, cycleSort, groupBlocks, nextSort, segmentShares, sortRows, type BlockGroup } from "./blocks.ts";

/** The blocks of a detail. `collection` and `item` say where a `source` poll and a row popover go. */
export function BlocksView({ collection, item, blocks }: { collection: string; item: string; blocks: readonly CollectionBlock[] }) {
  return (
    <div className="stack coll-blocks" data-collection-blocks>
      {groupBlocks(blocks).map((group) => (
        <GroupView key={group.key} collection={collection} item={item} group={group} />
      ))}
    </div>
  );
}

function GroupView({ collection, item, group }: { collection: string; item: string; group: BlockGroup }) {
  if (group.kind === "stats") return <StatStrip collection={collection} stats={group.stats} />;
  const block = group.block;
  switch (block.kind) {
    case "table":
      return <TableView collection={collection} item={item} block={block} />;
    case "bar":
      return <BarView collection={collection} block={block} />;
    case "log":
      return <LogView collection={collection} block={block} />;
    case "transcript":
      return <TranscriptView block={block} />;
    case "stat":
      return <StatStrip collection={collection} stats={[block]} />;
    default:
      return <SurfaceBlockView block={block as SurfaceBlock} />;
  }
}

/**
 * A block that carries a `source` polls it every `everMs` while it is on screen and the tab is visible, and shows what the
 * source answers until the next refetch hands it a fresh block. A failed poll leaves the last value and says so.
 */
function useLive<B extends CollectionBlock>(collection: string, block: B, el: RefObject<Element | null>): { block: B; failed: string | undefined } {
  const [live, setLive] = useState<{ from: B; value: B }>();
  const [failed, setFailed] = useState<string>();
  const [visible, setVisible] = useState(true);
  const source = "source" in block ? block.source : undefined;
  const wire = source === undefined ? "" : JSON.stringify(source);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const watcher = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true));
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [el]);
  useEffect(() => {
    if (source === undefined || !visible) return;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const next = parseCollectionBlock(await store.collections.readSource(collection, source), "source block");
        if (stopped) return;
        if (next.kind !== block.kind) throw new Error(`the source answered a ${next.kind} block, not ${block.kind}`);
        setLive({ from: block, value: next as B });
        setFailed(undefined);
      } catch (error) {
        if (!stopped) setFailed((error as Error).message);
      }
    };
    const timer = setInterval(() => void tick(), source.everMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [collection, wire, visible, block]);
  return { block: live !== undefined && live.from === block ? live.value : block, failed };
}

const Failed = ({ message }: { message: string | undefined }) =>
  message === undefined ? null : <div className="err small" data-source-error>live update failed: {message}</div>;

function StatStrip({ collection, stats }: { collection: string; stats: readonly StatBlock[] }) {
  return (
    <div className="coll-stats" data-block="stats">
      {stats.map((stat, index) => (
        <Stat key={stat.id ?? `#${index}`} collection={collection} stat={stat} />
      ))}
    </div>
  );
}

function Stat({ collection, stat }: { collection: string; stat: StatBlock }) {
  const el = useRef<HTMLDivElement>(null);
  const { block, failed } = useLive(collection, stat, el);
  return (
    <div ref={el} className="coll-stat" data-block="stat" data-tone={block.tone}>
      <div className="dim small">{block.label}</div>
      <div>
        <span className="coll-stat-value">{block.value}</span>
        {block.unit !== undefined && <span className="dim small"> {block.unit}</span>}
      </div>
      <Failed message={failed} />
    </div>
  );
}

function Segments({ segments }: { segments: BarBlock["segments"] }) {
  const shares = segmentShares(segments);
  return (
    <span className="coll-bar" role="img" aria-label={segments.map((segment) => `${segment.label} ${segment.value}`).join(", ")}>
      {shares.map((share) => (
        <span key={share.label} className="coll-seg" data-tone={share.tone} style={{ width: `${share.percent}%` }} title={`${share.label} ${share.value}`} />
      ))}
    </span>
  );
}

function BarView({ collection, block: initial }: { collection: string; block: BarBlock }) {
  const el = useRef<HTMLDivElement>(null);
  const { block, failed } = useLive(collection, initial, el);
  return (
    <div ref={el} className="coll-barblock" data-block="bar">
      {block.label !== undefined && <div className="dim small">{block.label}</div>}
      <Segments segments={block.segments} />
      <div className="coll-legend small">
        {block.segments.map((segment) => (
          <span key={segment.label}>
            <span className="coll-swatch" data-tone={segment.tone} /> {segment.label} <span className="dim">{segment.value}</span>
          </span>
        ))}
      </div>
      <Failed message={failed} />
    </div>
  );
}

function CellView({ cell }: { cell: Cell | undefined }) {
  if (cell === undefined) return null;
  if (typeof cell === "string") return <>{cell}</>;
  if ("bar" in cell) return <Segments segments={cell.bar} />;
  return <span data-tone={cell.tone} className="coll-cell-text">{cell.text}</span>;
}

function TableView({ collection, item, block: initial }: { collection: string; item: string; block: TableBlock }) {
  const el = useRef<HTMLDivElement>(null);
  const { block, failed } = useLive(collection, initial, el);
  // the sort belongs to this table (it is keyed by the block's id), so it survives a refetch
  const [sort, setSort] = useState<{ column: string; dir: "asc" | "desc" }>();
  const rows = sortRows(block.rows, sort);
  const open = (rowId: string) => store.collections.openPopover(collection, `${item}/${rowId}`);
  return (
    <div ref={el} className="coll-table-wrap" data-block="table">
      {block.sorts && block.sorts.length > 0 && (
        <div className="coll-sorts row">
          <span className="dim small">sort</span>
          {block.sorts.map((pick) => {
            const on = sort?.column === pick.column && sort.dir === pick.dir;
            return (
              <button key={`${pick.column}-${pick.dir}`} type="button" className={`chip${on ? " active" : ""}`} aria-pressed={on} data-sort={pick.column} onClick={() => setSort(nextSort(sort, pick))}>
                {pick.label} {pick.dir === "asc" ? "↑" : "↓"}
              </button>
            );
          })}
        </div>
      )}
      <table className="usage-table coll-table">
        <thead>
          <tr>
            {block.columns.map((column) => {
              const dir = sort?.column === column.id ? sort.dir : undefined;
              return (
                <th key={column.id} style={{ textAlign: column.align }} aria-sort={dir === undefined ? undefined : dir === "asc" ? "ascending" : "descending"}>
                  {column.sort ? (
                    <button type="button" className="coll-th" data-sort-column={column.id} onClick={() => setSort(cycleSort(sort, column.id))}>
                      {column.label} {dir === undefined ? "" : dir === "asc" ? "↑" : "↓"}
                    </button>
                  ) : (
                    column.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-row={row.id}
              data-dim={row.dim || undefined}
              data-openable={row.open || undefined}
              tabIndex={row.open ? 0 : undefined}
              role={row.open ? "button" : undefined}
              aria-label={row.open ? `Open ${row.id}` : undefined}
              onClick={row.open ? () => open(row.id) : undefined}
              onKeyDown={row.open ? (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), open(row.id)) : undefined}
            >
              {block.columns.map((column) => (
                <td key={column.id} style={{ textAlign: column.align }} title={cellText(row.cells[column.id])}>
                  <CellView cell={row.cells[column.id]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <Failed message={failed} />
    </div>
  );
}

/** A scroller that follows its end only while you are at it; scrolled up, it shows "↓ Jump to latest". */
function Following({ children, follow, tick, scroller }: { children: ReactNode; follow: boolean; tick: unknown; scroller: (root: HTMLElement) => HTMLElement | null }) {
  const root = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const target = () => (root.current ? scroller(root.current) : null);
  useEffect(() => {
    const el = target();
    if (!el || !follow || !pinned.current) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
  }, [tick, follow]);
  return (
    <div
      ref={root}
      className="coll-follow"
      onScrollCapture={() => {
        const el = target();
        if (!el) return;
        pinned.current = atBottom(el);
        setAway(follow && !pinned.current);
      }}
    >
      {children}
      {away && (
        <button
          type="button"
          className="btn sm coll-jump"
          data-action="jump-to-latest"
          onClick={() => {
            const el = target();
            if (!el) return;
            el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
            pinned.current = true;
            setAway(false);
          }}
        >
          ↓ Jump to latest
        </button>
      )}
    </div>
  );
}

function LogView({ collection, block: initial }: { collection: string; block: LogBlock }) {
  const el = useRef<HTMLDivElement>(null);
  const { block, failed } = useLive(collection, initial, el);
  return (
    <div ref={el} data-block="log">
      <Following follow={block.follow === true} tick={block.text} scroller={(root) => root.querySelector("pre")}>
        <pre className="coll-log" tabIndex={0}>{block.text}</pre>
      </Following>
      <Failed message={failed} />
    </div>
  );
}

function TranscriptView({ block }: { block: TranscriptBlock }) {
  useEffect(() => store.hold(block.conv), [block.conv]);
  return (
    <div className="coll-transcript" data-block="transcript" data-conv={block.conv}>
      <Following follow tick={null} scroller={(root) => root.querySelector(".transcript")}>
        <Transcript conv={block.conv} />
      </Following>
    </div>
  );
}
