/** Room records shared by the server's writer and the browser's views. Glossary: room, post, mention, status line. */
export type RoomRecord = { title: string; participants: string[]; open: boolean; summary?: string; conv: number; created: number };

export type Decision = { question: string; choices: string[] };

/** `hop`: 0 for the operator's posts and an agent's posts outside any delivery, else one more than the post the agent's run is handling. */
export type PostData = { id: string; author: string; text: string; mentions: string[]; replyTo?: string; decision?: Decision; decisionAnswer?: true; hop: number; at: number };

/** A post at this hop is appended but wakes nobody, so a chain of agents waking each other ends there until the operator posts. */
export const HOP_LIMIT = 8;

/** A decision's answer is the first operator response explicitly submitted as its answer. */
export function answerOf(decision: PostData, posts: readonly PostData[]): PostData | undefined {
  return posts.find((post) => post.author === "operator" && post.decisionAnswer && post.replyTo === decision.id);
}

export function openDecisions(posts: readonly PostData[]): PostData[] {
  return posts.filter((post) => post.decision !== undefined && answerOf(post, posts) === undefined);
}

export function addressees(post: PostData, posts: readonly PostData[]): string[] {
  if (post.decision) return ["operator"];
  const replied = post.replyTo === undefined ? undefined : posts.find((each) => each.id === post.replyTo);
  const handles = new Set(post.mentions);
  if (replied) handles.add(replied.author);
  return [...handles];
}

export const STATUS_STATES = ["idle", "working", "waiting", "needs-operator", "done"] as const;
export type StatusLine = { state: (typeof STATUS_STATES)[number]; text: string; at: number };

/** The `team` push topic and the `team_state` operation. */
export type TeamState = { rooms: Record<string, RoomRecord>; status: Record<string, StatusLine> };

export const POST_ENTRY = "team.post";
export const DELIVERY_ENTRY = "team.delivery";
export const TEAM_ROOM = "team";

/** `@handle`, `@Name` (case-insensitive) and `@all` in an operator's post; other `@words` stay plain text. */
export function parseMentions(text: string, agents: readonly { handle: string; name: string }[]): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/(?<![\w@])@([A-Za-z][\w-]*)/g)) {
    const word = match[1]!.toLowerCase();
    if (word === "all") found.add("all");
    const agent = agents.find((agent) => agent.handle === word || agent.name.toLowerCase() === word);
    if (agent) found.add(agent.handle);
  }
  return [...found];
}
