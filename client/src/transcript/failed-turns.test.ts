import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { store } from "../store.ts";
import { Transcript } from "./Transcript.tsx";

type Item = { kind: "entry"; entry: Record<string, unknown> };

function show(items: Item[]): string {
  store.state = {
    ...store.state,
    rootId: 1,
    activeId: 1,
    team: { lead: 1 },
    agent: "lead",
    convs: { 1: { items, docs: {} } },
    topics: {},
  } as unknown as typeof store.state;
  return renderToStaticMarkup(createElement(Transcript, { conv: 1 }));
}

const assistant = (id: number, content: unknown[], stopReason?: string): Item => ({
  kind: "entry",
  entry: { id, kind: "pi.assistant", model: [{ role: "assistant", model: "faux-1", stopReason, content }] },
});

describe("failed turns", () => {
  it("shows a lone failed shell call as one collapsed row, with the failure marked", () => {
    const html = show([
      assistant(1, [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "false" } }]),
      {
        kind: "entry",
        entry: { id: 2, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c1", isError: true, content: [{ type: "text", text: "boom" }] }] },
      },
    ]);
    expect(html.match(/class="disclose[ "]/g)).toHaveLength(1);
    expect(html).toMatch(/class="disclose tool error"[^>]*data-open="false"/);
    expect(html).toContain('<span class="tool-state error">✗</span>');
  });

  it("groups two shell calls under one row that counts the failure", () => {
    const html = show([
      assistant(1, [
        { type: "toolCall", id: "c1", name: "bash", arguments: { command: "true" } },
        { type: "toolCall", id: "c2", name: "bash", arguments: { command: "false" } },
      ]),
      { kind: "entry", entry: { id: 2, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "" }] }] } },
      { kind: "entry", entry: { id: 3, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c2", isError: true, content: [{ type: "text", text: "boom" }] }] } },
    ]);
    expect(html).toMatch(/class="disclose toolgroup error"[^>]*data-open="false"/);
    expect(html).toContain('aria-label="1 ok, 1 failed"');
  });

  it("shows the speaker label on an assistant turn that stopped with an error", () => {
    const text = [{ type: "text", text: "partial" }];
    const ok = show([assistant(1, text, "stop"), assistant(2, text, "stop")]);
    expect(ok.match(/data-speaker=/g)).toHaveLength(1);
    const failed = show([assistant(1, text, "stop"), assistant(2, text, "error")]);
    expect(failed.match(/data-speaker=/g)).toHaveLength(2);
  });
});
