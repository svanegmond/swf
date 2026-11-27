import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BranchTree, RootNode } from "../../../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../../../shared/protocol.ts";
import { store } from "../../store.ts";
import { ConversationGraphView } from "./ConversationGraphView.tsx";

const root: RootNode = {
  conversationId: 1,
  kind: "root",
  label: "Lead",
  children: [
    {
      conversationId: 2,
      kind: "edit",
      source: 1,
      anchor: 3,
      anchorLabel: "root prompt",
      prompt: 5,
      label: "edited prompt",
      children: [
        {
          conversationId: 3,
          kind: "aside",
          source: 2,
          anchor: 5,
          anchorLabel: "edited prompt",
          prompt: 7,
          label: "aside prompt",
          children: [],
        },
      ],
    },
  ],
};

describe("ConversationGraphView", () => {
  it("shows Lead then an Agents group and marks the active row", () => {
    const tree: BranchTree = { roots: [root, { conversationId: 9, kind: "root", label: "Team conversation", children: [] }] };
    const previous = store.state;
    store.state = { ...previous, activeId: 2, topics: { ...previous.topics, [BRANCHES_TOPIC]: tree } };
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(ConversationGraphView));
    } finally {
      store.state = previous;
    }
    expect(html).not.toContain("data-agents-group");
    expect(html).not.toContain("Team conversation");
    const rootAt = html.indexOf('data-conversation="1"');
    const childAt = html.indexOf('data-conversation="2"');
    const asideAt = html.indexOf('data-conversation="3"');
    expect(rootAt).toBeGreaterThanOrEqual(0);
    expect(childAt).toBeGreaterThan(rootAt);
    expect(asideAt).toBeGreaterThan(childAt);
    expect(html).toContain('data-children="1"');
    expect(html).toContain('data-children="2"');
    expect(html).toContain('data-kind="edit"');
    expect(html).toContain('data-kind="aside"');
    expect(html).toContain('data-depth="2"');
    expect(html).toMatch(/data-conversation="2"[^>]*aria-current="true"/);
    expect(html).not.toMatch(/data-conversation="1"[^>]*aria-current="true"/);
    expect(html).toContain("edited prompt");
    expect(html).toContain("aside prompt");
    expect(html).toContain(">Lead<");
  });

  it("dots each row holding a turn or an answer newer than its mark, never the open one", () => {
    const entry = (id: number, kind: string) => ({ kind: "entry", entry: { id, kind } });
    const tree: BranchTree = { roots: [root] };
    const previous = store.state;
    const rows = (convSeen: Record<number, number>) => {
      store.state = {
        ...previous,
        activeId: 2,
        convSeen,
        convs: {
          1: { items: [entry(10, "pi.user"), entry(11, "pi.assistant")], docs: {} },
          2: { items: [entry(20, "pi.assistant")], docs: {} },
          3: { items: [entry(30, "pi.assistant"), entry(31, "pi.tool-result")], docs: {} },
        } as never,
        topics: { ...previous.topics, [BRANCHES_TOPIC]: tree },
      };
      try {
        const html = renderToStaticMarkup(createElement(ConversationGraphView));
        return [1, 2, 3].filter((id) => new RegExp(`data-conversation="${id}"[^>]*>(?:(?!</button>).)*class="dot"`).test(html));
      } finally {
        store.state = previous;
      }
    };
    expect(rows({ 1: 10, 2: 0, 3: 30 })).toEqual([1]);
    expect(rows({ 1: 11, 2: 0 })).toEqual([3]);
    expect(rows({ 1: 11, 2: 0, 3: 31 })).toEqual([]);
  });

  it("renders roster member roots with nested branches, archive buttons, and Show archived when hasArchived is set", () => {
    const tree: BranchTree = {
      hasArchived: true,
      roots: [
        root,
        {
          conversationId: 5,
          kind: "root",
          label: "Tee",
          handle: "tee",
          children: [{ conversationId: 6, kind: "edit", source: 5, anchor: 10, anchorLabel: "first", prompt: 11, label: "Tee branch", children: [] }],
        },
      ],
    };
    const previous = store.state;
    store.state = { ...previous, activeId: 6, topics: { ...previous.topics, [BRANCHES_TOPIC]: tree } };
    try {
      const html = renderToStaticMarkup(createElement(ConversationGraphView));
      expect(html).toContain(">Tee<");
      expect(html).toContain(">Tee branch<");
      expect(html).toMatch(/data-conversation="6"[^>]*aria-current="true"/);
      expect(html).toContain('data-archive-target="6"');
      expect(html).not.toContain('data-archive-target="5"');
      expect(html).toContain('data-action="show-archived"');
    } finally {
      store.state = previous;
    }
  });
});
