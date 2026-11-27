import { useTopic } from "../../store.ts";
import { AGENT_SURFACE_TOPIC, parseAgentSurfacePush, type AgentSurfacePush } from "../../../../shared/protocol.ts";

export type AgentSurfaceModel =
  | { readonly status: "empty" }
  | { readonly status: "invalid" }
  | { readonly status: "ready"; readonly push: AgentSurfacePush };

export function useAgentSurface(): AgentSurfaceModel {
  const raw = useTopic(AGENT_SURFACE_TOPIC);
  if (raw === undefined) return { status: "empty" };
  const push = parseAgentSurfacePush(raw);
  if (!push) return { status: "invalid" };
  return { status: "ready", push };
}
