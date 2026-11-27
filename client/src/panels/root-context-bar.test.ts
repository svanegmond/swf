import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BRANCHES_TOPIC } from "../../../shared/protocol.ts";
import type { BranchTree } from "../../../shared/branches.ts";
import { store } from "../store.ts";
import { RootContextBar } from "./RootContextBar.tsx";

describe("RootContextBar", () => {
  it("shows spawning parent back, anchor, title, and archive button on a helper root", () => {
    const tree: BranchTree = {
      roots: [
        { conversationId: 1, kind: "root", label: "Lead", handle: "lead", children: [] },
        { conversationId: 5, kind: "root", label: "Tee", handle: "tee", children: [] },
        {
          conversationId: 8,
          kind: "root",
          label: "Scan egress",
          spawnParentId: 5,
          spawnEntryId: 42,
          spawnAnchorLabel: "check the logs",
          children: [],
        },
      ],
    };
    const previous = store.state;
    store.state = { ...previous, rootId: 1, activeId: 8, topics: { ...previous.topics, [BRANCHES_TOPIC]: tree } };
    try {
      const html = renderToStaticMarkup(createElement(RootContextBar));
      expect(html).toContain('data-root-context="8"');
      expect(html).toContain("‹ Tee");
      expect(html).toContain("@check the logs");
      expect(html).toContain("Scan egress");
      expect(html).toContain('data-action="archive-conversation"');
    } finally {
      store.state = previous;
    }
  });

  it("stays hidden on Lead and on roster member roots", () => {
    const tree: BranchTree = {
      roots: [
        { conversationId: 1, kind: "root", label: "Lead", handle: "lead", children: [] },
        { conversationId: 5, kind: "root", label: "Tee", handle: "tee", children: [] },
      ],
    };
    const previous = store.state;
    store.state = { ...previous, rootId: 1, activeId: 5, topics: { ...previous.topics, [BRANCHES_TOPIC]: tree } };
    try {
      expect(renderToStaticMarkup(createElement(RootContextBar))).toBe("");
    } finally {
      store.state = previous;
    }
  });
});