import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BRANCH_SEND_KIND, type BranchTree } from "../../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../../shared/protocol.ts";
import { store } from "../store.ts";
import { renderEntryKind, type EntryRenderCtx } from "./entry-kinds.tsx";
import "./kinds/index.tsx";

const SWF_KINDS = ["swf.cron-run", "swf.cron-result", "swf.alert", "swf.agent-report", "team.delivery", "swf.interrupted", "swf.alert-resolved", "swf.receipt", "swf.cron-skip"];

const ctxFor = (kind: string): EntryRenderCtx => ({
  entry: { id: `e-${kind}`, kind, data: { conversationId: 1 }, model: [] } as unknown as EntryRenderCtx["entry"],
  results: new Map(),
  live: new Map(),
  nested: false,
  editable: false,
  showWho: false,
});

describe("entry kind registry", () => {
  it("resolves every swf entry kind to a renderer, and an unknown kind to nothing", () => {
    for (const kind of SWF_KINDS) expect(renderEntryKind(kind, ctxFor(kind)), kind).not.toBeNull();
    expect(renderEntryKind("swf.no-such-kind", ctxFor("swf.no-such-kind"))).toBeNull();
  });

  it("renders a sent result with the branch label, Markdown and an Open branch control", () => {
    const state = store.state;
    const tree: BranchTree = { roots: [{
      conversationId: 1, kind: "root", label: "Lead", children: [{
        conversationId: 2, kind: "edit", source: 1, anchor: 3, anchorLabel: "Old prompt", prompt: 4, label: "Budget alternative", children: [],
      }],
    }] };
    try {
      store.state = { ...state, topics: { ...state.topics, [BRANCHES_TOPIC]: tree } };
      const ctx = ctxFor(BRANCH_SEND_KIND);
      const html = renderToStaticMarkup(renderEntryKind(BRANCH_SEND_KIND, {
        ...ctx,
        entry: { ...ctx.entry, id: 5, data: { branch: 2 }, model: [{ role: "user", content: "**Use this result.**", timestamp: 0 }] },
      }));
      expect(html).toContain("From Budget alternative");
      expect(html).toContain("<strong>Use this result.</strong>");
      expect(html).not.toContain("delivered");
      expect(html).toMatch(/<button[^>]*>Open branch<\/button>/);
    } finally {
      store.state = state;
    }
  });

  it("shows a compaction as a one-line marker that hides its summary until clicked", () => {
    const ctx = ctxFor("pi.compaction");
    const html = renderToStaticMarkup(renderEntryKind("pi.compaction", { ...ctx, entry: { ...ctx.entry, data: { summary: "## Goal\nShip it" } } }));
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>— context compacted —<\/button>/);
    expect(html).not.toContain("Ship it");
  });
});
