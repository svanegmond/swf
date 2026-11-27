import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BranchTree, ChipGroup, ChipVariant } from "../../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../../shared/protocol.ts";
import { store } from "../store.ts";
import { BranchChips } from "./BranchChips.tsx";
import { Transcript } from "./Transcript.tsx";

function group(variants: readonly ChipVariant[], anchor = 9): ChipGroup {
  const [first, second, ...rest] = variants;
  if (first === undefined || second === undefined) throw new Error("a chip group needs two futures");
  return { anchor, variants: [first, second, ...rest] };
}

function showEditedPrompt() {
  const tree: BranchTree = {
    roots: [{
      conversationId: 1,
      kind: "root",
      label: "original",
      children: [{ conversationId: 2, kind: "edit", source: 1, anchor: 9, anchorLabel: "original", prompt: 10, label: "edited prompt", children: [] }],
    }],
  };
  store.state = {
    ...store.state,
    rootId: 1,
    activeId: 2,
    convs: {
      2: {
        items: [{ kind: "entry", entry: { id: 10, kind: "pi.user", conversationId: 2, model: [{ role: "user", content: "edited prompt", timestamp: 0 }] } }],
        docs: {},
      },
    },
    topics: { ...store.state.topics, [BRANCHES_TOPIC]: tree },
  } as unknown as typeof store.state;
}

describe("branch chips", () => {
  it("shows at most five chips and a count for the rest", () => {
    const variants = [1, 2, 3, 4, 5, 6, 7].map((conversationId) => ({ conversationId, label: `future ${conversationId}` }));
    const html = renderToStaticMarkup(createElement(BranchChips, { group: group(variants), activeConversationId: 1, onSelect: () => {} }));
    expect(html.match(/data-fork-chip=/g)).toHaveLength(5);
    expect(html).toContain('data-fork-more="2"');
    expect(html).toContain("+2");
    expect(html).toContain('data-selected="true"');
  });

  it("renders chips under the user bubble, including when the prompt is not editable", () => {
    showEditedPrompt();
    const html = renderToStaticMarkup(createElement(Transcript, { conv: 2, editable: false }));
    const bubble = html.indexOf('class="bubble"');
    const row = html.indexOf('class="fork-chips"');
    expect(bubble).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(bubble);
    expect(html).toContain('data-fork-chips="9"');
    expect(html).toMatch(/data-fork-chip="1"[^>]*>original</);
    expect(html).toMatch(/data-fork-chip="2"[^>]*>edited prompt</);
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain("prompt-edit");
    expect(html).not.toContain('data-rewind="active"');
    expect(html).not.toContain("Branched thread");
  });

  it("omits chips inside a nested transcript", () => {
    showEditedPrompt();
    const html = renderToStaticMarkup(createElement(Transcript, { conv: 2, nested: true, editable: true }));
    expect(html).toContain("edited prompt");
    expect(html).not.toContain("fork-chips");
    expect(html).not.toContain("data-fork-chip");
  });
});
