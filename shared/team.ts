/** Room records shared by the server's writer and the browser's views. Glossary: room, post, mention, status line. */
export type RoomRecord = { title: string; participants: string[]; open: boolean; summary?: string; conv: number; created: number; activity?: RoomActivity };

/** What the sidebar needs of a room without watching its conversation: its newest post. Kept current by every post. */
type RoomActivity = { latest: PostData };

type Decision = { question: string; choices: string[] };

/** One post without its text, as `team_posts` returns it: who wrote to whom, in which room, replying to what, and when (epoch ms). */
export type PostRow = { room: string; id: string; author: string; mentions: string[]; replyTo?: string; at: number };
/** `hop`: 0 for the operator's posts and an agent's posts outside any delivery, else one more than the post the agent's run is handling. */
export type PostData = { id: string; author: string; text: string; mentions: string[]; replyTo?: string; hop: number; at: number };

/**
 * Something an agent put to the operator in its own conversation `conv`: a decision (`team_ask`), open until the operator
 * answers it, or a note (`team_send` to @operator alone), open until the operator has seen it. Ids `o1`, `o2`, … are never reused.
 */
export type OperatorItem = { id: string; agent: string; conv: number; text: string; decision?: Decision; at: number };

/** The minimum number of agents in a room; one agent and the operator talk in the agent's own conversation. */
export const ROOM_MIN_AGENTS = 2;

/** A max of 0 turns that check off; the window of an off check is unused. */
export type CircuitBreakerConfig = {
  pairMaxPosts?: number;
  pairWindowMinutes?: number;
  roomMaxPosts?: number;
  roomWindowMinutes?: number;
};

const DEFAULT_CIRCUIT_BREAKER: Required<CircuitBreakerConfig> = {
  pairMaxPosts: 16,
  pairWindowMinutes: 5,
  roomMaxPosts: 40,
  roomWindowMinutes: 10,
};

const REFUSAL_ADVICE = "If this post moves the work forward, send it again in a few minutes, or ask @lead. If it only acknowledges or repeats, drop it.";

/**
 * The refusal for an agent post in `room` that would go over a room circuit breaker limit (pairwise ping-pong or room-wide
 * burst since the last operator post), else undefined. A refused post is not recorded and wakes nobody.
 */
export function circuitBreakerRefusal(room: string, prior: readonly PostData[], post: PostData, config?: CircuitBreakerConfig): string | undefined {
  if (post.author === "operator") return undefined;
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
    if (pairMaxPosts > 0 && fromPeer > 0 && total >= pairMaxPosts) {
      return `Not posted: ${post.author} and ${peer} have exchanged ${pairMaxPosts} posts in ${pairWindowMinutes}m, the loop limit. ${REFUSAL_ADVICE}`;
    }
  }

  if (roomMaxPosts === 0) return undefined;
  const roomCutoff = post.at - roomWindowMinutes * 60_000;
  let roomPosts = 0;
  for (const each of sinceOperator) {
    if (each.author !== "operator" && each.at >= roomCutoff) roomPosts += 1;
  }
  if (roomPosts >= roomMaxPosts) {
    return `Not posted: room ${room} has had ${roomMaxPosts} agent posts in ${roomWindowMinutes}m, the rate limit. ${REFUSAL_ADVICE}`;
  }
  return undefined;
}

export function addressees(post: PostData, posts: readonly PostData[]): string[] {
  const replied = post.replyTo === undefined ? undefined : posts.find((each) => each.id === post.replyTo);
  const handles = new Set(post.mentions);
  if (replied) handles.add(replied.author);
  return [...handles];
}

/** The room's summary from its posts, or undefined while it has none. */
export function roomActivity(posts: readonly PostData[]): RoomActivity | undefined {
  const latest = posts.at(-1);
  return latest === undefined ? undefined : { latest };
}

export const STATUS_STATES = ["idle", "working", "waiting", "needs-operator", "done"] as const;
export type StatusLine = { state: (typeof STATUS_STATES)[number]; text: string; at: number };

/** The `team` push topic and the `team_state` operation. `operator`: every open decision and unseen note, by id. */
export type TeamState = { rooms: Record<string, RoomRecord>; status: Record<string, StatusLine>; operator: Record<string, OperatorItem> };

export const POST_ENTRY = "team.post";
export const DELIVERY_ENTRY = "team.delivery";
/** The operator's answer to a decision, placed in the asker's conversation. */
export const ANSWER_ENTRY = "team.answer";
export type AnswerData = { item: string; question: string; text: string };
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

/** Names a member handle may not take: the root agent, the broadcast mention and the human. */
const RESERVED_HANDLES: readonly string[] = ["lead", "all", "operator"];

/** Why `handle` cannot name a team member, or undefined when it can. The rule is ^[a-z][a-z0-9-]{0,23}$ minus the reserved names. */
export function memberHandleProblem(handle: string): string | undefined {
  if (handle === "") return "a handle is required";
  if (!/^[a-z]/.test(handle)) return "a handle starts with a lowercase letter";
  if (/[^a-z0-9-]/.test(handle)) return "a handle uses only lowercase letters, digits and hyphens";
  if (handle.length > 24) return "a handle is at most 24 characters";
  if (RESERVED_HANDLES.includes(handle)) return `"${handle}" is reserved`;
  return undefined;
}
