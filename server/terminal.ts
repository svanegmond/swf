import { chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { TermServerMessage } from "../shared/protocol.ts";
import { projectCommandEnv } from "./project-env.ts";

const require = createRequire(import.meta.url);

export const TERMINAL_BACKLOG_LIMIT = 64_000;
export const TERMINAL_LEASE_MS = 4_000;
export const TERMINAL_NATIVE_REPAIR =
  "Terminal needs the node-pty native module. From the workspace, run: npm rebuild node-pty";

export function truncateBacklog(current: string, chunk: string, limit: number): string {
  const next = current + chunk;
  if (next.length <= limit) return next;
  return next.slice(next.length - limit);
}

export type PtyExit = { exitCode: number | null };

export type PtyHandle = {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: PtyExit) => void): void;
};

export type PtySpawnOptions = {
  file: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
};

export type PtySpawn = (options: PtySpawnOptions) => PtyHandle;

export class TerminalNativeError extends Error {
  constructor(message: string = TERMINAL_NATIVE_REPAIR) {
    super(message);
    this.name = "TerminalNativeError";
  }
}

type PtyModule = {
  spawn(
    file: string,
    args: readonly string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
  ): {
    pid: number;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
    onData(listener: (data: string) => void): void;
    onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
  };
};

export function defaultPtySpawn(options: PtySpawnOptions): PtyHandle {
  if (process.env.SWF_TERMINAL_NATIVE === "missing") throw new TerminalNativeError();
  let pty: PtyModule;
  try {
    pty = require("node-pty") as PtyModule;
  } catch (error) {
    throw new TerminalNativeError(`${TERMINAL_NATIVE_REPAIR} (${(error as Error).message})`);
  }
  ensureSpawnHelper();
  let child: ReturnType<PtyModule["spawn"]>;
  try {
    child = pty.spawn(options.file, options.args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env,
    });
  } catch (error) {
    const message = (error as Error).message ?? "";
    if (/Cannot find module|prebuild|NODE_MODULE_VERSION|pty\.node/i.test(message)) {
      throw new TerminalNativeError(`${TERMINAL_NATIVE_REPAIR} (${message})`);
    }
    throw error;
  }
  return {
    pid: child.pid,
    write: (data) => child.write(data),
    resize: (cols, rows) => child.resize(cols, rows),
    kill: () => child.kill(),
    onData: (listener) => child.onData(listener),
    onExit: (listener) => child.onExit((event) => listener({ exitCode: typeof event.exitCode === "number" ? event.exitCode : null })),
  };
}

function ensureSpawnHelper(): void {
  try {
    const helper = join(dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    chmodSync(helper, 0o755);
  } catch {
    // A from-source build has no prebuilds/spawn-helper. posix_spawnp is the failure if this one is not executable.
  }
}

export type TermListener = {
  send(event: TermServerMessage): void;
};

type Live = {
  pty: PtyHandle;
  pid: number;
  generation: number;
  cols: number;
  rows: number;
  backlog: string;
  restarted: boolean;
};

type Size = { cols: number; rows: number };

export class TerminalTable {
  readonly cwd: string;
  readonly #spawn: PtySpawn;
  readonly #backlogLimit: number;
  readonly #leaseMs: number;
  readonly #listeners = new Set<TermListener>();
  #live: Live | null = null;
  #lease: ReturnType<typeof setTimeout> | undefined;
  #generation = 0;
  #disposed = false;
  #size: Size = { cols: 80, rows: 24 };
  readonly #strip: () => readonly string[];
  readonly #passThrough: () => readonly string[];

  constructor(options: { cwd: string; spawn?: PtySpawn; backlogLimit?: number; leaseMs?: number; strip?: () => readonly string[]; passThrough?: () => readonly string[] }) {
    this.cwd = options.cwd;
    this.#spawn = options.spawn ?? defaultPtySpawn;
    this.#backlogLimit = options.backlogLimit ?? TERMINAL_BACKLOG_LIMIT;
    this.#leaseMs = options.leaseMs ?? TERMINAL_LEASE_MS;
    this.#strip = options.strip ?? (() => []);
    this.#passThrough = options.passThrough ?? (() => []);
  }

  attach(listener: TermListener, size: Size): void {
    if (this.#disposed) {
      listener.send({ t: "term.error", message: "Terminal is closed." });
      return;
    }
    this.#clearLease();
    this.#listeners.add(listener);
    this.#size = size;
    if (!this.#live) {
      this.#spawnLive(size);
      return;
    }
    this.#fit(size);
    listener.send(this.#ready(this.#live));
  }

  detach(listener: TermListener): void {
    if (!this.#listeners.delete(listener)) return;
    if (this.#listeners.size === 0 && this.#live && !this.#disposed) this.#armLease();
  }

  input(data: string): void {
    if (this.#disposed) return;
    if (!this.#live) {
      if (this.#listeners.size === 0) return;
      this.#spawnLive(this.#size);
    }
    this.#live?.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    this.#size = { cols, rows };
    if (!this.#live) return;
    this.#live.cols = cols;
    this.#live.rows = rows;
    this.#live.pty.resize(cols, rows);
  }

  kill(): void {
    this.#clearLease();
    this.#endLive();
  }

  dispose(): void {
    this.#disposed = true;
    this.kill();
    this.#listeners.clear();
  }

  get pid(): number | undefined {
    return this.#live?.pid;
  }

  #spawnLive(size: Size): void {
    const file = shellFile(process.env);
    let pty: PtyHandle;
    try {
      pty = this.#spawn({
        file,
        args: ["-i"],
        cwd: this.cwd,
        env: projectCommandEnv(process.env, { TERM: "xterm-256color" }, true, this.#strip(), this.#passThrough()),
        cols: size.cols,
        rows: size.rows,
      });
    } catch (error) {
      const message = error instanceof TerminalNativeError ? error.message : `Could not start a shell. ${(error as Error).message}`;
      this.#broadcast({ t: "term.error", message });
      return;
    }
    const restarted = this.#generation > 0;
    this.#generation += 1;
    const live: Live = {
      pty,
      pid: pty.pid,
      generation: this.#generation,
      cols: size.cols,
      rows: size.rows,
      backlog: "",
      restarted,
    };
    this.#live = live;
    pty.onData((data) => {
      if (this.#live !== live) return;
      live.backlog = truncateBacklog(live.backlog, data, this.#backlogLimit);
      this.#broadcast({ t: "term.data", data });
    });
    pty.onExit((event) => {
      if (this.#live !== live) return;
      this.#live = null;
      this.#clearLease();
      this.#broadcast({ t: "term.exit", code: event.exitCode, pid: live.pid, generation: live.generation });
    });
    this.#broadcast(this.#ready(live));
  }

  #ready(live: Live): TermServerMessage {
    return {
      t: "term.ready",
      pid: live.pid,
      cwd: this.cwd,
      cols: live.cols,
      rows: live.rows,
      backlog: live.backlog,
      generation: live.generation,
      restarted: live.restarted,
    };
  }

  #fit(size: Size): void {
    if (!this.#live) return;
    if (this.#live.cols === size.cols && this.#live.rows === size.rows) return;
    this.resize(size.cols, size.rows);
  }

  #armLease(): void {
    this.#clearLease();
    this.#lease = setTimeout(() => {
      this.#lease = undefined;
      if (this.#listeners.size === 0) this.#endLive();
    }, this.#leaseMs);
    this.#lease.unref?.();
  }

  #clearLease(): void {
    if (this.#lease) clearTimeout(this.#lease);
    this.#lease = undefined;
  }

  #endLive(): void {
    const live = this.#live;
    if (!live) return;
    this.#live = null;
    try {
      live.pty.kill();
    } catch {
    }
    this.#broadcast({ t: "term.exit", code: null, pid: live.pid, generation: live.generation });
  }

  #broadcast(event: TermServerMessage): void {
    for (const listener of this.#listeners) listener.send(event);
  }
}

function shellFile(env: NodeJS.ProcessEnv): string {
  const shell = env.SHELL;
  return shell && shell.length > 0 ? shell : "/bin/bash";
}
