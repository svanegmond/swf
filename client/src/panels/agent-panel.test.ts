import { createElement, createRef, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { store } from "../store.ts";
import { uiState } from "../uistate.ts";
import { AgentPanel } from "./AgentPanel.tsx";

vi.mock("../uistate.ts", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../uistate.ts")>();
  return { useUi: () => mod.uiState.get(), uiState: mod.uiState };
});

function panel(activeId: number, docs: Record<string, unknown> = {}, connected = true) {
  store.state = {
    ...store.state,
    connected,
    rootId: 1,
    activeId,
    convs: { [activeId]: { items: [], docs } },
    errors: [],
  };
  const inputRef: RefObject<HTMLTextAreaElement> = createRef<HTMLTextAreaElement>();
  return renderToStaticMarkup(createElement(AgentPanel, { inputRef }));
}

afterEach(() => {
  store.drop();
  uiState.clearComposerDraft();
  vi.unstubAllGlobals();
});

describe("AgentPanel", () => {
  it("shows the composer on a forked conversation without the branch banner", () => {
    const html = panel(2);
    expect(html).toContain('data-panel="agent"');
    expect(html).toContain("Send");
  });

  it("shows the composer on the root conversation without the branch banner", () => {
    const html = panel(1);
    expect(html).toContain("Send");
  });

  it("dismisses a stopped-run banner when the dismissal message is sent", () => {
    const sent: string[] = [];
    class FakeWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      send(data: string) { sent.push(data); }
      close() { this.readyState = 3; }
    }
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("location", { protocol: "http:", host: "localhost" });
    store.connect();
    const failure = { taskId: 9, reason: "model_error", detail: "payment required" };
    const docs = { "pi.live": { runFailure: failure } };
    const initial = panel(1, docs);
    expect(initial).toContain('data-action="dismiss-failure"');
    expect(initial).toContain('data-action="continue"');
    expect(initial).toContain(">Retry</button>");
    expect(initial).toContain(">Dismiss</button>");
    const continueRun = vi.spyOn(store, "continue");
    const submit = vi.spyOn(store, "submit");

    store.dismissFailure();

    const inputRef: RefObject<HTMLTextAreaElement> = createRef<HTMLTextAreaElement>();
    const html = renderToStaticMarkup(createElement(AgentPanel, { inputRef }));
    expect(html).not.toContain('data-failure="model_error"');
    expect(html).toContain("Send");
    expect(continueRun).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(sent).toContain(JSON.stringify({ t: "dismiss-failure", taskId: 9 }));
  });

  it("shows no stopped-run banner for a run the operator stopped, and keeps Retry for an error", () => {
    expect(panel(1, { "pi.live": { runFailure: { taskId: 9, reason: "aborted" } } })).not.toContain("data-failure");
    expect(panel(1, { "pi.live": { runFailure: { taskId: 9, reason: "model_error" } } })).toContain('data-action="continue"');
  });

  it("shows three lines of an error and turns each address in them into a here link that opens a new tab", () => {
    const detail = "Quota exceeded.\nTop up at https://example.test/credits.\nThen retry.\nfourth line";
    const html = panel(1, { "pi.live": { runFailure: { taskId: 9, reason: "model_error", detail } } });
    expect(html).toContain('Quota exceeded.\nTop up at <a href="https://example.test/credits" target="_blank" rel="noreferrer">here</a>.\nThen retry.</div>');
  });

  it("keeps a stopped-run banner when dismissal cannot be sent offline", () => {
    panel(1, { "pi.live": { runFailure: { taskId: 9, reason: "model_error" } } }, false);
    store.dismissFailure();
    const inputRef: RefObject<HTMLTextAreaElement> = createRef<HTMLTextAreaElement>();
    const html = renderToStaticMarkup(createElement(AgentPanel, { inputRef }));
    expect(html).toContain('data-failure="model_error"');
  });

  it("keeps Ask aside on a busy forked conversation", () => {
    const html = panel(2, { "pi.live": { run: { id: 9 } } });
    expect(html).toContain('data-action="ask-aside"');
    expect(html).toContain("Ask aside");
  });

  it("says why Send is off while disconnected, and says nothing when connected", () => {
    expect(panel(1, {}, false)).toContain('data-field="composer-offline"');
    expect(panel(1)).not.toContain('data-field="composer-offline"');
  });

  it("keeps an unsent composer draft when the panel unmounts and renders again", () => {
    uiState.setComposerDraft("draft-survives-agent-hide");
    const first = panel(1);
    expect(first).toContain("draft-survives-agent-hide");
    uiState.togglePanel("agent");
    expect(uiState.get().hidden.agent).toBe(true);
    const again = panel(1);
    expect(again).toContain("draft-survives-agent-hide");
    uiState.togglePanel("agent");
  });

  it("hides the roster strip in a single-agent factory with no helpers, and docks the active agent's open decisions", () => {
    expect(panel(1)).not.toContain("data-agent-roots-strip");
    expect(panel(1)).not.toContain('data-action="toggle-agent-roots-strip"');

    const decisionPost = {
      kind: "entry",
      entry: {
        kind: "team.post",
        data: { id: "p1", author: "tee", text: "Ship?\n1. Yes\n2. No", mentions: [], decision: { question: "Ship?", choices: ["Yes", "No"] }, hop: 0, at: 0 },
      },
    };
    const previous = store.state;
    store.state = {
      ...previous,
      connected: true,
      rootId: 1,
      activeId: 5,
      team: { lead: 1, tee: 5 },
      convs: { 5: { items: [], docs: {} }, 100: { items: [decisionPost as never], docs: {} } },
      topics: {
        ...previous.topics,
        "config:settings": { document: { team: { members: { tee: { name: "Tee", role: "Ops" } } } } },
        team: { rooms: { team: { title: "Team", participants: ["lead", "tee"], open: true, conv: 100, created: 0 } }, status: {} },
      },
      errors: [],
    };
    try {
      const inputRef: RefObject<HTMLTextAreaElement> = createRef<HTMLTextAreaElement>();
      const html = renderToStaticMarkup(createElement(AgentPanel, { inputRef }));
      expect(html).toContain("data-agent-roots-strip");
      expect(html).toContain('data-roster-chip="tee"');
      expect(html).toContain("data-decision-dock");
      expect(html).toContain("Ship?");
      expect(html).toContain("#Team ↗");
    } finally {
      store.state = previous;
    }
  });
});

describe("Store.submit", () => {
  it("reports that nothing was sent when there is no open connection, so the composer keeps the draft", () => {
    expect(store.submit("hello")).toBe(false);
    expect(store.submit({ text: "hello", attachments: [] }, "steer")).toBe(false);
  });
});
