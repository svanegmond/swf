import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getView, listViews, projectCast } from "./view-registry.ts";

describe("view table", () => {
  it("serves every built-in view by id", () => {
    expect(listViews().map((view) => view.id)).toEqual(["pulse", "agent-surface", "cron", "terminal", "conversation-graph", "room"]);
    expect(getView("pulse")).toMatchObject({ castLabel: "Pulse", title: "Factory pulse" });
    expect(getView("terminal")).toMatchObject({ castLabel: "Terminal" });
    expect(getView("cron")).toMatchObject({ castLabel: "Cron" });
    expect(getView("conversation-graph")).toMatchObject({ castLabel: "Conversations" });
    expect(getView("missing")).toBeUndefined();
  });

  it("projects ui.json cast order and skips ids that name no view", () => {
    expect(projectCast(["agent-surface", "missing", "pulse"]).map((view) => view.id)).toEqual(["agent-surface", "pulse"]);
    expect(projectCast([])).toEqual([]);
    const sample = JSON.parse(readFileSync(new URL("../../../docs/samples/ui-cast-conversation-graph.json", import.meta.url), "utf8")) as { cast: string[] };
    expect(projectCast(sample.cast).map((view) => view.castLabel)).toEqual(["Pulse", "Conversations"]);
  });
});
