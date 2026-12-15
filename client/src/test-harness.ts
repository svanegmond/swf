import { act, cleanup, render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { onTestFinished, vi } from "vitest";
import type { BranchTree } from "../../shared/branches.ts";
import type { ConfigDomainMap, CronFile, Settings, UiConfig } from "../../shared/config-types.ts";
import type { ClientMessage, EnabledProvider, KnownTopic, ServerMessage, TopicMap, WorkspaceEntry } from "../../shared/protocol.ts";
import type { TeamState } from "../../shared/team.ts";
import { store, type EntryRecord } from "./store.ts";
import { NO_SELECTION } from "./viewer/model.ts";
import { uiState } from "./uistate.ts";

export type RpcHandler = (params: unknown) => unknown | Promise<unknown>;

export type FakeFactoryOptions = {
  rootId?: number;
  activeId?: number;
  bootedAt?: number;
  connected?: boolean;
  providers?: readonly EnabledProvider[];
  settings?: Partial<Settings>;
  ui?: Partial<UiConfig>;
  cron?: CronFile;
  teamAgents?: Record<string, number>;
  team?: TeamState;
  branches?: BranchTree;
  workspaceEntries?: WorkspaceEntry[];
  convs?: Record<number, { entries?: EntryRecord[]; docs?: Record<string, unknown> }>;
  rpc?: Record<string, RpcHandler>;
};

const DEFAULT_TEST_SETTINGS: Settings = {
  models: {
    presets: [{ slug: "default", ref: "openrouter/nvidia/llama-3.1-nemotron-ultra-253b-v1:free", reasoningEffort: "none" }],
  },
  team: { members: {} },
  extensions: { "coding-tools": true, pages: true, subagent: true, cron: true, "browser-use": false },
  skillsDir: "~/.agents/skills",
  pinnedSkills: [],
  snippets: {},
  compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
  afterFailedRun: "keep",
};

const DEFAULT_TEST_UI: UiConfig = {
  theme: "default",
  title: "Tiny Software Factory",
  nav: [],
  panels: { lists: true, focus: true, agent: true },
};

let nextBootedAt = 100;

/**
 * Connect the client `store` to an in-memory WebSocket speaking `ServerMessage` / `ClientMessage`.
 * Refuses any RPC not in the boot defaults or `options.rpc`, so missing handler wiring fails loudly.
 */
export function connectFakeFactory(options: FakeFactoryOptions = {}) {
  const rootId = options.rootId ?? 1;
  const bootedAt = options.bootedAt ?? ++nextBootedAt;
  const settings: Settings = { ...DEFAULT_TEST_SETTINGS, ...options.settings };
  const ui: UiConfig = { ...DEFAULT_TEST_UI, ...options.ui };
  const cron: CronFile = options.cron ?? { jobs: {} };
  const teamAgents: Record<string, number> = options.teamAgents ?? { lead: rootId };
  const branches: BranchTree = options.branches ?? {
    roots: [{ conversationId: rootId, kind: "root", label: "Lead", children: [] }],
  };
  const workspaceEntries = options.workspaceEntries ?? [];

  const sent: ClientMessage[] = [];
  const rpcCalls: { method: string; params: unknown }[] = [];
  let socket!: FakeSocket;

  const handlers: Record<string, RpcHandler> = {
    workspace_list: () => ({ entries: workspaceEntries }),
    pages_list: () => ({ entries: [], truncated: false }),
    config_get: (raw) => {
      const domain = (raw as { domain: keyof ConfigDomainMap }).domain;
      const docs: ConfigDomainMap = { settings, ui, cron };
      return docs[domain];
    },
    team_agents: () => teamAgents,
    team_state: () => options.team ?? { rooms: {}, status: {}, operator: {} },
    conversation_branches: () => branches,
    collections_list: () => ({ collections: [] }),
    ...options.rpc,
  };

  class FakeSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = options.connected === false ? 3 : 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;

    constructor() {
      socket = this;
    }

    send(raw: string) {
      const msg = JSON.parse(raw) as ClientMessage;
      sent.push(msg);
      if (msg.t === "rpc") {
        rpcCalls.push({ method: msg.method, params: msg.params });
        const fn = handlers[msg.method];
        queueMicrotask(async () => {
          if (this.readyState !== FakeSocket.OPEN) return;
          if (!fn) {
            this.onmessage?.({
              data: JSON.stringify({ t: "rpc", id: msg.id, ok: false, error: `unhandled fake rpc: ${msg.method}` } satisfies ServerMessage),
            });
            return;
          }
          try {
            const result = await fn(msg.params);
            this.onmessage?.({ data: JSON.stringify({ t: "rpc", id: msg.id, ok: true, result } satisfies ServerMessage) });
          } catch (err) {
            this.onmessage?.({
              data: JSON.stringify({
                t: "rpc",
                id: msg.id,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              } satisfies ServerMessage),
            });
          }
        });
      }
    }

    close() {
      this.readyState = FakeSocket.CLOSED;
    }
  }

  vi.stubGlobal("WebSocket", FakeSocket);
  resetClientState();
  store.connect();

  const deliver = (message: ServerMessage) => {
    act(() => {
      socket.onmessage?.({ data: JSON.stringify(message) });
    });
  };

  const setConv = (conv: number, data: { entries?: EntryRecord[]; docs?: Record<string, unknown> }) => {
    store.hold(conv);
    deliver({
      t: "ops",
      conv,
      ops: [["r", { conversation: { id: conv }, entries: data.entries ?? [], docs: data.docs ?? {} }]] as unknown as never,
    });
  };

  const pushTopic = <K extends KnownTopic>(topic: K, data: TopicMap[K]) => {
    deliver({ t: "push", topic, data });
  };

  if (options.connected !== false) {
    act(() => {
      socket.onopen?.();
    });
    deliver({ t: "hello", rootId, bootedAt, providers: [...(options.providers ?? [])] });
    pushTopic("config:settings", { document: settings });
    pushTopic("config:ui", { document: ui });
    pushTopic("config:cron", { document: cron });
    pushTopic("branches", branches);
    if (options.team) pushTopic("team", options.team);
    const initialConvs = options.convs ?? { [rootId]: { entries: [], docs: {} } };
    for (const [idStr, convData] of Object.entries(initialConvs)) {
      setConv(Number(idStr), convData);
    }
    if (options.activeId !== undefined && options.activeId !== store.state.activeId) {
      act(() => {
        store.setActive(options.activeId!);
      });
    }
  }

  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  onTestFinished(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetClientState();
  });

  return {
    get socket() {
      return socket;
    },
    sent,
    rpcCalls,
    deliver,
    pushTopic,
    setConv,
    flush,
  };
}

export function resetClientState() {
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // ignore when storage is stubbed read-only
  }
  if (typeof window !== "undefined" && window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  uiState.clearComposerDraft();
  uiState.set({
    settingsOpen: false,
    section: "agent",
    hidden: { lists: false, focus: false, agent: false },
    newPageOpen: false,
    newPageMode: "page",
    editingPath: undefined,
    fileBinary: false,
    capturing: undefined,
    sidebarMode: undefined,
    collection: undefined,
    narrowPanel: "focus",
    room: undefined,
    showArchived: false,
    deck: { open: false, tab: "board", height: 300 },
    showFinished: false,
  });
  store.state = {
    connected: false,
    everConnected: false,
    rootId: 0,
    activeId: 0,
    bootedAt: 0,
    providers: [],
    convs: {},
    topics: {},
    errors: [],
    serverEpoch: 0,
    entries: [],
    fileMtimes: {},
    lastSeen: {},
    convSeen: {},
    cardSeen: {},
    selection: NO_SELECTION,
    surfaceUnread: false,
    surfaceAt: undefined,
    team: {},
  };
}

/**
 * Resets client state, connects a fake factory, flushes, renders the React element, and registers cleanup.
 */
export async function mountWithFactory(
  element: ReactElement,
  options: FakeFactoryOptions = {},
): Promise<RenderResult & { fake: ReturnType<typeof connectFakeFactory> }> {
  cleanup();
  const fake = connectFakeFactory(options);
  if (options.connected !== false) await fake.flush();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 0;
  });
  const view = render(element);
  if (options.connected !== false) await fake.flush();
  onTestFinished(cleanup);
  return Object.assign(view, { fake });
}
