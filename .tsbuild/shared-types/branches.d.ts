import { type SubmitWireContent } from "./protocol.ts";
/** JSON-safe identifiers on the public boundary. */
export type ConversationId = number;
export type EntryId = number;
export type BranchArgs = {
    conv?: ConversationId;
} & ({
    kind: "edit";
    prompt: EntryId;
    content: SubmitWireContent;
} | {
    kind: "aside";
    content: SubmitWireContent;
});
export type BranchResult = {
    conv: ConversationId;
};
/** `conv` is the seat's new mainline; `previous` is the conversation it replaced, now an archived edit branch of `conv`. */
export type RewriteResult = {
    conv: ConversationId;
    previous: ConversationId;
    handle: string;
};
type BranchKind = BranchArgs["kind"];
export type SendArgs = {
    conv?: ConversationId;
    nonce?: string;
    answer: string;
    note?: string;
};
export type SendReceipt = {
    source: ConversationId;
    submission: number;
    state: "queued" | "delivered" | "withdrawn";
};
export declare const BRANCH_SEND_KIND = "swf.branch-send";
type NodeCommon = Readonly<{
    conversationId: ConversationId;
    label: string;
    children: readonly BranchNode[];
    archived?: boolean;
    /** Newest entry id when the tree was built: lets the sidebar mark unread work in conversations the tab does not watch. */
    latestEntryId?: EntryId;
}>;
export type RootNode = NodeCommon & Readonly<{
    kind: "root";
    /** Roster handle ("lead" or member handle) for team roots. */
    handle?: string;
    /** Set on promoted subagent roots. */
    spawnParentId?: ConversationId;
    spawnEntryId?: EntryId;
    spawnAnchorLabel?: string;
}>;
export type BranchNode = NodeCommon & Readonly<{
    kind: BranchKind;
    anchor: EntryId;
    source: ConversationId;
    prompt: EntryId;
    /** Text of the source entry at `anchor`. */
    anchorLabel: string;
}>;
export type BranchTree = Readonly<{
    roots: readonly [RootNode, ...RootNode[]];
    hasArchived?: boolean;
}>;
export declare function parseBranchesPush(data: unknown): BranchTree | undefined;
export type ChipVariant = Readonly<{
    conversationId: ConversationId;
    label: string;
}>;
/**
 * Direct branches that share one source conversation and anchor; the source is the first variant.
 * `anchor` stays the fork point when a branch shows the group under a different entry.
 */
export type ChipGroup = Readonly<{
    anchor: EntryId;
    variants: readonly [ChipVariant, ChipVariant, ...ChipVariant[]];
}>;
export type ChipPlacements = Readonly<Record<EntryId, ChipGroup>>;
export declare function branchesOf(parent: RootNode | BranchNode): Iterable<BranchNode>;
export declare function owningRoot(tree: BranchTree, id: ConversationId): RootNode | undefined;
export declare function findBranch(parent: RootNode | BranchNode, id: ConversationId): {
    branch: BranchNode;
    source: RootNode | BranchNode;
} | undefined;
/** Pure: where chip groups attach in `conv`'s transcript, derived from the tree alone. */
export declare function chipPlacements(tree: BranchTree, conv: ConversationId): ChipPlacements;
export {};
