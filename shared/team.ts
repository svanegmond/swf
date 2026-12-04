/** Room records shared by the server's writer and the browser's views. Glossary: room, post, mention, status line. */
export type RoomRecord = { title: string; participants: string[]; open: boolean; summary?: string; conv: number; created: number; activity?: RoomActivity };

/** What the sidebar needs of a room without watching its conversation: newest post, open decisions, stopped chains. Kept current by every post. */
export type RoomActivity = { latest: PostData; decisions: PostData[]; stopped: PostData[] };

export type Decision = { question: string; choices: string[] };

/** `hop`: 0 for the operator's posts and an agent's posts outside any delivery, else one more than the post the agent's run is handling. `stopped`: circuit-breaker reason when the post was appended without waking addressees. */
export type PostData = { id: string; author: string; text: string; mentions: string[]; replyTo?: string; decision?: Decision; decisionAnswer?: true; hop: number; at: number; stopped?: string };

export type CircuitBreakerConfig = {
  pairMaxPosts?: number;
  pairWindowMinutes?: number;
  roomMaxPosts?: number;
  roomWindowMinutes?: number;
};

export const DEFAULT_CIRCUIT_BREAKER: Required<CircuitBreakerConfig> = {
  pairMaxPosts: 8,
  pairWindowMinutes: 5,
  roomMaxPosts: 25,
  roomWindowMinutes: 10,
};

/**
 * Returns a human-readable pause reason when an agent post trips a room circuit breaker
 * (pairwise ping-pong or room-wide burst since the last operator post), else undefined.
 */
export function circuitBreakerReason(prior: readonly PostData[], post: PostData, config?: CircuitBreakerConfig): string | undefined {
  if (post.author === "operator" || post.decision !== undefined) return undefined;
  const timeline = [...prior, post];
  const targets = addressees(post, timeline).filter((handle) => handle !== "operator" && handle !== post.author);
  if (targets.length === 0) return undefined;

  const pairMaxPosts = config?.pairMaxPosts ?? DEFAULT_CIRCUIT_BREAKER.pairMaxPosts;
  const pairWindowMinutes = config?.pairWindowMinutes ?? DEFAULT_CIRCUIT_BREAKER.pairWindowMinutes;
  const roomMaxPosts = config?.roomMaxPosts ?? DEFAULT_CIRCUIT_BREAKER.roomMaxPosts;
  const roomWindowMinutes = config?.roomWindowMinutes ?? DEFAULT_CIRCUIT_BREAKER.roomWindowMinutes;

  const sinceOperator = prior.slice(prior.findLastIndex((each) => each.author === "operator") + 1);
  const pairCutoff = post.at - pairWindowMinutes * 60_000;
  for (const peer of targets) {
    if (peer === "all") continue;
    let total = 0;
    let fromPeer = 0;
    for (const each of sinceOperator) {
      if (each.author === "operator" || each.at < pairCutoff) continue;
      if (each.author === post.author) {
        const to = addressees(each, prior);
        if (to.includes(peer) || to.includes("all")) total += 1;
      } else if (each.author === peer) {
        const to = addressees(each, prior);
        if (to.includes(post.author) || to.includes("all")) {
          total += 1;
          fromPeer += 1;
        }
      }
    }
    if (fromPeer > 0 && total + 1 >= pairMaxPosts) {
      return `Pairwise loop limit reached (${pairMaxPosts} posts between ${post.author} and ${peer} in ${pairWindowMinutes}m)`;
    }
  }

  const roomCutoff = post.at - roomWindowMinutes * 60_000;
  let roomPosts = 0;
  for (const each of sinceOperator) {
    if (each.author !== "operator" && each.at >= roomCutoff) roomPosts += 1;
  }
  if (roomPosts + 1 >= roomMaxPosts) {
    return `Room rate limit reached (${roomMaxPosts} agent posts in ${roomWindowMinutes}m)`;
  }
  return undefined;
}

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

/** A post whose wakes were paused by the room circuit breaker. */
export function stopsChain(post: PostData): boolean {
  return post.stopped !== undefined;
}

/** The room's summary from its posts, or undefined while it has none. Stopped chains are those since the operator last posted. */
export function roomActivity(posts: readonly PostData[]): RoomActivity | undefined {
  const latest = posts.at(-1);
  if (latest === undefined) return undefined;
  const sinceOperator = posts.slice(posts.findLastIndex((post) => post.author === "operator") + 1);
  return { latest, decisions: openDecisions(posts), stopped: sinceOperator.filter((post) => stopsChain(post)) };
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
