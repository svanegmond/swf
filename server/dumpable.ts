import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Marks this process non-dumpable so an agent shell (same user, child of this process) cannot read the factory's
 * secrets from /proc/<pid>/environ. Shells get a stripped env (shared/shell-env.ts); this closes the /proc side door.
 * Children are unaffected: exec resets the flag, so their own /proc stays readable and they hold only what they inherit.
 *
 * "unsupported" off Linux; "missing" when the addon was never built (a container image without a compiler, a dev checkout:
 * npm run build:dumpable); "locked" on success. A built addon that fails to lock throws: the caller must not run on.
 */
type DumpableState = "locked" | "missing" | "unsupported";

export function lockDumpable(program = join(import.meta.dirname, "..")): DumpableState {
  if (process.platform !== "linux") return "unsupported";
  const addon = join(program, "server", "native", "dumpable.node");
  if (!existsSync(addon)) return "missing";
  const module = { exports: {} as { lock?: () => boolean } };
  process.dlopen(module, addon);
  if (module.exports.lock?.() !== true) throw new Error(`dumpable addon ${addon} could not clear the dumpable flag`);
  return "locked";
}
