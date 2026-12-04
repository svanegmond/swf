import type { TranscriptItem } from "@earendil-works/pi-durable";
import { useMemo } from "react";
import { chipPlacements, findBranch, owningRoot, type BranchTree, type ChipPlacements, type EntryId, type RootNode } from "../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../shared/protocol.ts";
import { useTopic, type AppState } from "./store.ts";
import { conversationRun } from "./run-state.ts";
import { textOf, TURN_START_KINDS } from "./transcript/render-shared.tsx";

const NO_PLACEMENTS: ChipPlacements = {};

export function useBranchTree(): BranchTree | undefined {
  return useTopic<BranchTree | undefined>(BRANCHES_TOPIC);
}

export function findBranchInTree(tree: BranchTree, conv: number) {
  for (const root of tree.roots) {
    const found = findBranch(root, conv);
    if (found !== undefined) return { ...found, root };
  }
  return undefined;
}

/** Newest entry id the tree reports for `conv`, a root or a branch. */
export function latestEntryIn(tree: BranchTree, conv: number): EntryId | undefined {
  const root = tree.roots.find((each) => each.conversationId === conv);
  return (root ?? findBranchInTree(tree, conv)?.branch)?.latestEntryId;
}

export function agentRoots(tree: BranchTree, leadId: number, showArchived: boolean): readonly RootNode[] {
  return tree.roots.filter((root) => isAgentRoot(root, leadId) && (showArchived || !root.archived));
}

export function onAgentRootFocus(activeId: number, leadId: number, owning: RootNode | undefined): boolean {
  return owning !== undefined && isAgentRoot(owning, leadId) && (activeId === owning.conversationId || findBranch(owning, activeId) !== undefined);
}

export function isAgentRoot(root: RootNode, leadId: number): boolean {
  return root.conversationId !== leadId && root.spawnParentId !== undefined;
}

export function useOwningRoot(conversationId: number): ReturnType<typeof owningRoot> {
  const tree = useBranchTree();
  return useMemo(() => (tree === undefined ? undefined : owningRoot(tree, conversationId)), [tree, conversationId]);
}

export function useChipPlacements(conversationId: number): ChipPlacements {
  const tree = useBranchTree();
  return useMemo(() => (tree === undefined ? NO_PLACEMENTS : chipPlacements(tree, conversationId)), [tree, conversationId]);
}

export function unseen(app: AppState, conv: number): boolean {
  const seen = app.convSeen[conv] ?? 0;
  const loaded = app.convs[conv];
  // an unwatched conversation has no items here; the tree's newest entry id stands in for them
  if (loaded === undefined) {
    const tree = app.topics[BRANCHES_TOPIC];
    return tree !== undefined && (latestEntryIn(tree, conv) ?? 0) > seen;
  }
  const items = loaded.items;
  if (conversationRun(app, conv).busy) {
    return items.some((item) => item.kind === "entry" && item.entry.id > seen && TURN_START_KINDS.has(item.entry.kind));
  }
  return items.some(
    (item) => item.kind === "entry" && item.entry.id > seen && (TURN_START_KINDS.has(item.entry.kind) || item.entry.kind === "pi.assistant"),
  );
}

export function latestAnswer(items: readonly TranscriptItem[], after: EntryId): string {
  for (const item of items.toReversed()) {
    if (item.kind !== "entry" || item.entry.id <= after || item.entry.kind !== "pi.assistant") continue;
    const message = item.entry.model?.[0];
    if (message?.role !== "assistant" || message.stopReason !== "stop") continue;
    const text = textOf(message.content).trim();
    if (text !== "") return text;
  }
  return "";
}
