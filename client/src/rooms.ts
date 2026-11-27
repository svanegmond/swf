import { addressees, HOP_LIMIT, openDecisions, POST_ENTRY, type PostData, type RoomRecord, type TeamState } from "../../shared/team.ts";
import { store, useTopic, type ConvState } from "./store.ts";
import { uiState } from "./uistate.ts";

export const ROOM_VIEW_ID = "room";

const EMPTY: TeamState = { rooms: {}, status: {} };

export function useTeamState(): TeamState {
  return useTopic<TeamState>("team") ?? EMPTY;
}

export function openRoom(id: string) {
  uiState.setRoom(id);
  store.select({ kind: "view", id: ROOM_VIEW_ID });
}

export function postsOf(conv: ConvState | undefined): PostData[] {
  return (conv?.items ?? []).flatMap((item) => {
    const entry = (item as { entry?: { kind?: string; data?: unknown } }).entry;
    return item.kind === "entry" && entry?.kind === POST_ENTRY ? [entry.data as PostData] : [];
  });
}

/** A post at the hop limit addressed to an agent: it woke nobody, so its chain stopped there. */
export function stopsChain(post: PostData, posts: readonly PostData[]): boolean {
  return post.hop >= HOP_LIMIT && addressees(post, posts).some((handle) => handle !== "operator" && handle !== post.author);
}

/** Chains stopped in an open room since the operator last posted there. */
export function stoppedChains(room: RoomRecord, posts: readonly PostData[]): PostData[] {
  if (!room.open) return [];
  return posts.slice(posts.findLastIndex((post) => post.author === "operator") + 1).filter((post) => stopsChain(post, posts));
}

export type RoomFilter = "all" | "open" | "closed" | "waiting";

/** Open decisions in open rooms; a closed room takes no answers. */
export function waitingDecisions(room: RoomRecord, posts: readonly PostData[]): PostData[] {
  return room.open ? openDecisions(posts) : [];
}

const FILTERS: Record<RoomFilter, (room: RoomRecord, waiting: boolean) => boolean> = {
  all: () => true,
  open: (room) => room.open,
  closed: (room) => !room.open,
  waiting: (_room, waiting) => waiting,
};

export function listRooms(rooms: Record<string, RoomRecord>, filter: RoomFilter, lastAt: (room: RoomRecord) => number, waiting: (room: RoomRecord) => boolean): [string, RoomRecord][] {
  return Object.entries(rooms)
    .filter(([, room]) => FILTERS[filter](room, waiting(room)))
    .sort(([, a], [, b]) => lastAt(b) - lastAt(a));
}

/** A post's text as markdown: workspace page paths link to `#<path>`, which the Room view opens in Focus, and `@operator` stands out. */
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

/** Handles named by `@` in the agent composer: open a room with exactly these people. `@all` expands to the whole roster. */
export function roomParticipantsFromMentions(mentions: readonly string[], agents: readonly { handle: string }[]): string[] | undefined {
  if (mentions.length === 0) return undefined;
  if (mentions.includes("all")) return agents.map((agent) => agent.handle);
  return [...mentions];
}

/** Room title from the named participants' display names. */
export function roomTitleFor(participants: readonly string[], agents: readonly { handle: string; name: string }[]): string {
  return participants.map((handle) => agents.find((agent) => agent.handle === handle)?.name ?? handle).join(", ");
}
