/**
 * Host names a project shell may inherit. Anything else stays in the factory process
 * unless root-owned `SWF_PROJECT_ENV_ALLOW` names it. Cron preconditions and reload checks
 * do not use this list; they spawn with the host environment.
 *
 * Exact names are what project commands need and what does not carry a credential:
 * process lookup and locale, Node paths and options, git identity (not askpass or
 * credential helpers), the beads store, and the hub postgres env-file path.
 */
export const PROJECT_SHELL_ENV_EXACT: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TERM",
  "TZ",
  "TMPDIR",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "NO_COLOR",
  "FORCE_COLOR",
  "NODE_ENV",
  "NODE_PATH",
  "NODE_OPTIONS",
  "NODE_DEBUG",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "HUB_PG_ENV_FILE",
  "BEADS_DIR",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_PAGER",
  "GIT_TERMINAL_PROMPT",
  "npm_config_cache",
  "NPM_CONFIG_CACHE",
];

const EXACT = new Set(PROJECT_SHELL_ENV_EXACT);

/** Valid host env name for `SWF_PROJECT_ENV_ALLOW` entries. */
export const SHELL_ENV_NAME_PATTERN = "^[A-Za-z_][A-Za-z0-9_]*$";

export const PROJECT_ENV_ALLOW_VAR = "SWF_PROJECT_ENV_ALLOW";

export function projectShellInherits(name: string, passThrough: readonly string[]): boolean {
  if (name === PROJECT_ENV_ALLOW_VAR) return false;
  if (passThrough.includes(name)) return true;
  if (EXACT.has(name)) return true;
  if (name.startsWith("LC_")) return true;
  return false;
}