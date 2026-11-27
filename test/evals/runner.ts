import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { DEFAULT_SETTINGS } from "../../server/config.ts";
import { CODE_ROOT } from "../../server/paths.ts";
import { TestClient } from "../support/wsclient.ts";
import { costUsd, isRecord, StateError, toolCalls, toolTrail, userTexts } from "./state.ts";
import type { Conversation, Entry, EvalState, EvalTask, PricedModel, Snapshot, TaskRow, Verdict } from "./types.ts";

/** A running factory over `workspace`, reachable on its WebSocket. */
export type Booted = { wsUrl: string; close(): Promise<void> };
export type Boot = (workspace: string) => Promise<Booted>;

export type Limits = {
  /** Wall clock for the whole trial, boot excluded. */
  wallClockMs: number;
  /** settings.maxTurns: turns per run before the harness stops it. */
  maxTurns: number;
  /** Chat messages a task may send. */
  maxPrompts: number;
};

export const DEFAULT_LIMITS: Limits = { wallClockMs: 10 * 60_000, maxTurns: 40, maxPrompts: 10 };

export type CheckResult = { name: string; kind: Verdict["kind"] | "checker-error"; detail?: string };

/**
 * pass and fail judge the agent. checker-error means the eval could not read what it expects (fix the eval);
 * run-error means the trial produced no judgement (boot, provider, or runner failure).
 */
export type Outcome = "pass" | "fail" | "checker-error" | "run-error";

export type TrialResult = {
  task: string;
  outcome: Outcome;
  checks: CheckResult[];
  /** Why the steps stopped early: a limit, or a failed run. */
  stopped?: string;
  costUsd: number | null;
  /** The trial directory: workspace/, transcript.md, transcript.json. */
  dir: string;
  /** The last tool calls, for "where was it confused". */
  trail: string[];
  /** What the checks read; absent when the trial never reached them. */
  state?: EvalState;
  error?: string;
};

const SKIP_DIRS = new Set([".git", "node_modules"]);
const SKIP_PATHS = [/^\.swf\/state\//, /\.sqlite(-wal|-shm|-journal)?$/];

/** Every text file under the workspace except git, dependencies, the database and caches. */
export function snapshot(root: string): Snapshot {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(full);
        continue;
      }
      const path = relative(root, full);
      if (SKIP_PATHS.some((pattern) => pattern.test(path)) || stat.size > 2_000_000) continue;
      const text = readFileSync(full, "utf8");
      if (!text.includes("\u0000")) files.set(path, text);
    }
  };
  walk(root);
  return files;
}

/** Run every check. A check that throws is a checker error; so is a transcript missing the messages sent. */
export function judge(task: EvalTask, state: EvalState): CheckResult[] {
  const users = userTexts(state.root);
  const lost = state.said.filter((text) => !users.some((user) => user.includes(text)));
  if (lost.length > 0) {
    const detail = `the root transcript read has no user entry for ${JSON.stringify(lost[0])}: wrong conversation, or the entries_list shape changed`;
    return task.checks.map((check) => ({ name: check.name, kind: "checker-error", detail }));
  }
  return task.checks.map((check) => {
    try {
      return { name: check.name, ...check.run(state) };
    } catch (error) {
      const detail = error instanceof StateError ? error.message : `checker threw: ${(error as Error).stack ?? error}`;
      return { name: check.name, kind: "checker-error", detail };
    }
  });
}

export function outcomeOf(checks: readonly CheckResult[], stopped: { reason: string; limit: boolean } | undefined): Outcome {
  if (stopped && !stopped.limit) return "run-error";
  if (checks.some((check) => check.kind === "checker-error")) return "checker-error";
  if (stopped || checks.some((check) => check.kind === "fail")) return "fail";
  return "pass";
}

function seedWorkspace(task: EvalTask, workspace: string, dir: string, modelRef: string, limits: Limits): void {
  mkdirSync(workspace, { recursive: true });
  cpSync(join(CODE_ROOT, "templates", "default"), workspace, { recursive: true });
  cpSync(join(CODE_ROOT, "harness_engineering"), join(workspace, "harness_engineering"), { recursive: true });
  mkdirSync(join(workspace, "pages"), { recursive: true });
  for (const [path, text] of Object.entries(task.setup?.files ?? {})) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }
  const skillsDir = join(dir, "skills");
  mkdirSync(skillsDir, { recursive: true });
  const base = {
    ...structuredClone(DEFAULT_SETTINGS),
    models: { active: { ref: modelRef, reasoningEffort: "none" }, presets: [] },
    maxTurns: limits.maxTurns,
    skillsDir,
  };
  const settings = task.setup?.settings ? task.setup.settings(base) : base;
  if (settings.models?.active?.ref !== modelRef) throw new Error(`${task.name}: setup.settings must keep models.active on the eval model`);
  mkdirSync(join(workspace, ".swf"), { recursive: true });
  writeFileSync(join(workspace, ".swf", "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  if (task.setup?.git) {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: workspace,
        stdio: "ignore",
        env: { ...process.env, GIT_AUTHOR_NAME: "Eval", GIT_AUTHOR_EMAIL: "eval@example.invalid", GIT_COMMITTER_NAME: "Eval", GIT_COMMITTER_EMAIL: "eval@example.invalid" },
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "seed");
  }
}

async function allEntries(client: TestClient, conv: number | "root"): Promise<Entry[]> {
  const entries: Entry[] = [];
  let cursor: unknown;
  for (;;) {
    const page = await client.rpc<unknown>("entries_list", { conv, query: { order: "ascending" }, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    if (!isRecord(page) || !Array.isArray(page.items)) throw new StateError(`entries_list for ${conv} returned no items array`);
    entries.push(...(page.items as Entry[]));
    if (page.next === undefined || page.next === null || page.items.length === 0) return entries;
    cursor = page.next;
  }
}

function live(client: TestClient): Record<string, unknown> | undefined {
  const doc = client.root?.docs["pi.live"];
  return isRecord(doc) ? doc : undefined;
}

function settled(client: TestClient): boolean {
  const inbox = client.root?.docs["pi.inbox"];
  const queued = isRecord(inbox) && Array.isArray(inbox.items) ? inbox.items.length : 0;
  return client.idle && queued === 0;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Send one message and wait until its run has ended, or the deadline passes. */
async function say(client: TestClient, text: string, deadline: number): Promise<"done" | "timeout"> {
  const before = userTexts({ id: client.rootId, entries: await allEntries(client, "root") }).filter((user) => user.includes(text)).length;
  client.send({ t: "submit", content: text });
  while (Date.now() < deadline) {
    await sleep(500);
    if (!settled(client)) continue;
    const entries = await allEntries(client, "root");
    const sent = userTexts({ id: client.rootId, entries }).filter((user) => user.includes(text)).length;
    if (sent > before && settled(client) && (answered(entries) || failureOf(client) !== undefined)) return "done";
  }
  return "timeout";
}

/** The newest assistant entry after the newest user entry ended its turn without asking for tools. */
function answered(entries: readonly Entry[]): boolean {
  const lastUser = entries.findLastIndex((entry) => entry.kind === "pi.user");
  return entries.slice(lastUser + 1).some((entry) => {
    const body = entry.model?.[0];
    return entry.kind === "pi.assistant" && isRecord(body) && body.stopReason !== "toolUse";
  });
}

function failureOf(client: TestClient): { reason: string; limit: boolean } | undefined {
  const failure = live(client)?.runFailure;
  if (!isRecord(failure)) return undefined;
  const reason = String(failure.reason);
  const detail = typeof failure.detail === "string" ? failure.detail : "";
  return { reason: `run failed: ${reason}${detail ? ` (${detail.slice(0, 300)})` : ""}`, limit: reason === "turn_limit" };
}

async function collect(client: TestClient, workspace: string, start: Snapshot, afterStep: Snapshot[], marks: Record<string, string>, said: string[]): Promise<EvalState> {
  const root: Conversation = { id: client.rootId, entries: await allEntries(client, "root") };
  const childIds = [...new Set(toolCalls(root).flatMap((call) => (call.result?.childConversation === undefined ? [] : [call.result.childConversation])))];
  const children: Conversation[] = [];
  for (const id of childIds) children.push({ id, entries: await allEntries(client, id) });
  const tasks = await client.rpc<unknown>("tasks_list", {});
  if (!Array.isArray(tasks)) throw new StateError("tasks_list did not return an array");
  const agent = await client.rpc<unknown>("agent_get", {});
  if (!isRecord(agent) || !Array.isArray(agent.extensions)) throw new StateError("agent_get returned no extensions");
  const rootTools = agent.extensions.flatMap((extension) => (isRecord(extension) && Array.isArray(extension.tools) ? extension.tools.map(String) : []));
  const catalogResult = await client.rpc<unknown>("models_catalog", { context_wrecker: true });
  if (!isRecord(catalogResult) || !Array.isArray(catalogResult.models)) throw new StateError("models_catalog returned no models array");
  const catalog: PricedModel[] = catalogResult.models.flatMap((row) =>
    isRecord(row) && typeof row.ref === "string" ? [{ ref: row.ref, blendedPerM: typeof row.blendedPerM === "number" ? row.blendedPerM : null }] : [],
  );
  const status = await client.rpc<unknown>("factory_status", {});
  if (!isRecord(status) || !isRecord(status.problems)) throw new StateError("factory_status returned no problems record");
  return {
    workspace,
    start,
    afterStep,
    end: snapshot(workspace),
    root,
    children,
    liveTasks: tasks as TaskRow[],
    rootTools,
    catalog,
    problems: status.problems,
    marks,
    said,
  };
}

function transcriptMarkdown(state: EvalState): string {
  const lines: string[] = [];
  for (const conversation of [state.root, ...state.children]) {
    lines.push(`# ${conversation.id === state.root.id ? "lead" : `child ${conversation.id}`}`, "");
    for (const entry of conversation.entries) {
      const body = isRecord(entry.model?.[0]) ? entry.model[0] : undefined;
      if (entry.kind === "pi.system" || !body) continue;
      const content = Array.isArray(body.content) ? body.content : [{ type: "text", text: body.content }];
      for (const part of content) {
        if (!isRecord(part)) continue;
        if (part.type === "text") lines.push(`**${body.role}**: ${part.text}`, "");
        else if (part.type === "toolCall") lines.push(`**call** \`${part.name}\` ${JSON.stringify(part.arguments)}`, "");
      }
    }
  }
  return lines.join("\n");
}

export type TrialOptions = { task: EvalTask; boot: Boot; dir: string; modelRef: string; limits?: Limits };

/** One trial: a fresh workspace, a booted factory, the task's steps within limits, then the checks over durable state. */
export async function runTrial(options: TrialOptions): Promise<TrialResult> {
  const { task, boot, dir, modelRef } = options;
  const limits = options.limits ?? DEFAULT_LIMITS;
  const workspace = join(dir, "workspace");
  const base = { task: task.name, dir, costUsd: null, trail: [] as string[] };
  const prompts = task.steps.filter((step) => "say" in step).length;
  if (prompts > limits.maxPrompts) return { ...base, outcome: "run-error", checks: [], error: `${prompts} prompts exceed the limit of ${limits.maxPrompts}` };
  let booted: Booted | undefined;
  let client: TestClient | undefined;
  try {
    await task.setup?.precheck?.();
    seedWorkspace(task, workspace, dir, modelRef, limits);
    booted = await boot(workspace);
    client = new TestClient(booted.wsUrl);
    await client.connect();
    client.watch();
    await client.until(() => client!.root !== undefined && client!.idle, 30_000, "root watched");
    const connected = client;
    const start = snapshot(workspace);
    const afterStep: Snapshot[] = [];
    const marks: Record<string, string> = {};
    const said: string[] = [];
    const deadline = Date.now() + limits.wallClockMs;
    let stopped: { reason: string; limit: boolean } | undefined;
    for (const step of task.steps) {
      if ("say" in step) {
        said.push(step.say);
        if ((await say(connected, step.say, deadline)) === "timeout") {
          connected.send({ t: "abort" });
          await connected.until(() => settled(connected), 30_000, "abort settles").catch(() => {});
          stopped = { reason: `wall clock limit of ${limits.wallClockMs / 60_000} min`, limit: true };
        } else stopped = failureOf(connected);
      } else {
        await step.act({
          workspace,
          files: () => snapshot(workspace),
          start,
          rpc: (method, params) => connected.rpc(method, params),
          mark: (key, value) => void (marks[key] = value),
        });
      }
      afterStep.push(snapshot(workspace));
      if (stopped) break;
    }
    const state = await collect(connected, workspace, start, afterStep, marks, said);
    writeFileSync(join(dir, "transcript.json"), JSON.stringify({ root: state.root, children: state.children, liveTasks: state.liveTasks, marks }, null, 1));
    writeFileSync(join(dir, "transcript.md"), transcriptMarkdown(state));
    const checks = judge(task, state);
    return { ...base, outcome: outcomeOf(checks, stopped), checks, ...(stopped ? { stopped: stopped.reason } : {}), costUsd: costUsd([state.root, ...state.children]), trail: toolTrail(state), state };
  } catch (error) {
    return { ...base, outcome: "run-error", checks: [], error: (error as Error).stack ?? String(error) };
  } finally {
    client?.close();
    await booted?.close();
  }
}
