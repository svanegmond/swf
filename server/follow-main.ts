import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson, readStateFile } from "./fsutil.ts";

/** settings.followMain: present means on. */
export type FollowMainSettings = { remote?: string; branch?: string; everySeconds?: number; quietSeconds?: number };

/** What the follower last did, in `.swf/follow-main.json` and factory_status. */
export type FollowMainState = {
  at: number;
  state: "following" | "waiting" | "skipped" | "refused" | "reloading" | "error";
  /** The checkout followed: the program tree, or the workspace repo when the program tree is no checkout. */
  checkout: string;
  detail: string;
  head?: string;
  upstream?: string;
};

export type FollowMainDeps = {
  /** The git checkout to keep on the remote branch. */
  checkout: string;
  /**
   * Pathspecs whose change needs the reload gate and a restart. Unset: any change does, because the checkout is the program
   * tree. Set: the checkout is the workspace, and only what it loads at boot (harness_engineering/) needs a restart; prompts
   * and charters are read per request.
   */
  reloadPaths?: readonly string[];
  stateFile: string;
  settings: () => FollowMainSettings | undefined;
  /** The factory_reload gate: the refusal text, or undefined when the tree is sound. */
  gate: () => Promise<string | undefined>;
  /** Writes the reload sentinel and exits; the supervisor relaunches on the new HEAD. */
  restart: (reason: string) => void;
  /** True while a reload is already requested, so the follower does not race it. */
  reloadPending: () => boolean;
  /** Runs when the fast-forward changed package-lock.json; returns an error text on failure. Default: npm install. */
  install?: (cwd: string) => Promise<string | undefined>;
  now?: () => number;
  log?: (line: string) => void;
};

/** The follower's last result, or null when it has never run (settings.followMain unset). */
export function readFollowMain(file: string): FollowMainState | null {
  return (readStateFile(file) as FollowMainState | undefined) ?? null;
}

type Run = (command: string, args: string[]) => Promise<{ ok: boolean; out: string }>;

/** The factory's server may lack SSH_AUTH_SOCK while the login session has an agent; on macOS that socket is launchd's Listeners. */
function sshEnv(env: NodeJS.ProcessEnv = process.env, runDir = "/var/run", platform: string = process.platform): NodeJS.ProcessEnv {
  if (env.SSH_AUTH_SOCK || platform !== "darwin" || !existsSync(runDir)) return env;
  const launchd = readdirSync(runDir)
    .filter((name) => name.startsWith("com.apple.launchd."))
    .map((name) => join(runDir, name, "Listeners"))
    .find(existsSync);
  return launchd ? { ...env, SSH_AUTH_SOCK: launchd } : env;
}

function runIn(cwd: string): Run {
  const env = { ...sshEnv(), GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" };
  return (command, args) =>
    new Promise((resolve) => {
      execFile(command, args, { cwd, env, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ ok: !error, out: (error ? `${stderr || error.message}` : stdout).trim() });
      });
    });
}

const short = (sha: string) => sha.slice(0, 7);
const firstLine = (text: string) => text.split("\n")[0];

/**
 * The checkout the follower keeps on main, and what in it needs a restart. The program tree when it is a git checkout (a dev
 * tree), every change. Otherwise the workspace repo: a deployed program tree has no `.git` and its deploy owns it, and
 * the workspace restarts only for what it loads at boot, `harness_engineering/`.
 */
export function followTarget(codeRoot: string, workspace: string): Pick<FollowMainDeps, "checkout" | "reloadPaths"> {
  return existsSync(join(codeRoot, ".git")) ? { checkout: codeRoot } : { checkout: workspace, reloadPaths: ["harness_engineering"] };
}

/**
 * Keeps a checkout on the remote's main after merges: fetch, wait until main has stayed still for quietSeconds
 * (merges close together cost one restart), fast-forward, run the factory_reload gate, restart.
 * It leaves alone a checkout on another branch, one with changes to tracked files, and one with commits main lacks.
 * A refused gate resets to the previous HEAD, and that upstream commit is not tried again.
 */
export class FollowMain {
  #deps: FollowMainDeps;
  #run: Run;
  #timer: NodeJS.Timeout | undefined;
  #seen: { sha: string; since: number } | undefined;
  /** The upstream commit the gate refused, and the refusal as first recorded, so later passes keep the reason. */
  #refused: { sha: string; detail: string } | undefined;
  #last: FollowMainState | undefined;
  #stopped = false;

  constructor(deps: FollowMainDeps) {
    this.#deps = deps;
    this.#run = runIn(deps.checkout);
  }

  get last(): FollowMainState | undefined {
    return this.#last;
  }

  start(firstMs = 10_000): void {
    this.#schedule(firstMs);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => void this.#loop(), ms);
    this.#timer.unref();
  }

  async #loop(): Promise<void> {
    try {
      await this.tick();
    } catch (error) {
      this.#record({ state: "error", detail: (error as Error).message });
    }
    this.#schedule(Math.max(15, this.#deps.settings()?.everySeconds ?? 60) * 1000);
  }

  #record(state: Omit<FollowMainState, "at" | "checkout">): FollowMainState {
    const next = { at: (this.#deps.now ?? Date.now)(), checkout: this.#deps.checkout, ...state };
    const changed = this.#last?.state !== next.state || this.#last?.detail !== next.detail;
    this.#last = next;
    if (changed) {
      (this.#deps.log ?? console.log)(`[follow-main] ${next.state}: ${next.detail}`);
      atomicWriteJson(this.#deps.stateFile, next);
    }
    return next;
  }

  /** One pass; the timer calls it. */
  async tick(): Promise<FollowMainState | undefined> {
    const settings = this.#deps.settings();
    if (!settings) return undefined;
    if (this.#deps.reloadPending()) return this.#record({ state: "waiting", detail: "a reload is already requested" });
    const remote = settings.remote ?? "origin";
    const branch = settings.branch ?? "main";
    const git = (...args: string[]) => this.#run("git", args);
    const current = await git("rev-parse", "--abbrev-ref", "HEAD");
    if (!current.ok) return this.#record({ state: "error", detail: `not a git checkout: ${firstLine(current.out)}` });
    if (current.out !== branch) return this.#record({ state: "skipped", detail: `the checkout is on ${current.out}, not ${branch}` });
    const status = await git("status", "--porcelain", "--untracked-files=no");
    if (status.out !== "") return this.#record({ state: "skipped", detail: "the checkout has uncommitted changes to tracked files" });
    const fetched = await git("fetch", "--quiet", remote, branch);
    if (!fetched.ok) return this.#record({ state: "error", detail: `git fetch ${remote} ${branch}: ${firstLine(fetched.out)}` });
    const head = (await git("rev-parse", "HEAD")).out;
    const upstream = (await git("rev-parse", "FETCH_HEAD")).out;
    const at = { head, upstream };
    if (head === upstream) return this.#record({ state: "following", detail: `at ${remote}/${branch} ${short(head)}`, ...at });
    if (!(await git("merge-base", "--is-ancestor", head, upstream)).ok) {
      const local = (await git("log", "--oneline", "--max-count=5", `${upstream}..${head}`)).out.replaceAll("\n", "; ");
      return this.#record({
        state: "skipped",
        detail: `local ${branch} has commits ${remote}/${branch} lacks (${local}); ${remote}/${branch} is protected, so put them in a PR from a branch (git branch <name>; git push ${remote} <name>) and reset ${branch} to ${remote}/${branch}`,
        ...at,
      });
    }
    if (this.#refused?.sha === upstream) return this.#record({ state: "refused", detail: this.#refused.detail, ...at });
    const now = (this.#deps.now ?? Date.now)();
    if (this.#seen?.sha !== upstream) this.#seen = { sha: upstream, since: now };
    if (now - this.#seen.since < (settings.quietSeconds ?? 120) * 1000) {
      return this.#record({ state: "waiting", detail: `${remote}/${branch} moved to ${short(upstream)}; waiting for it to stay still`, ...at });
    }
    const merged = await git("merge", "--ff-only", "--quiet", upstream);
    if (!merged.ok) return this.#record({ state: "error", detail: `fast-forward failed: ${firstLine(merged.out)}`, ...at });
    const count = (await git("rev-list", "--count", `${head}..${upstream}`)).out;
    const { reloadPaths } = this.#deps;
    if (reloadPaths && (await git("diff", "--quiet", head, upstream, "--", ...reloadPaths)).ok) {
      return this.#record({ state: "following", detail: `at ${remote}/${branch} ${short(upstream)} (${count} commits, nothing that loads at boot changed)`, head: upstream, upstream });
    }
    const lockChanged = !(await git("diff", "--quiet", head, upstream, "--", "package-lock.json")).ok;
    const install = this.#deps.install ?? (async () => {
      const result = await this.#run("npm", ["install", "--no-audit", "--no-fund"]);
      return result.ok ? undefined : `npm install failed: ${result.out.slice(-1500)}`;
    });
    const refusal = (lockChanged ? await install(this.#deps.checkout) : undefined) ?? (await this.#deps.gate());
    if (refusal) {
      await git("reset", "--hard", "--quiet", head);
      const detail = `${short(upstream)} refused, back on ${short(head)}; waiting for ${remote}/${branch} to move. ${refusal.slice(0, 2000)}`;
      this.#refused = { sha: upstream, detail };
      return this.#record({ state: "refused", detail, ...at });
    }
    const state = this.#record({ state: "reloading", detail: `${short(head)}..${short(upstream)} (${count} commits)`, head: upstream, upstream });
    this.#deps.restart(`follow ${remote}/${branch}: ${state.detail}`);
    return state;
  }
}
