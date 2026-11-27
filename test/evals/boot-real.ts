import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { defaultActiveRef } from "../../server/models.ts";
import { CODE_ROOT } from "../../server/paths.ts";
import type { Boot } from "./runner.ts";

/** The model a fresh factory with only an OpenRouter key runs: the free default. */
export const DEFAULT_EVAL_MODEL = defaultActiveRef([{ provider: "openrouter", source: "key" }])!;

/** Provider variables the eval factory gets. Never the operator's stored logins: those live in Pi's auth.json. */
export type EvalAuth = Record<string, string>;

const KEY_NAMES = ["OPENROUTER_API_KEY", "SWF_OPENROUTER_API_KEY", "SWF_INFERENCE_API_KEY"] as const;

export const AUTH_HELP =
  "Evals call a real model and need a key from the environment: export OPENROUTER_API_KEY (or SWF_OPENROUTER_API_KEY, " +
  "or SWF_INFERENCE_API_KEY), or set SWF_EGRESS_URL and SWF_EGRESS_KEY for the egress router. " +
  "Stored Pi logins are deliberately not used.";

/** The eval factory's provider env, from the runner's env; undefined when none is set. */
export function evalAuth(env: NodeJS.ProcessEnv): EvalAuth | undefined {
  const key = KEY_NAMES.map((name) => env[name]?.trim()).find((value) => value);
  if (key) return { SWF_INFERENCE_API_KEY: key, SWF_INFERENCE_PROVIDER: "openrouter" };
  const url = env.SWF_EGRESS_URL?.trim();
  const egressKey = env.SWF_EGRESS_KEY?.trim();
  if (url && egressKey) return { SWF_EGRESS_URL: url, SWF_EGRESS_KEY: egressKey };
  return undefined;
}

const PASS_THROUGH = ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "SHELL", "USER", "LOGNAME", "TERM"];

/**
 * Boots `node server/index.ts` over the workspace as its own process, the way a mount runs. HOME and Pi's agent dir
 * point into the trial directory, so neither the server nor the agent's shell reads the operator's logins or dotfiles.
 */
export function realBoot(auth: EvalAuth, trialDir: string): Boot {
  return async (workspace) => {
    const home = join(trialDir, "home");
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(PASS_THROUGH.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
      HOME: home,
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
      SWF_ROOT: workspace,
      PORT: "0",
      GIT_AUTHOR_NAME: "Eval",
      GIT_AUTHOR_EMAIL: "eval@example.invalid",
      GIT_COMMITTER_NAME: "Eval",
      GIT_COMMITTER_EMAIL: "eval@example.invalid",
      ...auth,
    };
    const log = createWriteStream(join(trialDir, "server.log"));
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(CODE_ROOT, "server", "index.ts")], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stderr.pipe(log);
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`factory did not listen within 90 s; see ${join(trialDir, "server.log")}`)), 90_000);
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        log.write(chunk);
        out += chunk;
        const match = /\[swf\] listening on http:\/\/localhost:(\d+)/.exec(out);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`factory exited with ${code} before listening; see ${join(trialDir, "server.log")}`));
      });
    });
    return {
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      close: async () => {
        if (child.exitCode !== null) return;
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
        await exited;
        clearTimeout(timer);
        log.end();
      },
    };
  };
}
