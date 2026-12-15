/**
 * Collections: a set of operations the Navigator and Detail render (pages/ui/collections-contract.md). The shapes, and the
 * defensive parsers that check what a module's operation returned before the browser or an agent sees it. A parser throws a
 * `CollectionError` that names the path of the first fault; an unknown block kind is not a fault, it becomes a callout.
 */
import { type SurfaceBlock, type SurfaceTone } from "./protocol.ts";
export type Tone = SurfaceTone;
/** The payload of the `collections` push topic: ids only, batched, never replayed. */
export type CollectionsPush = {
    readonly changed: readonly {
        readonly id: string;
        readonly item?: string;
    }[];
};
export declare const COLLECTION_CAPS: {
    readonly blocks: 200;
    readonly rows: 500;
    readonly cards: 500;
    readonly cell: 2000;
    readonly summary: 200;
    readonly resultBytes: number;
    readonly minEveryMs: 1000;
};
type Pill = {
    label: string;
    tone?: Tone;
};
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
type Header = {
    title?: string;
    pills?: Pill[];
    actions?: Action[];
};
type Card = {
    id: string;
    title: string;
    status?: {
        label: string;
        tone: Tone;
    };
    summary?: string;
    fields?: {
        label: string;
        value: string;
    }[];
    unread?: boolean;
    open?: "popover";
};
export type ListResult = {
    header?: Header;
    cards: Card[];
};
export type Segment = {
    label: string;
    value: number;
    tone: Tone;
};
export type Cell = string | {
    text: string;
    tone?: Tone;
} | {
    bar: Segment[];
};
type Column = {
    id: string;
    label: string;
    align?: "left" | "right" | "center";
    sort?: boolean;
};
export type TableRow = {
    id: string;
    cells: Record<string, Cell>;
    dim?: boolean;
    open?: "popover";
};
export type Sort = {
    column: string;
    label: string;
    dir: "asc" | "desc";
};
/** Numbers that move without an event: the renderer calls this read operation every `everMs` while the block is visible. */
export type Source = {
    operation: string;
    args?: Record<string, unknown>;
    everMs: number;
};
type Live = {
    id?: string;
    source?: Source;
};
export type StatBlock = Live & {
    kind: "stat";
    label: string;
    value: string;
    unit?: string;
    tone?: Tone;
};
export type TableBlock = Live & {
    kind: "table";
    columns: Column[];
    rows: TableRow[];
    sorts?: Sort[];
};
export type BarBlock = Live & {
    kind: "bar";
    label?: string;
    segments: Segment[];
};
export type TranscriptBlock = {
    kind: "transcript";
    id?: string;
    conv: number;
};
export type LogBlock = Live & {
    kind: "log";
    text: string;
    follow?: boolean;
};
export type CollectionBlock = (StatBlock | TableBlock | BarBlock | TranscriptBlock | LogBlock) | (SurfaceBlock & {
    id?: string;
});
export type GetResult = {
    header?: Header;
    updatedAt?: string;
    blocks: CollectionBlock[];
};
export declare class CollectionError extends Error {
    constructor(message: string);
}
/** A collection a module declares. The checks that need the operation table (does `list` exist, is it a read) are core's. */
export declare function parseCollection(value: unknown, path?: string): Collection;
export declare function parseListResult(value: unknown): ListResult;
/** One block. A known kind with a bad shape throws; a kind this server does not know becomes a callout. */
export declare function parseCollectionBlock(value: unknown, path?: string): CollectionBlock;
export declare function parseGetResult(value: unknown): GetResult;
/** Replace "$item" in every string value of an action's fixed args. */
export declare function substituteItem(args: Record<string, unknown>, item: string | undefined): Record<string, unknown>;
export {};
