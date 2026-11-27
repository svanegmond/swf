import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SwfGoodLag } from "../../../../shared/swf-good.ts";

type EffectSlot = { deps: readonly unknown[] | undefined; cleanup?: () => void };

let states: unknown[] = [];
let refs: { current: unknown }[] = [];
let effects: EffectSlot[] = [];
let stateIndex = 0;
let refIndex = 0;
let effectIndex = 0;

function resetHooks() {
  for (const slot of effects) slot.cleanup?.();
  states = [];
  refs = [];
  effects = [];
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  return next.some((value, index) => !Object.is(value, prev[index]));
}

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = stateIndex++;
    if (!(index in states)) states[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [states[index], (next: unknown) => {
      states[index] = typeof next === "function" ? (next as (prev: unknown) => unknown)(states[index]) : next;
    }];
  },
  useRef: (initial: unknown) => {
    const index = refIndex++;
    if (!(index in refs)) refs[index] = { current: initial };
    return refs[index];
  },
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = effectIndex++;
    const prev = effects[index];
    if (!prev || depsChanged(prev.deps, deps)) {
      prev?.cleanup?.();
      const cleanup = effect();
      effects[index] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
    }
  },
}));

type MockConv = {
  value: { conversation: { id: number }; entries: { id: number; kind: string }[]; docs: Record<string, unknown> };
  items: readonly unknown[];
  docs: Record<string, unknown>;
};

let mockApp: {
  connected: boolean;
  rootId: number;
  activeId: number;
  convs: Record<number, MockConv>;
  topics: Record<string, unknown>;
};

const lag = (behind: number): SwfGoodLag => ({ sha: "abc1234", behind, ageMs: behind * 3_600_000, dirty: false });
let statusLag: SwfGoodLag | null = lag(0);
const rpcCalls: string[] = [];

vi.mock("../../store.ts", () => ({
  store: {
    rpc: vi.fn(async (method: string) => {
      rpcCalls.push(method);
      if (method === "factory_status") return { swfGood: statusLag };
      if (method === "tasks_list") return [];
      return undefined;
    }),
  },
  useApp: () => mockApp,
}));

vi.mock("../../usage.ts", () => ({
  useUsage: () => ({ context: undefined, cost: undefined, report: undefined }),
}));

import { usePulseModel } from "./model.ts";

function conv(id: number, entryCount: number): MockConv {
  const entries = Array.from({ length: entryCount }, (_, i) => ({ id: i + 1, kind: "entry" }));
  return { value: { conversation: { id }, entries, docs: {} }, items: [], docs: {} };
}

function renderModel() {
  stateIndex = 0;
  refIndex = 0;
  effectIndex = 0;
  return usePulseModel();
}

function statusCallCount() {
  return rpcCalls.filter((method) => method === "factory_status").length;
}

describe("usePulseModel", () => {
  beforeEach(() => {
    resetHooks();
    rpcCalls.length = 0;
    statusLag = lag(0);
    mockApp = {
      connected: true,
      rootId: 1,
      activeId: 1,
      convs: { 1: conv(1, 2), 7: conv(7, 1) },
      topics: {},
    };
  });

  it("reports workspace scope for spend", () => {
    const model = renderModel();
    expect(model.spend.scope).toEqual({ kind: "workspace" });
    expect(model.tasks.scope).toEqual({ kind: "workspace" });
    expect(model.run.scope).toEqual({ kind: "active-conversation", conversationId: 1 });
  });

  it("refreshes factory_status on non-root active conversation activity and switches", async () => {
    renderModel();
    expect(statusCallCount()).toBe(1);

    // Re-rendering with unchanged state does not re-fetch.
    renderModel();
    expect(statusCallCount()).toBe(1);

    // Switching activeId to a team member / branch refreshes factory_status.
    statusLag = lag(1);
    mockApp = { ...mockApp, activeId: 7 };
    renderModel();
    expect(statusCallCount()).toBe(2);
    await Promise.resolve();
    expect(renderModel().swfGood).toEqual(lag(1));

    // Activity in the non-root active conversation (root unchanged) refreshes factory_status.
    statusLag = lag(2);
    mockApp = { ...mockApp, convs: { ...mockApp.convs, 7: conv(7, 2) } };
    renderModel();
    expect(statusCallCount()).toBe(3);
    await Promise.resolve();
    expect(renderModel().swfGood).toEqual(lag(2));

    // Activity in another watched conversation (background member) also refreshes factory_status.
    statusLag = lag(3);
    mockApp = { ...mockApp, convs: { ...mockApp.convs, 9: conv(9, 1) } };
    renderModel();
    expect(statusCallCount()).toBe(4);
    await Promise.resolve();
    expect(renderModel().swfGood).toEqual(lag(3));
  });
});
