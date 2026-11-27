import { afterEach, describe, expect, it, vi } from "vitest";
import type { BranchTree, RootNode } from "../../shared/branches.ts";
import { BRANCHES_TOPIC } from "../../shared/protocol.ts";
import { RpcError, selectedAgentHandle, store, type ConvState } from "./store.ts";
import { conversationRun } from "./run-state.ts";
import { liveLine, rosterAgents, runningHelpers, waitingCount, waitingOn, type TeamSettings } from "./team.ts";

const member = (name: string, extra = {}) => ({ name, role: `${name} work`, ...extra });
const team: TeamSettings = { members: { research: member("Research"), editor: member("Editor", { accent: "#123456" }) } };
const conv = (docs: Record<string, unknown>): ConvState => ({ items: [], docs });
const app = (convs: Record<number, ConvState>) => ({ connected: true, rootId: 1, activeId: 0, convs });
const runOf = (docs: Record<string, unknown>) => conversationRun(app({ 5: conv(docs) }), 5);

describe("team roster as the client shows it", () => {
  it("puts Lead first in the theme accent, then members in roster order on their slot unless they chose a colour", () => {
    const agents = rosterAgents(team, { lead: 1, research: 5 }, "#f0668c");
    expect(agents.map((agent) => [agent.handle, agent.accent, agent.conv])).toEqual([
      ["lead", "#f0668c", 1],
      ["research", "var(--slot-1)", 5],
      ["editor", "#123456", undefined],
    ]);
  });

  it("wraps member nine back to slot 1", () => {
    const members = Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`m${n}`, member(`M${n}`)]));
    expect(rosterAgents({ members }, {}, "red").at(-1)!.accent).toBe("var(--slot-1)");
  });

  it("derives the live line from the run and the queue", () => {
    expect(liveLine(runOf({}))).toBe("idle");
    expect(liveLine(runOf({ "pi.live": { run: {} }, "pi.inbox": { items: [{}] } }))).toBe("working · 1 queued");
    expect(liveLine(runOf({ "pi.live": { runFailure: { reason: "aborted" } } }))).toBe("stopped: aborted");
    expect(liveLine(runOf({ "pi.live": { run: {} }, "pi.inbox": { items: [{}] } }), { state: "waiting", text: "on Editor's draft", at: 0 })).toBe("waiting · on Editor's draft · 1 queued");
  });
});

describe("what waits on the operator", () => {
  const agents = rosterAgents(team, { lead: 1, research: 5, editor: 6 }, "red");
  const entries = (...list: { kind: string; data: unknown }[]): ConvState["items"] => list.map((entry) => ({ kind: "entry", entry }) as unknown as ConvState["items"][number]);
  const decision = (id: string, author: string) => ({ kind: "team.post", data: { id, author, text: "?", mentions: [], decision: { question: "?", choices: ["a", "b"] }, at: 0 } });
  const answer = (id: string, replyTo: string) => ({ kind: "team.post", data: { id, author: "operator", text: "a", mentions: [], replyTo, decisionAnswer: true as const, at: 0 } });
  const stop = (id: string, author: string) => ({ kind: "team.post", data: { id, author, text: "9", mentions: ["research"], hop: 8, at: 0 } });
  const rooms = { team: { title: "Team", participants: ["lead", "research", "editor"], open: true, conv: 100, created: 0 }, r1: { title: "Old", participants: ["lead"], open: false, conv: 101, created: 0 } };

  it("counts open decisions and stopped chains in open rooms, team-wide", () => {
    const convs: Record<number, ConvState> = {
      100: { items: entries(decision("p1", "lead"), stop("p2", "lead"), decision("p3", "editor"), answer("p4", "p3"), decision("p5", "lead"), stop("p6", "editor")), docs: {} },
      101: { items: entries(decision("p1", "lead"), stop("p2", "editor")), docs: {} },
    };
    const waiting = waitingOn(agents, rooms, app(convs));
    expect(waiting.lead).toEqual({ decisions: 2, stopped: 0 });
    expect(waiting.research).toEqual({ decisions: 0, stopped: 0 });
    expect(waiting.editor).toEqual({ decisions: 0, stopped: 1 });
    expect(waitingCount(waiting)).toBe(3);
  });
});

describe("running helpers", () => {
  const agents = rosterAgents(team, { lead: 1, research: 5 }, "red");
  it("lists busy helper roots by their registered name under the agent that spawned them", () => {
    const tasks = [
      { kind: "swf.subagent-reporter", conversationId: 5, conversations: [] },
      { kind: "pi.generation", conversationId: 40, conversations: [] },
      { kind: "pi.tool", conversationId: 1, conversations: [41] },
      { kind: "pi.generation", conversationId: 41, conversations: [] },
    ];
    const helper = (conversationId: number, label: string, spawnParentId: number): RootNode => ({ conversationId, kind: "root", label, children: [], spawnParentId });
    const roots: RootNode[] = [
      { conversationId: 1, kind: "root", label: "Lead", handle: "lead", children: [] },
      helper(40, "fact-check", 5),
      helper(41, "Name a prime", 1),
      helper(42, "idle", 5),
    ];
    expect(runningHelpers(tasks, agents, roots).map((found) => [found.conv, found.name, found.parent?.name])).toEqual([
      [40, "fact-check", "Research"],
      [41, "Name a prime", "Lead"],
    ]);
  });
});

describe("selected agent", () => {
  const tree: BranchTree = {
    roots: [
      {
        conversationId: 1,
        kind: "root",
        label: "Lead",
        handle: "lead",
        children: [{ conversationId: 11, kind: "aside", source: 1, anchor: 2, anchorLabel: "lead", prompt: 3, label: "lead aside", children: [] }],
      },
      {
        conversationId: 5,
        kind: "root",
        label: "Research",
        handle: "research",
        children: [{ conversationId: 77, kind: "edit", source: 5, anchor: 2, anchorLabel: "first", prompt: 3, label: "fork", children: [] }],
      },
      { conversationId: 40, kind: "root", label: "fact-check", spawnParentId: 5, children: [] },
      { conversationId: 41, kind: "root", label: "lead-helper", spawnParentId: 1, children: [] },
    ],
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("derives the handle from a member root, member branch, helper spawned by a member, or defaults to lead", () => {
    const base = { team: { lead: 1, research: 5 }, topics: { [BRANCHES_TOPIC]: tree } };
    expect(selectedAgentHandle({ ...base, activeId: 1 })).toBe("lead");
    expect(selectedAgentHandle({ ...base, activeId: 11 })).toBe("lead");
    expect(selectedAgentHandle({ ...base, activeId: 5 })).toBe("research");
    expect(selectedAgentHandle({ ...base, activeId: 77 })).toBe("research");
    expect(selectedAgentHandle({ ...base, activeId: 40 })).toBe("research");
    expect(selectedAgentHandle({ ...base, activeId: 41 })).toBe("lead");
    expect(selectedAgentHandle({ ...base, activeId: 999 })).toBe("lead");
  });

  it("resets activeId to rootId on extension-off when viewing a member branch or member helper, but keeps a lead branch", async () => {
    vi.spyOn(store, "rpc").mockRejectedValue(new RpcError("team is off", "extension-off"));

    store.state = { ...store.state, rootId: 1, activeId: 77, team: { lead: 1, research: 5 }, topics: { [BRANCHES_TOPIC]: tree } };
    await store.refreshTeam();
    expect(store.state.activeId).toBe(1);
    expect(selectedAgentHandle(store.state)).toBe("lead");

    store.state = { ...store.state, rootId: 1, activeId: 40, team: { lead: 1, research: 5 }, topics: { [BRANCHES_TOPIC]: tree } };
    await store.refreshTeam();
    expect(store.state.activeId).toBe(1);

    store.state = { ...store.state, rootId: 1, activeId: 11, team: { lead: 1, research: 5 }, topics: { [BRANCHES_TOPIC]: tree } };
    await store.refreshTeam();
    expect(store.state.activeId).toBe(11);
  });

  it("resets activeId to rootId when refreshTeam removes the member owning the active branch", async () => {
    vi.spyOn(store, "rpc").mockImplementation(async (method) => {
      if (method === "team_agents") return { lead: 1 };
      if (method === "team_state") return { rooms: {}, status: {} };
      return undefined;
    });
    store.state = { ...store.state, rootId: 1, activeId: 77, team: { lead: 1, research: 5 }, topics: { [BRANCHES_TOPIC]: tree } };
    await store.refreshTeam();
    expect(store.state.activeId).toBe(1);
    expect(selectedAgentHandle(store.state)).toBe("lead");
  });

  it("derives the member handle after refreshTeam when activeId was restored before BRANCHES_TOPIC arrived", async () => {
    vi.spyOn(store, "rpc").mockImplementation(async (method) => {
      if (method === "team_agents") return { lead: 1, research: 5 };
      if (method === "team_state") return { rooms: {}, status: {} };
      return undefined;
    });
    store.state = { ...store.state, rootId: 1, activeId: 5, team: {}, topics: {} };
    expect(selectedAgentHandle(store.state)).toBe("lead");
    await store.refreshTeam();
    expect(store.state.activeId).toBe(5);
    expect(selectedAgentHandle(store.state)).toBe("research");
  });
});
