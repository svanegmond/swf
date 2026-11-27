import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PostData } from "../../../../shared/team.ts";
import { Markdown } from "../../markdown.tsx";
import { postMarkdown } from "../../rooms.ts";
import { DecisionPost, Post } from "./RoomView.tsx";

const decision: PostData = { id: "p1", author: "lead", text: "Which angle?\n1. Trade\n2. Security", mentions: [], decision: { question: "Which angle?", choices: ["Trade", "Security"] }, hop: 0, at: 0 };
const reply = (text: string): PostData => ({ id: "p2", author: "operator", text, mentions: ["lead"], replyTo: "p1", decisionAnswer: true, hop: 0, at: 0 });
const card = (answer: PostData | undefined, open = true) =>
  renderToStaticMarkup(createElement(DecisionPost, { room: "team", open, post: decision, answer, operator: "Sam", tag: (handle: string) => createElement("span", { "data-tag": handle }) }));

describe("post text", () => {
  it("links a page path inside bold, as Claude models write it", () => {
    const files = new Set(["pages/editor/brief.md", "pages/editor/notes.md"]);
    const html = renderToStaticMarkup(createElement(Markdown, { source: postMarkdown("See **pages/editor/brief.md**—then **`pages/editor/notes.md`**.", files) }));
    expect(html).toContain('<strong><a href="#pages/editor/brief.md"');
    expect(html).toContain('<strong><a href="#pages/editor/notes.md"');
  });
});

describe("chain stop", () => {
  const post: PostData = { id: "p9", author: "editor", text: "9", mentions: ["research"], hop: 8, at: 0 };
  const render = (stopped: boolean) =>
    renderToStaticMarkup(createElement(Post, { post, to: ["research"], stopped, tag: (handle: string) => createElement("span", { "data-tag": handle }), now: 0, files: new Set<string>(), onClick: () => {} }));

  it("shows the stop inline under the post in the run-failure line style, and nothing for a post that woke its addressees", () => {
    expect(render(true)).toContain('<div class="msg failed" data-chain-stopped="p9"><div class="note">Chain stopped after 8 hops; post to continue.</div></div>');
    expect(render(false)).not.toContain("Chain stopped");
  });
});

describe("decision card", () => {
  it("offers numbered choices and Other while pending, addressed to the operator", () => {
    const html = card(undefined);
    expect(html).toContain('data-decision-state="pending"');
    expect(html).toContain('data-tag="lead"');
    expect(html).toContain('data-tag="operator"');
    expect(html.match(/data-decision-choice="\d"/g)).toEqual(['data-decision-choice="1"', 'data-decision-choice="2"']);
    expect(html).toContain('data-action="decision-other"');
    expect(card(undefined, false)).toMatch(/data-decision-choice="1" disabled/);
  });

  it("shows the pick, or the free-text answer, once the operator replied", () => {
    expect(card(reply("Security"))).toContain("✓ Sam chose “Security”");
    expect(card(reply("Lead with energy"))).toContain("✓ Sam answered “Lead with energy”");
    expect(card(reply("Security"))).not.toContain("data-decision-choice");
  });
});

describe("pinned decision dock in RoomView", () => {
  it("pins pending decisions in the dock above the composer with a marker in the timeline, and restores answered ones inline", async () => {
    const { store } = await import("../../store.ts");
    const { uiState } = await import("../../uistate.ts");
    const { RoomView } = await import("./RoomView.tsx");
    const entry = (data: PostData) => ({ kind: "entry", entry: { kind: "team.post", data } }) as never;
    const previousState = store.state;
    const previousRoom = uiState.get().room;
    uiState.setRoom("team");
    try {
      store.state = {
        ...previousState,
        convs: { 100: { items: [entry(decision)], docs: {} } },
        topics: { ...previousState.topics, team: { rooms: { team: { title: "Team", participants: ["lead"], open: true, conv: 100, created: 0 } }, status: {} } },
      };
      const pendingHtml = renderToStaticMarkup(createElement(RoomView));
      expect(pendingHtml).toContain('data-decision-marker="p1"');
      expect(pendingHtml).toContain("data-decision-dock");
      expect(pendingHtml.indexOf("data-decision-dock")).toBeGreaterThan(pendingHtml.indexOf("data-room-timeline"));

      store.state = {
        ...store.state,
        convs: { 100: { items: [entry(decision), entry(reply("Trade"))], docs: {} } },
      };
      const answeredHtml = renderToStaticMarkup(createElement(RoomView));
      expect(answeredHtml).not.toContain("data-decision-marker");
      expect(answeredHtml).not.toContain("data-decision-dock");
      expect(answeredHtml).toContain('data-decision-state="answered"');
    } finally {
      store.state = previousState;
      if (previousRoom !== undefined) uiState.setRoom(previousRoom);
    }
  });
});
