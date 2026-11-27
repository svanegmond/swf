import type { ReactNode } from "react";
import type { ChipGroup } from "../../../shared/branches.ts";
import type { EntryRecord } from "../store.ts";
import type { Agent } from "../team.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type EntryRenderCtx = {
  entry: EntryRecord;
  results: Map<string, EntryRecord>;
  live: Map<string, any>;
  nested: boolean;
  editable: boolean;
  showWho: boolean;
  /** The member whose own transcript this is; absent for Lead and every other conversation. */
  speaker?: Agent;
  chipGroup?: ChipGroup;
};

export type EntryKindRenderer = (ctx: EntryRenderCtx) => ReactNode;

const kinds = new Map<string, EntryKindRenderer>();

/** Register a transcript entry kind. Built-ins register from Transcript at load. */
export function registerEntryKind(kind: string, render: EntryKindRenderer): void {
  kinds.set(kind, render);
}

export function renderEntryKind(kind: string, ctx: EntryRenderCtx): ReactNode {
  const render = kinds.get(kind);
  return render ? render(ctx) : null;
}
