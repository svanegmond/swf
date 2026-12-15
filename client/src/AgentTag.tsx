import type { Agent } from "./team.ts";

/** An agent's name in its accent colour: rails, transcripts, rooms and Settings all name agents this way. */
export function AgentTag({ agent }: { agent: Agent }) {
  return (
    <span className="agent-tag" data-agent-tag={agent.handle} style={{ color: agent.accent }}>
      {agent.name}
    </span>
  );
}
