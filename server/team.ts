import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type ConversationId, type DocumentReader } from "@earendil-works/pi-durable";
import { join } from "node:path";
import { Branches } from "./branches.ts";
import type { ConfigStore, Settings } from "./config.ts";

/**
 * Seat handle to its current mainline conversation, `lead` included (written at boot, see openFactory). A rewrite
 * (conversation_rewrite) swaps a seat's pointer; the conversation it replaced stays reachable as an archived branch.
 */
export const TeamAgents = defineDoc<Record<string, ConversationId>>({
  kind: "team.agents",
  version: 1,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});

export type TeamAgent = { handle: string; name: string; role: string };
type ConversationOwner = { agent: TeamAgent; rootId: ConversationId; isBranch: boolean };

export function roster(settings: Settings): TeamAgent[] {
  return [
    { handle: "lead", name: "Lead", role: "Leads the team" },
    ...Object.entries(settings.team.members).map(([handle, member]) => ({ handle, name: member.name, role: member.role })),
  ];
}

/** The seat a conversation hangs from by team handle (`lead` for the root), and whether it got there through a branch or a spawn. */
type SeatRoot = { handle: string; rootId: ConversationId; isBranch: boolean };

/**
 * The one walk from a conversation up to the seat that owns it, for as many conversations as asked after a single read of the
 * team index and branch facts. A branch climbs through its source (`swf.branches`); `spawnerOf` is what a document reader cannot
 * see, the owner link on a conversation record (a helper or subagent climbs to the conversation that started it). A removed
 * member's old conversations still resolve to its handle.
 */
export async function seatResolver(
  read: DocumentReader,
  context: Context,
  spawnerOf: (id: ConversationId) => ConversationId | undefined = () => undefined,
): Promise<(id: ConversationId) => SeatRoot | undefined> {
  const [index, branches] = await Promise.all([read.snapshot(TeamAgents, context), read.snapshot(Branches, context)]);
  const handles = new Map<ConversationId, string>();
  for (const [handle, root] of Object.entries(index ?? {})) handles.set(root, handle);
  return (id) => {
    const seen = new Set<ConversationId>();
    let cur: ConversationId | undefined = id;
    let isBranch = false;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const handle = handles.get(cur);
      if (handle !== undefined) return { handle, rootId: cur, isBranch };
      cur = branches?.[cur]?.source ?? spawnerOf(cur);
      isBranch = true;
    }
    return undefined;
  };
}

export async function conversationOwner(id: ConversationId, read: DocumentReader, settings: Settings, context: Context): Promise<ConversationOwner | undefined> {
  const agents = roster(settings);
  const seat = (await seatResolver(read, context))(id);
  const agent = agents.find((entry) => entry.handle === seat?.handle);
  return seat === undefined || agent === undefined ? undefined : { agent, rootId: seat.rootId, isBranch: seat.isBranch };
}

export async function conversationAgent(id: ConversationId, read: DocumentReader, settings: Settings, context: Context): Promise<TeamAgent | undefined> {
  const owner = await conversationOwner(id, read, settings, context);
  return owner && !owner.isBranch ? owner.agent : undefined;
}

export function agentPromptFile(agent: TeamAgent | undefined, store: ConfigStore, leadFile: string): string {
  return agent === undefined || agent.handle === "lead" ? leadFile : join(store.dir, "agents", agent.handle, "SYSTEM_PROMPT.md");
}
