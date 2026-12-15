import { chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { PTY_PROFILES, type PtyProfile } from "../shared/pty.ts";

const require = createRequire(import.meta.url);

const PTY_MAX_SESSIONS = 4;
const PTY_IDLE_MS = 15 * 60_000;
const MIN_SIZE = 2;
const MAX_SIZE = 500;

type PtyChild = {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
};
type PtySpawnOptions = { file: string; args: readonly string[]; cwd: string; env: Record<string, string>; cols: number; rows: number };
export type PtySpawn = (options: PtySpawnOptions) => PtyChild;

/** node-pty ships no Linux prebuild, so a missing module means `npm rebuild node-pty` has not run. */
function nodePtySpawn(options: PtySpawnOptions): PtyChild {
  const pty = require("node-pty") as { spawn(file: string, args: readonly string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }): PtyChild };
  try {
    chmodSync(join(dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"), 0o755);
  } catch {
    // a from-source build has no prebuilds directory
  }
  return pty.spawn(options.file, options.args, { name: "xterm-256color", cols: options.cols, rows: options.rows, cwd: options.cwd, env: options.env });
}

/** What each profile runs. The argv is fixed here: a client names a profile and never a command. */
const PROFILES: Record<PtyProfile, { file: (env: Record<string, string>) => string; args: readonly string[]; env: Record<string, string> }> = {
  bv: { file: () => "bv", args: ["--theme", "dark"], env: { BV_NO_UPDATE_CHECK: "1" } },
  shell: { file: (env) => env.SHELL ?? "bash", args: [], env: {} },
};

export const isPtyProfile = (value: unknown): value is PtyProfile => PTY_PROFILES.includes(value as PtyProfile);

/** Clamp a client-given size to something a pty accepts; a missing or non-numeric value takes `fallback`. */
export const ptySize = (value: string | number | null | undefined, fallback: number): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, n)) : fallback;
};

export class PtyBusyError extends Error {
  constructor(max: number) {
    super(`${max} terminal sessions are already open`);
  }
}

export type PtySink = { data(chunk: string): void; exit(code: number): void; idle(): void };
export type PtySession = { write(data: string): void; resize(cols: number, rows: number): void; close(): void };

/**
 * Every live pty. It caps how many exist, ends one that has had no client input for `idleMs`, and kills all on `dispose`;
 * a session is also ended by its owner calling `close` (the WebSocket going away), so no child outlives its client.
 */
export class PtyTable {
  readonly #options: { cwd: string; env: () => Record<string, string>; spawn: PtySpawn; max: number; idleMs: number };
  readonly #live = new Set<PtySession>();

  constructor(options: { cwd: string; env: () => Record<string, string>; spawn?: PtySpawn; max?: number; idleMs?: number }) {
    this.#options = { spawn: nodePtySpawn, max: PTY_MAX_SESSIONS, idleMs: PTY_IDLE_MS, ...options };
  }

  get size(): number {
    return this.#live.size;
  }

  open(profile: PtyProfile, cols: number, rows: number, sink: PtySink): PtySession {
    const { cwd, env, spawn, max, idleMs } = this.#options;
    if (this.#live.size >= max) throw new PtyBusyError(max);
    const base = env();
    const spec = PROFILES[profile];
    const child = spawn({ file: spec.file(base), args: spec.args, cwd, env: { ...base, ...spec.env, TERM: "xterm-256color", COLORTERM: "truecolor" }, cols, rows });
    let ended = false;
    let timer: NodeJS.Timeout | undefined;
    const end = () => {
      if (ended) return false;
      ended = true;
      clearTimeout(timer);
      this.#live.delete(session);
      return true;
    };
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!end()) return;
        sink.idle();
        child.kill();
      }, idleMs);
      timer.unref();
    };
    const session: PtySession = {
      write: (data) => {
        if (ended) return;
        touch();
        child.write(data);
      },
      resize: (c, r) => {
        if (ended) return;
        touch();
        child.resize(ptySize(c, cols), ptySize(r, rows));
      },
      close: () => {
        if (end()) child.kill();
      },
    };
    this.#live.add(session);
    touch();
    child.onData((chunk) => {
      if (!ended) sink.data(chunk);
    });
    child.onExit(({ exitCode }) => {
      if (end()) sink.exit(exitCode);
    });
    return session;
  }

  dispose(): void {
    for (const session of [...this.#live]) session.close();
  }
}
