import { defineExtension, section, type ToolRegistration } from "@earendil-works/pi-durable";
import { fill, promptText } from "../prompt-text.ts";
import type { Rooms } from "../rooms.ts";
import { conversationOwner } from "../team.ts";

/** Prompt sections, delivery task and the team's operations. The settings watcher selects this extension while the roster has a member. */
export function createTeamExtension(rooms: Rooms, tools: ToolRegistration<any>[]) {
  const { effective } = rooms;
  return defineExtension({
    name: "team",
    tools,
    tasks: [rooms.Delivery],
    sections: ["team", "lead", "conversation", "identity"].map((name) => section(name, async (input, context) => {
      const { settings } = effective;
      if (Object.keys(settings.team.members).length === 0) return undefined;
      const agent = (await conversationOwner(input.conversationId, input.read, settings, context))?.agent;
      if (!agent || (name === "lead" && agent.handle !== "lead")) return undefined;
      return fill(promptText(name, effective.store.dir), effective.agentVars(agent));
    })),
  });
}
