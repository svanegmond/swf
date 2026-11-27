import type { Context } from "@earendil-works/chord";
import { defineDoc, ROOT_CONVERSATION_ID, type ConversationId, type DocumentReader } from "@earendil-works/pi-durable";
import { join } from "node:path";
import { Branches, type BranchFacts } from "./branches.ts";
import type { ConfigStore, Settings } from "./config.ts";

export const TeamAgents = defineDoc<Record<string, ConversationId>>({
  kind: "team.agents",
  version: 1,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});

export type TeamAgent = { handle: string; name: string; role: string };
export type ConversationOwner = { agent: TeamAgent; rootId: ConversationId; isBranch: boolean };

export function roster(settings: Settings): TeamAgent[] {
  return [
    { handle: "lead", name: "Lead", role: "Leads the team" },
    ...Object.entries(settings.team.members).map(([handle, member]) => ({ handle, name: member.name, role: member.role })),
  ];
}

export async function conversationOwner(id: ConversationId, read: DocumentReader, settings: Settings, context: Context): Promise<ConversationOwner | undefined> {
  const agents = roster(settings);
  if (id === ROOT_CONVERSATION_ID) return { agent: agents[0]!, rootId: id, isBranch: false };
  const [index, branches] = await Promise.all([read.snapshot(TeamAgents, context), read.snapshot(Branches, context)]);
  const seen = new Set<ConversationId>();
  let cur: ConversationId | undefined = id;
  let isBranch = false;
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    if (cur === ROOT_CONVERSATION_ID) return { agent: agents[0]!, rootId: cur, isBranch };
    const handle = Object.keys(settings.team.members).find((key) => index?.[key] === cur);
    if (handle !== undefined) {
      const agent = agents.find((entry) => entry.handle === handle);
      return agent === undefined ? undefined : { agent, rootId: cur, isBranch };
    }
    const facts: BranchFacts | undefined = branches?.[cur];
    cur = facts?.source ?? facts?.logicalSource;
    isBranch = true;
  }
  return undefined;
}

export async function conversationAgent(id: ConversationId, read: DocumentReader, settings: Settings, context: Context): Promise<TeamAgent | undefined> {
  const owner = await conversationOwner(id, read, settings, context);
  return owner && !owner.isBranch ? owner.agent : undefined;
}

export function agentPromptFile(agent: TeamAgent | undefined, store: ConfigStore, leadFile: string): string {
  return agent === undefined || agent.handle === "lead" ? leadFile : join(store.dir, "agents", agent.handle, "SYSTEM_PROMPT.md");
}
