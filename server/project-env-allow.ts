import { PROJECT_ENV_ALLOW_VAR, SHELL_ENV_NAME_PATTERN } from "../shared/shell-env.ts";

const NAME = new RegExp(SHELL_ENV_NAME_PATTERN);

/** Parsed once at factory boot from the host environment file. */
export function parseProjectEnvAllow(source: NodeJS.ProcessEnv = process.env): readonly string[] {
  const raw = source[PROJECT_ENV_ALLOW_VAR];
  if (!raw?.trim()) return [];
  const out: string[] = [];
  for (const piece of raw.split(",")) {
    const name = piece.trim();
    if (!name) continue;
    if (!NAME.test(name)) {
      throw new Error(`${PROJECT_ENV_ALLOW_VAR}: invalid environment name ${JSON.stringify(name)}`);
    }
    if (name === PROJECT_ENV_ALLOW_VAR) {
      throw new Error(`${PROJECT_ENV_ALLOW_VAR}: cannot allowlist itself`);
    }
    if (!out.includes(name)) out.push(name);
  }
  return out;
}