import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Extension } from "@earendil-works/pi-durable";
import { opt, str } from "@earendil-works/pi-schema";
import { atomicWriteJson } from "../fsutil.ts";
import { operation, type AgentTask, type Operation, type Operations } from "../operations.ts";
import { CODE_ROOT } from "../paths.ts";
import { describeLag } from "../../shared/swf-good.ts";
import { swfGoodLag } from "../swf-good.ts";
import { BUILT_IN_EXTENSIONS } from "./info.ts";

export type ReloadSentinel = { taskId: number; requestedAt: number; reason?: string; state: "requested" | "done"; bootedAt?: number;
  /** harness_engineering/ modules that failed to load on the boot that completed the reload: the restart happened without them. */
  loadErrors?: string[];
  /** Written by `npm run doctor` over a pending request: the code was restored to swf-good, so the request never shipped. */
  rolledBack?: { to: string; rescue?: string };
};

export function readSentinel(file: string): ReloadSentinel | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ReloadSentinel;
  } catch {
    return undefined;
  }
}

/** Boot calls this, after its harness modules load: a sentinel still "requested" means the restart it asked for just happened. */
export function markReloadDone(file: string, bootedAt: number, loadErrors: string[] = []): void {
  const sentinel = readSentinel(file);
  if (sentinel?.state === "requested") atomicWriteJson(file, { ...sentinel, state: "done", bootedAt, ...(loadErrors.length ? { loadErrors } : {}) });
}

/** Write the sentinel and exit 0 after a grace period (deferred commits reach SQLite within 1 s). The supervisor takes it from there. */
export function requestReload(sentinelFile: string, exit: (code: number) => void, taskId: number, reason: string | undefined, graceMs: number): void {
  atomicWriteJson(sentinelFile, { taskId, requestedAt: Date.now(), reason, state: "requested" } satisfies ReloadSentinel);
  setTimeout(() => exit(0), graceMs);
}

function check(command: string[], cwd: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  const label = command.join(" ");
  if (signal?.aborted) return Promise.resolve(`${label} aborted`);
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let failure: string | undefined;
    const stop = (reason: string) => {
      failure = reason;
      if (child.pid !== undefined) {
        // npm starts compiler processes. Kill the group, not just its npm parent.
        try { process.kill(-child.pid, "SIGKILL"); } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      }
    };
    const abort = () => stop("aborted");
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => stop("timed out after 300 seconds"), 300_000);
    const take = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-6000); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.once("error", (error) => { failure = error.message; });
    child.once("close", (code, killedBy) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(failure || code !== 0 ? `${label} ${failure ?? `failed (${killedBy ?? `exit ${code}`})`}\n${output.trim()}` : undefined);
    });
  });
}

const HARNESS_CHECK = fileURLToPath(new URL("../harness-check.ts", import.meta.url));

export type HarnessCheck = { workspace: string; builtInOperations: readonly string[]; builtInExtensions: readonly { name: string; tools: { name: string }[] }[] };

export type ReloadMode = "development" | "immutable";

export function reloadMode(codeRoot: string): ReloadMode {
  return existsSync(join(codeRoot, ".swf-immutable")) ? "immutable" : "development";
}

/**
 * The development gate in front of every restart: typecheck, build into a scratch directory, then dry-load the workspace's harness_engineering/
 * (a mount's modules are not in the install's tsconfig, and a module that fails to load only shows at boot).
 * Returns the refusal, or undefined when the tree is sound.
 */
export async function checkTree(codeRoot: string, harness?: HarnessCheck, signal?: AbortSignal, onStep?: (label: string) => void, mode: ReloadMode = reloadMode(codeRoot)): Promise<string | undefined> {
  const steps: { command: string[]; cwd: string; label: string }[] = [];
  let scratchOutDir: string | undefined;
  if (mode === "development") {
    scratchOutDir = mkdtempSync(join(tmpdir(), "swf-reload-"));
    steps.push(
      { command: ["npm", "run", "typecheck"], cwd: codeRoot, label: "npm run typecheck" },
      { command: ["npm", "run", "build", "--", "--outDir", scratchOutDir, "--emptyOutDir"], cwd: codeRoot, label: "npm run build" },
    );
  }
  try {
    if (harness) {
      const { workspace, builtInOperations, builtInExtensions } = harness;
      steps.push({ command: ["node", HARNESS_CHECK, join(workspace, "harness_engineering"), workspace, builtInOperations.join(","), JSON.stringify(builtInExtensions)], cwd: workspace, label: "harness_engineering load" });
    }
    for (const { command, cwd, label } of steps) {
      onStep?.(label);
      const error = await check(command, cwd, signal);
      if (error) return `Reload refused. ${error}`;
    }
  } finally {
    if (scratchOutDir) rmSync(scratchOutDir, { recursive: true, force: true });
  }
  return undefined;
}

function afterRestart(sentinel: ReloadSentinel, buildErrorLog: string, codeRoot: string): string {
  if (sentinel.rolledBack) {
    const { to, rescue } = sentinel.rolledBack;
    throw new Error(`Rolled back to swf-good ${to}; ${rescue ? `your change is saved on ${rescue}` : "there was nothing to save"}. The reload did not ship.`);
  }
  if (reloadMode(codeRoot) === "development" && existsSync(buildErrorLog)) throw new Error("Reload failed. The supervisor client build failed. Check .swf/build-error.log.");
  const at = new Date(sentinel.bootedAt ?? 0).toISOString();
  if (sentinel.loadErrors?.length) {
    throw new Error(`Restarted at ${at}, but these harness modules did not load and are not running:\n${sentinel.loadErrors.join("\n")}\nFix them, then reload again.`);
  }
  return `Reloaded: the server restarted at ${at}. Verify the change now.`;
}

export type ReloadDeps = {
  sentinelFile: string;
  buildErrorLog: string;
  exit: (code: number) => void;
  codeRoot?: string;
  harness?: { workspace: string; operations: Operations; installed: () => readonly Pick<Extension, "name" | "tools">[] };
  /** Delay between the sentinel and exit(0). Tests that inject a fake exit set 0. */
  graceMs?: number;
};

/**
 * The gate, then the restart. An agent's call is a durable task, so it is rerun on the next boot and returns what the restart
 * came to. The browser's call has no task to rerun: it returns once the restart is requested, and the page reconnects.
 */
export function reloadOperation({ sentinelFile, buildErrorLog, exit, codeRoot = CODE_ROOT, harness, graceMs = 1500 }: ReloadDeps): Operation {
  const gate = async (signal?: AbortSignal, onStep?: (label: string) => void) => {
    const modules = harness && {
      workspace: harness.workspace,
      builtInOperations: harness.operations.rows().filter((row) => BUILT_IN_EXTENSIONS.has(row.extension)).map((row) => row.name),
      builtInExtensions: harness
        .installed()
        .filter((extension) => BUILT_IN_EXTENSIONS.has(extension.name))
        .map((extension) => ({ name: extension.name, tools: (extension.tools ?? []).map((tool) => ({ name: tool.name })) })),
    };
    const refusal = await checkTree(codeRoot, modules, signal, onStep);
    if (refusal) throw new Error(refusal);
    if (signal?.aborted) throw new Error("reload aborted");
  };
  const fromBrowser = async (reason: string | undefined) => {
    await gate();
    requestReload(sentinelFile, exit, 0, reason, graceMs);
    return { restarting: true };
  };
  const fromAgent = async (reason: string | undefined, { api, context }: AgentTask) => {
    const taskId = api.taskId as number;
    const asked = readSentinel(sentinelFile);
    if (asked?.taskId === taskId && (asked.rolledBack || asked.state === "done")) return afterRestart(asked, buildErrorLog, codeRoot);
    const signal = context.abortSignal;
    await gate(signal, (step) => api.output(`checking ${step}\n`));
    const lag = describeLag(swfGoodLag(codeRoot));
    api.output(`restarting (${reason ?? "no reason given"})\n${lag ? `${lag} Commit your work so the next healthy boot moves it.\n` : ""}`);
    requestReload(sentinelFile, exit, taskId, reason, graceMs);
    // never resolves: the process exits, and the rerun after restart returns the result
    await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
    throw new Error("reload aborted");
  };
  return operation({
    name: "factory_reload",
    description:
      "In development, typecheck and build the factory source before restarting. In hosted production, keep the installed source immutable and dry-load workspace harness_engineering/ without rebuilding it. On failure, return the command and its errors without restarting or reverting your edits. Run tests before calling. The conversation and current run survive the restart. After this call returns Reloaded, verify the change.",
    args: { reason: opt(str({ description: "Why, for the log" })) },
    replay: "safe",
    run: (args, task) => (task ? fromAgent(args.reason, task) : fromBrowser(args.reason)),
  });
}
