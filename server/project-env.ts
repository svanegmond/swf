import type { Context } from "@earendil-works/chord/context";
import type { ExecutionError, Result, ShellExecOptions, ShellExecResult } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { execFileSync } from "node:child_process";
import { projectShellInherits } from "../shared/shell-env.ts";

/**
 * Project command children inherit an allowlist of host names (`shared/shell-env.ts`)
 * plus root-owned `SWF_PROJECT_ENV_ALLOW`. A name in neither is absent. `extraStrip` wins
 * over both, which is how MCP header variables stay out.
 * Cron preconditions and reload checks spawn on their own and keep the host environment.
 * In-process extensions still read `process.env`.
 *
 * `NodeExecutionEnv` copies `process.env` and then overlays `shellEnv`, so an overlay cannot
 * remove a name. `projectCommandEnv` builds the child env and `exec` passes it with `inheritEnv` false.
 * `defaults` sit under everything else: an inherited or command name of the same key wins.
 */
function assignEnv(target: Record<string, string>, source: NodeJS.ProcessEnv | Record<string, string> | undefined): void {
  if (!source) return;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") target[key] = value;
  }
}

export function projectCommandEnv(
  host: NodeJS.ProcessEnv,
  command: Record<string, string> | undefined,
  inherit: boolean,
  extraStrip: readonly string[] = [],
  passThrough: readonly string[] = [],
  defaults: Record<string, string> = {},
): Record<string, string> {
  const merged: Record<string, string> = { ...defaults };
  if (inherit) {
    for (const [key, value] of Object.entries(host)) {
      if (typeof value === "string" && projectShellInherits(key, passThrough)) merged[key] = value;
    }
  }
  assignEnv(merged, command);
  for (const key of extraStrip) delete merged[key];
  return merged;
}

export class ProjectExecutionEnv extends NodeExecutionEnv {
  #strip: () => readonly string[];
  #passThrough: () => readonly string[];
  #defaults: Record<string, string>;
  constructor(options: {
    cwd: string;
    strip?: () => readonly string[];
    passThrough?: () => readonly string[];
    defaults?: Record<string, string>;
  }) {
    super({ cwd: options.cwd });
    this.#strip = options.strip ?? (() => []);
    this.#passThrough = options.passThrough ?? (() => []);
    this.#defaults = options.defaults ?? {};
  }
  override exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const inherit = options?.inheritEnv !== false;
    const env = projectCommandEnv(process.env, options?.env, inherit, this.#strip(), this.#passThrough(), this.#defaults);
    return super.exec(command, { ...options, env, inheritEnv: false }, context);
  }
}

/**
 * Dolt's git+ssh remotes ignore git's `core.sshCommand`, so `bd dolt push` falls back to the
 * user's default key. The workspace's `core.sshCommand` becomes the project shells' default
 * `GIT_SSH_COMMAND`, which git and dolt both honour. Read once at factory open.
 */
export function workspaceGitSshDefaults(workspace: string): Record<string, string> {
  try {
    const value = execFileSync("git", ["-C", workspace, "config", "--get", "core.sshCommand"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value ? { GIT_SSH_COMMAND: value } : {};
  } catch (err) {
    // git config --get exits 1 when the key is unset. ENOENT means git is not on PATH or the
    // directory is not a repository. Both are fine: the workspace has no default to inherit.
    const e = err as { status?: number; code?: string };
    if (e.status === 1 || e.code === "ENOENT") return {};
    throw err;
  }
}
