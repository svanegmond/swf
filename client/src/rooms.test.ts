import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addressees, type PostData, type RoomRecord } from "../../shared/team.ts";
import { Markdown } from "./markdown.tsx";
import { listRooms, mentionAt, postMarkdown, roomParticipantsFromMentions, roomTitleFor, stoppedChains, waitingDecisions } from "./rooms.ts";

const post = (id: string, author: string, mentions: string[] = [], replyTo?: string, hop = 0): PostData => ({ id, author, text: "", mentions, hop, at: 0, ...(replyTo ? { replyTo } : {}) });
const room = (title: string, open: boolean, created: number): RoomRecord => ({ title, participants: ["lead"], open, conv: created, created });

describe("rooms client helpers", () => {
  it("addresses a post to its mentions, else to the author of the post it replies to", () => {
    const posts = [post("p1", "operator", ["research"]), post("p2", "research", [], "p1"), post("p3", "lead")];
    expect(posts.map((each) => addressees(each, posts))).toEqual([["research"], ["operator"], []]);
  });

  it("adds the explicit reply target's author beside the post's mentions", () => {
    const posts = [post("p1", "operator", ["research"]), post("p2", "research", ["editor"], "p1"), post("p3", "editor", ["lead"], "p2")];
    expect(addressees(posts[2]!, posts)).toEqual(["lead", "research"]);
  });

  it("always treats an explicit reply as addressed to its target author", () => {
    const plain = [post("p1", "editor", ["lead"]), post("p2", "research", [], "p1", 8)];
    expect(addressees(plain[1]!, plain)).toEqual(["editor"]);
    expect(stoppedChains(room("Team", true, 1), plain).map((each) => each.id)).toEqual(["p2"]);
  });

  it("addresses a decision to the operator and keeps it waiting until the first operator reply", () => {
    const decision = { ...post("p1", "lead"), decision: { question: "Which angle?", choices: ["Trade", "Security"] } };
    const posts = [decision, post("p2", "research", [], "p1")];
    expect(addressees(decision, posts)).toEqual(["operator"]);
    expect(waitingDecisions(room("Team", true, 1), posts).map((each) => each.id)).toEqual(["p1"]);
    expect(waitingDecisions(room("Team", false, 1), posts)).toEqual([]);
    const ordinaryReply = post("p3", "operator", ["lead"], "p1");
    expect(waitingDecisions(room("Team", true, 1), [...posts, ordinaryReply])).toEqual([decision]);
    expect(waitingDecisions(room("Team", true, 1), [...posts, { ...ordinaryReply, decisionAnswer: true }])).toEqual([]);
  });

  it("does not show a hop-8 chain stopped when the target author is not in the room", () => {
    const posts = [post("p1", "operator", ["research"]), post("p2", "editor"), post("p3", "research", [], "p2", 8)];
    expect(addressees(posts[2]!, posts)).toEqual(["editor"]);
    expect(stoppedChains(room("Team", true, 1), posts).map((each) => each.id)).toEqual(["p3"]);
  });

  it("keeps an open room waiting on the operator from a post at hop 8 that addresses an agent until the operator posts", () => {
    const open = room("Team", true, 1);
    const chain = [post("p1", "operator", ["research"]), post("p2", "research", ["editor"], "p1", 7), post("p3", "editor", [], "p2", 8), post("p4", "research", [], undefined, 8)];
    expect(stoppedChains(open, chain).map((each) => each.id)).toEqual(["p3"]);
    expect(stoppedChains(open, [...chain, post("p5", "editor", ["all"], undefined, 8)]).map((each) => each.id)).toEqual(["p3", "p5"]);
    expect(stoppedChains(open, chain.map((each) => ({ ...each, hop: Math.min(each.hop, 7) })))).toEqual([]);
    expect(stoppedChains(room("Team", false, 1), chain)).toEqual([]);
    expect(stoppedChains(open, [...chain, post("p5", "operator")])).toEqual([]);
  });

  it("filters rooms and sorts the most recently active first", () => {
    const rooms = { team: room("Team", true, 1), r1: room("Summit", true, 2), r2: room("Old", false, 3) };
    const waiting = (each: RoomRecord) => each.title === "Summit";
    expect(listRooms(rooms, "all", (each) => each.created, waiting).map(([id]) => id)).toEqual(["r2", "r1", "team"]);
    expect(listRooms(rooms, "open", (each) => (each.title === "Team" ? 9 : each.created), waiting).map(([id]) => id)).toEqual(["team", "r1"]);
    expect(listRooms(rooms, "closed", () => 0, waiting).map(([id]) => id)).toEqual(["r2"]);
    expect(listRooms(rooms, "waiting", () => 0, waiting).map(([id]) => id)).toEqual(["r1"]);
  });

  it("links page paths that exist, backticked or not, and makes @operator stand out", () => {
    const files = new Set(["pages/research/summit.md"]);
    expect(postMarkdown("@Operator, see me@operator.com", files)).toBe("**@operator**, see me@operator.com");
    expect(postMarkdown("See pages/research/summit.md. And `pages/research/summit.md`, not pages/missing.md", files)).toBe(
      "See [pages/research/summit.md](#pages/research/summit.md). And [pages/research/summit.md](#pages/research/summit.md), not pages/missing.md",
    );
  });

  it("keeps an explicit page link and a page path inside a longer code span as written", () => {
    const files = new Set(["pages/research/notes.md"]);
    const html = renderToStaticMarkup(
      createElement(Markdown, { source: postMarkdown("[notes](#pages/research/notes.md), pages/research/notes.md, `cat pages/research/notes.md` and https://x.y", files) }),
    );
    expect(html).toBe(
      '<div class="md"><p><a href="#pages/research/notes.md" rel="noreferrer">notes</a>, <a href="#pages/research/notes.md" rel="noreferrer">pages/research/notes.md</a>, <code>cat pages/research/notes.md</code> and <a href="https://x.y" target="_blank" rel="noreferrer">https://x.y</a></p></div>',
    );
  });

  it("finds the mention being typed at the caret", () => {
    expect(mentionAt("hi @res", 7)).toEqual({ start: 3, query: "res" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("mail a@b", 8)).toBeUndefined();
    expect(mentionAt("@research done", 14)).toBeUndefined();
  });

  it("turns @mentions into room participants without inventing Lead", () => {
    const agents = [{ handle: "lead", name: "Lead" }, { handle: "alice", name: "Alice" }, { handle: "bob", name: "Bob" }];
    expect(roomParticipantsFromMentions([], agents)).toBeUndefined();
    expect(roomParticipantsFromMentions(["alice", "bob"], agents)).toEqual(["alice", "bob"]);
    expect(roomParticipantsFromMentions(["lead", "alice"], agents)).toEqual(["lead", "alice"]);
    expect(roomParticipantsFromMentions(["all"], agents)).toEqual(["lead", "alice", "bob"]);
    expect(roomTitleFor(["alice", "bob"], agents)).toBe("Alice, Bob");
  });
});
