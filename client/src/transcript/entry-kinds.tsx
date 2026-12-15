import type { ToolSlot } from "@earendil-works/pi-durable";
import type { ReactNode } from "react";
import type { ChipGroup } from "../../../shared/branches.ts";
import type { EntryRecord } from "../store.ts";
import type { MessageMark } from "./coalesce-assistant.ts";

export type EntryRenderCtx = {
  entry: EntryRecord;
  results: Map<string, EntryRecord>;
  live: Map<string, ToolSlot>;
  nested: boolean;
  editable: boolean;
  chipGroup?: ChipGroup;
  /** How a stop or an error mark depends on its neighbours (see `messageMarks`). */
  mark?: MessageMark;
};

type EntryKindRenderer = (ctx: EntryRenderCtx) => ReactNode;

const kinds = new Map<string, EntryKindRenderer>();

/** Register a transcript entry kind. Built-ins register from Transcript at load. */
export function registerEntryKind(kind: string, render: EntryKindRenderer): void {
  kinds.set(kind, render);
}

export function renderEntryKind(kind: string, ctx: EntryRenderCtx): ReactNode {
  const render = kinds.get(kind);
  return render ? render(ctx) : null;
}
