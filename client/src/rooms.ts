import { parseMentions, POST_ENTRY, type PostData, type RoomRecord, type TeamState } from "../../shared/team.ts";
import { useTopic, type ConvState } from "./store.ts";
import { uiState, useUi } from "./uistate.ts";

const EMPTY_TEAM_STATE: TeamState = { rooms: {}, status: {}, operator: {} };

export function useTeamState(): TeamState {
  return useTopic<TeamState>("team") ?? EMPTY_TEAM_STATE;
}

/** Open a room in the Talk column, in place of the selected agent's conversation; picking a conversation closes it. */
export function openRoom(id: string) {
  uiState.setRoom(id);
  if (uiState.get().hidden.agent) uiState.togglePanel("agent");
  uiState.setNarrowPanel("agent");
}

/** The room the Talk column shows, when it names a room the team still has. */
export function talkRoom(room: string | undefined, team: TeamState): string | undefined {
  return room !== undefined && team.rooms[room] !== undefined ? room : undefined;
}

export function useTalkRoom(): string | undefined {
  return talkRoom(useUi().room, useTeamState());
}

export function postsOf(conv: ConvState | undefined): PostData[] {
  return (conv?.items ?? []).flatMap((item) => {
    const entry = (item as { entry?: { kind?: string; data?: unknown } }).entry;
    return item.kind === "entry" && entry?.kind === POST_ENTRY ? [entry.data as PostData] : [];
  });
}

/** A post's text as markdown: workspace page paths link to `#<path>`, which the Talk column opens in Focus, and `@operator` stands out. */
export function postMarkdown(text: string, files: ReadonlySet<string>): string {
  return text
    .replace(/\[[^\]]*\]\([^)]*\)|`[^`]*`|\b(pages\/[\w./-]*\w)/g, (match, path?: string) => {
      const page = path ?? match.slice(1, -1);
      return files.has(page) ? `[${page}](#${page})` : match;
    })
    .replace(/(?<![\w@*])@operator\b/gi, "**@operator**");
}

/** The `@word` being typed at the caret, for completion. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | undefined {
  const match = /(?:^|[^\w@])@([\w-]*)$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[1]!.length - 1, query: match[1]!.toLowerCase() } : undefined;
}

/**
 * The mentions that redirect an agent message: only those at its very start (`@core @review look at this`). An `@` later in
 * the text is a mention like any other word, and the message stays where it is.
 */
export function leadingMentions(text: string, agents: readonly { handle: string; name: string }[]): string[] {
  const lead = /^\s*(?:@[A-Za-z][\w-]*[\s,]*)+/.exec(text);
  return lead ? parseMentions(lead[0], agents) : [];
}

/**
 * Where the agent composer sends a message that names agents with `@`: one agent gets it in its own conversation,
 * two or more share a new room with exactly these people. `@all` expands to the whole roster.
 */
export function composerTarget(mentions: readonly string[], agents: readonly { handle: string }[]): { agent: string } | { participants: string[] } | undefined {
  if (mentions.length === 0) return undefined;
  const participants = mentions.includes("all") ? agents.map((agent) => agent.handle) : [...mentions];
  return participants.length === 1 ? { agent: participants[0]! } : { participants };
}

/**
 * Where the composer's message goes and who it wakes, said before Send. In a room only the mentioned participants wake
 * (everyone, when the operator mentions no one), the rest read it later, and a mention outside the room is refused. In
 * an agent conversation the message stays `here` unless @mentions redirect it to another agent or a new room.
 */
export type ComposerReach =
  | { kind: "room"; title: string; wakes: string[]; readLater: string[]; everyone: boolean; outside: string[] }
  | { kind: "here" }
  | { kind: "agent"; agent: string }
  | { kind: "new-room"; participants: string[] };

export function composerReach(
  room: Pick<RoomRecord, "title" | "participants"> | undefined,
  mentions: readonly string[],
  agents: readonly { handle: string }[],
  options: { here?: string } = {},
): ComposerReach {
  if (room) {
    const all = mentions.length === 0 || mentions.includes("all");
    const wakes = room.participants.filter((handle) => all || mentions.includes(handle));
    return {
      kind: "room",
      title: room.title,
      wakes,
      readLater: room.participants.filter((handle) => !wakes.includes(handle)),
      everyone: mentions.length === 0,
      outside: mentions.filter((handle) => handle !== "all" && !room.participants.includes(handle)),
    };
  }
  const target = composerTarget(mentions, agents);
  if (!target || ("agent" in target && target.agent === options.here)) return { kind: "here" };
  return "agent" in target ? { kind: "agent", agent: target.agent } : { kind: "new-room", participants: target.participants };
}

/** Whom `@` completes to: a room's participants in a room, else the whole roster; `all` either way. */
export function mentionCandidates<A extends { handle: string; name: string }>(room: Pick<RoomRecord, "participants"> | undefined, agents: readonly A[]): { handle: string; name: string }[] {
  const people = room ? agents.filter((agent) => room.participants.includes(agent.handle)) : agents;
  return [...people.map((agent) => ({ handle: agent.handle, name: agent.name })), { handle: "all", name: "all" }];
}

/** Room title from the named participants' display names. */
export function roomTitleFor(participants: readonly string[], agents: readonly { handle: string; name: string }[]): string {
  return participants.map((handle) => agents.find((agent) => agent.handle === handle)?.name ?? handle).join(", ");
}
