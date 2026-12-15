/** Room records shared by the server's writer and the browser's views. Glossary: room, post, mention, status line. */
export type RoomRecord = {
    title: string;
    participants: string[];
    open: boolean;
    summary?: string;
    conv: number;
    created: number;
    activity?: RoomActivity;
};
/** What the sidebar needs of a room without watching its conversation: its newest post. Kept current by every post. */
type RoomActivity = {
    latest: PostData;
};
type Decision = {
    question: string;
    choices: string[];
};
/** One post without its text, as `team_posts` returns it: who wrote to whom, in which room, replying to what, and when (epoch ms). */
export type PostRow = {
    room: string;
    id: string;
    author: string;
    mentions: string[];
    replyTo?: string;
    at: number;
};
/** `hop`: 0 for the operator's posts and an agent's posts outside any delivery, else one more than the post the agent's run is handling. */
export type PostData = {
    id: string;
    author: string;
    text: string;
    mentions: string[];
    replyTo?: string;
    hop: number;
    at: number;
};
/**
 * Something an agent put to the operator in its own conversation `conv`: a decision (`team_ask`), open until the operator
 * answers it, or a note (`team_send` to @operator alone), open until the operator has seen it. Ids `o1`, `o2`, … are never reused.
 */
export type OperatorItem = {
    id: string;
    agent: string;
    conv: number;
    text: string;
    decision?: Decision;
    at: number;
};
/** The minimum number of agents in a room; one agent and the operator talk in the agent's own conversation. */
export declare const ROOM_MIN_AGENTS = 2;
/** A max of 0 turns that check off; the window of an off check is unused. */
export type CircuitBreakerConfig = {
    pairMaxPosts?: number;
    pairWindowMinutes?: number;
    roomMaxPosts?: number;
    roomWindowMinutes?: number;
};
/**
 * The refusal for an agent post in `room` that would go over a room circuit breaker limit (pairwise ping-pong or room-wide
 * burst since the last operator post), else undefined. A refused post is not recorded and wakes nobody.
 */
export declare function circuitBreakerRefusal(room: string, prior: readonly PostData[], post: PostData, config?: CircuitBreakerConfig): string | undefined;
export declare function addressees(post: PostData, posts: readonly PostData[]): string[];
/** The room's summary from its posts, or undefined while it has none. */
export declare function roomActivity(posts: readonly PostData[]): RoomActivity | undefined;
export declare const STATUS_STATES: readonly ["idle", "working", "waiting", "needs-operator", "done"];
export type StatusLine = {
    state: (typeof STATUS_STATES)[number];
    text: string;
    at: number;
};
/** The `team` push topic and the `team_state` operation. `operator`: every open decision and unseen note, by id. */
export type TeamState = {
    rooms: Record<string, RoomRecord>;
    status: Record<string, StatusLine>;
    operator: Record<string, OperatorItem>;
};
export declare const POST_ENTRY = "team.post";
export declare const DELIVERY_ENTRY = "team.delivery";
/** The operator's answer to a decision, placed in the asker's conversation. */
export declare const ANSWER_ENTRY = "team.answer";
export type AnswerData = {
    item: string;
    question: string;
    text: string;
};
export declare const TEAM_ROOM = "team";
/** `@handle`, `@Name` (case-insensitive) and `@all` in an operator's post; other `@words` stay plain text. */
export declare function parseMentions(text: string, agents: readonly {
    handle: string;
    name: string;
}[]): string[];
/** Why `handle` cannot name a team member, or undefined when it can. The rule is ^[a-z][a-z0-9-]{0,23}$ minus the reserved names. */
export declare function memberHandleProblem(handle: string): string | undefined;
export {};
