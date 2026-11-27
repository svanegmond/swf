import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseTermClient } from "../shared/protocol.ts";
import type { TermServerMessage } from "../shared/protocol.ts";
import {
  TerminalNativeError,
  TerminalTable,
  TERMINAL_NATIVE_REPAIR,
  defaultPtySpawn,
  truncateBacklog,
  type PtyExit,
  type PtyHandle,
  type PtySpawnOptions,
} from "../server/terminal.ts";

class FakePty implements PtyHandle {
  pid: number;
  killed = false;
  cols: number;
  rows: number;
  written = "";
  #onData: ((data: string) => void) | undefined;
  #onExit: ((event: PtyExit) => void) | undefined;

  constructor(pid: number, cols: number, rows: number) {
    this.pid = pid;
    this.cols = cols;
    this.rows = rows;
  }

  write(data: string): void {
    this.written += data;
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.#onExit?.({ exitCode: null });
  }

  onData(listener: (data: string) => void): void {
    this.#onData = listener;
  }

  onExit(listener: (event: PtyExit) => void): void {
    this.#onExit = listener;
  }

  emit(data: string): void {
    this.#onData?.(data);
  }

  exit(code: number): void {
    this.#onExit?.({ exitCode: code });
  }
}

const savedEnv: Record<string, string | undefined> = {};

afterEach(() => {
  vi.useRealTimers();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of Object.keys(savedEnv)) delete savedEnv[key];
});

function hold(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function sink() {
  const events: TermServerMessage[] = [];
  return { events, send: (event: TermServerMessage) => events.push(event) };
}

function harness(options: { backlogLimit?: number; leaseMs?: number; passThrough?: readonly string[]; spawn?: (options: PtySpawnOptions) => PtyHandle } = {}) {
  const children: FakePty[] = [];
  let seen: PtySpawnOptions | undefined;
  const table = new TerminalTable({
    cwd: "/workspace/root",
    backlogLimit: options.backlogLimit,
    leaseMs: options.leaseMs ?? 1_000,
    passThrough: () => options.passThrough ?? [],
    spawn: (spawnOptions) => {
      seen = spawnOptions;
      if (options.spawn) return options.spawn(spawnOptions);
      const child = new FakePty(4100 + children.length, spawnOptions.cols, spawnOptions.rows);
      children.push(child);
      return child;
    },
  });
  return {
    table,
    children,
    seen: () => seen,
  };
}

describe("terminal session", () => {
  it("opens one shell and a second attach replays it", () => {
    const { table, children } = harness();
    const first = sink();
    const second = sink();
    table.attach(first, { cols: 80, rows: 24 });
    table.attach(second, { cols: 80, rows: 24 });
    expect(children).toHaveLength(1);
    const ready = second.events.find((event) => event.t === "term.ready");
    expect(ready).toMatchObject({ t: "term.ready", pid: children[0]!.pid, cwd: "/workspace/root", restarted: false });
    table.dispose();
  });

  it("keeps only the tail of the backlog", () => {
    expect(truncateBacklog("abcd", "efghij", 6)).toBe("efghij");
    const { table, children } = harness({ backlogLimit: 8 });
    table.attach(sink(), { cols: 80, rows: 24 });
    children[0]!.emit("0123456789abcdef");
    const replay = sink();
    table.attach(replay, { cols: 80, rows: 24 });
    const ready = replay.events.find((event) => event.t === "term.ready");
    expect(ready).toMatchObject({ t: "term.ready", backlog: "89abcdef" });
    table.dispose();
  });

  it("strips host secrets from the shell env", () => {
    hold("SWF_KEY", "secret:SWF_KEY");
    hold("HUB_EGRESS_KEY", "secret:HUB_EGRESS_KEY");
    hold("NOT_ON_THE_ALLOWLIST", "secret:nope");
    hold("GITNORTH_API_KEY", "secret:gitnorth");
    hold("PATH", "/usr/bin");
    const { table, seen } = harness({ passThrough: ["GITNORTH_API_KEY"] });
    table.attach(sink(), { cols: 80, rows: 24 });
    const env = seen()?.env ?? {};
    expect(env.SWF_KEY).toBeUndefined();
    expect(env.HUB_EGRESS_KEY).toBeUndefined();
    expect(env.NOT_ON_THE_ALLOWLIST).toBeUndefined();
    expect(env.GITNORTH_API_KEY).toBe("secret:gitnorth");
    expect(env.TERM).toBe("xterm-256color");
    expect(env.PATH).toBe("/usr/bin");
    expect(seen()?.cwd).toBe("/workspace/root");
    table.dispose();
  });

  it("kills the shell when the process closes and when the last viewer lease ends", () => {
    vi.useFakeTimers();
    const { table, children } = harness({ leaseMs: 1_000 });
    const viewer = sink();
    table.attach(viewer, { cols: 80, rows: 24 });
    const firstPid = children[0]!.pid;
    table.detach(viewer);
    vi.advanceTimersByTime(999);
    expect(children[0]!.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(children[0]!.killed).toBe(true);

    const again = sink();
    table.attach(again, { cols: 80, rows: 24 });
    const ready = again.events.find((event) => event.t === "term.ready");
    expect(ready).toMatchObject({ t: "term.ready", restarted: true });
    expect(ready && ready.t === "term.ready" ? ready.pid : 0).not.toBe(firstPid);

    const livePid = children[1]!.pid;
    table.dispose();
    expect(children[1]!.killed).toBe(true);
    expect(again.events.some((event) => event.t === "term.exit" && event.pid === livePid)).toBe(true);
    const closed = sink();
    table.attach(closed, { cols: 80, rows: 24 });
    expect(closed.events).toEqual([{ t: "term.error", message: "Terminal is closed." }]);
    expect(children).toHaveLength(2);
  });

  it("cancels the lease when a viewer returns", () => {
    vi.useFakeTimers();
    const { table, children } = harness({ leaseMs: 1_000 });
    const viewer = sink();
    table.attach(viewer, { cols: 80, rows: 24 });
    table.detach(viewer);
    vi.advanceTimersByTime(500);
    table.attach(viewer, { cols: 100, rows: 30 });
    vi.advanceTimersByTime(5_000);
    expect(children[0]!.killed).toBe(false);
    expect(children).toHaveLength(1);
    expect(children[0]!.cols).toBe(100);
    table.dispose();
  });

  it("names the native-module repair when spawn cannot load", () => {
    const { table } = harness({
      spawn: () => {
        throw new TerminalNativeError();
      },
    });
    const viewer = sink();
    table.attach(viewer, { cols: 80, rows: 24 });
    expect(viewer.events).toEqual([{ t: "term.error", message: TERMINAL_NATIVE_REPAIR }]);
    expect(TERMINAL_NATIVE_REPAIR).toMatch(/npm rebuild node-pty/);
    hold("SWF_TERMINAL_NATIVE", "missing");
    expect(() => defaultPtySpawn({ file: "/bin/bash", args: ["-i"], cwd: "/tmp", env: {}, cols: 80, rows: 24 })).toThrow(TerminalNativeError);
  });

  it("rejects a terminal frame that is not a grid size or a string", () => {
    expect(parseTermClient({ t: "term.close" })).toEqual({ t: "term.close" });
    expect(parseTermClient({ t: "term.open", cols: 80, rows: 24 })).toEqual({ t: "term.open", cols: 80, rows: 24 });
    expect(parseTermClient({ t: "term.open", cols: 0, rows: 24 })).toBeUndefined();
    expect(parseTermClient({ t: "term.input", data: 1 })).toBeUndefined();
    expect(parseTermClient({ t: "watch", conv: "root" })).toBeUndefined();
  });
});

describe("real shell", () => {
  it("prints the workspace and omits a host secret", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "swf-term-"));
    hold("SHELL", "/bin/bash");
    hold("SWF_KEY", "secret:SWF_KEY");
    const table = new TerminalTable({ cwd, leaseMs: 30_000 });
    let text = "";
    const viewer = {
      send(event: TermServerMessage) {
        if (event.t === "term.data") text += event.data;
        if (event.t === "term.ready") text += event.backlog;
      },
    };
    table.attach(viewer, { cols: 80, rows: 24 });
    const deadline = Date.now() + 8_000;
    while (!text.includes("$") && !text.includes("#") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    table.input(`printf '%s\\n' "$PWD" "\${SWF_KEY-ABSENT}" MARKER\n`);
    const until = Date.now() + 8_000;
    while (!(text.includes(cwd) && text.includes("ABSENT") && text.includes("MARKER")) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    table.dispose();
    expect(text).toContain(cwd);
    expect(text).toContain("ABSENT");
    expect(text).not.toContain("secret:SWF_KEY");
  }, 20_000);
});
