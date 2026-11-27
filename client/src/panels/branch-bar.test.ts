import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { findBranch, type BranchNode, type BranchTree } from "../../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../../shared/protocol.ts";
import { store } from "../store.ts";
import { BranchBar, SendPanel } from "./BranchBar.tsx";

const branch = (conversationId: number, source: number, label: string, children: BranchNode[] = []): BranchNode =>
  ({ conversationId, kind: "edit", source, anchor: 1, anchorLabel: "first", prompt: conversationId * 10, label, children });

const tree: BranchTree = {
  roots: [
    { conversationId: 1, kind: "root", label: "Lead", children: [branch(2, 1, "Use the 2025 names", [branch(3, 2, "Nested try")])] },
    { conversationId: 5, kind: "root", label: "Ada", children: [branch(6, 5, "Member edit")] },
  ],
};

const entry = (id: number, kind: string, text = "") =>
  ({ kind: "entry", entry: { id, kind, model: [{ role: kind === "pi.assistant" ? "assistant" : "user", stopReason: "stop", content: [{ type: "text", text }] }] } });

function show(activeId: number, { leadItems = [entry(100, "pi.user", "hello"), entry(101, "pi.assistant", "hi")], leadSeen = 101, rootBusy = false, branchItems = [] as unknown[] } = {}) {
  store.state = {
    ...store.state,
    connected: true,
    rootId: 1,
    activeId,
    convSeen: { 1: leadSeen },
    convs: {
      [activeId]: { items: branchItems, docs: {} },
      1: { items: leadItems, docs: rootBusy ? { "pi.live": { run: { id: 1 } } } : {} },
    },
    topics: { ...store.state.topics, [BRANCHES_TOPIC]: tree },
  } as unknown as typeof store.state;
  return renderToStaticMarkup(createElement(BranchBar));
}

afterEach(() => store.drop());

describe("branch bar", () => {
  it("shows on an admitted branch under any root, without a kind pill", () => {
    expect(show(1)).toBe("");
    expect(show(5)).toBe("");
    expect(show(9)).toBe("");
    const htmlAda = show(6);
    expect(htmlAda).toContain('data-branch-bar="6"');
    expect(htmlAda).toContain("‹ Ada");
    const html = show(2);
    expect(html).toContain('data-branch-bar="2"');
    expect(html).toContain("‹ Lead");
    expect(html).toContain("Use the 2025 names");
    expect(html).not.toContain("chip");
    expect(html).toContain("Send to Lead…");
  });

  it("names the parent branch as the destination on a nested branch", () => {
    expect(show(3)).toContain("Send to Use the 2025 names…");
  });

  it("dots the way back when Lead has a turn or an answer newer than the mark, and not for hidden entries", () => {
    expect(show(2)).not.toContain('class="dot"');
    expect(show(2, { leadItems: [entry(101, "pi.assistant", "hi"), entry(102, "swf.cron-skip"), entry(103, "pi.tool-result")] })).not.toContain('class="dot"');
    expect(show(2, { leadItems: [entry(101, "pi.assistant", "hi"), entry(102, "swf.alert", "spend")] })).toContain('class="dot"');
    expect(show(2, { leadItems: [entry(101, "pi.assistant", "hi"), entry(102, "pi.assistant", "the run you left finished")] })).toContain('class="dot"');
  });

  it("clears the dot once Lead is seen to its newest entry, and the mark never moves back", () => {
    show(2, { leadItems: [entry(101, "pi.assistant", "hi"), entry(104, "pi.user", "next")] });
    store.markConvSeen(1, 104);
    store.markConvSeen(1, 100);
    store.markConvSeen(1, 0);
    expect(store.state.convSeen[1]).toBe(104);
    expect(renderToStaticMarkup(createElement(BranchBar))).not.toContain('class="dot"');
  });
});

describe("send panel", () => {
  const { branch: branchNode } = findBranch(tree.roots[0], 2)!;
  const panel = () => renderToStaticMarkup(createElement(SendPanel, { branch: branchNode, onClose: () => {} }));

  it("pre-fills the branch's own latest answer and enables Send", () => {
    show(2, { branchItems: [entry(15, "pi.assistant", "inherited"), entry(20, "pi.user", "edit"), entry(21, "pi.assistant", "Adopt the 2025 names.")] });
    const html = panel();
    expect(html).toContain("Adopt the 2025 names.");
    expect(html).not.toContain("inherited");
    expect(html).not.toMatch(/data-action="send-confirm"[^>]*disabled/);
  });

  it("disables Send while the answer is blank", () => {
    show(2, { branchItems: [entry(15, "pi.assistant", "inherited"), entry(20, "pi.user", "edit")] });
    expect(panel()).toMatch(/disabled=""[^>]*>Send</);
  });

  it("shows the answer and the note with no labels around them, busy source or not", () => {
    show(2, { rootBusy: true, branchItems: [entry(20, "pi.user", "edit"), entry(21, "pi.assistant", "Adopt the 2025 names.")] });
    const text = panel().replace(/<[^>]+>/g, "");
    expect(text).toBe("Adopt the 2025 names.CancelSend");
  });
});
