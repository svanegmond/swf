import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { store } from "../store.ts";
import { AgentRootModelChip } from "./AgentRootModelChip.tsx";

describe("AgentRootModelChip", () => {
  it("labels the subagent scope and does not expose Lead active presets", () => {
    const previous = store.state;
    store.state = {
      ...previous,
      topics: {
        ...previous.topics,
        "config:settings": {
          document: {
            models: {
              active: { ref: "openrouter/openai/gpt-4o", reasoningEffort: "none" },
              presets: [{ slug: "delegate", config: { ref: "openrouter/anthropic/claude-sonnet", reasoningEffort: "medium" } }],
              subagent: "delegate",
            },
          },
        },
      },
    };
    try {
      const html = renderToStaticMarkup(createElement(AgentRootModelChip));
      expect(html).toContain('data-action="agent-root-model"');
      expect(html).toContain("subagent");
      expect(html).toContain("delegate");
      expect(html).not.toContain('data-action="model-chip"');
    } finally {
      store.state = previous;
    }
  });
});