import type { InboxState, LiveState } from "@earendil-works/pi-durable";
import { useApp, type AppState } from "./store.ts";

export type RunState = "offline" | "idle" | "working" | "retrying" | "compacting" | "stopped";

export type ConversationRun = {
  readonly conversationId: number;
  readonly live: LiveState | undefined;
  readonly state: RunState;
  readonly busy: boolean;
  readonly compacting: boolean;
  readonly retry: NonNullable<LiveState["generation"]>["retry"];
  readonly failure: LiveState["runFailure"];
  readonly queued: number;
  readonly entries: number;
};

export type RunSource = Pick<AppState, "connected" | "activeId" | "rootId" | "convs">;

export function liveState(doc: unknown): LiveState | undefined {
  return typeof doc === "object" && doc !== null ? (doc as LiveState) : undefined;
}

export function activeConversationId(app: Pick<AppState, "activeId" | "rootId">): number {
  return app.activeId || app.rootId;
}

export function conversationRun(app: RunSource, conversationId = activeConversationId(app)): ConversationRun {
  const conv = app.convs[conversationId];
  const live = liveState(conv?.docs["pi.live"]);
  const busy = live?.run !== undefined;
  const compacting = (live?.compactions?.length ?? 0) > 0;
  const retry = live?.generation?.retry;
  const failure = live?.runFailure;
  const queued = (conv?.docs["pi.inbox"] as InboxState | undefined)?.items.length ?? 0;
  const state: RunState = !app.connected ? "offline" : busy ? (retry ? "retrying" : compacting ? "compacting" : "working") : failure ? "stopped" : "idle";
  return { conversationId, live, state, busy, compacting, retry, failure, queued, entries: conv?.value?.entries.length ?? 0 };
}

export function runningConversationIds(convs: Readonly<Record<number, { readonly docs: Readonly<Record<string, unknown>> } | undefined>>): readonly number[] {
  const ids: number[] = [];
  for (const [key, conv] of Object.entries(convs)) {
    const id = Number(key);
    if (Number.isInteger(id) && liveState(conv?.docs["pi.live"])?.run !== undefined) ids.push(id);
  }
  return ids.sort((left, right) => left - right);
}

/** The run of `conversationId`, or of the conversation the Agent panel shows. Context numbers and Compact belong to the same conversation. */
export function useRun(conversationId?: number): ConversationRun {
  return conversationRun(useApp(), conversationId);
}
