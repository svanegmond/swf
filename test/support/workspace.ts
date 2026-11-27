// Shared disposable-factory helpers: a scratch workspace, the server process that runs against it, and the
// drill()/check() pair that reports pass/fail. Used by test/boot-check.ts (part of `npm run verify`) and by the
// verify skill's browser journeys (makeWorkspace, freePort, ServerProc, WITHOUT_EGRESS_ENV, requireAnthropicLogin)
// and the ui-exercises skill (criteria, solidPng).
import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { DEFAULT_SETTINGS, type Settings } from "../../server/config.ts";
import { resolveCredentialsPath } from "../../server/credential-store.ts";
import { TestClient } from "./wsclient.ts";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const log = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 23)}]`, ...parts);

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    console.log(`ASSERTION FAILED: ${message}`);
    throw new Error(message);
  }
  console.log(`  ok: ${message}`);
}

/** Failed criteria are recorded and the caller keeps going; `finish()` throws once at the end if any failed. */
export function criteria() {
  const failures: string[] = [];
  const soft = (condition: unknown, message: string): void => {
    try {
      check(condition, message);
    } catch {
      failures.push(message);
    }
  };
  const abort = (n: number, error: unknown): void => {
    const message = `case ${n}: aborted: ${(error as Error).message.split("\n")[0]}`;
    console.log(`ASSERTION FAILED: ${message}`);
    failures.push(message);
  };
  const finish = (): void => {
    if (failures.length > 0) throw new Error(`${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  };
  return { soft, abort, finish };
}

export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (tag: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(tag), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, sum]);
  };
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.from(row)));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolvePort(port));
    });
  });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type Workspace = { dir: string; db: string };

/** Clears the egress router (SWF_EGRESS_URL and SWF_EGRESS_KEY) so a run never routes through a developer's router, which the server contacts at boot. */
export const WITHOUT_EGRESS_ENV = { SWF_EGRESS_URL: "", SWF_EGRESS_KEY: "" };

/** Live journeys call Anthropic through Pi's stored login; fail here, not after a reply timeout. */
export function requireAnthropicLogin(): void {
  const file = resolveCredentialsPath(process.env, tmpdir());
  const auth = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (!auth.anthropic) throw new Error(`no Anthropic login in ${file ?? "the default auth.json"}; log in with pi first`);
}

/** A scratch workspace with the template's SYSTEM_PROMPT.md; `.swf/` is created by the server on first boot. */
export function makeWorkspace(extra: (dir: string) => void = () => {}): Workspace {
  const dir = mkdtempSync(join(tmpdir(), "swf-drill-"));
  copyFileSync(join(REPO, "templates", "default", "SYSTEM_PROMPT.md"), join(dir, "SYSTEM_PROMPT.md"));
  cpSync(join(REPO, "harness_engineering"), join(dir, "harness_engineering"), { recursive: true });
  mkdirSync(join(dir, "pages"), { recursive: true });
  // Journeys assert on Claude model names through the Anthropic provider; pin those models whatever the defaults are.
  const models: Settings["models"] = {
    active: { ref: "anthropic/claude-sonnet-4-5", reasoningEffort: "none" },
    presets: [{ slug: "haiku", config: { ref: "anthropic/claude-haiku-4-5", reasoningEffort: "none" } }],
    subagent: "haiku",
  };
  mkdirSync(join(dir, ".swf"), { recursive: true });
  writeFileSync(join(dir, ".swf", "settings.json"), JSON.stringify({ ...DEFAULT_SETTINGS, models } satisfies Settings, null, 2));
  extra(dir);
  return { dir, db: join(dir, ".swf", "factory.sqlite") };
}

export class ServerProc {
  proc!: ChildProcess;
  port: number;
  readonly workspace: Workspace;
  readonly env: Record<string, string>;
  output = "";

  /** Directory whose server/index.ts runs; default is this repo. A minted factory runs its own copy. */
  code = REPO;

  constructor(workspace: Workspace, port: number, env: Record<string, string> = {}) {
    this.workspace = workspace;
    this.port = port;
    this.env = env;
  }

  get url() {
    return `http://localhost:${this.port}`;
  }
  get wsUrl() {
    return `ws://localhost:${this.port}/ws`;
  }

  async start(): Promise<void> {
    this.proc = spawn("node", [join(this.code, "server", "index.ts")], {
      cwd: this.code,
      env: { ...process.env, SWF_ROOT: this.workspace.dir, PORT: String(this.port), ...this.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const forward = (chunk: Buffer) => {
      const text = chunk.toString();
      this.output += text;
      for (const line of text.split("\n")) if (line.trim() && !line.includes("ExperimentalWarning") && !line.includes("trace-warnings")) console.log(`   server| ${line}`);
    };
    this.proc.stdout!.on("data", forward);
    this.proc.stderr!.on("data", forward);
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (this.proc.exitCode !== null) throw new Error(`server exited early (${this.proc.exitCode})`);
      try {
        const response = await fetch(`${this.url}/api/health`);
        if (response.ok) return;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error("server did not start");
      await sleep(150);
    }
  }

  get pid(): number {
    return this.proc.pid!;
  }

  async kill9(): Promise<void> {
    const exited = new Promise<void>((r) => this.proc.once("exit", () => r()));
    this.proc.kill("SIGKILL");
    await exited;
    log(`kill -9 pid ${this.pid} done`);
  }

  async stop(): Promise<void> {
    if (this.proc.exitCode !== null) return;
    const exited = new Promise<void>((r) => this.proc.once("exit", () => r()));
    this.proc.kill("SIGTERM");
    await Promise.race([exited, sleep(10_000).then(() => this.proc.kill("SIGKILL"))]);
  }

  async client(): Promise<TestClient> {
    const client = new TestClient(this.wsUrl);
    await client.connect();
    client.watch("root");
    await client.until(() => client.root !== undefined, 30_000, "root view");
    return client;
  }
}

/** Run a check body, print PASS/FAIL, always stop servers; exit code mirrors the result. */
export async function drill(name: string, body: (cleanup: (fn: () => Promise<void> | void) => void) => Promise<void>): Promise<never> {
  const cleanups: (() => Promise<void> | void)[] = [];
  console.log(`=== ${name} ===`);
  let failed: unknown;
  try {
    await body((fn) => cleanups.push(fn));
  } catch (error) {
    failed = error;
  }
  for (const fn of cleanups.reverse()) {
    try {
      await fn();
    } catch {
      // best effort
    }
  }
  if (failed) {
    console.log(`=== ${name}: FAIL: ${(failed as Error).message} ===`);
    process.exit(1);
  }
  console.log(`=== ${name}: PASS ===`);
  process.exit(0);
}
