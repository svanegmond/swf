import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BranchTree } from "../../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../../shared/protocol.ts";
import { store } from "../store.ts";
import { Transcript } from "./Transcript.tsx";

const reply = (id: number) => ({ kind: "entry", entry: { id, kind: "pi.assistant", model: [{ role: "assistant", model: "faux-1", content: [{ type: "text", text: "hello" }] }] } });

function seed() {
  const tree: BranchTree = {
    roots: [
      { conversationId: 1, kind: "root", label: "Lead", handle: "lead", children: [] },
      {
        conversationId: 5,
        kind: "root",
        label: "Research",
        handle: "research",
        children: [{ conversationId: 99, kind: "edit", source: 5, anchor: 1, anchorLabel: "hi", prompt: 2, label: "branch", children: [] }],
      },
    ],
  };
  store.state = {
    ...store.state,
    rootId: 1,
    activeId: 1,
    team: { lead: 1, research: 5 },
    agent: "lead",
    convs: { 1: { items: [reply(10)], docs: {} }, 5: { items: [reply(20)], docs: {} }, 99: { items: [reply(30)], docs: {} } },
    topics: {
      [BRANCHES_TOPIC]: tree,
      "config:settings": { document: { team: { members: { research: { name: "Research", role: "r", accent: "#123456" } } } } },
      "config:ui": { document: { title: "Tiny Software Factory", theme: "x" } },
    },
  } as unknown as typeof store.state;
}

describe("transcript speaker label", () => {
  it("labels a member's replies and its branches with its name in its accent, and keeps Lead's as factory", () => {
    seed();
    for (const conv of [5, 99]) {
      const member = renderToStaticMarkup(createElement(Transcript, { conv }));
      expect(member).toMatch(/data-speaker="research"[^]*?color:#123456[^]*?>Research</);
      expect(member).not.toMatch(/>factory/);
    }
    const lead = renderToStaticMarkup(createElement(Transcript, { conv: 1 }));
    expect(lead).toContain('data-speaker="factory"');
    expect(lead).toMatch(/>factory/);
  });
});
