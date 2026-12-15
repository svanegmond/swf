import { AGENT_SURFACE_VIEW } from "../views/agent-surface/AgentSurfaceView.tsx";
import type { ViewDefinition, ViewId } from "./model.ts";

/** Every Viewer view besides files and diffs. The tool views (Cron, Terminal) live in the Deck. */
const VIEWS: ReadonlyMap<ViewId, ViewDefinition> = new Map([AGENT_SURFACE_VIEW].map((view) => [view.id, view]));

export function getView(id: ViewId): ViewDefinition | undefined {
  return VIEWS.get(id);
}
