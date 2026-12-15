import { hasOnly, isRecord, type SubmitWireContent } from "./protocol.ts";

/** JSON-safe identifiers on the public boundary. */
export type ConversationId = number;
export type EntryId = number;

export type BranchArgs = { conv?: ConversationId } & (
  | { kind: "edit"; prompt: EntryId; content: SubmitWireContent }
  | { kind: "aside"; content: SubmitWireContent }
);

export type BranchResult = { conv: ConversationId };
/** `conv` is the seat's new mainline; `previous` is the conversation it replaced, now an archived edit branch of `conv`. */
export type RewriteResult = { conv: ConversationId; previous: ConversationId; handle: string };
type BranchKind = BranchArgs["kind"];

export type SendArgs = { conv?: ConversationId; nonce?: string; answer: string; note?: string };
export type SendReceipt = { source: ConversationId; submission: number; state: "queued" | "delivered" | "withdrawn" };
export const BRANCH_SEND_KIND = "swf.branch-send";

type NodeCommon = Readonly<{
  conversationId: ConversationId;
  label: string;
  children: readonly BranchNode[];
  archived?: boolean;
  /** Newest entry id when the tree was built: lets the sidebar mark unread work in conversations the tab does not watch. */
  latestEntryId?: EntryId;
}>;

export type RootNode = NodeCommon &
  Readonly<{
    kind: "root";
    /** Roster handle ("lead" or member handle) for team roots. */
    handle?: string;
    /** Set on promoted subagent roots. */
    spawnParentId?: ConversationId;
    spawnEntryId?: EntryId;
    spawnAnchorLabel?: string;
  }>;

export type BranchNode = NodeCommon &
  Readonly<{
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

function parseEach<T>(value: unknown, parse: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map(parse);
  return items.every((item): item is T => item !== undefined) ? items : undefined;
}

function parseBranchNode(value: unknown): BranchNode | undefined {
  if (!isRecord(value) || !hasOnly(value, ["conversationId", "kind", "anchor", "source", "prompt", "label", "anchorLabel", "children", "archived", "latestEntryId"])) return undefined;
  const { conversationId, kind, anchor, source, prompt, label, anchorLabel, archived, latestEntryId } = value;
  if (typeof conversationId !== "number" || (kind !== "edit" && kind !== "aside") || typeof anchor !== "number" || typeof source !== "number") return undefined;
  if (typeof prompt !== "number" || typeof label !== "string" || typeof anchorLabel !== "string") return undefined;
  if (archived !== undefined && typeof archived !== "boolean") return undefined;
  if (latestEntryId !== undefined && typeof latestEntryId !== "number") return undefined;
  const children = parseEach(value.children, parseBranchNode);
  return (
    children && {
      conversationId,
      kind,
      anchor,
      source,
      prompt,
      label,
      anchorLabel,
      children,
      ...(archived === undefined ? {} : { archived }),
      ...(latestEntryId === undefined ? {} : { latestEntryId }),
    }
  );
}

function parseRootNode(value: unknown): RootNode | undefined {
  if (
    !isRecord(value) ||
    !hasOnly(value, ["conversationId", "kind", "label", "children", "handle", "spawnParentId", "spawnEntryId", "spawnAnchorLabel", "archived", "latestEntryId"])
  )
    return undefined;
  const { conversationId, kind, label, handle, spawnParentId, spawnEntryId, spawnAnchorLabel, archived, latestEntryId } = value;
  if (typeof conversationId !== "number" || kind !== "root" || typeof label !== "string") return undefined;
  if (handle !== undefined && typeof handle !== "string") return undefined;
  if (spawnParentId !== undefined && typeof spawnParentId !== "number") return undefined;
  if (spawnEntryId !== undefined && typeof spawnEntryId !== "number") return undefined;
  if (spawnAnchorLabel !== undefined && typeof spawnAnchorLabel !== "string") return undefined;
  if (latestEntryId !== undefined && typeof latestEntryId !== "number") return undefined;
  if (archived !== undefined && typeof archived !== "boolean") return undefined;
  const children = parseEach(value.children, parseBranchNode);
  return (
    children && {
      conversationId,
      kind,
      label,
      children,
      ...(handle === undefined ? {} : { handle }),
      ...(spawnParentId === undefined ? {} : { spawnParentId }),
      ...(spawnEntryId === undefined ? {} : { spawnEntryId }),
      ...(spawnAnchorLabel === undefined ? {} : { spawnAnchorLabel }),
      ...(archived === undefined ? {} : { archived }),
      ...(latestEntryId === undefined ? {} : { latestEntryId }),
    }
  );
}

export function parseBranchesPush(data: unknown): BranchTree | undefined {
  if (!isRecord(data) || !hasOnly(data, ["roots", "hasArchived"])) return undefined;
  const { hasArchived } = data;
  if (hasArchived !== undefined && typeof hasArchived !== "boolean") return undefined;
  const [lead, ...others] = parseEach(data.roots, parseRootNode) ?? [];
  return lead && { roots: [lead, ...others], ...(hasArchived === undefined ? {} : { hasArchived }) };
}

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

export function* branchesOf(parent: RootNode | BranchNode): Iterable<BranchNode> {
  for (const child of parent.children) {
    yield child;
    yield* branchesOf(child);
  }
}

export function owningRoot(tree: BranchTree, id: ConversationId): RootNode | undefined {
  for (const root of tree.roots) {
    if (root.conversationId === id) return root;
    if (findBranch(root, id) !== undefined) return root;
  }
  return undefined;
}

export function findBranch(parent: RootNode | BranchNode, id: ConversationId): { branch: BranchNode; source: RootNode | BranchNode } | undefined {
  for (const child of parent.children) {
    if (child.conversationId === id) return { branch: child, source: parent };
    const found = findBranch(child, id);
    if (found !== undefined) return found;
  }
}

function placementEntry(conv: ConversationId, source: ConversationId, anchor: EntryId, members: readonly BranchNode[]): EntryId | undefined {
  if (conv === source) return anchor;
  const member = members.find((branch) => branch.conversationId === conv);
  if (member === undefined) return undefined;
  if (member.kind === "aside") return anchor;
  return member.prompt;
}

/** Pure: where chip groups attach in `conv`'s transcript, derived from the tree alone. */
export function chipPlacements(tree: BranchTree, conv: ConversationId): ChipPlacements {
  const groups = new Map<string, BranchNode[]>();
  for (const root of tree.roots) {
    for (const branch of branchesOf(root)) {
      if (branch.archived && branch.conversationId !== conv) continue;
      const key = `${branch.source}:${branch.anchor}`;
      const members = groups.get(key);
      if (members === undefined) groups.set(key, [branch]);
      else members.push(branch);
    }
  }
  const byEntry: Record<EntryId, ChipGroup> = {};
  for (const members of groups.values()) {
    const [first, ...others] = [...members].sort((left, right) => left.conversationId - right.conversationId);
    if (first === undefined) continue;
    const entryId = placementEntry(conv, first.source, first.anchor, members);
    if (entryId === undefined) continue;
    // conv's own group and the group conv belongs to can land on one entry (an edit branch's prompt); conv's own group wins.
    if (first.source !== conv && entryId in byEntry) continue;
    byEntry[entryId] = {
      anchor: first.anchor,
      variants: [
        { conversationId: first.source, label: first.anchorLabel },
        { conversationId: first.conversationId, label: first.label },
        ...others.map((branch) => ({ conversationId: branch.conversationId, label: branch.label })),
      ],
    };
  }
  return byEntry;
}
