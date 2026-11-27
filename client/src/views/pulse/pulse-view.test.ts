import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../store.ts", () => ({
  store: { rpc: vi.fn(async () => []) },
  useApp: () => ({
    connected: true,
    rootId: 1,
    activeId: 7,
    convs: {
      1: { items: [], docs: {}, value: { conversation: { id: 1 }, entries: [], docs: {} } },
      7: { items: [], docs: {}, value: { conversation: { id: 7 }, entries: [], docs: {} } },
    },
    topics: { tasks: [] },
  }),
}));

vi.mock("../../usage.ts", () => ({
  useUsage: () => ({
    context: { tokens: 1200, contextWindow: 10000, percent: 12 },
    cost: 0.42,
    report: { totalCost: 0.42, models: [], tools: [] },
  }),
}));

import { PulseView } from "./PulseView.tsx";

describe("PulseView", () => {
  it("labels Spend as workspace scope and Run/Context as active conversation", () => {
    const html = renderToStaticMarkup(createElement(PulseView));
    const spendStart = html.indexOf("Spend");
    const contextStart = html.indexOf("Context", spendStart);
    expect(spendStart).toBeGreaterThan(-1);
    expect(contextStart).toBeGreaterThan(spendStart);

    const spendCard = html.slice(spendStart, contextStart);
    expect(spendCard).toContain('data-pulse-scope="workspace"');
    expect(spendCard).toContain(">Workspace<");
    expect(html).not.toContain("root-session");
    expect(html).not.toContain("Root session");
    expect(html).toContain('data-pulse-scope="active-conversation">Active conversation #7<');
  });
});
