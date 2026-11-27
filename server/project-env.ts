import type { Context } from "@earendil-works/chord";
import type { ExecutionError, Result, ShellExecOptions, ShellExecResult } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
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
): Record<string, string> {
  const merged: Record<string, string> = {};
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
  constructor(options: { cwd: string; strip?: () => readonly string[]; passThrough?: () => readonly string[] }) {
    super({ cwd: options.cwd });
    this.#strip = options.strip ?? (() => []);
    this.#passThrough = options.passThrough ?? (() => []);
  }
  override exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const inherit = options?.inheritEnv !== false;
    const env = projectCommandEnv(process.env, options?.env, inherit, this.#strip(), this.#passThrough());
    return super.exec(command, { ...options, env, inheritEnv: false }, context);
  }
}
