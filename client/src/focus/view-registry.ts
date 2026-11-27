import { AGENT_SURFACE_VIEW } from "../views/agent-surface/AgentSurfaceView.tsx";
import { CONVERSATION_GRAPH_VIEW } from "../views/conversation-graph/ConversationGraphView.tsx";
import { CRON_VIEW } from "../views/cron/CronView.tsx";
import { PULSE_VIEW } from "../views/pulse/PulseView.tsx";
import { ROOM_VIEW } from "../views/room/RoomView.tsx";
import { TERMINAL_VIEW } from "../views/terminal/TerminalView.tsx";
import type { ViewDefinition, ViewId } from "./model.ts";

/** Every Focus view. A view is added here and nowhere else: Focus, the cast strip and Settings read this table. */
const VIEWS: ReadonlyMap<ViewId, ViewDefinition> = new Map(
  [PULSE_VIEW, AGENT_SURFACE_VIEW, CRON_VIEW, TERMINAL_VIEW, CONVERSATION_GRAPH_VIEW, ROOM_VIEW].map((view) => [view.id, view]),
);

export function getView(id: ViewId): ViewDefinition | undefined {
  return VIEWS.get(id);
}

/** ui.json cast order, skipping ids that name no view. */
export function projectCast(cast: readonly ViewId[]): readonly ViewDefinition[] {
  return cast.flatMap((id) => VIEWS.get(id) ?? []);
}

export function listViews(): readonly ViewDefinition[] {
  return [...VIEWS.values()];
}
