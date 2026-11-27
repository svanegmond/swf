import { describe, expect, it } from "vitest";
import { orderPulseTasks, pulseTasks, recentDollarsPerMinute, taskOwnerDepth } from "../client/src/views/pulse/stats.ts";

describe("pulse stats", () => {
  it("derives dollars per minute from the last 60 seconds", () => {
    const now = 120_000;
    expect(recentDollarsPerMinute([{ sampledAtMs: now, totalDollars: 1 }], now)).toBeUndefined();
    expect(recentDollarsPerMinute([
      { sampledAtMs: now - 30_000, totalDollars: 1 },
      { sampledAtMs: now, totalDollars: 1.5 },
    ], now)).toBeCloseTo(1);
    expect(recentDollarsPerMinute([
      { sampledAtMs: now - 90_000, totalDollars: 0 },
      { sampledAtMs: now - 10_000, totalDollars: 2 },
      { sampledAtMs: now, totalDollars: 2 },
    ], now)).toBeCloseTo(0);
    expect(recentDollarsPerMinute([
      { sampledAtMs: now - 20_000, totalDollars: 3 },
      { sampledAtMs: now - 10_000, totalDollars: 1 },
      { sampledAtMs: now, totalDollars: 1.5 },
    ], now)).toBeCloseTo(3);
  });

  it("keeps task rows the Pulse body can show", () => {
    expect(pulseTasks(null)).toEqual([]);
    expect(pulseTasks([
      {
        id: 1,
        kind: "pi.tool",
        label: "search",
        status: "running",
        background: true,
        phase: "wait",
        owner: 2,
        conversationId: 3,
        waitingOn: [4],
        blocked: "defs",
      },
      { id: "bad" },
    ])).toEqual([
      {
        id: 1,
        kind: "pi.tool",
        label: "search",
        status: "running",
        background: true,
        phase: "wait",
        owner: 2,
        conversationId: 3,
        waitingOn: [4],
        blocked: "defs",
      },
    ]);
  });

  it("orders children under their owner and tracks owner depth", () => {
    const rows = pulseTasks([
      { id: 3, kind: "pi.tool", label: "tool", status: "running", owner: 2, conversationId: 1 },
      { id: 2, kind: "pi.generation", label: "run", status: "running", owner: null, conversationId: 1 },
      { id: 1, kind: "swf.cron", label: "cron", status: "sleeping", owner: null, conversationId: 1 },
    ]);
    expect(orderPulseTasks(rows).map((row) => row.id)).toEqual([1, 2, 3]);
    const tool = rows.find((row) => row.id === 3)!;
    expect(taskOwnerDepth(rows, tool)).toBe(1);
  });
});
