import { defineView } from "../../focus/model.ts";
import { AGENT_SURFACE_VIEW_ID } from "../../../../shared/protocol.ts";
import { useAgentSurface } from "./model.ts";
import { SurfaceDocument } from "./SurfaceDocument.tsx";

export function AgentSurfaceView() {
  const model = useAgentSurface();
  return (
    <div className="focus-inner md" data-view="agent-surface">
      {model.status === "empty" && (
        <div className="empty" data-surface="empty">
          <strong>Nothing on the surface</strong>
          The agent has not pushed a document.
        </div>
      )}
      {model.status === "invalid" && (
        <div className="empty" data-surface="invalid">
          <strong>Unreadable surface</strong>
          The last push was not a surface document.
        </div>
      )}
      {model.status === "ready" && <SurfaceDocument document={model.push} />}
    </div>
  );
}

export const AGENT_SURFACE_VIEW = defineView({
  id: AGENT_SURFACE_VIEW_ID,
  castLabel: "Surface",
  title: "Agent surface",
  Component: AgentSurfaceView,
});
